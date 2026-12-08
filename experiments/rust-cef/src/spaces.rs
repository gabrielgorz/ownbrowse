use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

const FORMAT: &str = "ownbrowse-cef-session-v1";
const SESSION_FILE: &str = "session-v1.json";

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(transparent)]
pub struct NormalSpaceId(pub i64);

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalSpaces {
    pub active_space: NormalSpaceId,
    pub spaces: Vec<NormalSpace>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalSpace {
    pub id: NormalSpaceId,
    pub name: String,
    pub color: String,
    pub pinned_tabs: Vec<Pin>,
    pub tabs: Vec<Tab>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Pin {
    pub url: String,
    pub title: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Tab {
    pub url: String,
    pub title: String,
    pub active: bool,
}

pub(crate) fn empty(id: i64, name: &str) -> NormalSpace {
    NormalSpace {
        id: NormalSpaceId(id),
        name: name.into(),
        color: "#7c7cf5".into(),
        pinned_tabs: Vec::new(),
        tabs: Vec::new(),
    }
}

/// Reads metadata from an explicitly selected CEF export, without opening tabs.
pub fn load_snapshot(path: &Path) -> io::Result<NormalSpaces> {
    let value = crate::session::load(path)?;
    serde_json::from_value(value).map_err(io::Error::other)
}

pub fn snapshot(spaces: &NormalSpaces) -> serde_json::Value {
    serde_json::json!({
        "format": FORMAT,
        "activeSpace": spaces.active_space,
        "spaces": spaces.spaces,
    })
}

// The caller supplies an existing, trusted CEF-only data root.
fn namespace(cef_data_dir: &Path, create: bool) -> io::Result<PathBuf> {
    let path = cef_data_dir.join("spaces");
    if create {
        match fs::create_dir(&path) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(err),
        }
    }
    if !fs::symlink_metadata(&path)?.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid spaces namespace",
        ));
    }
    Ok(path)
}

/// Restores metadata only. A missing snapshot returns NotFound.
pub fn load(cef_data_dir: &Path) -> io::Result<NormalSpaces> {
    load_snapshot(&namespace(cef_data_dir, false)?.join(SESSION_FILE))
}

pub fn save(cef_data_dir: &Path, spaces: &NormalSpaces) -> io::Result<()> {
    #[derive(Serialize)]
    struct Snapshot<'a> {
        format: &'static str,
        #[serde(flatten)]
        spaces: &'a NormalSpaces,
    }
    let dir = namespace(cef_data_dir, true)?;
    let mut temporary = tempfile::NamedTempFile::new_in(&dir)?;
    serde_json::to_writer(
        &mut temporary,
        &Snapshot {
            format: FORMAT,
            spaces,
        },
    )
    .map_err(io::Error::other)?;
    // Reuse the snapshot's URL and size limits before replacing the last good save.
    crate::session::load(temporary.path())?;
    temporary.as_file().sync_all()?;
    temporary
        .persist(dir.join(SESSION_FILE))
        .map_err(|err| err.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> NormalSpaces {
        NormalSpaces {
            active_space: NormalSpaceId(1),
            spaces: vec![NormalSpace {
                id: NormalSpaceId(1),
                name: "Work".into(),
                color: "#123456".into(),
                pinned_tabs: vec![Pin {
                    url: "https://example.test/pin".into(),
                    title: "Pin".into(),
                }],
                tabs: vec![Tab {
                    url: "https://example.test/tab".into(),
                    title: "Tab".into(),
                    active: true,
                }],
            }],
        }
    }

    #[test]
    fn preserves_multiple_spaces_and_deletion() {
        let mut normal = fixture();
        let second = empty(2, "Personal");
        normal.spaces.push(second.clone());
        normal.active_space = second.id;
        let root = tempfile::tempdir().unwrap();
        save(root.path(), &normal).unwrap();
        assert_eq!(load(root.path()).unwrap(), normal);
        normal.spaces.remove(0);
        save(root.path(), &normal).unwrap();
        assert_eq!(load(root.path()).unwrap().spaces, [second]);
    }

    #[test]
    fn restores_normal_metadata() {
        let root = tempfile::tempdir().unwrap();
        let normal = fixture();
        assert_eq!(
            load(root.path()).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
        save(root.path(), &normal).unwrap();
        assert_eq!(load(root.path()).unwrap(), normal);
        let file = root.path().join("spaces/session-v1.json");
        assert_eq!(load_snapshot(&file).unwrap(), normal);
    }

    #[test]
    fn rejects_invalid_urls_on_load_and_preserves_previous_save() {
        let root = tempfile::tempdir().unwrap();
        let normal = fixture();
        save(root.path(), &normal).unwrap();
        let mut invalid = normal.clone();
        invalid.spaces[0].tabs[0].url = "file:///example".into();
        assert_eq!(
            save(root.path(), &invalid).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(load(root.path()).unwrap(), normal);

        let file = root.path().join("spaces/session-v1.json");
        let raw = fs::read_to_string(&file).unwrap();
        for bad in [
            raw.replace("https://example.test/tab", "javascript:alert(1)"),
            raw.replace("https://example.test/pin", "data:text/plain,hello"),
        ] {
            fs::write(&file, bad).unwrap();
            assert_eq!(
                load(root.path()).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
    }
}
