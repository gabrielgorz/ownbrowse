#[path="bookmark_import/history.rs"]
mod import;
use crate::policy::web_url;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const FORMAT: &str = "ownbrowse-cef-history-v1";
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_VISITS: usize = 5000;
const MAX_RESULTS: usize = 6;
const MAX_TITLE: usize = 200;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Visit {
    pub url: String,
    pub title: String,
    pub t: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Snapshot<F, V> {
    format: F,
    visits: V,
}

#[derive(Debug)]
pub struct History {
    path: Option<PathBuf>,
    exists: bool,
    visits: Vec<Visit>,
}

impl History {
    /// Only pass a dedicated absolute path in a private CEF directory with one writer.
    /// Never pass an Electron profile path. None performs no filesystem I/O.
    pub fn open(path: Option<PathBuf>) -> io::Result<Self> {
        let mut history = Self {
            path,
            exists: false,
            visits: Vec::new(),
        };
        let Some(path) = history.path.as_deref() else {
            return Ok(history);
        };
        if !path.is_absolute() || path.file_name().is_none() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Expected an absolute CEF history file path",
            ));
        }
        if !existing_file(path)? {
            return Ok(history);
        }
        let mut bytes = Vec::new();
        File::open(path)?
            .take(MAX_BYTES + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(invalid());
        }
        let snapshot: Snapshot<String, Vec<Visit>> =
            serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        let mut seen = HashSet::new();
        if snapshot.format != FORMAT
            || snapshot.visits.len() > MAX_VISITS
            || snapshot.visits.iter().any(|visit| {
                web_url(&visit.url).as_deref() != Some(visit.url.as_str())
                    || visit.title.encode_utf16().count() > MAX_TITLE
                    || !seen.insert(visit.url.as_str())
            })
        {
            return Err(invalid());
        }
        history.exists = true;
        history.visits = snapshot.visits;
        Ok(history)
    }

    pub fn visit(&mut self, url: &str, title: &str) -> io::Result<()> {
        let url = web_url(url)
            .filter(|url| web_url(url).is_some())
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid history URL"))?;
        let mut units = 0;
        let title = title
            .chars()
            .take_while(|ch| {
                units += ch.len_utf16();
                units <= MAX_TITLE
            })
            .collect();
        let t = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        let mut visits = if self.path.is_some() {
            self.visits.clone()
        } else {
            std::mem::take(&mut self.visits)
        };
        visits.retain(|visit| visit.url != url);
        if visits.len() == MAX_VISITS {
            visits.remove(0);
        }
        visits.push(Visit { url, title, t });
        self.replace(visits)
    }

    pub fn search(&self, query: &str) -> Vec<Visit> {
        self.matching(query, 0, MAX_RESULTS)
    }

    pub fn matching(&self, query: &str, offset: usize, limit: usize) -> Vec<Visit> {
        let query = query.to_lowercase();
        let terms: Vec<_> = query.split_whitespace().collect();
        self.visits
            .iter()
            .rev()
            .filter(|visit| {
                let text = format!("{} {}", visit.title, visit.url).to_lowercase();
                terms.iter().all(|term| text.contains(term))
            })
            .skip(offset.min(MAX_VISITS))
            .take(limit.min(MAX_VISITS))
            .cloned()
            .collect()
    }

    pub fn remove(&mut self, url: &str, time: u64) -> io::Result<bool> {
        let Some(index) = self.visits.iter().position(|row| row.url == url && row.t == time) else { return Ok(false) };
        let mut visits = self.visits.clone();
        visits.remove(index);
        self.replace(visits)?;
        Ok(true)
    }

    pub fn clear(&mut self) -> io::Result<()> {
        self.replace(Vec::new())
    }

    pub fn remove_day(&mut self, start: u64, end: u64) -> io::Result<()> {
        if !(22 * 3_600_000..=26 * 3_600_000).contains(&end.saturating_sub(start)) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut visits = self.visits.clone();
        visits.retain(|v| !(start..end).contains(&v.t));
        self.replace(visits)
    }

    fn replace(&mut self, visits: Vec<Visit>) -> io::Result<()> {
        if let Some(path) = self.path.as_deref() {
            let exists = existing_file(path)?;
            let bytes = serde_json::to_vec(&Snapshot {
                format: FORMAT,
                visits: &visits,
            })?;
            if bytes.len() as u64 > MAX_BYTES {
                return Err(invalid());
            }
            let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
            file.write_all(&bytes)?;
            file.as_file().sync_all()?;
            if self.exists && exists {
                file.persist(path)
            } else {
                file.persist_noclobber(path)
            }
            .map_err(|error| error.error)?;
            self.exists = true;
        }
        self.visits = visits;
        Ok(())
    }
}

fn existing_file(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_BYTES => Ok(true),
        Ok(_) => Err(invalid()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid CEF history file")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_recent_unique_visits_by_all_terms() {
        let mut history = History::open(None).unwrap();
        history.visit("HTTPS://example.test", "Old title").unwrap();
        history.visit("https://other.test", "Other").unwrap();
        history.visit("https://example.test/", "New title").unwrap();
        let recent = history.search("");
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].url, "https://example.test/");
        assert_eq!(history.search("  EXAMPLE new  "), recent[..1]);
        assert!(history.search("old").is_empty());
        history.clear().unwrap();
        assert!(history.search("").is_empty());
    }

    #[test]
    fn paginates_and_removes_only_confirmed_visits_or_local_day() {
        let mut history = History::open(None).unwrap();
        let day = 86_400_000;
        for i in 0..6 {
            history.visit(&format!("https://example.test/{i}"), "").unwrap();
            history.visits.last_mut().unwrap().t = (i / 2) * day + i;
        }
        assert_eq!(history.matching("", 2, 2), history.search("")[2..4]);
        assert!(!history.remove("https://example.test/0", 1).unwrap());
        assert!(history.remove("https://example.test/0", 0).unwrap());
        assert!(history.remove_day(0, 3*day).is_err());
        history.remove_day(day, 2*day).unwrap();
        assert_eq!(history.search("").iter().map(|v| v.url.as_str()).collect::<Vec<_>>(),
            ["https://example.test/5", "https://example.test/4", "https://example.test/1"]);
    }

    #[test]
    fn bounds_search_storage_and_title() {
        let mut history = History::open(None).unwrap();
        for i in 0..=5000 {
            history
                .visit(
                    &format!("https://example.test/{i}"),
                    if i == 0 { "evicted" } else { "" },
                )
                .unwrap();
        }
        history
            .visit("https://example.test/5000", &"💡".repeat(101))
            .unwrap();
        let recent = history.search("");
        assert_eq!(recent.len(), 6);
        assert_eq!(recent[0].title.encode_utf16().count(), 200);
        assert!(history.search("evicted").is_empty());
    }

    #[test]
    fn persists_and_clears_in_dedicated_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.json");
        let mut history = History::open(Some(path.clone())).unwrap();
        assert!(!path.exists());
        history.visit("https://example.test", "Example").unwrap();
        let mut reopened = History::open(Some(path.clone())).unwrap();
        assert_eq!(reopened.search(""), history.search(""));
        reopened.clear().unwrap();
        assert!(History::open(Some(path)).unwrap().search("").is_empty());
    }

    #[test]
    fn refuses_invalid_urls_and_existing_files() {
        let mut history = History::open(None).unwrap();
        for url in [
            "file:///tmp/test",
            "https://user@example.test",
            "https://example.test/\n",
        ] {
            assert_eq!(
                history.visit(url, "").unwrap_err().kind(),
                io::ErrorKind::InvalidInput
            );
        }
        assert!(history.search("").is_empty());

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.json");
        for raw in [
            r#"{"url":"https://example.test/","title":"","t":1}"#,
            r#"{"format":"ownbrowse-cef-history-v1","visits":[{"url":"file:///tmp/a","title":"","t":1}]}"#,
        ] {
            fs::write(&path, raw).unwrap();
            assert_eq!(
                History::open(Some(path.clone())).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        }
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        assert_eq!(
            History::open(Some(path)).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn does_not_clobber_a_file_created_after_open() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.json");
        let mut history = History::open(Some(path.clone())).unwrap();
        fs::write(&path, "foreign data").unwrap();
        assert_eq!(
            history.clear().unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "foreign data");
    }

    #[cfg(unix)]
    #[test]
    fn refuses_dangling_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("missing.json");
        let link = dir.path().join("history.json");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert_eq!(
            History::open(Some(link)).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert!(!target.exists());
    }

    #[test]
    fn failed_write_keeps_memory_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.json");
        let mut history = History::open(Some(path.clone())).unwrap();
        history.visit("https://example.test", "Example").unwrap();
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(history.clear().is_err());
        assert!(history.visit("https://other.test", "Other").is_err());
        assert_eq!(history.search("")[0].title, "Example");
        assert_eq!(history.search("").len(), 1);
    }
}
