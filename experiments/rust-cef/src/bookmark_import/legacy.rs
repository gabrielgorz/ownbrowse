// Read only the portable Electron records. Cookies, credentials, Chromium and code stay at source.
use super::{ImportError, Preview, arc_data::label, profiles::safe_path, read_bytes};
use crate::{
    preferences::Preferences,
    spaces::{Pin, Tab},
};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::Path,
};

type Result<T> = std::result::Result<T, ImportError>;
#[derive(Clone, Debug, Default)]
pub(crate) struct Legacy {
    pub active: Option<i64>,
    pub approval: Option<bool>,
    pub destination_approval: bool,
    pub css: Option<String>,
    pub notes: BTreeMap<String, String>,
    pub keys: Option<(String, String)>,
    pub shortcut_lines: Vec<String>,
    source_keys: Map<String, Value>,
    pub favorites: Option<Value>,
}
impl Legacy {
    pub(super) fn review(&self) -> Value {
        json!({"notes":self.notes.keys().collect::<Vec<_>>(),"keys":self.shortcut_lines,"activeSpace":self.active,"requireApproval":self.approval.unwrap_or(true),"approvalVerified":self.approval.is_some(),"css":self.css.as_deref()})
    }
    pub(crate) fn prepare_keys(&mut self, root: &Path) -> Result<()> {
        if self.source_keys.is_empty() {
            return Ok(());
        }
        let previous = crate::customize::read_config(root, "keys.json", 32768)
            .map_err(|_| ImportError::File)?;
        let mut merged: Map<String, Value> =
            serde_json::from_str(&previous).map_err(|_| ImportError::Format)?;
        let factory: Map<String, Value> =
            serde_json::from_str(include_str!("../../../../defaults/keys.json"))
                .map_err(|_| ImportError::Format)?;
        for (key, action) in &self.source_keys {
            let existing = merged.iter().find(|(k, _)| k.eq_ignore_ascii_case(key));
            if let Some((local, old)) = existing
                && old != action
                && factory.get(local) != Some(old)
            {
                self.shortcut_lines
                    .push(format!("{key} → {} (local)", old.as_str().unwrap_or("")));
                continue;
            }
            if let Some((local, _)) = existing {
                let k = local.clone();
                merged.remove(&k);
            }
            merged.insert(key.clone(), action.clone());
            self.shortcut_lines
                .push(format!("{key} → {}", action.as_str().unwrap_or("")));
        }
        let text = serde_json::to_string_pretty(&merged).map_err(|_| ImportError::Format)?;
        crate::customize::validate_keys(&text).map_err(|_| ImportError::Format)?;
        self.keys = Some((previous, text));
        Ok(())
    }
}

fn bytes(dir: &Path, name: &str, limit: u64) -> Result<Option<Vec<u8>>> {
    let path = dir.join(name);
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() && safe_path(&path) => read_bytes(&path, limit).map(Some),
        _ => Err(ImportError::File),
    }
}
fn json_file(dir: &Path, name: &str, limit: u64) -> Result<Option<Value>> {
    bytes(dir, name, limit)?
        .map(|b| serde_json::from_slice(&b).map_err(|_| ImportError::Format))
        .transpose()
}
fn bookmarks(raw: Value, out: &mut Preview) -> Result<Value> {
    let mut snapshot = raw;
    if let Some(items) = snapshot.as_array() {
        snapshot = json!({"version":2,"folders":[],"items":items})
    }
    let object = snapshot.as_object_mut().ok_or(ImportError::Format)?;
    if object.remove("version") != Some(json!(2)) {
        return Err(ImportError::Format);
    }
    object.insert("format".into(), json!("ownbrowse-cef-favorites-v1"));
    crate::favorites::validate_value(&snapshot).map_err(|_| ImportError::Format)?;
    let mut by_parent: HashMap<&str, Vec<(bool, &Value)>> = HashMap::new();
    for (key, is_folder, parent) in [("folders", true, "parent"), ("items", false, "folder")] {
        for record in snapshot[key].as_array().unwrap() {
            by_parent
                .entry(record[parent].as_str().unwrap_or(""))
                .or_default()
                .push((is_folder, record));
        }
    }
    fn walk(
        out: &mut Preview,
        parent: usize,
        key: &str,
        groups: &mut HashMap<&str, Vec<(bool, &Value)>>,
    ) -> Result<()> {
        let mut entries = groups.remove(key).unwrap_or_default();
        entries.sort_by_key(|(_, v)| v["order"].as_u64().unwrap_or(u64::MAX));
        for (folder, v) in entries {
            if folder {
                let id = out.folder(parent, v["name"].as_str().unwrap())?;
                walk(out, id, v["id"].as_str().unwrap(), groups)?;
            } else {
                out.legacy_link(
                    parent,
                    v["url"].as_str().unwrap(),
                    v["title"].as_str().unwrap(),
                )?;
            }
        }
        Ok(())
    }
    walk(out, 0, "", &mut by_parent)?;
    Ok(snapshot)
}
fn session(raw: &Value, out: &mut Preview) -> Result<Option<i64>> {
    if !matches!(raw.get("version"), None | Some(Value::Number(_)))
        || !matches!(raw["version"].as_u64(), None | Some(1 | 2))
    {
        return Err(ImportError::Format);
    }
    let mut ids = HashSet::new();
    let mut total = 0;
    for s in raw["spaces"].as_array().ok_or(ImportError::Format)? {
        if s.get("private").is_some_and(|v| v != false) {
            continue;
        }
        let Some(id) = s["id"].as_i64().filter(|id| id.unsigned_abs() < 1 << 53) else {
            continue;
        };
        let Some(name) = s["name"].as_str() else {
            continue;
        };
        let color = s["color"].as_str().unwrap_or("");
        if !color
            .strip_prefix('#')
            .is_some_and(|v| v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            continue;
        }
        if !ids.insert(id) || ids.len() > 20 {
            return Err(ImportError::Format);
        }
        let mut space = crate::spaces::empty(id, &label(name, 40));
        space.color = color.into();
        for (key, pinned) in [("pinnedTabs", true), ("tabs", false)] {
            if !pinned && raw["version"] != 2 {
                continue;
            }
            for v in s[key].as_array().into_iter().flatten() {
                let Some(url) = v["url"].as_str().and_then(crate::policy::web_url) else {
                    continue;
                };
                let title = label(v["title"].as_str().unwrap_or(""), 200);
                if pinned {
                    space.pinned_tabs.push(Pin { url, title })
                } else {
                    space.tabs.push(Tab {
                        url,
                        title,
                        active: v["active"] == true,
                    });
                    total += 1
                }
                if space.pinned_tabs.len() > 100 || total > 200 {
                    return Err(ImportError::TooLarge);
                }
            }
        }
        out.arc.spaces.push(space);
    }
    Ok(raw["activeSpace"]
        .as_i64()
        .filter(|i| ids.contains(i))
        .or_else(|| out.arc.spaces.first().map(|s| s.id.0)))
}
pub(crate) fn merge_prefs(
    current: &Preferences,
    overlay: &Map<String, Value>,
) -> Result<Preferences> {
    let mut value = serde_json::to_value(current).map_err(|_| ImportError::Format)?;
    value.as_object_mut().unwrap().extend(overlay.clone());
    let prefs: Preferences = serde_json::from_value(value).map_err(|_| ImportError::Format)?;
    if !prefs.accepts() {
        return Err(ImportError::Format);
    }
    Ok(prefs)
}
fn legacy_approval(data: &Path) -> Option<bool> {
    // Electron canonicalizes the signed JSON by sorting the field names.
    let raw = json_file(data, "security.json", 1024).ok()??;
    if raw["version"].as_u64() != Some(1) {
        return None;
    }
    let required = raw["requireApproval"].as_bool()?;
    fn hex32(input: &str) -> Option<[u8; 32]> {
        if input.len() != 64
            || !input
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return None;
        }
        let mut result = [0; 32];
        for (i, n) in result.iter_mut().enumerate() {
            *n = u8::from_str_radix(&input[2 * i..2 * i + 2], 16).ok()?
        }
        Some(result)
    }
    let key = bytes(data, "seal-key", 128).ok()??;
    let key = hex32(std::str::from_utf8(&key).ok()?.trim())?;
    let tag = hex32(raw["sealValue"].as_str()?)?;
    let body = if required {
        br#"{"requireApproval":true,"version":1}"#.as_slice()
    } else {
        br#"{"requireApproval":false,"version":1}"#.as_slice()
    };
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &key);
    ring::hmac::verify(&key, body, &tag).ok().map(|_| required)
}

pub(super) fn read(data: &Path, config: &Path) -> Result<Preview> {
    let mut out = Preview::default();
    let mut legacy = Legacy::default();
    let mut favorites = Preview::default();
    match json_file(data, "bookmarks.json", super::MAX_BYTES)
        .and_then(|v| v.map(|v| bookmarks(v, &mut favorites)).transpose())
    {
        Ok(value) => legacy.favorites = value,
        Err(_) => {
            out.warnings.push("Could not read bookmarks.");
            favorites = Preview::default();
        }
    }
    favorites.warnings.append(&mut out.warnings);
    out = favorites;
    match json_file(data, "state.json", super::MAX_BYTES)
        .and_then(|v| v.as_ref().map(|v| session(v, &mut out)).transpose())
    {
        Ok(active) => legacy.active = active.flatten(),
        Err(_) => {
            out.arc.spaces.clear();
            out.warnings.push("Could not read spaces.");
        }
    }
    let visits = (|| -> Result<()> {
        let Some(raw) = bytes(data, "history.jsonl", 32 * 1024 * 1024)? else {
            return Ok(());
        };
        let text = std::str::from_utf8(&raw).map_err(|_| ImportError::Format)?;
        let mut seen = HashSet::new();
        for line in text.lines().rev().take(30000) {
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            let (Some(url), Some(t)) = (
                v["url"].as_str().and_then(crate::policy::web_url),
                v["t"].as_u64().filter(|&t| t > 0 && t < 1 << 53),
            ) else {
                continue;
            };
            if seen.insert(url.clone()) {
                out.history.push(crate::history::Visit {
                    url,
                    title: label(v["title"].as_str().unwrap_or(""), 200),
                    t,
                })
            }
            if out.history.len() == 5000 {
                break;
            }
        }
        out.history.sort_by_key(|v| std::cmp::Reverse(v.t));
        Ok(())
    })();
    if visits.is_err() {
        out.warnings.push("Could not read history.")
    }
    let read_notes = (|| -> Result<()> {
        let dir = data.join("notes");
        if !dir.try_exists().map_err(|_| ImportError::File)? {
            return Ok(());
        }
        if !safe_path(&dir) {
            return Err(ImportError::File);
        }
        let mut total = 0;
        for e in fs::read_dir(&dir)
            .map_err(|_| ImportError::File)?
            .take(10001)
        {
            let e = e.map_err(|_| ImportError::File)?;
            let name = e.file_name().to_string_lossy().into_owned();
            if !crate::notes::valid_name(&name) || !e.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let raw = bytes(&dir, &name, 80000)?.ok_or(ImportError::File)?;
            total += raw.len();
            if total > 32 * 1024 * 1024 || legacy.notes.len() >= 1000 {
                return Err(ImportError::TooLarge);
            }
            legacy.notes.insert(
                name,
                String::from_utf8(raw).map_err(|_| ImportError::Format)?,
            );
        }
        Ok(())
    })();
    if read_notes.is_err() {
        legacy.notes.clear();
        out.warnings.push("Could not read notes.")
    }
    match json_file(config, "settings.json", 32768) {
        Ok(Some(Value::Object(p))) => {
            for (key, value) in p {
                if matches!(
                    key.as_str(),
                    "theme"
                        | "spellcheck"
                        | "language"
                        | "tab_layout"
                        | "search"
                        | "history"
                        | "restore_tabs"
                        | "session_per_space"
                        | "sleep_after_min"
                        | "archive_after_hours"
                        | "home"
                        | "quick_links"
                        | "favorites_view"
                        | "show_logo"
                        | "title_bar"
                        | "user_agent"
                        | "check_updates"
                ) {
                    let field = Map::from_iter([(key.clone(), value.clone())]);
                    if merge_prefs(&Preferences::default(), &field).is_ok() {
                        out.arc.preferences.insert(key, value);
                        continue;
                    }
                }
                out.arc.ignored += 1;
            }
        }
        Ok(None) => {}
        _ => out.warnings.push("Could not read preferences."),
    }
    match json_file(config, "keys.json", 32768) {
        Ok(Some(Value::Object(keys))) => {
            for (key, action) in keys {
                let one = serde_json::to_string(&Map::from_iter([(key.clone(), action.clone())]))
                    .unwrap();
                if crate::customize::validate_keys(&one).is_ok() {
                    legacy.source_keys.insert(key, action);
                } else {
                    out.arc.ignored += 1;
                }
            }
        }
        Ok(None) => {}
        _ => out.warnings.push("Could not read keyboard shortcuts."),
    }
    match bytes(config, "style.css", 20000).and_then(|s| {
        s.map(|b| String::from_utf8(b).map_err(|_| ImportError::Format))
            .transpose()
    }) {
        Ok(Some(text))
            if text.trim() != include_str!("../../../../defaults/style.css").trim()
                && !text.trim().is_empty() =>
        {
            if crate::boosts::local_css(&text) {
                legacy.css = Some(text);
            } else {
                out.warnings.push(
                    "The previous stylesheet is incompatible and stays in the original profile.",
                );
            }
        }
        Err(_) => out.warnings.push("Could not read the previous stylesheet."),
        _ => {}
    }
    legacy.approval = legacy_approval(data);
    if legacy.approval.is_none() {
        out.warnings.push("The previous approval preference could not be authenticated. Explicit approval will be required.");
    }
    if let Ok(Some(ui)) = json_file(data, "ui.json", 32768) {
        if let Some(collapsed) = ui["sidebarCollapsed"].as_bool() {
            out.arc
                .preferences
                .insert("sidebar_collapsed".into(), json!(collapsed));
        }
        if ui["sidebarWidth"].is_number() {
            out.warnings
                .push("The previous custom sidebar width remains in the original profile.");
        }
    }
    out.legacy = Some(legacy);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn electron_categories_are_reviewed_without_touching_the_source() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().canonicalize().unwrap();
        let config = data.join("config");
        fs::create_dir(&config).unwrap();
        let archive = json!({"version":2,"folders":[{"id":"f42","name":"Work","parent":"","order":1}],"items":[{"url":"https://saved.test/a?ticket=private","title":"Portal","t":1710000000000_i64,"folder":"f42","icon":"star","customTitle":true,"order":0}]});
        fs::write(data.join("bookmarks.json"), archive.to_string()).unwrap();
        fs::write(data.join("state.json"),r##"{"version":2,"activeSpace":42,"spaces":[{"id":42,"name":"Work","color":"#123456","pinnedTabs":[{"url":"https://pin.test/","title":"Pin"}],"tabs":[{"url":"https://loose.test/account?token=private","title":"Loose","active":true}]},{"id":88,"name":"Hidden","color":"#aaaaaa","private":true}]}"##).unwrap();
        fs::write(
            data.join("history.jsonl"),
            "{\"url\":\"https://history.test/\",\"title\":\"Visit\",\"t\":1700000000000}",
        )
        .unwrap();
        fs::write(
            config.join("settings.json"),
            r#"{"theme":"light","history":false,"user_agent":"secret"}"#,
        )
        .unwrap();
        fs::write(
            config.join("keys.json"),
            r#"{"Alt+H":"history-page","Ctrl+Alt+Shift+Escape":"new-tab"}"#,
        )
        .unwrap();
        fs::create_dir(data.join("notes")).unwrap();
        let name = "20261207-123456-review.md";
        fs::write(data.join("notes").join(name), "Note body\n").unwrap();
        let mut p = read(&data, &config).unwrap();
        let dest = tempfile::tempdir().unwrap();
        fs::create_dir_all(dest.path().join("agent/cef-config")).unwrap();
        fs::write(dest.path().join("agent/cef-config/keys.json"), "{}").unwrap();
        p.legacy
            .as_mut()
            .unwrap()
            .prepare_keys(dest.path())
            .unwrap();
        let review = p.review();
        assert_eq!(review["arc"]["spaces"][0]["name"], "Work");
        assert_eq!(review["arc"]["spaces"].as_array().unwrap().len(), 1);
        assert_eq!(review["legacy"]["activeSpace"], 42);
        assert_eq!(review["legacy"]["notes"][0], name);
        assert_eq!(
            review["arc"]["preferences"],
            json!({"history":false,"theme":"light"})
        );
        assert_eq!(review["historyCount"], 1);
        assert_eq!(review["legacy"]["keys"], json!(["Alt+H → history-page"]));
        for sensitive in ["ticket=", "token=", "Note body", "secret", "Hidden"] {
            assert!(!review.to_string().contains(sensitive));
        }
        assert!(!dest.path().join("favorites-imported.json").exists());
        let saved = p.clone().confirm(dest.path()).unwrap();
        assert_eq!(saved["folders"], archive["folders"]);
        assert_eq!(saved["items"], archive["items"]);
        assert_eq!(p.confirm(dest.path()).unwrap(), saved);
        assert_eq!(
            fs::read_to_string(data.join("bookmarks.json")).unwrap(),
            archive.to_string()
        );
    }
}

#[cfg(test)]
mod approval_tests {
    use super::*;
    #[test]
    fn absent_or_tampered_old_seals_require_explicit_approval() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap();
        assert_eq!(legacy_approval(&path), None);
        let key = [7; 32];
        fs::write(path.join("seal-key"), "07".repeat(32)).unwrap();
        for required in [true, false] {
            let body = format!(r#"{{"requireApproval":{required},"version":1}}"#);
            let signed = ring::hmac::sign(
                &ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &key),
                body.as_bytes(),
            );
            let tag = signed
                .as_ref()
                .iter()
                .map(|n| format!("{n:02x}"))
                .collect::<String>();
            fs::write(
                path.join("security.json"),
                json!({"version":1,"requireApproval":required,"sealValue":tag}).to_string(),
            )
            .unwrap();
            assert_eq!(legacy_approval(&path), Some(required));
            fs::write(
                path.join("security.json"),
                json!({"version":1,"requireApproval":!required,"sealValue":tag}).to_string(),
            )
            .unwrap();
            let preview = read(&path, &path).unwrap().review();
            assert_eq!(preview["legacy"]["requireApproval"], true);
            assert_eq!(preview["legacy"]["approvalVerified"], false);
            assert!(!preview.to_string().contains(&tag));
        }
    }
}
