use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read},
    path::Path,
};

const MAX_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ID: i64 = (1 << 53) - 1;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Snapshot {
    format: String,
    active_space: i64,
    spaces: Vec<Space>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Space {
    id: i64,
    name: String,
    color: String,
    pinned_tabs: Vec<Pin>,
    tabs: Vec<Tab>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pin {
    url: String,
    title: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tab {
    url: String,
    title: String,
    active: bool,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid session snapshot")
}

fn valid_entry(url: &str, title: &str) -> bool {
    title.encode_utf16().count() <= 200 && crate::policy::web_url(url).is_some()
}

pub fn load(path: &Path) -> io::Result<Value> {
    // shortcut: select a stable path under your control; add a platform-specific
    // nonblocking open if directories writable by other actors are supported.
    let before = fs::symlink_metadata(path)?;
    if !before.is_file() || before.len() > MAX_BYTES {
        return Err(invalid());
    }
    let file = File::open(path)?;
    let opened = file.metadata()?;
    if !opened.is_file() || opened.len() > MAX_BYTES {
        return Err(invalid());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (before.dev(), before.ino()) != (opened.dev(), opened.ino()) {
            return Err(invalid());
        }
    }
    let mut raw = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut raw)?;
    if raw.len() as u64 > MAX_BYTES {
        return Err(invalid());
    }
    let snapshot: Snapshot = serde_json::from_slice(&raw).map_err(|_| invalid())?;
    if snapshot.format != "ownbrowse-cef-session-v1"
        || snapshot.spaces.is_empty()
        || snapshot.spaces.len() > 20
        || snapshot
            .spaces
            .iter()
            .map(|space| space.tabs.len())
            .sum::<usize>()
            > 200
    {
        return Err(invalid());
    }
    let mut ids = HashSet::new();
    for space in &snapshot.spaces {
        if !(-MAX_ID..=MAX_ID).contains(&space.id)
            || !ids.insert(space.id)
            || space.name.encode_utf16().count() > 40
            || !space.color.strip_prefix('#').is_some_and(|color| {
                color.len() == 6 && color.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
            || space.pinned_tabs.len() > 100
            || !space
                .pinned_tabs
                .iter()
                .all(|pin| valid_entry(&pin.url, &pin.title))
            || !space
                .tabs
                .iter()
                .all(|tab| valid_entry(&tab.url, &tab.title))
        {
            return Err(invalid());
        }
    }
    if !ids.contains(&snapshot.active_space) {
        return Err(invalid());
    }
    serde_json::to_value(snapshot).map_err(|_| invalid())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Value {
        json!({
            "format": "ownbrowse-cef-session-v1", "activeSpace": 5,
            "spaces": [{"id": 5, "name": "Work", "color": "#123456",
                "pinnedTabs": [{"url": "HTTPS://example.test/#pin", "title": "Pin"}],
                "tabs": [{"url": "http://example.test/?a=b", "title": "Open", "active": true}]}]
        })
    }

    #[test]
    fn preserves_snapshot_records_and_urls() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let expected = fixture();
        fs::write(file.path(), expected.to_string()).unwrap();
        assert_eq!(load(file.path()).unwrap(), expected);
    }

    #[test]
    fn older_sixteen_tab_sessions_and_full_sessions_share_the_same_format() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut snapshot = fixture();
        let tab = snapshot["spaces"][0]["tabs"][0].clone();
        let pin = snapshot["spaces"][0]["pinnedTabs"][0].clone();
        for count in [16, 200, 201] {
            snapshot["spaces"][0]["tabs"] = json!(vec![tab.clone(); count]);
            snapshot["spaces"][0]["pinnedTabs"] = json!(vec![pin.clone(); 100]);
            fs::write(file.path(), snapshot.to_string()).unwrap();
            assert_eq!(load(file.path()).is_ok(), count <= 200);
        }
        snapshot["spaces"][0]["tabs"] = json!([]);
        snapshot["spaces"][0]["pinnedTabs"] = json!(vec![pin; 101]);
        fs::write(file.path(), snapshot.to_string()).unwrap();
        assert!(load(file.path()).is_err());
    }

    #[test]
    fn rejects_invalid_snapshots() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut bad = vec!["{".to_owned()];
        for url in [
            "ownbrowse:welcome",
            "about:blank",
            "https://user@example.test",
        ] {
            let mut snapshot = fixture();
            snapshot["spaces"][0]["tabs"][0]["url"] = json!(url);
            bad.push(snapshot.to_string());
        }
        let mut snapshot = fixture();
        snapshot["spaces"][0]["private"] = json!(true);
        bad.push(snapshot.to_string());
        let mut snapshot = fixture();
        snapshot["activeSpace"] = json!(7);
        bad.push(snapshot.to_string());
        let mut snapshot = fixture();
        snapshot["spaces"]
            .as_array_mut()
            .unwrap()
            .push(fixture()["spaces"][0].clone());
        bad.push(snapshot.to_string());
        for raw in bad {
            fs::write(file.path(), raw).unwrap();
            assert_eq!(
                load(file.path()).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
    }
}
