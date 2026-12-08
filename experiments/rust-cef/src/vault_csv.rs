//! Plaintext only at a native-picker-selected CSV path. Paths never come from the shell.
use crate::vault::{Entry, Error, Login, MAX_RECORDS, origin_of};
use std::{collections::HashSet, fs, io::{Read, Write}, path::Path};

const MAX_BYTES: u64 = 5 * 1024 * 1024;

pub(crate) struct Preview {
    pub rows: Vec<(String, Login)>,
    pub invalid: usize,
    pub duplicates: usize,
}

pub(crate) fn read(path: &Path, existing: &[Entry]) -> Result<Preview, Error> {
    if !csv_path(path) { return Err(Error::InvalidInput); }
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() > MAX_BYTES { return Err(Error::InvalidInput); }
    let mut text = zeroize::Zeroizing::new(String::new());
    fs::File::open(path)?.take(MAX_BYTES + 1).read_to_string(&mut text)?;
    if text.len() as u64 > MAX_BYTES { return Err(Error::Limit); }
    parse(&text, existing)
}

fn csv_path(path: &Path) -> bool {
    path.is_absolute() && path.extension().and_then(|x| x.to_str()).is_some_and(|x| x.eq_ignore_ascii_case("csv"))
}

fn parse(text: &str, existing: &[Entry]) -> Result<Preview, Error> {
    let mut preview = Preview { rows: vec![], invalid: 0, duplicates: 0 };
    let mut seen: HashSet<_> = existing.iter().map(|e| (e.origin.clone(), e.login.username.clone())).collect();
    let mut columns = None;
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut closed = false;
    let mut chars = text.trim_start_matches('\u{feff}').chars().peekable();
    loop {
        let ch = chars.next();
        if quoted {
            match ch {
                None => return Err(Error::InvalidInput),
                Some('"') if chars.next_if_eq(&'"').is_some() => cell.push('"'),
                Some('"') => { quoted = false; closed = true; }
                Some(c) => cell.push(c),
            }
            continue;
        }
        match ch {
            Some('"') if cell.is_empty() && !closed => quoted = true,
            Some(',') => {
                if row.len() >= 128 { return Err(Error::Limit); }
                row.push(std::mem::take(&mut cell)); closed = false;
            }
            Some('\r' | '\n') | None => {
                if ch == Some('\r') { chars.next_if_eq(&'\n'); }
                row.push(std::mem::take(&mut cell)); closed = false;
                if row.len() > 1 || !row[0].is_empty() {
                    if let Some((url, user, pass, note)) = columns {
                        let field = |index: Option<usize>| index.and_then(|i| row.get(i)).map(String::as_str).unwrap_or("");
                        let login = Login { username: field(user).into(), password: field(pass).into(), note: field(note).into() };
                        if let Some(origin) = origin_of(field(url)).filter(|s| s.len() <= 2048 && login.valid()) {
                            if seen.insert((origin.clone(), login.username.clone())) {
                                if seen.len() > MAX_RECORDS { return Err(Error::Limit); }
                                preview.rows.push((origin, login));
                            } else { preview.duplicates += 1; }
                        } else { preview.invalid += 1; }
                    } else {
                        let index = |aliases: &[&str]| row.iter().position(|s| aliases.iter().any(|a| s.trim().eq_ignore_ascii_case(a)));
                        let url = index(&["url","origin","website","hostname","login_uri"]).ok_or(Error::InvalidInput)?;
                        let pass = index(&["password","login_password"]).ok_or(Error::InvalidInput)?;
                        columns = Some((Some(url), index(&["username","login","user","login_username"]), Some(pass), index(&["note","notes"])));
                    }
                }
                row.clear();
                if ch.is_none() { break; }
            }
            Some('"') => return Err(Error::InvalidInput),
            Some(c) if !closed => cell.push(c),
            _ => return Err(Error::InvalidInput),
        }
    }
    columns.ok_or(Error::InvalidInput)?;
    Ok(preview)
}

pub(crate) fn export(path: &Path, entries: &[Entry]) -> Result<(), Error> {
    if !csv_path(path) { return Err(Error::InvalidInput); }
    let parent = path.parent().ok_or(Error::InvalidInput)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(b"name,url,username,password,note\r\n")?;
    for e in entries {
        let url = url::Url::parse(&e.origin).map_err(|_| Error::Corrupt)?;
        let fields = [url.host_str().unwrap_or(""), &e.origin, &e.login.username, &e.login.password, &e.login.note];
        for (i, value) in fields.iter().enumerate() {
            if i > 0 { temp.write_all(b",")?; }
            write!(temp, "\"{}\"", value.replace('"', "\"\""))?;
        }
        temp.write_all(b"\r\n")?;
    }
    temp.as_file().sync_all()?;
    temp.persist_noclobber(path).map_err(|err| Error::Io(err.error))?;
    Ok(())
}
