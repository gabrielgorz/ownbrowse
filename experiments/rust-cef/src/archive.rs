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
