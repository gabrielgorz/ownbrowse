use crate::{policy::web_url, spaces::NormalSpaceId};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

pub(crate) const FILE: &str = "cef-closed-tabs-v1.json";
const MAX_CLOSED: usize = 25;
const MAX_TITLE: usize = 200;
const MAX_BYTES: u64 = 128 * 1024;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ClosedTab {
    pub url: String,
    pub title: String,
    pub space: NormalSpaceId,
}

/// Recently closed normal tabs, without capturing back/forward entries or page state.
#[derive(Default)]
pub struct Archive(Store<ClosedTab>);

impl Archive {
    /// Opt in to disk with an existing, trusted, absolute CEF-only data root and one writer.
    /// Never pass an Electron profile or the editable configuration directory.
    pub fn open(cef_root: &Path) -> io::Result<Self> {
        let store: Store<ClosedTab> = Store::open(cef_root, FILE, MAX_BYTES)?;
        if store.items.len() > MAX_CLOSED
            || store.items.iter().any(|tab| {
                canonical_url(&tab.url).as_deref() != Some(&tab.url)
                    || clean_title(&tab.title) != tab.title
            })
        {
            return Err(invalid());
        }
        Ok(Self(store))
    }

    /// Caller must pass only non-private page tabs and derive the space from trusted state.
    /// Returns false for pinned tabs and non-web URLs.
    pub fn record(
        &mut self,
        url: &str,
        title: &str,
        space: NormalSpaceId,
        pinned: bool,
    ) -> io::Result<bool> {
        let Some(url) = canonical_url(url).filter(|_| !pinned) else {
            return Ok(false);
        };
        let title = clean_title(title);
        self.0.update(|items| {
            if items.len() == MAX_CLOSED {
                items.remove(0);
            }
            items.push(ClosedTab { url, title, space });
        })?;
        Ok(true)
    }

    pub fn list(&self) -> impl Iterator<Item = &ClosedTab> {
        self.0.items.iter().rev()
    }

    pub fn clear(&mut self) -> io::Result<()> {
        self.0.update(Vec::clear)
    }

    pub fn take(&mut self, url: &str, space: NormalSpaceId) -> io::Result<Option<ClosedTab>> {
        let Some(i) = self.0.items.iter().rposition(|row| row.url == url && row.space == space) else { return Ok(None) };
        let row = self.0.items[i].clone();
        self.0.update(|items| { items.remove(i); })?;
        Ok(Some(row))
    }

    /// Caller resolves the saved ID against currently existing normal spaces.
    pub fn reopen(&mut self) -> io::Result<Option<ClosedTab>> {
        let Some(tab) = self.0.items.last().cloned() else {
            return Ok(None);
        };
        self.0.update(|items| {
            items.pop();
        })?;
        Ok(Some(tab))
    }
}

const MAX_IDLE: usize = 500;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct IdleTab {
    pub url: String,
    pub title: String,
    pub at: u64,
}

#[derive(Default)]
pub struct IdleArchive(Store<IdleTab>);

impl IdleArchive {
    pub fn open(root: &Path) -> io::Result<Self> {
        let store: Store<IdleTab> = Store::open(root, "cef-idle-tabs-v1.json", 8 * 1024 * 1024)?;
        if store.items.len() > MAX_IDLE || store.items.iter().any(|t|
            canonical_url(&t.url).as_ref() != Some(&t.url) || clean_title(&t.title) != t.title) {
            return Err(invalid());
        }
        Ok(Self(store))
    }

    pub fn list(&self) -> &[IdleTab] { &self.0.items }

    pub fn record(&mut self, pages: Vec<crate::spaces::Pin>, at: u64) -> io::Result<()> {
        let mut newest = Vec::new();
        let mut urls = std::collections::HashSet::new();
        for page in pages {
            let url = canonical_url(&page.url).ok_or_else(invalid)?;
            if urls.insert(url.clone()) {
                newest.push(IdleTab { url, title: clean_title(&page.title), at });
            }
        }
        self.0.update(|items| {
            newest.extend(items.drain(..).filter(|item| !urls.contains(&item.url)));
            newest.truncate(MAX_IDLE);
            *items = newest;
        })
    }

    pub fn forget(&mut self, url: &str, at: u64) -> io::Result<()> {
        self.0.update(|items| items.retain(|item| item.url != url || item.at != at))
    }

    pub fn clear(&mut self) -> io::Result<()> { self.0.update(Vec::clear) }
}

fn clean_title(title: &str) -> String {
    let mut units = 0;
    title
        .chars()
        .take_while(|ch| {
            units += ch.len_utf16();
            units <= MAX_TITLE
        })
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .trim()
        .to_owned()
}

pub(crate) fn canonical_url(input: &str) -> Option<String> {
    web_url(input).filter(|url| web_url(url).is_some())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Snapshot<F, T> {
    format: F,
    items: T,
}

pub(crate) struct Store<T> {
    disk: Option<(PathBuf, &'static str, u64, bool)>,
    pub(crate) items: Vec<T>,
}

impl<T> Default for Store<T> {
    fn default() -> Self {
        Self {
            disk: None,
            items: Vec::new(),
        }
    }
}

impl<T: Clone + DeserializeOwned + Serialize> Store<T> {
    pub(crate) fn open(root: &Path, file: &'static str, limit: u64) -> io::Result<Self> {
        if !root.is_absolute() || !fs::symlink_metadata(root)?.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Expected a CEF data directory",
            ));
        }
        let path = root.join(file);
        let exists = existing_file(&path, limit)?;
        let mut items = Vec::new();
        if exists {
            let mut bytes = Vec::new();
            File::open(&path)?.take(limit + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > limit {
                return Err(invalid());
            }
            let snapshot: Snapshot<String, Vec<T>> =
                serde_json::from_slice(&bytes).map_err(|_| invalid())?;
            if snapshot.format != file {
                return Err(invalid());
            }
            items = snapshot.items;
        }
        Ok(Self {
            disk: Some((path, file, limit, exists)),
            items,
        })
    }

    pub(crate) fn update(&mut self, edit: impl FnOnce(&mut Vec<T>)) -> io::Result<()> {
        let Some((path, format, limit, existed)) = &mut self.disk else {
            edit(&mut self.items);
            return Ok(());
        };
        let exists = existing_file(path, *limit)?;
        let mut items = self.items.clone();
        edit(&mut items);
        let bytes = serde_json::to_vec(&Snapshot {
            format: *format,
            items: &items,
        })?;
        if bytes.len() as u64 > *limit {
            return Err(invalid());
        }
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        temp.write_all(&bytes)?;
        temp.as_file().sync_all()?;
        if *existed && exists {
            temp.persist(path)
        } else {
            temp.persist_noclobber(path)
        }
        .map_err(|err| err.error)?;
        *existed = true;
        self.items = items;
        Ok(())
    }
}

fn existing_file(path: &Path, limit: u64) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && metadata.len() <= limit => Ok(true),
        Ok(_) => Err(invalid()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

pub(crate) fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "Invalid CEF notes or closed-tabs snapshot",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selecting_one_record_keeps_other_spaces_and_newer_tabs() {
        let mut archive = Archive::default();
        for space in [1, 2, 1] {
            archive.record("https://example.test/", "Example", NormalSpaceId(space), false).unwrap();
        }
        assert!(archive.take("https://example.test/", NormalSpaceId(3)).unwrap().is_none());
        archive.take("https://example.test/", NormalSpaceId(2)).unwrap();
        assert_eq!(archive.list().map(|row| row.space.0).collect::<Vec<_>>(), [1, 1]);
        archive.clear().unwrap();
        assert!(archive.reopen().unwrap().is_none());
    }

    #[test]
    fn idle_archive_is_separate_bounded_and_uses_the_newest_visit() {
        let mut archive = IdleArchive::default();
        for n in 0..=MAX_IDLE {
            let page = crate::spaces::Pin { url: format!("https://example.test/{n}"), title: "Tab".into() };
            archive.record(vec![page], n as u64).unwrap();
        }
        let page = crate::spaces::Pin { url: "https://example.test/1".into(), title: "Updated".into() };
        archive.record(vec![page.clone(), page.clone()], 999).unwrap();
        assert_eq!(archive.list().len(), MAX_IDLE);
        assert_eq!(archive.list()[0].title, "Updated");
        archive.forget(&page.url, 1).unwrap();
        assert_eq!(archive.list()[0].at, 999);
        archive.forget(&page.url, 999).unwrap();
        assert!(archive.list().iter().all(|row| row.url != page.url && !row.url.ends_with("/0")));
    }

    #[test]
    fn only_unpinned_web_pages_and_last_closed_first() {
        let mut archive = Archive::default();
        assert!(
            !archive
                .record("about:blank", "", NormalSpaceId(1), false)
                .unwrap()
        );
        assert!(
            !archive
                .record("https://example.test/", "", NormalSpaceId(1), true)
                .unwrap()
        );
        for i in 0..=MAX_CLOSED {
            let url = format!("https://example.test/{i}");
            assert!(
                archive
                    .record(&url, "a\nb", NormalSpaceId(i as i64), false)
                    .unwrap()
            );
        }
        for i in (1..=MAX_CLOSED).rev() {
            let entry = archive.reopen().unwrap().unwrap();
            assert_eq!(entry.url, format!("https://example.test/{i}"));
            assert_eq!(entry.space, NormalSpaceId(i as i64));
            assert_eq!(entry.title, "a b");
        }
        assert!(archive.reopen().unwrap().is_none());
    }
}
