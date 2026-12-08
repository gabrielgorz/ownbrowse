#[path = "../src/declarative_plugins.rs"]
mod declarative_plugins;

use declarative_plugins::{ApprovedPlugin, PluginOperation};
use std::{fs, path::Path, process::Command};

#[test]
fn reviewer_hash_binds_all_bytes_and_capabilities() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let staging = tempfile::tempdir().unwrap();
    let folder = staging.path().canonicalize().unwrap();
    let original = b"plugin.onCommand(() => {});";
    fs::write(folder.join("run.js"), original).unwrap();
    fs::write(folder.join("panel.html"), b"<p>approved</p>").unwrap();
    fs::write(folder.join("plugin.json"), r#"{"api":0,"id":"sample","name":"Sample","version":"1.0.0","permissions":["commands","tabs.control","panels"],"code":"run.js","commands":[{"id":"run","title":"Run"}],"panels":[{"id":"info","title":"Info","file":"panel.html"}]}"#).unwrap();
    let export = || {
        let output = Command::new("node")
            .arg(root.join("plugins/export.cjs"))
            .arg(&folder)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        output.stdout
    };
    let bytes = export();
    let info: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let hash = info["review"]["hash"].as_str().unwrap();
    assert!(ApprovedPlugin::from_bundle(&bytes, "").is_err());
    let plugin = ApprovedPlugin::from_bundle(&bytes, hash).unwrap();
    assert_eq!(plugin.commands()[0].id, "run");
    assert_eq!(plugin.panels()[0].id, "info");
    assert_eq!(plugin.command_code("run"), Some(original.as_slice()));
    assert_eq!(
        plugin.panel_html("info"),
        Some(b"<p>approved</p>".as_slice())
    );
    assert!(plugin.command_code("other").is_none());
    assert!(plugin.theme_css().is_none());
    assert!(plugin.operation(r#"{"op":"tabs.active"}"#).is_none());
    assert!(
        plugin
            .operation(r#"{"op":"tabs.open","url":"file:///tmp/example"}"#)
            .is_none()
    );
    assert!(
        plugin
            .operation(r#"{"op":"tabs.open","url":"https://example.test","extra":1}"#)
            .is_none()
    );
    assert!(matches!(
        plugin.operation(r#"{"op":"tabs.open","url":"https://example.test"}"#),
        Some(PluginOperation::OpenTab(_))
    ));
    fs::write(folder.join("run.js"), b"changed").unwrap();
    assert!(ApprovedPlugin::from_bundle(&export(), hash).is_err());
    assert_eq!(plugin.command_code("run"), Some(original.as_slice()));
    fs::write(folder.join("run.js"), original).unwrap();
    fs::write(folder.join("unlisted.txt"), b"also part of snapshot").unwrap();
    assert!(ApprovedPlugin::from_bundle(&export(), hash).is_err());
}

#[test]
fn only_command_origins_serve_the_plugin_bridge() {
    use declarative_plugins::{PluginAsset, plugin_asset};
    let panel = "ownbrowse://plugin-1122/";
    let command = "ownbrowse://plugin-3344/";
    assert_eq!(
        plugin_asset(panel, false, "GET", &format!("{panel}panel.html")),
        Some(PluginAsset::Document)
    );
    for url in [
        format!("{panel}bridge.js"),
        format!("{panel}panel.html?x=1"),
        format!("{command}panel.html"),
        "https://example.test/".into(),
        "ownbrowse://shell/index.html".into(),
        "file:///test".into(),
        "data:text/html,x".into(),
    ] {
        assert_eq!(plugin_asset(panel, false, "GET", &url), None, "{url}");
    }
    assert_eq!(
        plugin_asset(panel, false, "POST", &format!("{panel}panel.html")),
        None
    );
    assert_eq!(
        plugin_asset(command, true, "GET", &format!("{command}bridge.js")),
        Some(PluginAsset::Bridge)
    );
    assert_eq!(
        plugin_asset(command, true, "GET", &format!("{panel}bridge.js")),
        None
    );
}

#[path = "../src/plugin_folder.rs"]
mod plugin_folder;

#[test]
fn native_snapshot_matches_the_baseline_review_for_all_packaged_examples() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    for id in ["clock-panel", "theme-graphite", "web-shortcuts"] {
        let folder = root
            .join("../../examples/plugins")
            .join(id)
            .canonicalize()
            .unwrap();
        let plugin = plugin_folder::read(&folder).unwrap();
        let export = Command::new("node")
            .arg(root.join("plugins/export.cjs"))
            .arg(folder)
            .output()
            .unwrap();
        assert!(export.status.success());
        let bundle: serde_json::Value = serde_json::from_slice(&export.stdout).unwrap();
        assert_eq!(plugin.id(), id);
        assert_eq!(
            plugin.fingerprint(),
            bundle["review"]["hash"].as_str().unwrap()
        );
    }
}
