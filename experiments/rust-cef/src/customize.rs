pub(crate) mod files;
pub(crate) mod keys;
mod restore;

use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const CSS_LIMIT: usize = 20_000;
const BUTTONS: &[&str] = &[
    "new-tab",
    "new-private-tab",
    "downloads",
    "pin-tab",
    "close-tab",
    "reopen-tab",
    "split",
    "favorites",
    "sessions",
    "settings",
    "agent",
    "terminal",
    "page-tools",
];

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    State {},
    Reveal {},
    Save { css: String, previous: String },
    Clone {},
    Factory { enabled: bool },
    Reset {},
    Undo {},
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Control {
    State {},
    Back {},
    Forward {},
    Reload {},
    NewTab {},
    Select { tab: usize },
    Close {},
    Navigate { url: String },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Layout {
    api: u32,
    toolbar: Vec<String>,
}

fn checked_layout(root: &Path) -> io::Result<Layout> {
    let text = files::read(
        root,
        &["agent", "cef-config", "interface", "interface.json"],
        4096,
    )?;
    let layout: Layout = serde_json::from_str(&text)?;
    if layout.api != 1
        || layout.toolbar.len() > BUTTONS.len()
        || layout
            .toolbar
            .iter()
            .enumerate()
            .any(|(i, id)| !BUTTONS.contains(&id.as_str()) || layout.toolbar[..i].contains(id))
    {
        return Err(io::Error::other("Incompatible interface layout"));
    }
    Ok(layout)
}

fn config(root: &Path) -> io::Result<PathBuf> {
    let agent = root.join("agent");
    crate::private_dir(&agent)?;
    let dir = agent.join("cef-config");
    crate::private_dir(&dir)?;
    Ok(dir)
}

pub(crate) fn read_config(root: &Path, name: &str, limit: usize) -> io::Result<String> {
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\', ':']) {
        return Err(io::Error::other("Invalid configuration filename"));
    }
    files::read(root, &["agent", "cef-config", name], limit)
}

fn css(root: &Path) -> io::Result<String> {
    match read_config(root, "style.css", CSS_LIMIT) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(String::new()),
        other => other,
    }
}

fn valid_css(text: &str) -> bool {
    text.len() <= CSS_LIMIT && (text.trim().is_empty() || crate::boosts::local_css(text))
}

const TEMPLATE: &[(&str, &str)] = &[
    ("index.html", include_str!("customize/index.html")),
    ("style.css", include_str!("customize/style.css")),
    ("shell.js", include_str!("customize/shell.js")),
    ("interface.json", include_str!("customize/interface.json")),
];

fn write_file(dir: &Path, name: &str, data: &[u8], replace: bool) -> io::Result<()> {
    let target = dir.join(name);
    if !replace && target.try_exists()? {
        return Ok(());
    }
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(data)?;
    file.as_file().sync_all()?;
    if replace {
        file.persist(target)?;
    } else if let Err(e) = file.persist_noclobber(target)
        && e.error.kind() != io::ErrorKind::AlreadyExists
    {
        return Err(e.error);
    }
    Ok(())
}

pub(crate) fn validate_keys(text: &str) -> io::Result<()> {
    keys::validate(text)
}

pub(crate) fn import_keys(root: &Path, text: &str, previous: &str) -> io::Result<()> {
    validate_keys(text)?;
    if read_config(root, "keys.json", 32768)? != previous {
        return Err(io::Error::other("Shortcut file changed"));
    }
    write_file(&config(root)?, "keys.json", text.as_bytes(), true)
}

const SETTINGS: &[&str] = &[
    "theme",
    "tab_layout",
    "language",
    "search",
    "spellcheck",
    "restore_tabs",
    "sleep_after_min",
    "archive_after_hours",
    "check_updates",
    "home",
    "quick_links",
    "favorites_view",
    "show_logo",
    "title_bar",
    "user_agent",
];
pub(crate) fn effective_preferences(root: &Path) -> io::Result<crate::preferences::Preferences> {
    let base = crate::preferences::read(root)?;
    let use_factory = factory(root);
    let overlay: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(&read_config(root, "settings.json", 32768)?)?;
    let mut merged = serde_json::to_value(base)?;
    for (key, value) in overlay {
        if use_factory && key != "check_updates" {
            continue;
        }
        if !SETTINGS.contains(&key.as_str()) {
            return Err(io::Error::other("Unsupported CEF setting"));
        }
        merged[key] = value;
    }
    let prefs: crate::preferences::Preferences = serde_json::from_value(merged)?;
    if !prefs.accepts() {
        return Err(io::Error::other("Invalid CEF settings"));
    }
    Ok(prefs)
}

pub(crate) fn sync_settings(
    root: &Path,
    prefs: &crate::preferences::Preferences,
) -> io::Result<()> {
    let Ok(text) = read_config(root, "settings.json", 32768) else {
        return Ok(());
    };
    let Ok(mut overrides) =
        serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&text)
    else {
        return Ok(());
    };
    let values = serde_json::to_value(prefs)?;
    let mut changed = false;
    for key in SETTINGS {
        if let Some(old) = overrides.get_mut(*key)
            && old != &values[*key]
        {
            *old = values[*key].clone();
            changed = true;
        }
    }
    if changed {
        write_file(
            &config(root)?,
            "settings.json",
            &serde_json::to_vec_pretty(&overrides)?,
            true,
        )?;
    }
    Ok(())
}

pub(crate) fn factory(root: &Path) -> bool {
    root.join("factory-interface").is_file()
}

pub(crate) fn initialize(root: &Path) -> io::Result<()> {
    let dir = config(root)?;
    for (name, text) in [
        ("style.css", ""),
        ("keys.json", keys::DEFAULT),
        ("settings.json", "{}\n"),
        ("boosts.json", "[]\n"),
    ] {
        write_file(&dir, name, text.as_bytes(), false)?;
    }
    let reference = dir.join("reference");
    let schema = dir.join("schema");
    crate::private_dir(&reference)?;
    crate::private_dir(&schema)?;
    write_file(&schema, "plugin.schema.json", include_bytes!("customize/plugin.schema.json"), true)?;
    let template = reference.join("interface");
    crate::private_dir(&template)?;
    for &(name, text) in TEMPLATE {
        write_file(&template, name, text.as_bytes(), true)?;
    }
    write_file(
        &template,
        "nav.js",
        include_bytes!("customize/nav.js"),
        true,
    )?;
    let current = read_config(root, "keys.json", 32768)
        .ok()
        .and_then(|text| {
            serde_json::from_str::<std::collections::BTreeMap<String, String>>(&text).ok()
        })
        .unwrap_or_default();
    let missing = keys::ACTIONS
        .iter()
        .filter(|id| !current.values().any(|value| value == **id))
        .copied()
        .collect::<Vec<_>>()
        .join(", ");
    let guide = format!(
        "{}\n## Installed CEF build {}\n\nEditable clone at startup: {}.\n\nAction IDs without a shortcut at startup: {}.\n\nPlugin examples are in reference/examples. Each plugin must pass the browser's permission review.\n",
        include_str!("customize/guide.md"),
        env!("CARGO_PKG_VERSION"),
        if dir.join("interface").is_dir() {
            "present"
        } else {
            "absent"
        },
        missing
    );
    write_file(&dir, "AGENTS.md", guide.as_bytes(), true)?;
    for (folder, file, source) in [
        (
            "theme-graphite",
            "plugin.json",
            include_bytes!("../../../examples/plugins/theme-graphite/plugin.json").as_slice(),
        ),
        (
            "theme-graphite",
            "style.css",
            include_bytes!("../../../examples/plugins/theme-graphite/style.css").as_slice(),
        ),
        (
            "web-shortcuts",
            "plugin.json",
            include_bytes!("../../../examples/plugins/web-shortcuts/plugin.json").as_slice(),
        ),
        (
            "web-shortcuts",
            "commands.js",
            include_bytes!("../../../examples/plugins/web-shortcuts/commands.js").as_slice(),
        ),
        (
            "clock-panel",
            "plugin.json",
            include_bytes!("../../../examples/plugins/clock-panel/plugin.json").as_slice(),
        ),
        (
            "clock-panel",
            "clock.html",
            include_bytes!("../../../examples/plugins/clock-panel/clock.html").as_slice(),
        ),
    ] {
        let examples = reference.join("examples");
        crate::private_dir(&examples)?;
        let example = examples.join(folder);
        crate::private_dir(&example)?;
        write_file(&example, file, source, true)?;
    }
    write_file(
        &dir,
        "CLAUDE.md",
        b"Read AGENTS.md in this directory.\n",
        true,
    )?;
    write_file(&reference, "keys.json", keys::DEFAULT.as_bytes(), true)?;
    write_file(&reference,"nav-api.md",b"# Isolated navigation API\n\nUse window.ownbrowseNav.request(op, fields). Operations: state, new_tab, close, back, forward, reload, select with {tab}, navigate with {url} (HTTP or HTTPS). Every successful request returns {tab,count}. Tab indices start at zero. Private spaces use factory navigation.\n",true)?;
    write_file(
        &schema,
        "keys.schema.json",
        &serde_json::to_vec_pretty(
            &serde_json::json!({"type":"object","additionalProperties":{"enum":keys::ACTIONS}}),
        )?,
        true,
    )?;
    write_file(
        &schema,
        "settings.schema.json",
        &serde_json::to_vec_pretty(
            &serde_json::json!({"type":"object","additionalProperties":false,"properties":{"theme":{"enum":["dark","light","system"]},"tab_layout":{"enum":["arc","top"]},"language":{"enum":["auto","en","pt-BR"]},"search":{"type":"string","maxLength":2048},"home":{"type":"string","maxLength":2048,"pattern":"^[Hh][Tt][Tt][Pp][Ss]?://"},"quick_links":{"type":"array","maxItems":8,"items":{"type":"object","additionalProperties":false,"required":["title","url"],"properties":{"title":{"type":"string","minLength":1,"maxLength":40,"pattern":r"\S"},"url":{"type":"string","maxLength":2048,"pattern":"^[Hh][Tt][Tt][Pp][Ss]?://"}}}},"favorites_view":{"enum":["icons","list"]},"show_logo":{"type":"boolean"},"title_bar":{"enum":["native","custom"]},"user_agent":{"type":"string","pattern":"^(?:[ -~]{20,300})?(?![\\s\\S])"},"spellcheck":{"type":"boolean"},"check_updates":{"type":"boolean"},"restore_tabs":{"type":"boolean"},"sleep_after_min":{"type":"number","minimum":0,"maximum":10080},"archive_after_hours":{"type":"number","minimum":0,"maximum":8760}}}),
        )?,
        true,
    )?;
    Ok(())
}

fn clone_interface(dir: &Path) -> io::Result<()> {
    let target = dir.join("interface");
    fs::create_dir(&target)?;
    for &(name, bytes) in TEMPLATE {
        let mut file = fs::File::create_new(target.join(name))?;
        file.write_all(bytes.as_bytes())?;
        file.sync_all()?;
    }
    Ok(())
}

pub(crate) fn asset(url: &str) -> Option<(&'static str, &'static str)> {
    let (revision, file) = url
        .strip_prefix("ownbrowse://interface/")?
        .split_once('/')?;
    if revision.len() != 16 || !revision.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    match file {
        "index.html" => Some(("index.html", "text/html")),
        "style.css" => Some(("style.css", "text/css")),
        "shell.js" => Some(("shell.js", "text/javascript")),
        "nav.js" => Some(("nav.js", "text/javascript")),
        _ => None,
    }
}

pub(crate) fn clone_bytes(root: &Path, name: &str) -> Option<Vec<u8>> {
    checked_layout(root).ok()?;
    match name {
        "nav.js" => Some(include_bytes!("customize/nav.js").to_vec()),
        "index.html" | "style.css" | "shell.js" => files::read(
            root,
            &["agent", "cef-config", "interface", name],
            256 * 1024,
        )
        .ok()
        .map(String::into_bytes),
        _ => None,
    }
}

fn revision(dir: &Path) -> Option<String> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut revision = DefaultHasher::new();
    for name in ["index.html", "style.css", "shell.js"] {
        let meta = fs::symlink_metadata(dir.join("interface").join(name)).ok()?;
        if !meta.is_file() || meta.len() > 256 * 1024 {
            return None;
        }
        meta.len().hash(&mut revision);
        meta.modified().ok()?.hash(&mut revision);
    }
    Some(format!("{:016x}", revision.finish()))
}

fn backups(root: &Path) -> io::Result<PathBuf> {
    let path = root.join("customization-backups");
    crate::private_dir(&path)?;
    Ok(path)
}

fn latest(root: &Path) -> io::Result<Option<PathBuf>> {
    let mut last = None;
    for entry in fs::read_dir(backups(root)?)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with("reset-")
            && entry.file_type()?.is_dir()
            && entry.path().join("complete").is_file()
        {
            last = last.max(Some(entry.path()));
        }
    }
    Ok(last)
}

pub(crate) fn handle(root: &Path, request: Request) -> io::Result<String> {
    let dir = config(root)?;
    match request {
        Request::State {} => {}
        Request::Reveal {} => crate::update_host::Update::reveal(&dir)?,
        Request::Save { css: new, previous } => {
            if !valid_css(&new) || css(root)? != previous {
                return Err(io::Error::other("Invalid or stale CSS"));
            }
            let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
            temp.write_all(new.as_bytes())?;
            temp.as_file().sync_all()?;
            temp.persist(dir.join("style.css"))?;
        }
        Request::Clone {} => clone_interface(&dir)?,
        Request::Factory { enabled } => {
            let flag = root.join("factory-interface");
            if enabled {
                write_file(root, "factory-interface", b"1", true)?;
            } else if flag.try_exists()? {
                fs::remove_file(flag)?;
            }
        }
        Request::Reset {} => {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(io::Error::other)?
                .as_nanos();
            let aside = tempfile::Builder::new()
                .prefix(&format!("reset-{now:032}-"))
                .tempdir_in(backups(root)?)?
                .keep();
            restore::reset(root, &aside)?;
        }
        Request::Undo {} => {
            let last = latest(root)?.ok_or_else(|| io::Error::other("No restore to undo"))?;
            restore::undo(root, &last)?;
        }
    }
    let css = css(root);
    let layout = checked_layout(root);
    let clone_revision = layout.as_ref().ok().and_then(|_| revision(&dir));
    let factory = factory(root);
    let invalid = keys::refresh(root, factory).is_err()
        || (layout.is_ok() && clone_revision.is_none())
        || !css.as_ref().is_ok_and(|s| valid_css(s))
        || layout
            .as_ref()
            .err()
            .is_some_and(|e| e.kind() != io::ErrorKind::NotFound);
    let css = css.unwrap_or_default();
    let active = valid_css(&css);
    let backup = latest(root)?;
    Ok(
        serde_json::json!({"css":css,"applyCss":active,"layout":layout.ok(),"invalid":invalid,
        "folder":dir,"backup":backup,"revision":clone_revision,"factory":factory})
        .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn state(root: &Path, req: Request) -> serde_json::Value {
        serde_json::from_str(&handle(root, req).unwrap()).unwrap()
    }
    #[test]
    fn resets_and_undoes_without_replacing_new_edits_or_profile_data() {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        fs::write(r.join("history.json"), "fixture").unwrap();
        let original = ":root { --space-color: red; }";
        state(
            r,
            Request::Save {
                css: original.into(),
                previous: String::new(),
            },
        );
        state(r, Request::Clone {});
        assert!(handle(r, Request::Clone {}).is_err());
        assert!(
            handle(
                r,
                Request::Save {
                    css: "@import 'x';".into(),
                    previous: original.into()
                }
            )
            .is_err()
        );
        assert!(
            handle(
                r,
                Request::Save {
                    css: String::new(),
                    previous: "stale".into()
                }
            )
            .is_err()
        );
        let reset = state(r, Request::Reset {});
        assert_eq!(reset["css"], "");
        assert!(reset["layout"].is_null());
        state(
            r,
            Request::Save {
                css: "body {color: blue}".into(),
                previous: String::new(),
            },
        );
        let undone = state(r, Request::Undo {});
        assert_eq!(undone["css"], original);
        assert_eq!(undone["layout"]["api"], 1);
        assert_eq!(
            fs::read_to_string(r.join("history.json")).unwrap(),
            "fixture"
        );
        assert!(
            fs::read_dir(reset["backup"].as_str().unwrap())
                .unwrap()
                .any(|e| e.unwrap().path().join("cef-config/style.css").is_file())
        );
    }
    #[test]
    fn product_settings_are_editable_and_described_by_the_schema() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        initialize(root).unwrap();
        let dir = config(root).unwrap();
        let schema: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("schema/settings.schema.json")).unwrap()).unwrap();
        let sample = serde_json::json!({
            "home": "https://example.test",
            "quick_links": [{"title":"Example","url":"https://example.test"}],
            "favorites_view": "list", "show_logo": false, "title_bar": "custom",
            "user_agent": "Mozilla/5.0 Ownbrowse fixture"
        });
        fs::write(dir.join("settings.json"), serde_json::to_vec(&sample).unwrap()).unwrap();
        let effective = serde_json::to_value(effective_preferences(root).unwrap()).unwrap();
        for (key, value) in sample.as_object().unwrap() {
            assert_eq!(&effective[key], value);
            assert!(schema["properties"][key].is_object(), "missing schema property {key}");
        }
        assert_eq!(schema["properties"]["quick_links"]["maxItems"], 8);
        assert_eq!(schema["properties"]["quick_links"]["items"]["properties"]["title"]["pattern"], r"\S");
    }

    #[test]
    fn guide_defaults_import_snapshot_and_restore_follow_the_live_profile() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        initialize(root).unwrap();
        let dir = config(root).unwrap();
        assert!(dir.join("AGENTS.md").is_file());
        let plugin: serde_json::Value=serde_json::from_slice(&fs::read(dir.join("schema/plugin.schema.json")).unwrap()).unwrap();
        assert_eq!(plugin["properties"]["api"]["const"],0);
        let original = read_config(root, "keys.json", 32768).unwrap();
        let changed = r#"{"CmdOrCtrl+K":"palette-address"}"#;
        import_keys(root, changed, &original).unwrap();
        assert!(import_keys(root, "{}", &original).is_err());
        initialize(root).unwrap();
        assert_eq!(read_config(root, "keys.json", 32768).unwrap(), changed);
        fs::write(
            dir.join("settings.json"),
            r#"{"check_updates":false,"theme":"light"}"#,
        )
        .unwrap();
        let mut base = crate::preferences::Preferences::default();
        base.search = "https://fixture.test/?q=%s".into();
        crate::preferences::update(root, &base).unwrap();
        for name in ["boosts-approved.json", "fixture-extra"] {
            fs::write(root.join(name), "fixture").unwrap();
        }
        fs::write(dir.join("keep.txt"), "keep").unwrap();
        assert_eq!(
            effective_preferences(root).unwrap().theme,
            crate::preferences::Theme::Light
        );
        state(root, Request::Factory { enabled: true });
        assert!(!effective_preferences(root).unwrap().check_updates);
        state(root, Request::Factory { enabled: false });
        state(root, Request::Reset {});
        let prefs = effective_preferences(root).unwrap();
        assert_eq!(prefs.theme, crate::preferences::Theme::Dark);
        assert_ne!(prefs.search, base.search);
        assert!(!prefs.check_updates);
        state(root, Request::Undo {});
        assert_eq!(effective_preferences(root).unwrap().search, base.search);
        assert_eq!(
            effective_preferences(root).unwrap().theme,
            crate::preferences::Theme::Light
        );
        assert_eq!(read_config(root, "keys.json", 32768).unwrap(), changed);
        assert_eq!(
            fs::read_to_string(root.join("boosts-approved.json")).unwrap(),
            "fixture"
        );
        assert_eq!(fs::read_to_string(dir.join("keep.txt")).unwrap(), "keep");
    }
    #[test]
    fn clone_has_a_fixed_origin_and_navigation_protocol() {
        let t = tempfile::tempdir().unwrap();
        state(t.path(), Request::Clone {});
        for url in [
            "ownbrowse://shell/index.html",
            "ownbrowse://interface/../shell.js",
            "ownbrowse://interface/shell.js?path=other",
            "ownbrowse://interface/unknown.js",
        ] {
            assert!(asset(url).is_none());
        }
        assert!(clone_bytes(t.path(), "../style.css").is_none());
        for op in [
            r#"{"op":"vault_state"}"#,
            r#"{"op":"state","secret":true}"#,
            r#"{"op":"agent_ask"}"#,
        ] {
            assert!(serde_json::from_str::<Control>(op).is_err());
        }
        let dir = config(t.path()).unwrap().join("interface");
        fs::write(dir.join("interface.json"), r#"{"api":5,"toolbar":[]}"#).unwrap();
        assert!(clone_bytes(t.path(), "shell.js").is_none());
        assert!(
            state(t.path(), Request::State {})["invalid"]
                .as_bool()
                .unwrap()
        );
        assert!(dir.join("shell.js").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn linked_files_never_enter_the_editor_or_the_clone() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        state(root, Request::Clone {});
        let dir = config(root).unwrap();
        let outside = root.join("fixture");
        fs::write(&outside, "private fixture").unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("style.css")).unwrap();
        assert!(css(root).is_err());
        fs::remove_file(dir.join("interface/shell.js")).unwrap();
        fs::hard_link(&outside, dir.join("interface/shell.js")).unwrap();
        assert!(clone_bytes(root, "shell.js").is_none());
    }
}
