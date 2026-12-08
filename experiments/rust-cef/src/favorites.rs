use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

const MAX_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    format: String,
    folders: Vec<Folder>,
    items: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Folder {
    id: String,
    name: String,
    parent: String,
    #[serde(default, deserialize_with = "present")]
    order: Option<u64>,
    #[serde(default, deserialize_with = "present", rename = "imported")]
    _imported: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    url: String,
    #[serde(rename = "title")]
    _title: String,
    t: i64,
    #[serde(default, deserialize_with = "present")]
    folder: Option<String>,
    #[serde(default, deserialize_with = "present")]
    order: Option<u64>,
    #[serde(default, deserialize_with = "present")]
    icon: Option<String>,
    #[serde(default, deserialize_with = "present", rename = "customTitle")]
    _custom_title: Option<bool>,
}

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(de: D) -> Result<Option<T>, D::Error> {
    T::deserialize(de).map(Some)
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid favorites snapshot")
}

fn read(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    // shortcut: the explicit path must stay stable between checks and open, use a
    // platform-specific nonblocking open if paths writable by other actors are supported.
    let before = fs::symlink_metadata(path)?;
    if !before.is_file() || before.len() > limit {
        return Err(invalid());
    }
    let file = File::open(path)?;
    let opened = file.metadata()?;
    if !opened.is_file() || opened.len() > limit {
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
    file.take(limit + 1).read_to_end(&mut raw)?;
    if raw.len() as u64 > limit {
        return Err(invalid());
    }

    Ok(raw)
}

pub fn load(path: &Path) -> io::Result<Value> {
    let raw = read(path, MAX_BYTES)?;
    validate(&raw)?;
    // The typed pass rejects duplicate fields and null metadata before parsing the original values.
    serde_json::from_slice(&raw).map_err(|_| invalid())
}

fn validate(raw: &[u8]) -> io::Result<()> {
    if raw.len() as u64 > MAX_BYTES {
        return Err(invalid());
    }
    let snapshot: Snapshot = serde_json::from_slice(raw).map_err(|_| invalid())?;
    if snapshot.format != "ownbrowse-cef-favorites-v1"
        || snapshot.folders.len() > 500
        || snapshot.items.len() > 5000
    {
        return Err(invalid());
    }

    let mut parents = HashMap::new();
    for folder in &snapshot.folders {
        if !folder
            .id
            .strip_prefix('f')
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            || folder.name.trim().is_empty()
            || folder.order.is_some_and(|n| n > MAX_SAFE_INTEGER)
            || parents
                .insert(folder.id.as_str(), folder.parent.as_str())
                .is_some()
        {
            return Err(invalid());
        }
    }
    for mut parent in parents.values().copied() {
        for _ in 1..8 {
            if parent.is_empty() {
                break;
            }
            parent = parents.get(parent).copied().ok_or_else(invalid)?;
        }
        if !parent.is_empty() {
            return Err(invalid());
        }
    }

    let mut seen = HashSet::new();
    for item in &snapshot.items {
        let folder = item.folder.as_deref().unwrap_or("");
        if item.t.unsigned_abs() > MAX_SAFE_INTEGER
            || item.order.is_some_and(|n| n > MAX_SAFE_INTEGER)
            || (!folder.is_empty() && !parents.contains_key(folder))
            || item
                .icon
                .as_deref()
                .is_some_and(|icon| !matches!(icon, "bookmark" | "star" | "spark" | "note"))
            || !seen.insert(item.url.as_str())
            || crate::policy::web_url(&item.url).is_none()
        {
            return Err(invalid());
        }
    }

    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Node {
    Item { url: String },
    Folder { id: String },
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Edit {
    AddItem {
        url: String,
        title: String,
        t: i64,
        parent: String,
        index: usize,
    },
    AddFolder {
        id: String,
        name: String,
        parent: String,
        index: usize,
    },
    RenameFolder { id: String, name: String },
    Remove {
        node: Node,
    },
    UpdateItem {
        url: String,
        title: Option<String>,
        icon: Option<String>,
    },
    Move {
        node: Node,
        parent: String,
        index: usize,
    },
}

pub(crate) fn validate_value(value: &Value) -> io::Result<()> {
    validate(&serde_json::to_vec(value).map_err(|_| invalid())?)
}

fn locate(snapshot: &Value, node: &Node) -> io::Result<(&'static str, &'static str, usize)> {
    let (list, parent_key, id_key, id) = match node {
        Node::Item { url } => ("items", "folder", "url", url),
        Node::Folder { id } => ("folders", "parent", "id", id),
    };
    snapshot[list]
        .as_array()
        .unwrap()
        .iter()
        .position(|entry| entry[id_key].as_str() == Some(id.as_str()))
        .map(|index| (list, parent_key, index))
        .ok_or_else(invalid)
}

fn insert(
    snapshot: &mut Value,
    list: &str,
    mut entry: Value,
    parent: &str,
    index: usize,
) -> io::Result<()> {
    // Match the shell's stable sort: folders first on ties, missing order last.
    let mut siblings = Vec::new();
    for (key, parent_key) in [("folders", "parent"), ("items", "folder")] {
        for (i, record) in snapshot[key].as_array().unwrap().iter().enumerate() {
            if record[parent_key].as_str().unwrap_or("") == parent {
                siblings.push((record["order"].as_u64().unwrap_or(u64::MAX), key, i));
            }
        }
    }
    if index > siblings.len() {
        return Err(invalid());
    }
    siblings.sort_by_key(|sibling| sibling.0);
    for (i, (_, key, position)) in siblings.into_iter().enumerate() {
        snapshot[key][position]["order"] = json!(if i >= index { i + 1 } else { i });
    }
    entry["order"] = json!(index);
    snapshot[list].as_array_mut().unwrap().push(entry);
    Ok(())
}

pub fn apply(snapshot: &Value, change: Edit) -> io::Result<Value> {
    validate_value(snapshot)?;
    let mut next = snapshot.clone();
    match change {
        Edit::AddItem {
            url,
            title,
            t,
            parent,
            index,
        } => {
            let entry = json!({"url": url, "title": title, "t": t, "folder": parent});
            insert(&mut next, "items", entry, &parent, index)?;
        }
        Edit::AddFolder {
            id,
            name,
            parent,
            index,
        } => {
            let entry = json!({"id": id, "name": name, "parent": parent});
            insert(&mut next, "folders", entry, &parent, index)?;
        }
        Edit::RenameFolder { id, name } => {
            let name = name.trim();
            if name.is_empty() || name.encode_utf16().count() > 100 { return Err(invalid()); }
            let (_, _, index) = locate(&next, &Node::Folder { id })?;
            next["folders"][index]["name"] = json!(name);
        }
        Edit::Remove { node } => {
            let (list, _, index) = locate(&next, &node)?;
            next[list].as_array_mut().unwrap().remove(index);
            if let Node::Folder { id } = node {
                let folders = next["folders"].as_array_mut().unwrap();
                let mut removed = HashSet::from([id]);
                // At most eight folder levels were accepted by validation.
                for _ in 0..8 {
                    let len = folders.len();
                    folders.retain(|folder| {
                        let keep = !removed.contains(folder["parent"].as_str().unwrap());
                        if !keep {
                            removed.insert(folder["id"].as_str().unwrap().to_owned());
                        }
                        keep
                    });
                    if folders.len() == len {
                        break;
                    }
                }
                next["items"]
                    .as_array_mut()
                    .unwrap()
                    .retain(|item| !removed.contains(item["folder"].as_str().unwrap_or("")));
            }
        }
        Edit::UpdateItem { url, title, icon } => {
            let (_, _, index) = locate(&next, &Node::Item { url })?;
            let entry = next["items"][index].as_object_mut().unwrap();
            if let Some(title) = title {
                entry.insert("title".into(), json!(title));
                entry.insert("customTitle".into(), json!(true));
            }
            match icon {
                Some(icon) => {
                    entry.insert("icon".into(), json!(icon));
                }
                None => {
                    entry.remove("icon");
                }
            }
        }
        Edit::Move {
            node,
            parent,
            index,
        } => {
            let (list, parent_key, position) = locate(&next, &node)?;
            let mut entry = next[list].as_array_mut().unwrap().remove(position);
            entry[parent_key] = json!(parent);
            insert(&mut next, list, entry, &parent, index)?;
        }
    }
    validate_value(&next)?;
    Ok(next)
}

const COPY_NAME: &str = "favorites-edited.json";
const MAX_COPY_BYTES: u64 = MAX_BYTES + 64 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct EditedCopy<T> {
    source: PathBuf,
    snapshot: T,
}

fn copy_paths(source: &Path, controlled_dir: &Path) -> io::Result<(PathBuf, PathBuf)> {
    let source = source.canonicalize()?;
    let dir = controlled_dir.canonicalize()?;
    let target = dir.join(COPY_NAME);
    if !dir.is_dir() || target == source {
        return Err(invalid());
    }
    Ok((source, target))
}

/// The caller supplies an existing, private CEF directory dedicated to this profile.
pub fn load_copy(source: &Path, controlled_dir: &Path) -> io::Result<Option<Value>> {
    let (source, target) = copy_paths(source, controlled_dir)?;
    read_copy(&source, &target)
}

fn read_copy(source: &Path, target: &Path) -> io::Result<Option<Value>> {
    let bytes = match read(target, MAX_COPY_BYTES) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let copy: EditedCopy<Value> = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    if copy.source != source {
        return Err(invalid());
    }
    validate_value(&copy.snapshot)?;
    Ok(Some(copy.snapshot))
}

/// Replace only the CEF copy. The caller serializes writes in its private directory.
pub fn save_copy(source: &Path, controlled_dir: &Path, edited: &Value) -> io::Result<()> {
    let (source, target) = copy_paths(source, controlled_dir)?;
    validate_value(edited)?;
    read_copy(&source, &target)?;
    let bytes = serde_json::to_vec(&EditedCopy {
        source,
        snapshot: edited,
    })
    .map_err(|_| invalid())?;
    if bytes.len() as u64 > MAX_COPY_BYTES {
        return Err(invalid());
    }
    let mut file = tempfile::NamedTempFile::new_in(target.parent().unwrap())?;
    file.write_all(&bytes)?;
    file.as_file().sync_all()?;
    file.persist(target).map_err(|error| error.error)?;
    Ok(())
}

pub(crate) fn save_local(root: &Path, snapshot: &Value) -> io::Result<()> {
    validate_value(snapshot)?;
    let path = root.join("favorites-imported.json");
    let mut file = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(&mut file, &snapshot).map_err(io::Error::other)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::load;
    use serde_json::json;
    use std::{fs, io::ErrorKind};

    fn edit(
        snapshot: &serde_json::Value,
        change: serde_json::Value,
    ) -> std::io::Result<serde_json::Value> {
        super::apply(snapshot, serde_json::from_value(change).unwrap())
    }

    #[test]
    fn edits_copy_in_mixed_sibling_order() {
        let original = json!({
            "format": "ownbrowse-cef-favorites-v1",
            "folders": [{"id":"f1","name":"Folder","parent":"","imported":true}],
            "items": [{"url":"https://example.test/old","title":"Old","t":3}]
        });
        let renamed_folder = edit(&original, json!({"op":"renameFolder","id":"f1","name":"Work"})).unwrap();
        assert_eq!(renamed_folder["folders"][0], json!({"id":"f1","name":"Work","parent":"","imported":true}));
        assert!(edit(&original, json!({"op":"renameFolder","id":"f1","name":" "})).is_err());
        let icon_only = edit(&original, json!({"op":"updateItem","url":"https://example.test/old","title":null,"icon":"star"})).unwrap();
        assert_eq!(icon_only["items"][0],json!({"url":"https://example.test/old","title":"Old","t":3,"icon":"star"}));
        let added = edit(&original, json!({"op":"addItem","url":"https://example.test/new","title":"New","t":5,"parent":"","index":1})).unwrap();
        assert_eq!(added["folders"][0]["order"], 0);
        assert_eq!(added["items"][1]["order"], 1);
        assert_eq!(added["items"][0]["order"], 2);
        let renamed = edit(&added, json!({"op":"updateItem","url":"https://example.test/new","title":"Renamed","icon":"star"})).unwrap();
        let cleared = edit(&renamed, json!({"op":"updateItem","url":"https://example.test/new","title":"Renamed","icon":null})).unwrap();
        assert_eq!(renamed["items"][1]["icon"], "star");
        assert_eq!(
            cleared["items"][1],
            json!({"url":"https://example.test/new","title":"Renamed","t":5,"folder":"","order":1,"customTitle":true})
        );
        let moved = edit(&cleared, json!({"op":"move","node":{"kind":"item","url":"https://example.test/new"},"parent":"f1","index":0})).unwrap();
        let nested = edit(
            &moved,
            json!({"op":"addFolder","id":"f2","name":"Other","parent":"","index":1}),
        )
        .unwrap();
        let nested = edit(
            &nested,
            json!({"op":"move","node":{"kind":"folder","id":"f1"},"parent":"f2","index":0}),
        )
        .unwrap();
        assert!(
            edit(
                &nested,
                json!({"op":"move","node":{"kind":"folder","id":"f2"},"parent":"f1","index":0})
            )
            .is_err()
        );
        let removed = edit(
            &nested,
            json!({"op":"remove","node":{"kind":"folder","id":"f2"}}),
        )
        .unwrap();
        assert_eq!(removed["folders"], json!([]));
        assert_eq!(removed["items"].as_array().unwrap().len(), 1);
        assert!(original["folders"][0].get("order").is_none());
        assert_eq!(original["items"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn rejects_invalid_edits() {
        let original = json!({
            "format": "ownbrowse-cef-favorites-v1",
            "folders": [],
            "items": [{"url":"https://example.test/old","title":"Old","t":3}]
        });
        for change in [
            json!({"op":"addItem","url":"javascript:alert(1)","title":"","t":0,"parent":"","index":0}),
            json!({"op":"addItem","url":"https://example.test/old","title":"","t":0,"parent":"","index":0}),
            json!({"op":"updateItem","url":"https://example.test/old","title":"Bad","icon":"https://example.test/icon"}),
            json!({"op":"move","node":{"kind":"item","url":"https://example.test/old"},"parent":"f99","index":0}),
            json!({"op":"move","node":{"kind":"item","url":"https://example.test/old"},"parent":"","index":1}),
        ] {
            assert_eq!(
                edit(&original, change).unwrap_err().kind(),
                ErrorKind::InvalidData
            );
        }
        assert!(
            serde_json::from_value::<super::Edit>(json!({
                "op":"remove", "node":{"kind":"item", "url":"https://example.test/old", "id":"f1"}
            }))
            .is_err()
        );
    }

    #[test]
    fn persists_copy_only_for_selected_source() {
        use super::{load_copy, save_copy};
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("export.json");
        let other = dir.path().join("other.json");
        let original = json!({"format":"ownbrowse-cef-favorites-v1","folders":[],"items":[]});
        let raw = original.to_string();
        fs::write(&source, &raw).unwrap();
        fs::write(&other, &raw).unwrap();
        let edited = edit(
            &original,
            json!({"op":"addFolder","id":"f1","name":"Folder","parent":"","index":0}),
        )
        .unwrap();
        assert_eq!(load_copy(&source, dir.path()).unwrap(), None);
        save_copy(&source, dir.path(), &edited).unwrap();
        assert_eq!(
            load_copy(&source, dir.path()).unwrap(),
            Some(edited.clone())
        );
        assert!(load_copy(&other, dir.path()).is_err());
        assert!(save_copy(&other, dir.path(), &original).is_err());
        assert!(save_copy(&source, dir.path(), &json!({})).is_err());
        assert_eq!(
            load_copy(&source, dir.path()).unwrap(),
            Some(edited.clone())
        );
        assert!(
            save_copy(
                &dir.path().join("favorites-edited.json"),
                dir.path(),
                &edited
            )
            .is_err()
        );
        save_copy(&source, dir.path(), &original).unwrap();
        assert_eq!(load_copy(&source, dir.path()).unwrap(), Some(original));
        assert_eq!(fs::read_to_string(&source).unwrap(), raw);
    }

    #[test]
    fn preserves_snapshot_records_and_metadata() {
        let snapshot = json!({
            "format": "ownbrowse-cef-favorites-v1",
            "folders": [
                {"id": "f2", "name": "Child", "parent": "f1", "order": 0},
                {"id": "f1", "name": "Parent", "parent": "", "imported": true}
            ],
            "items": [
                {"url": "https://example.test", "title": "One", "t": -1,
                 "folder": "f2", "order": 3, "icon": "star", "customTitle": false},
                {"url": "http://example.test/two", "title": "Two", "t": 0}
            ]
        });
        let file = tempfile::NamedTempFile::new().unwrap();
        fs::write(file.path(), snapshot.to_string()).unwrap();
        assert_eq!(load(file.path()).unwrap(), snapshot);
    }

    #[test]
    fn rejects_invalid_snapshots() {
        let file = tempfile::NamedTempFile::new().unwrap();
        for raw in [
            r#"{"format":"old","folders":[],"items":[]}"#,
            r#"{"format":"ownbrowse-cef-favorites-v1","folders":[],"folders":[],"items":[]}"#,
            r#"{"format":"ownbrowse-cef-favorites-v1","folders":[],"items":[{"url":"https://user@example.test","title":"","t":0}]}"#,
            r#"{"format":"ownbrowse-cef-favorites-v1","folders":[],"items":[{"url":"javascript:alert(1)","title":"","t":0}]}"#,
            r#"{"format":"ownbrowse-cef-favorites-v1","folders":[],"items":[{"url":"https://example.test","title":"","t":0,"folder":null}]}"#,
            r#"{"format":"ownbrowse-cef-favorites-v1","folders":[{"id":"f1","name":"A","parent":"f1"}],"items":[]}"#,
            r#"{"format":"ownbrowse-cef-favorites-v1","folders":[],"items":[{"url":"https://example.test","title":"","t":0,"folder":"f1"}]}"#,
            "{",
        ] {
            fs::write(file.path(), raw).unwrap();
            assert_eq!(
                load(file.path()).unwrap_err().kind(),
                ErrorKind::InvalidData,
                "{raw}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_fifo_and_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let fifo = dir.path().join("pipe");
        assert!(
            std::process::Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .unwrap()
                .success()
        );
        assert_eq!(load(&fifo).unwrap_err().kind(), ErrorKind::InvalidData);

        let file = tempfile::NamedTempFile::new().unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(file.path(), &link).unwrap();
        assert_eq!(load(&link).unwrap_err().kind(), ErrorKind::InvalidData);
    }

    #[test]
    fn rejects_oversize_and_excess_records() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut snapshot =
            json!({"format": "ownbrowse-cef-favorites-v1", "folders": [], "items": []});
        snapshot["folders"] = json!(
            (0..501)
                .map(|i| json!({
                    "id": format!("f{i}"), "name": "Folder", "parent": ""
                }))
                .collect::<Vec<_>>()
        );
        fs::write(file.path(), snapshot.to_string()).unwrap();
        assert_eq!(
            load(file.path()).unwrap_err().kind(),
            ErrorKind::InvalidData
        );

        snapshot["folders"] = json!([]);
        snapshot["items"] = json!(
            (0..5001)
                .map(|i| json!({
                    "url": format!("https://example.test/{i}"), "title": "", "t": 0
                }))
                .collect::<Vec<_>>()
        );
        fs::write(file.path(), snapshot.to_string()).unwrap();
        assert_eq!(
            load(file.path()).unwrap_err().kind(),
            ErrorKind::InvalidData
        );

        file.as_file().set_len(16 * 1024 * 1024 + 1).unwrap();
        assert_eq!(
            load(file.path()).unwrap_err().kind(),
            ErrorKind::InvalidData
        );
    }
}
