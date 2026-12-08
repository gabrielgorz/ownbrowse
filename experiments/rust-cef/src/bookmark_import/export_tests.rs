use super::*;

const CHROMIUM: &str = r#"{"roots":{"bookmark_bar":{"type":"folder","name":"Bookmarks bar","children":[
    {"type":"url","name":"First","url":"https://first.test/?private=1"},
    {"type":"folder","name":"Reading","children":[{"type":"url","name":"Nested","url":"https://nested.test/"}]},
    {"type":"folder","name":"Empty","children":[]},
    {"type":"url","name":"Last","url":"https://last.test/"},
    {"type":"url","name":"Unsafe","url":"file:///ignored"},
    {"type":"url","name":"Duplicate","url":"https://nested.test/"}
]}}}"#;
const FIREFOX: &str = r#"{"guid":"root________","root":"placesRoot","type":"text/x-moz-place-container","children":[
    {"guid":"toolbar_____","root":"toolbarFolder","type":"text/x-moz-place-container","children":[
        {"type":"text/x-moz-place","title":"First","uri":"https://first.test/?private=1"},
        {"type":"text/x-moz-place-container","title":"Reading","children":[{"type":"text/x-moz-place","title":"Nested","uri":"https://nested.test/"}]},
        {"type":"text/x-moz-place-container","title":"Empty"},
        {"type":"text/x-moz-place-separator"},
        {"type":"text/x-moz-place","title":"Last","uri":"https://last.test/"}]},
    {"guid":"tags________","root":"tagsFolder","type":"text/x-moz-place-container","children":[
        {"type":"text/x-moz-place","uri":"https://tags.test/"}]}
]}"#;
const ARC_MD: &str = "# Bookmarks bar\n- [First](https://first.test/?private=1)\n  - Reading\n    - [Nested](https://nested.test/)\n  - Empty\n- [Last](https://last.test/)\n- [Ignore](javascript:unsafe)";

#[test]
fn previews_selected_browser_exports() {
    let dir = tempfile::tempdir().unwrap();
    for (name, contents) in [
        ("Bookmarks", CHROMIUM),
        ("firefox.json", FIREFOX),
        ("Arc Data Export.md", ARC_MD),
    ] {
        let path = dir.path().join(name);
        std::fs::write(&path, contents).unwrap();
        let preview = read(&path).expect(name);
        assert_eq!(preview.count(), 3, "{name}");
        assert_eq!(preview.sample()[0], ("First".into(), "first.test".into()));
        assert_eq!(std::fs::read_to_string(path).unwrap(), contents);
    }
}

#[test]
fn confirms_the_previewed_bytes_with_mixed_order_and_empty_folders() {
    for (name, export) in [
        ("Bookmarks", CHROMIUM),
        ("firefox.json", FIREFOX),
        ("Arc Data Export.md", ARC_MD),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(name);
        let target = dir.path().join("favorites-imported.json");
        std::fs::write(&path, export).unwrap();
        drop(read(&path).unwrap()); // Cancel.
        assert!(!target.exists());
        let preview = read(&path).unwrap();
        assert_eq!(preview.folder_count(), 3, "{name}");
        assert!(!target.exists());
        std::fs::write(&path, "edited after preview").unwrap();
        let snapshot = preview.confirm(dir.path()).unwrap();
        let folders = snapshot["folders"].as_array().unwrap();
        let items = snapshot["items"].as_array().unwrap();
        assert_eq!(folders[0]["name"], "Bookmarks bar");
        assert_eq!(items[0]["order"], 0);
        assert_eq!(items[0]["folder"], folders[0]["id"]);
        assert_eq!(folders[1]["name"], "Reading");
        assert_eq!(folders[1]["order"], 1);
        assert_eq!(items[1]["folder"], folders[1]["id"]);
        assert_eq!(folders[2]["name"], "Empty");
        assert_eq!(folders[2]["order"], 2);
        assert_eq!(folders[2]["parent"], folders[0]["id"]);
        assert_eq!(items[2]["order"], 3);
        assert_eq!(crate::favorites::load(&target).unwrap(), snapshot);
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "edited after preview"
        );
        std::fs::write(&path, export).unwrap();
        assert_eq!(read(&path).unwrap().confirm(dir.path()).unwrap(), snapshot);
    }
}

#[test]
fn appends_to_legacy_order_and_keeps_distinct_folders_with_the_same_name() {
    let dir = tempfile::tempdir().unwrap();
    let local = serde_json::json!({
        "format":"ownbrowse-cef-favorites-v1",
        "folders":[{"name":"Local","id":"f5","parent":""}],
        "items":[{"url":"https://local.test/","title":"Local","t":1},
                 {"url":"https://first.test/","title":"My title","t":2,"order":0}]
    });
    crate::favorites::save_local(dir.path(), &local).unwrap();
    let md = "# Reading\n- [Dup](https://first.test/)\n## Later\n- https://one.test/\n## Later\n- https://two.test/\n# Empty";
    let snapshot = exports::markdown(md).unwrap().confirm(dir.path()).unwrap();
    let f = snapshot["folders"].as_array().unwrap();
    let items = snapshot["items"].as_array().unwrap();
    assert_eq!(items[1]["title"], "My title");
    assert_eq!(items[1]["order"], 0);
    assert_eq!(f[0]["order"], 1);
    assert_eq!(items[0]["order"], 2);
    assert_eq!(f[1]["order"], 3);
    assert_eq!(f[2]["name"], f[3]["name"]);
    assert_ne!(f[2]["id"], f[3]["id"]);
    assert_eq!(items[2]["folder"], f[2]["id"]);
    assert_eq!(items[3]["folder"], f[3]["id"]);
    assert_eq!(f[4]["order"], 4);
    assert_eq!(
        exports::markdown(md).unwrap().confirm(dir.path()).unwrap(),
        snapshot
    );
}

#[test]
fn arc_json_reads_only_favorites_or_saved_sidebar_links() {
    let normalized = r#"{"format":"ownbrowse-arc-v1","spaces":[{"name":"Design","tabs":[{"url":"https://open.test/"}]}],
        "favorites":[{"url":"https://first.test/","folder":"Work / Shared"},
                     {"url":"https://second.test/","folder":"Work / Shared"},
                     {"url":"https://user@secret.test/","folder":"Ignored"}],
        "cookies":[{"savedURL":"https://secret.test/"}]}"#;
    let preview = exports::json(normalized).unwrap();
    assert_eq!((preview.count(), preview.folder_count()), (2, 2));
    let sidebar = r#"{"sidebar":{"containers":["id",{"items":["id",{"data":{"tab":{
        "savedURL":"https://one.test/?private","savedTitle":"https://one.test/?private"}}},
        "ref",{"data":{"tab":{"savedURL":"https://two.test/"}}}]}]},
        "tokens":[{"savedURL":"https://never.test"}]}"#;
    let preview = exports::json(sidebar).unwrap();
    assert_eq!((preview.count(), preview.folder_count()), (2, 1));
    assert_eq!(
        preview.sample(),
        [
            (String::new(), "one.test".into()),
            (String::new(), "two.test".into())
        ]
    );
    for bad in [
        r#"{"other":{"savedURL":"https://ignored.test/"}}"#,
        r#"{"format":"ownbrowse-arc-v1","spaces":false}"#,
        r#"{"root":"placesRoot","children":"bad"}"#,
        r#"{"roots":{"other":{"type":"folder","children":42}}}"#,
    ] {
        assert_eq!(exports::json(bad).unwrap_err(), ImportError::Format);
    }
}

#[test]
fn rejects_excess_depth_and_capacity_without_partial_writes() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("favorites-imported.json");
    let mut full = Preview::default();
    for n in 0..500 {
        full.folder(0, &format!("Folder {n}")).unwrap();
    }
    full.confirm(dir.path()).unwrap();
    let original = std::fs::read(&target).unwrap();
    let preview = exports::markdown("- https://would-be-partial.test/\n# One too many").unwrap();
    assert!(preview.confirm(dir.path()).is_err());
    assert_eq!(std::fs::read(&target).unwrap(), original);
    let mut deep = Preview::default();
    let mut parent = 0;
    for _ in 0..8 {
        parent = deep.folder(parent, "Nested").unwrap();
    }
    assert_eq!(deep.folder(parent, "Too deep"), Err(ImportError::TooLarge));
}

#[test]
fn arc_sidebar_follows_ordered_children_and_space_roots_instead_of_record_storage_order() {
    let graph = r#"{"sidebar":{"containers":[{"spaces":["space",{"title":"Design","newContainerIDs":[{"pinned":{}},"pinned"]}],
        "items":["b",{"data":{"tab":{"savedURL":"https://second.test/"}}},
                 "a",{"title":"Renamed","data":{"tab":{"savedURL":"https://first.test/"}}},
                 "folder",{"title":"Reading","data":{"list":{}},"childrenIds":["b"]},
                 "pinned",{"data":{"itemContainer":{}},"childrenIds":["a","folder","empty"]},
                 "empty",{"title":"Empty","data":{"list":{}},"childrenIds":[]}]
    }]}}"#;
    let dir = tempfile::tempdir().unwrap();
    let preview = exports::json(graph).unwrap();
    assert_eq!(
        preview.sample(),
        [
            ("Renamed".into(), "first.test".into()),
            ("".into(), "second.test".into())
        ]
    );
    let snapshot = preview.confirm(dir.path()).unwrap();
    let folders = snapshot["folders"].as_array().unwrap();
    let items = snapshot["items"].as_array().unwrap();
    assert_eq!(
        folders
            .iter()
            .map(|f| f["name"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["Arc", "Design", "Reading", "Empty"]
    );
    assert_eq!(items[0]["folder"], folders[1]["id"]);
    assert_eq!(items[0]["order"], 0);
    assert_eq!(folders[2]["parent"], folders[1]["id"]);
    assert_eq!(folders[2]["order"], 1);
    assert_eq!(items[1]["folder"], folders[2]["id"]);
    assert_eq!(folders[3]["order"], 2);
    let cycle = graph.replace(
        r#""childrenIds":["b"]"#,
        r#""childrenIds":["pinned","b","b"]"#,
    );
    assert_eq!(exports::json(&cycle).unwrap().count(), 2);
}

#[test]
fn bounds_json_allocation_and_ignores_delimiters_inside_strings() {
    let many = format!(r#"{{"irrelevant":[{}0]}}"#, "0,".repeat(250_000));
    assert_eq!(exports::json(&many).unwrap_err(), ImportError::TooLarge);
    let in_string = serde_json::json!({"ignored": "[{,\"".repeat(100_000), "roots": {
        "other":{"type":"folder","children":[]}
    }});
    let preview = exports::json(&in_string.to_string()).unwrap();
    assert_eq!((preview.count(), preview.folder_count()), (0, 1));
}

#[cfg(unix)]
#[test]
fn rejects_a_symlink_to_an_unselected_export() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Bookmarks");
    std::fs::write(&path, CHROMIUM).unwrap();
    let link = dir.path().join("another-export.json");
    std::os::unix::fs::symlink(path, &link).unwrap();
    assert_eq!(read(&link).unwrap_err(), ImportError::File);
}

#[test]
fn structured_review_shows_only_portable_preferences_and_public_hosts() {
    let p=exports::json(r#"{"format":"ownbrowse-arc-v1","spaces":[{"name":"Research","tabs":[{"url":"https://first.test/?key=private","title":"Saved","pinned":true},{"url":"https://second.test/notes","title":"Loose"},{"url":"file:///tmp/secret"}]}],"preferences":{"theme":"light","spellcheck":false,"passwords":true}}"#).unwrap();
    let v = p.review();
    assert_eq!(
        v["arc"]["preferences"],
        serde_json::json!({"theme":"light","spellcheck":false})
    );
    assert_eq!(v["arc"]["spaces"][0]["tabs"][0]["pinned"], true);
    assert_eq!(
        v["arc"]["spaces"][0]["tabs"][1]["sample"],
        serde_json::json!(["Loose", "second.test"])
    );
    assert_eq!(v["arc"]["ignored"], 2);
    assert!(!v.to_string().contains("key=private"));
}
