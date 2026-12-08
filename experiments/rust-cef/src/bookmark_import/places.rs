// SQLite sees only the temporary copy. The source browser never receives a lock, WAL or SHM.
use super::{ImportError, Preview};
use crate::history::Visit;
use std::{
    collections::{HashMap, HashSet},
    ffi::{CStr, CString, c_char, c_int, c_void},
    fs,
    io::{self, Read},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
type Result<T> = std::result::Result<T, ImportError>;
type SqlCallback =
    unsafe extern "C" fn(*mut c_void, c_int, *mut *mut c_char, *mut *mut c_char) -> c_int;
#[cfg_attr(windows, link(name = "winsqlite3"))]
#[cfg_attr(not(windows), link(name = "sqlite3"))]
unsafe extern "C" {
    fn sqlite3_open_v2(
        path: *const c_char,
        db: *mut *mut c_void,
        flags: c_int,
        vfs: *const c_char,
    ) -> c_int;
    fn sqlite3_close(db: *mut c_void) -> c_int;
    fn sqlite3_exec(
        db: *mut c_void,
        sql: *const c_char,
        cb: Option<SqlCallback>,
        ctx: *mut c_void,
        error: *mut *mut c_char,
    ) -> c_int;
    fn sqlite3_limit(db: *mut c_void, category: c_int, value: c_int) -> c_int;
    fn sqlite3_progress_handler(
        db: *mut c_void,
        ops: c_int,
        callback: Option<unsafe extern "C" fn(*mut c_void) -> c_int>,
        ctx: *mut c_void,
    );
}
struct Db(*mut c_void);
impl Drop for Db {
    fn drop(&mut self) {
        unsafe {
            sqlite3_close(self.0);
        }
    }
}
impl Db {
    fn open(path: &Path, flags: c_int) -> Result<Self> {
        let path =
            CString::new(path.to_str().ok_or(ImportError::File)?).map_err(|_| ImportError::File)?;
        let mut handle = std::ptr::null_mut();
        let code = unsafe { sqlite3_open_v2(path.as_ptr(), &mut handle, flags, std::ptr::null()) };
        let db = Self(handle);
        if code != 0 {
            return Err(ImportError::File);
        }
        unsafe {
            sqlite3_limit(db.0, 0, 2 * 1024 * 1024);
            sqlite3_limit(db.0, 7, 0);
        }
        Ok(db)
    }
    fn rows(&self, sql: &CStr, max: usize) -> Result<Vec<Vec<String>>> {
        struct Rows {
            output: Vec<Vec<String>>,
            max: usize,
            bytes: usize,
        }
        unsafe extern "C" fn collect(
            ctx: *mut c_void,
            n: c_int,
            raw: *mut *mut c_char,
            _: *mut *mut c_char,
        ) -> c_int {
            let rows = unsafe { &mut *ctx.cast::<Rows>() };
            if rows.output.len() >= rows.max || !(1..=8).contains(&n) {
                return 1;
            }
            let fields = unsafe { std::slice::from_raw_parts(raw, n as usize) };
            let row: Vec<String> = fields
                .iter()
                .map(|&s| {
                    if s.is_null() {
                        String::new()
                    } else {
                        unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned()
                    }
                })
                .collect();
            rows.bytes += row
                .iter()
                .map(|s| s.len() + std::mem::size_of::<String>())
                .sum::<usize>();
            if rows.bytes > 32 * 1024 * 1024 {
                return 1;
            }
            rows.output.push(row);
            0
        }
        unsafe extern "C" fn timeout(ctx: *mut c_void) -> c_int {
            i32::from(
                unsafe { &*ctx.cast::<std::time::Instant>() }
                    .elapsed()
                    .as_secs()
                    >= 15,
            )
        }
        let start = std::time::Instant::now();
        let mut rows = Rows {
            output: vec![],
            max,
            bytes: 0,
        };
        unsafe {
            sqlite3_progress_handler(
                self.0,
                10000,
                Some(timeout),
                (&start as *const std::time::Instant).cast_mut().cast(),
            );
        }
        let code = unsafe {
            sqlite3_exec(
                self.0,
                sql.as_ptr(),
                Some(collect),
                (&mut rows as *mut Rows).cast(),
                std::ptr::null_mut(),
            )
        };
        unsafe {
            sqlite3_progress_handler(self.0, 0, None, std::ptr::null_mut());
        }
        if code != 0 {
            return Err(ImportError::Format);
        }
        Ok(rows.output)
    }
}
fn copy(source: &Path, destination: &Path) -> Result<()> {
    const LIMIT: u64 = 1024 * 1024 * 1024;
    let metadata = source.symlink_metadata().map_err(|_| ImportError::File)?;
    if !metadata.is_file() || metadata.len() > LIMIT || !super::profiles::safe_path(source) {
        return Err(ImportError::File);
    }
    let mut input = fs::File::open(source).map_err(|_| ImportError::File)?;
    let opened = input.metadata().map_err(|_| ImportError::File)?;
    if !opened.is_file() || opened.len() > LIMIT {
        return Err(ImportError::TooLarge);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (metadata.dev(), metadata.ino()) != (opened.dev(), opened.ino()) {
            return Err(ImportError::File);
        }
    }
    let mut output = fs::File::create_new(destination).map_err(|_| ImportError::File)?;
    if io::copy(&mut (&mut input).take(LIMIT + 1), &mut output).map_err(|_| ImportError::File)?
        != opened.len()
    {
        return Err(ImportError::File);
    }
    let after = input.metadata().map_err(|_| ImportError::File)?;
    if after.len() != opened.len() || after.modified().ok() != opened.modified().ok() {
        return Err(ImportError::File);
    }
    Ok(())
}
fn firefox_folders(rows: Vec<Vec<String>>, out: &mut Preview) -> Result<()> {
    let mut children: HashMap<i64, Vec<(i64, Vec<String>)>> = HashMap::new();
    let mut root = None;
    for row in rows {
        let id = row[0].parse().map_err(|_| ImportError::Format)?;
        if row[4] == "root________" {
            root = Some(id)
        }
        children
            .entry(row[2].parse().map_err(|_| ImportError::Format)?)
            .or_default()
            .push((id, row));
    }
    let root = root.ok_or(ImportError::Format)?;
    fn visit(
        id: i64,
        parent: usize,
        depth: usize,
        children: &mut HashMap<i64, Vec<(i64, Vec<String>)>>,
        out: &mut Preview,
    ) -> Result<()> {
        if depth > 20 {
            return Err(ImportError::TooLarge);
        }
        for (id, row) in children.remove(&id).unwrap_or_default() {
            match row[1].as_str() {
                "1" => out.link(parent, &row[5], &row[3])?,
                "2" if row[4] != "tags________" => {
                    let name = match row[4].as_str() {
                        "menu________" => "Bookmarks menu",
                        "toolbar_____" => "Bookmarks bar",
                        "unfiled_____" => "Other bookmarks",
                        "mobile______" => "Mobile favorites",
                        _ => &row[3],
                    };
                    let next = out.folder(parent, name)?;
                    visit(id, next, depth + 1, children, out)?;
                }
                _ => {}
            }
        }
        Ok(())
    }
    visit(root, 0, 0, &mut children, out)
}

pub(super) fn read(path: &Path, firefox: bool, out: &mut Preview) -> Result<Preview> {
    let tmp = tempfile::tempdir().map_err(|_| ImportError::File)?;
    let local = tmp.path().join("copy.db");
    copy(path, &local)?;
    let wal = path.with_file_name(format!(
        "{}-wal",
        path.file_name()
            .and_then(|n| n.to_str())
            .ok_or(ImportError::File)?
    ));
    match wal.symlink_metadata() {
        Ok(_) => copy(&wal, &tmp.path().join("copy.db-wal"))?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(ImportError::File),
    }
    let db = Db::open(&local, 2)?;
    db.rows(
        c"PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY",
        0,
    )?;
    let tables=db.rows(c"SELECT name FROM sqlite_master WHERE type='table' AND upper(ltrim(sql)) LIKE 'CREATE TABLE %' AND name IN ('moz_bookmarks','moz_places','urls')",3)?;
    let has = |name: &str| tables.iter().any(|r| r[0] == name);
    if (firefox && !(has("moz_bookmarks") && has("moz_places"))) || (!firefox && !has("urls")) {
        return Err(ImportError::Format);
    }
    if firefox {
        let bookmarks=db.rows(c"SELECT b.id,b.type,b.parent,substr(b.title,1,200),substr(b.guid,1,30),CASE WHEN length(p.url)<=2000 THEN p.url END FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id=b.fk ORDER BY b.parent,b.position,b.id LIMIT 200001",200000)?;
        firefox_folders(bookmarks, out)?;
    }
    let sql = if firefox {
        c"SELECT url,substr(title,1,200),last_visit_date FROM moz_places WHERE hidden=0 AND length(url)<=2000 AND last_visit_date IS NOT NULL ORDER BY last_visit_date DESC LIMIT 10000"
    } else {
        c"SELECT url,substr(title,1,200),last_visit_time FROM urls WHERE hidden=0 AND length(url)<=2000 ORDER BY last_visit_time DESC LIMIT 10000"
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut seen = HashSet::new();
    for row in db.rows(sql, 10000)? {
        let Some(url) = crate::policy::web_url(&row[0]) else {
            continue;
        };
        let us = row[2].parse::<u64>().unwrap_or(0);
        let t = (us / 1000).saturating_sub(if firefox { 0 } else { 11644473600000 });
        if !(946684800000..=now + 86400000).contains(&t) || !seen.insert(url.clone()) {
            continue;
        }
        let title = super::arc_data::label(&row[1], 200);
        out.history.push(Visit { url, title, t });
        if out.history.len() == 5000 {
            break;
        }
    }
    Ok(std::mem::take(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_ordered_places_and_chromium_visits_from_copies_only() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let f = root.join("places.sqlite");
        let db = Db::open(&f, 6).unwrap();
        db.rows(c"CREATE TABLE moz_bookmarks (id INTEGER,type INTEGER,parent INTEGER,title TEXT,guid TEXT,fk INTEGER,position INTEGER); CREATE TABLE moz_places(id INTEGER,url TEXT,title TEXT,last_visit_date INTEGER,hidden INTEGER); INSERT INTO moz_bookmarks VALUES(1,2,0,'','root________',NULL,0),(2,2,1,'Toolbar','toolbar_____',NULL,0),(3,1,2,'Second','b',5,2),(4,1,2,'First','c',6,1),(7,2,1,'Tags','tags________',NULL,1),(8,1,7,'Excluded','d',9,1); INSERT INTO moz_places VALUES(5,'https://second.test/','B',1700000000000000,0),(6,'https://first.test/pay?q=private','A',1700000100000000,0),(9,'https://hidden.test/','Hidden',1700000200000000,1)",0).unwrap();
        db.rows(c"PRAGMA journal_mode=WAL", 1).unwrap();
        db.rows(
            c"INSERT INTO moz_places VALUES(12,'https://wal.test/','WAL',1700000200000000,0)",
            0,
        )
        .unwrap();
        let before = fs::read(&f).unwrap();
        let wal = fs::read(root.join("places.sqlite-wal")).unwrap();
        let result = read(&f, true, &mut Preview::default()).unwrap();
        assert_eq!(
            result.sample(),
            [
                ("First".into(), "first.test".into()),
                ("Second".into(), "second.test".into())
            ]
        );
        assert_eq!(result.history.len(), 3);
        assert_eq!(result.history[0].url, "https://wal.test/");
        assert_eq!(result.history[1].t, 1700000100000);
        assert!(!result.review().to_string().contains("q=private"));
        assert_eq!(fs::read(&f).unwrap(), before);
        assert_eq!(fs::read(root.join("places.sqlite-wal")).unwrap(), wal);
        let chrome = root.join("History");
        let db = Db::open(&chrome, 6).unwrap();
        db.rows(c"CREATE TABLE urls(url TEXT,title TEXT,last_visit_time INTEGER,hidden INTEGER); INSERT INTO urls VALUES('https://chrome.test/','Chrome',13344473600000000,0),('file:///x','BAD',13344473600000000,0)",0).unwrap();
        let result = read(&chrome, false, &mut Preview::default()).unwrap();
        assert_eq!(result.history.len(), 1);
        assert_eq!(result.history[0].t, 1700000000000);
    }
}
