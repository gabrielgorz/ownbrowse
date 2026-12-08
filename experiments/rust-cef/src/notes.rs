use crate::archive::{Store, canonical_url, invalid};
use ring::digest::{SHA256, digest};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{self, ErrorKind, Read, Write},
    path::{Path, PathBuf},
};

const LEGACY: &str = "cef-page-notes-v1.json";
const MAX_TEXT: usize = 20_000;
const MAX_BYTES: usize = MAX_TEXT * 4;
const MAX_NOTES: usize = 1000;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PageNote {
    url: String,
    text: String,
}

#[derive(Serialize)]
pub struct Note {
    pub name: String,
    pub text: String,
    pub revision: String,
}

#[derive(Serialize)]
pub struct Summary {
    pub name: String,
    pub title: String,
}

#[derive(Default)]
pub struct Notes {
    dir: Option<PathBuf>,
    memory: BTreeMap<String, String>,
}

pub(crate) fn valid_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".md") else {
        return false;
    };
    let mut parts = stem.split('-');
    let digits = |s: &str, n| s.len() == n && s.bytes().all(|b| b.is_ascii_digit());
    name.len() <= 120
        && parts.next().is_some_and(|s| digits(s, 8))
        && parts.next().is_some_and(|s| digits(s, 6))
        && parts.all(|s| {
            (1..=40).contains(&s.len())
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

fn clean(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|ch| !ch.is_ascii_control() || matches!(ch, '\n' | '\t'))
        .collect::<String>()
        .trim()
        .to_owned()
}

fn title(text: &str) -> String {
    text.lines()
        .map(|line| line.trim_start_matches('#').trim())
        .find(|s| !s.is_empty())
        .unwrap_or("")
        .chars()
        .take(80)
        .collect()
}

fn filename(base: &str, index: usize) -> String {
    if index == 1 {
        format!("{base}.md")
    } else {
        format!("{base}-{index}.md")
    }
}

fn write_file(path: &Path, text: &str, replace: bool) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    file.write_all(text.as_bytes())?;
    file.as_file().sync_all()?;
    if replace {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    }
    .map(|_| ())
    .map_err(|e| e.error)
}

fn check_dir(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
        {
            return Err(invalid());
        }
    }
    if meta.is_dir() {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn read_file(path: &Path) -> io::Result<String> {
    #[cfg(unix)]
    let file = {
        use rustix::fs::{Mode, OFlags, open, openat};
        use std::os::unix::fs::MetadataExt;
        let flags = OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::RDONLY | OFlags::NONBLOCK;
        let dir = open(
            path.parent().unwrap(),
            flags | OFlags::DIRECTORY,
            Mode::empty(),
        )?;
        let file = File::from(openat(
            dir,
            path.file_name().unwrap(),
            flags,
            Mode::empty(),
        )?);
        if file.metadata()?.nlink() != 1 {
            return Err(invalid());
        }
        file
    };
    #[cfg(windows)]
    let file = {
        use std::os::windows::{
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        };
        use windows_sys::Win32::Storage::FileSystem::*;
        let file = File::options()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let mut info = std::mem::MaybeUninit::uninit();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || unsafe { info.assume_init().nNumberOfLinks } != 1
        {
            return Err(invalid());
        }
        file
    };
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
        return Err(invalid());
    }
    let mut text = String::new();
    file.take(MAX_BYTES as u64 + 1).read_to_string(&mut text)?;
    if text.len() > MAX_BYTES {
        return Err(invalid());
    }
    Ok(text)
}

impl Notes {
    pub fn open(root: &Path) -> io::Result<Self> {
        if !root.is_absolute() {
            return Err(invalid());
        }
        check_dir(root)?;
        let dir = root.join("notes");
        crate::private_dir(&dir)?;
        check_dir(&dir)?;
        let mut notes = Self {
            dir: Some(dir.clone()),
            ..Self::default()
        };
        let marker = dir.join(".imported-page-notes-v1");
        match marker.symlink_metadata() {
            Ok(meta) if meta.is_file() && meta.len() == 0 => return Ok(notes),
            Ok(_) => return Err(invalid()),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        let legacy: Store<PageNote> = Store::open(root, LEGACY, 64 * 1024 * 1024)?;
        if legacy.items.is_empty() {
            return Ok(notes);
        }
        let mut seen = HashSet::new();
        if legacy.items.len() > MAX_NOTES
            || legacy.items.iter().any(|n| {
                canonical_url(&n.url).as_deref() != Some(&n.url)
                    || !seen.insert(&n.url)
                    || n.text.is_empty()
                    || n.text.encode_utf16().count() > MAX_TEXT
                    || clean(&n.text) != n.text
            })
        {
            return Err(invalid());
        }
        // Stable names make an interrupted import retryable. Keep the original JSON as a backup.
        let mut count = notes.names()?.len();
        for (i, n) in legacy.items.iter().rev().enumerate() {
            let base = format!("19700101-000000-legacy-{i:04}");
            let raw = format!("{}\n\n---\nPage: {}\n", n.text, n.url);
            for suffix in 1.. {
                let name = filename(&base, suffix);
                match notes.raw(&name) {
                    Ok(existing) if existing == raw => break,
                    Ok(_) => continue,
                    Err(e) if e.kind() == ErrorKind::NotFound => {}
                    Err(e) => return Err(e),
                }
                if count >= MAX_NOTES {
                    return Err(invalid());
                }
                notes.write(&name, &raw, false)?;
                count += 1;
                break;
            }
        }
        write_file(&marker, "", false)?;
        Ok(notes)
    }

    fn names(&self) -> io::Result<Vec<String>> {
        let Some(dir) = &self.dir else {
            return Ok(self
                .memory
                .keys()
                .filter(|s| valid_name(s))
                .cloned()
                .collect());
        };
        check_dir(dir)?;
        let mut names = Vec::new();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name();
            if let Some(name) = name.to_str().filter(|s| valid_name(s)) {
                if entry.file_type()?.is_file() && entry.metadata()?.len() <= MAX_BYTES as u64 {
                    names.push(name.to_owned());
                }
            }
        }
        names.sort_unstable();
        Ok(names)
    }

    fn raw(&self, name: &str) -> io::Result<String> {
        if !valid_name(name) {
            return Err(invalid());
        }
        if let Some(dir) = &self.dir {
            check_dir(dir)?;
            read_file(&dir.join(name))
        } else {
            self.memory
                .get(name)
                .cloned()
                .ok_or_else(|| ErrorKind::NotFound.into())
        }
    }

    pub fn list(&self, query: &str) -> io::Result<Vec<Summary>> {
        if query.encode_utf16().count() > 200 {
            return Err(invalid());
        }
        let query = query.trim().to_lowercase();
        let mut rows = Vec::new();
        for name in self.names()?.into_iter().rev().take(MAX_NOTES) {
            match self.raw(&name) {
                Ok(raw) => {
                    let text = clean(&raw);
                    if query.is_empty() || text.to_lowercase().contains(&query) {
                        rows.push(Summary {
                            name,
                            title: title(&text),
                        });
                    }
                }
                Err(e) if matches!(e.kind(), ErrorKind::InvalidData | ErrorKind::NotFound) => {}
                Err(e) => return Err(e),
            }
        }
        Ok(rows)
    }

    pub fn get(&self, name: &str) -> io::Result<Note> {
        let raw = self.raw(name)?;
        let revision = digest(&SHA256, raw.as_bytes())
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        Ok(Note {
            name: name.into(),
            text: clean(&raw),
            revision,
        })
    }

    fn write(&mut self, name: &str, raw: &str, replace: bool) -> io::Result<()> {
        if raw.len() > MAX_BYTES || !valid_name(name) {
            return Err(invalid());
        }
        if let Some(dir) = &self.dir {
            check_dir(dir)?;
            write_file(&dir.join(name), raw, replace)
        } else {
            if !replace && self.memory.contains_key(name) {
                return Err(ErrorKind::AlreadyExists.into());
            }
            self.memory.insert(name.into(), raw.into());
            Ok(())
        }
    }

    pub(crate) fn import_markdown(&mut self, name: &str, text: &str) -> io::Result<bool> {
        if text.len() > MAX_BYTES {
            return Err(invalid());
        }
        match self.raw(name) {
            Ok(old) if old == text => return Ok(false),
            Ok(_) => return Err(ErrorKind::AlreadyExists.into()),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        if self.names()?.len() >= MAX_NOTES {
            return Err(invalid());
        }
        self.write(name, text, false)?;
        Ok(true)
    }

    pub fn create(
        &mut self,
        name: &str,
        text: &str,
        page: Option<(&str, &str)>,
        portuguese: bool,
    ) -> io::Result<Note> {
        let mut body = clean(text);
        if !valid_name(name)
            || body.is_empty()
            || body.encode_utf16().count() > MAX_TEXT
            || self.names()?.len() >= MAX_NOTES
        {
            return Err(invalid());
        }
        let base = name.strip_suffix(".md").unwrap();
        if let Some((url, page_title)) = page {
            let url = canonical_url(url).ok_or_else(invalid)?;
            let title: String = clean(page_title)
                .replace('\n', " ")
                .chars()
                .take(200)
                .collect();
            let title = if title.is_empty() { &url } else { &title };
            let label = if portuguese { "Página" } else { "Page" };
            body.push_str(&format!("\n\n---\n{label}: {title}\n{url}"));
        }
        body.push('\n');
        for i in 1..=MAX_NOTES {
            let name = filename(base, i);
            match self.write(&name, &body, false) {
                Ok(()) => return self.get(&name),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(invalid())
    }

    fn current(&self, name: &str, revision: &str) -> io::Result<Note> {
        let note = self.get(name)?;
        if note.revision != revision {
            return Err(io::Error::other("Note has changed"));
        }
        Ok(note)
    }

    pub fn edit(&mut self, name: &str, revision: &str, text: &str) -> io::Result<Note> {
        let old = self.current(name, revision)?;
        let text = clean(text);
        if old.text == text {
            return Ok(old);
        }
        if text.is_empty()
            || text.encode_utf16().count() > MAX_TEXT.max(old.text.encode_utf16().count())
        {
            return Err(invalid());
        }
        self.write(name, &(text + "\n"), true)?;
        self.get(name)
    }

    pub fn remove(&mut self, name: &str, revision: &str) -> io::Result<()> {
        self.current(name, revision)?;
        let Some(dir) = &self.dir else {
            let text = self.memory.remove(name).unwrap();
            let base = name.strip_suffix(".md").unwrap();
            for i in 1.. {
                let archived = format!(".removed/{}", filename(base, i));
                if let std::collections::btree_map::Entry::Vacant(slot) =
                    self.memory.entry(archived)
                {
                    slot.insert(text);
                    break;
                }
            }
            return Ok(());
        };
        let archive = dir.join(".removed");
        crate::private_dir(&archive)?;
        check_dir(&archive)?;
        let base = name.strip_suffix(".md").unwrap();
        for i in 1.. {
            let mut source = tempfile::TempPath::try_from_path(dir.join(name))?;
            // The source is a saved note and must survive a failed no-clobber rename.
            source.disable_cleanup(true);
            match source.persist_noclobber(archive.join(filename(base, i))) {
                Ok(()) => return Ok(()),
                Err(e) if e.error.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.error),
            }
        }
        unreachable!()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const NAME: &str = "20261208-010203-idea.md";

    #[test]
    fn filenames_and_written_limits_follow_markdown_rules() {
        for name in ["20261208-121314.md", "20261208-121314-abc-42.md"] {
            assert!(valid_name(name));
        }
        for name in [
            "other.md",
            "../20261208-121314.md",
            "20261208-121314-.md",
            "20261208-121314-A.md",
        ] {
            assert!(!valid_name(name));
        }
        let mut n = Notes::default();
        assert!(n.create(NAME, "  \t\r\0", None, false).is_err());
        assert!(
            n.create(NAME, "text", Some(("about:blank", "page")), false)
                .is_err()
        );
        assert!(
            n.create(NAME, &"😀".repeat(MAX_TEXT / 2 + 1), None, false)
                .is_err()
        );
        assert!(
            n.create(NAME, &"😀".repeat(MAX_TEXT / 2), None, false)
                .is_ok()
        );
        for i in 1..MAX_NOTES {
            n.memory
                .insert(format!("20261208-121314-{i}.md"), "row".into());
        }
        assert!(n.create(NAME, "extra", None, false).is_err());
        assert_eq!(n.list("").unwrap().len(), MAX_NOTES);
    }

    #[test]
    fn separate_files_search_edit_and_recoverable_archive() {
        let root = tempdir().unwrap();
        let mut n = Notes::open(root.path()).unwrap();
        let data = root.path().join("notes");
        let page = Some(("https://example.test/story", "Example"));
        let a = n
            .create(NAME, "# Idea\r\n<b>fixture</b>\0", page, false)
            .unwrap();
        let b = n
            .create(NAME, "# Idea\r\n<b>fixture</b>\0", page, false)
            .unwrap();
        let general = n.create(NAME, "No page", None, false).unwrap();
        assert_ne!(a.name, b.name);
        assert!(valid_name(&a.name));
        assert_eq!(n.list("  eXAMple.TeSt  ").unwrap().len(), 2);
        assert!(
            n.list("fixture")
                .unwrap()
                .iter()
                .all(|row| row.title == "Idea")
        );
        assert_eq!(general.text, "No page");
        assert_eq!(
            fs::read_to_string(data.join(&a.name)).unwrap(),
            "# Idea\n<b>fixture</b>\n\n---\nPage: Example\nhttps://example.test/story\n"
        );
        let mut n = Notes::open(root.path()).unwrap();
        let edited = n.edit(&a.name, &a.revision, "<b>edited</b>").unwrap();
        assert_eq!(edited.name, a.name);
        assert!(n.edit(&a.name, &a.revision, "stale").is_err());
        assert!(n.remove(&a.name, &a.revision).is_err());
        assert_eq!(n.get(&b.name).unwrap().text, b.text);
        let archive = data.join(".removed");
        fs::create_dir(&archive).unwrap();
        fs::write(archive.join(&a.name), "older backup").unwrap();
        n.remove(&a.name, &edited.revision).unwrap();
        assert_eq!(
            fs::read_to_string(archive.join(&a.name)).unwrap(),
            "older backup"
        );
        assert_eq!(
            fs::read_to_string(archive.join(filename(a.name.trim_end_matches(".md"), 2))).unwrap(),
            "<b>edited</b>\n"
        );
        assert_eq!(n.list("fixture").unwrap().len(), 1);
        assert!(Notes::open(root.path()).unwrap().get(&a.name).is_err());
    }

    #[test]
    fn legacy_migration_retries_and_never_resurrects_or_truncates_notes() {
        let root = tempdir().unwrap();
        let path = root.path().join(LEGACY);
        let text = "秋".repeat(MAX_TEXT);
        let url = format!("https://example.test/{}", "a".repeat(3900));
        let old = serde_json::json!({"format":LEGACY,"items":[{"url":url,"text":text},{"url":"https://example.test/old","text":"other"}]}).to_string();
        fs::write(&path, &old).unwrap();
        let data = root.path().join("notes");
        fs::create_dir(&data).unwrap();
        fs::write(data.join("19700101-000000-legacy-0000.md"), "unrelated").unwrap();
        // Simulate an interrupted migration that already copied the older note past a collision.
        fs::write(
            data.join("19700101-000000-legacy-0000-2.md"),
            "other\n\n---\nPage: https://example.test/old\n",
        )
        .unwrap();
        let mut n = Notes::open(root.path()).unwrap();
        assert_eq!(n.list("").unwrap().len(), 3);
        assert_eq!(n.list("unrelated").unwrap().len(), 1);
        let long = n.get(&n.list("秋").unwrap()[0].name).unwrap();
        assert_eq!(long.text, format!("{text}\n\n---\nPage: {url}"));
        n.edit(&long.name, &long.revision, &long.text).unwrap();
        n.remove(&long.name, &long.revision).unwrap();
        assert_eq!(Notes::open(root.path()).unwrap().list("").unwrap().len(), 2);
        assert_eq!(fs::read_to_string(&path).unwrap(), old);
    }

    #[test]
    fn importing_markdown_preserves_bytes_and_refuses_conflicts_or_bad_paths() {
        let root = tempdir().unwrap();
        let mut n = Notes::open(root.path()).unwrap();
        let name = "20261207-091111-idea.md";
        let raw = "# Original\r\n\r\nend\t\n";
        assert!(n.import_markdown(name, raw).unwrap());
        assert!(!n.import_markdown(name, raw).unwrap());
        assert_eq!(
            n.import_markdown(name, "different").unwrap_err().kind(),
            ErrorKind::AlreadyExists
        );
        assert!(n.import_markdown("../out.md", raw).is_err());
        assert!(
            n.import_markdown("20261207-091112.md", &"a".repeat(MAX_BYTES + 1))
                .is_err()
        );
        assert_eq!(
            fs::read_to_string(root.path().join("notes").join(name)).unwrap(),
            raw
        );
        let note = n.get(name).unwrap();
        fs::write(root.path().join("notes").join(name), "outside edit\n").unwrap();
        assert!(n.edit(name, &note.revision, "stale edit").is_err());
        assert_eq!(n.list("outside edit").unwrap().len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn links_cannot_redirect_note_reads_and_archive_moves() {
        use std::os::unix::fs::symlink;
        let root = tempdir().unwrap();
        let other = tempdir().unwrap();
        let mut notes = Notes::open(root.path()).unwrap();
        let dir = root.path().join("notes");
        let note = notes.create(NAME, "original", None, false).unwrap();
        let file = other.path().join("fixture");
        fs::write(&file, "untouched").unwrap();
        let link = "20000101-000000-link.md";
        symlink(&file, dir.join(link)).unwrap();
        let hard = "20000101-000000-hard.md";
        fs::hard_link(&file, dir.join(hard)).unwrap();
        assert!(notes.get(hard).is_err());
        symlink(other.path(), dir.join(".removed")).unwrap();
        assert!(notes.get(link).is_err());
        assert!(notes.remove(&note.name, &note.revision).is_err());
        assert_eq!(notes.get(&note.name).unwrap().text, "original");
        assert_eq!(notes.list("").unwrap().len(), 1);
        assert_eq!(fs::read_to_string(file).unwrap(), "untouched");
        assert_eq!(fs::read_dir(other.path()).unwrap().count(), 1);
    }
}
