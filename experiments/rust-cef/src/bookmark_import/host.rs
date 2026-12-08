use super::*;
use crate::bookmark_import::{ImportError, Preview, Sources};
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::mpsc::{self, Receiver, TryRecvError},
};

type Result<T> = std::result::Result<T, &'static str>;
type ReadResult = std::result::Result<Option<Preview>, ImportError>;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Category {
    History,
    Spaces,
    Preferences,
    Bookmarks,
    Keys,
    Notes,
}

#[derive(Default)]
struct Import {
    context: Option<(i64, usize)>,
    sources: Sources,
    pending: Option<Receiver<ReadResult>>,
    preview: Option<Preview>,
}
thread_local! {static IMPORT:RefCell<Import>=RefCell::new(Import::default());}

pub(super) fn handle(lab: &mut Lab, action: Action) -> Result<String> {
    IMPORT.with_borrow_mut(|import| {
        let private = lab.active.state.private_tabs[lab.active.state.tab];
        let context = Some((lab.active.info.id, lab.active.state.tab));
        if private
            || import.context != context
            || matches!(action, Action::CancelImportFavorites {})
        {
            import.pending = None;
            import.preview = None;
            import.context = context;
            if matches!(action, Action::CancelImportFavorites {}) {
                return Ok("null".into());
            }
        }
        if private || std::env::var_os("OWNBROWSE_CEF_FAVORITES").is_some() {
            return Err("Import unavailable in this context");
        }
        let root = DATA_DIR
            .with_borrow(Clone::clone)
            .ok_or("Select a dedicated CEF data directory first")?;
        match action {
            Action::DiscoverImportProfiles {} => Ok(import
                .sources
                .discover()
                .map_err(|_| "Could not list browser profiles")?
                .to_string()),
            Action::ImportFavorites {} | Action::ReadImportProfile { .. } => {
                if import.pending.is_some() || import.preview.is_some() {
                    return Err("An import is already open");
                }
                let (tx, rx) = mpsc::channel();
                if let Action::ReadImportProfile { id } = action {
                    let source = import
                        .sources
                        .selected(&id)
                        .ok_or("Choose a listed browser profile")?;
                    std::thread::spawn(move || {
                        let _ = tx.send(source.read().map(Some));
                    });
                } else {
                    let host = lab
                        .shell
                        .browser()
                        .and_then(|b| b.host())
                        .ok_or("Shell unavailable")?;
                    crate::bookmark_import::pick(&host, move |r| {
                        let _ = tx.send(r);
                    });
                }
                import.pending = Some(rx);
                Ok("null".into())
            }
            Action::ImportFavoritesStatus {} => {
                match import.pending.as_ref().map(|rx| rx.try_recv()) {
                    Some(Err(TryRecvError::Empty)) => return Ok(r#"{"pending":true}"#.into()),
                    Some(Ok(result)) => {
                        import.pending = None;
                        import.preview =
                            result.map_err(|_| "Could not read the selected import source")?;
                        if let Some(p) = import.preview.as_mut()
                            && let Some(legacy) = p.legacy.as_mut()
                        {
                            legacy.destination_approval = crate::security::require_approval(&root);
                            if legacy.prepare_keys(&root).is_err() {
                                p.warnings.push("Could not merge keyboard shortcuts.");
                                legacy.keys = None;
                                legacy.shortcut_lines.clear();
                            }
                            if legacy.css.is_some()
                                && !crate::customize::read_config(&root, "style.css", 20000)
                                    .is_ok_and(|s| s.is_empty())
                            {
                                legacy.css = None;
                                p.warnings.push("Your current stylesheet is kept.");
                            }
                        }
                    }
                    Some(Err(_)) => {
                        import.pending = None;
                        return Err("Import canceled");
                    }
                    None => {}
                }
                Ok(import
                    .preview
                    .as_ref()
                    .map_or(Value::Null, Preview::review)
                    .to_string())
            }
            Action::ConfirmImportFavorites {} => {
                let p = import.preview.as_ref().ok_or("No import to confirm")?;
                let value = save_bookmarks(lab, p, &root)?;
                import.preview = None;
                Ok(value.to_string())
            }
            Action::ApplyBrowserImport { category } => {
                let p = import.preview.as_mut().ok_or("No import to confirm")?;
                match category {
                    Category::Bookmarks => {
                        let result = save_bookmarks(lab, p, &root)?;
                        p.clear_bookmarks();
                        Ok(result.to_string())
                    }
                    Category::Keys => {
                        let legacy = p.legacy.as_mut().ok_or("No shortcuts to import")?;
                        let (previous, text) =
                            legacy.keys.as_ref().ok_or("No shortcuts to import")?;
                        crate::customize::import_keys(&root, text, previous)
                            .map_err(|_| "Shortcut file changed; review the profile again")?;
                        legacy.keys = None;
                        Ok("true".into())
                    }
                    Category::Notes => {
                        let notes = &mut p.legacy.as_mut().ok_or("No notes to import")?.notes;
                        NOTES.with_borrow_mut(|store| -> Result<()> {
                            while let Some((name, text)) = notes.first_key_value() {
                                store.import_markdown(name, text).map_err(
                                    |_| "Could not import a note; existing notes were kept",
                                )?;
                                notes.pop_first();
                            }
                            Ok(())
                        })?;
                        Ok("true".into())
                    }
                    Category::History => {
                        if !PREFERENCES.with_borrow(|prefs| prefs.history) {
                            return Err("Enable history before importing visits");
                        }
                        HISTORY.with_borrow_mut(|h| {
                            h.as_mut()
                                .ok_or("History unavailable")?
                                .import_visits(&p.history)
                                .map_err(|_| "Cannot save history")
                        })?;
                        p.history.clear();
                        Ok("true".into())
                    }
                    Category::Spaces => {
                        let restored = add_spaces(
                            lab,
                            &p.arc.spaces,
                            &root,
                            p.legacy.as_ref().and_then(|l| l.active),
                        )?;
                        p.arc.spaces.clear();
                        Ok(restored.to_string())
                    }
                    Category::Preferences => {
                        if root.join("factory-interface").is_file() {
                            return Err("Leave factory mode before importing preferences");
                        }
                        if let Some(legacy) = p.legacy.as_ref()
                            && legacy.destination_approval
                                != crate::security::require_approval(&root)
                        {
                            return Err("Approval preference changed; review the profile again");
                        }
                        let prefs = PREFERENCES
                            .with_borrow(|current| {
                                crate::bookmark_import::merge_prefs(current, &p.arc.preferences)
                            })
                            .map_err(|_| "Invalid preferences")?;
                        crate::customize::sync_settings(&root, &prefs)
                            .map_err(|_| "Cannot save customization settings")?;
                        crate::preferences::update(&root, &prefs)
                            .map_err(|_| "Cannot save preferences")?;
                        let reply = json!(prefs).to_string();
                        install_preferences(lab, prefs)?;
                        if let Some(legacy) = p.legacy.as_mut()
                            && let Some(css) = legacy.css.as_ref()
                        {
                            crate::customize::handle(
                                &root,
                                crate::customize::Request::Save {
                                    css: css.clone(),
                                    previous: String::new(),
                                },
                            )
                            .map_err(|_| "Stylesheet changed; review the profile again")?;
                            legacy.css = None;
                        }
                        if let Some(legacy) = &p.legacy {
                            crate::security::set(&root, legacy.approval.unwrap_or(true))
                                .map_err(|_| "Cannot seal the imported approval preference")?;
                        }
                        p.arc.preferences.clear();
                        Ok(reply)
                    }
                }
            }
            _ => unreachable!(),
        }
    })
}
fn save_bookmarks(lab: &mut Lab, p: &Preview, root: &Path) -> Result<Value> {
    let result = p
        .clone()
        .confirm(root)
        .map_err(|_| "Cannot save imported bookmarks")?;
    lab.favorites = Some(result.clone());
    lab.favorites_writable = true;
    Ok(result)
}

fn add_spaces(
    lab: &mut Lab,
    spaces: &[NormalSpace],
    root: &Path,
    legacy_active: Option<i64>,
) -> Result<Value> {
    if spaces.is_empty() {
        return Ok(Value::Null);
    }
    if lab.pending_space.is_some() {
        return Err("A space is opening");
    }
    if spaces.iter().any(|s| !s.tabs.is_empty()) && !PREFERENCES.with_borrow(|p| p.restore_tabs) {
        return Err("Enable tab restoration before importing open tabs");
    }
    let mut next = lab.next_id;
    let mut snapshot = lab.normal_snapshot();
    let factory = lab.inactive.is_empty()
        && lab.active.info.name == "Default"
        && lab.active.state.urls.iter().all(String::is_empty);
    let mut taken: std::collections::HashSet<_> = lab.live_spaces().map(|s| s.info.id).collect();
    let mut created = Vec::new();
    let mut updates = Vec::new();
    let mut loose = 0;
    let mut active = None;
    for source in spaces {
        let existing = legacy_active
            .is_some()
            .then(|| {
                snapshot
                    .spaces
                    .iter()
                    .position(|s| {
                        s.id == source.id
                            && (s.name == source.name || factory && s.id.0 == lab.active.info.id)
                    })
                    .or_else(|| snapshot.spaces.iter().position(|s| s.name == source.name))
            })
            .flatten();
        if let Some(i) = existing {
            let dest = &mut snapshot.spaces[i];
            let mut delta = source.clone();
            delta.id = dest.id;
            if factory && dest.id.0 == lab.active.info.id {
                dest.name = source.name.clone();
                dest.color = source.color.clone();
            }
            fn missing<T>(rows: &mut Vec<T>, present: &[T], url: impl Fn(&T) -> &str) {
                let mut counts = std::collections::HashMap::new();
                for v in present {
                    *counts.entry(url(v)).or_insert(0_usize) += 1;
                }
                rows.retain(|v| match counts.get_mut(url(v)) {
                    Some(n) if *n > 0 => {
                        *n -= 1;
                        false
                    }
                    _ => true,
                });
            }
            missing(&mut delta.tabs, &dest.tabs, |v| &v.url);
            missing(&mut delta.pinned_tabs, &dest.pinned_tabs, |v| &v.url);
            dest.tabs.extend(delta.tabs.clone());
            dest.pinned_tabs.extend(delta.pinned_tabs.clone());
            if dest.pinned_tabs.len() > MAX_PINS {
                return Err("Pin limit reached");
            }
            loose += delta.tabs.len();
            if legacy_active == Some(source.id.0) {
                active = Some(dest.id)
            }
            updates.push(delta);
        } else {
            let mut id = if legacy_active.is_some()
                && !taken.contains(&source.id.0)
                && !root
                    .join("chromium")
                    .join(format!("space-{}", source.id.0))
                    .try_exists()
                    .map_err(|_| "Cannot inspect space cache")?
            {
                source.id.0
            } else {
                unused_space_id(next, Some(root))?
            };
            while taken.contains(&id) {
                id = unused_space_id(id + 1, Some(root))?;
            }
            next = next.max(id + 1);
            taken.insert(id);
            let mut dest = source.clone();
            dest.id = NormalSpaceId(id);
            loose +=
                dest.tabs.len() + usize::from(dest.tabs.is_empty() && dest.pinned_tabs.is_empty());
            if dest.pinned_tabs.len() > MAX_PINS {
                return Err("Pin limit reached");
            }
            if legacy_active == Some(source.id.0) {
                active = Some(dest.id)
            }
            snapshot.spaces.push(dest.clone());
            created.push(dest);
        }
    }
    if lab.live_spaces().count() + created.len() > 20 {
        return Err("Space limit reached");
    }
    lab.check_slots(loose)?;
    if factory && let Some(id) = active {
        snapshot.active_space = id;
    }
    let mut new_spaces = Vec::new();
    for s in created {
        new_spaces.push(LiveSpace::new(s, false, 1, None).ok_or("Cannot create imported space")?)
    }
    crate::spaces::save(root, &snapshot).map_err(|_| "Cannot save imported spaces")?;
    for s in updates {
        let Some(dest) = std::iter::once(&mut lab.active)
            .chain(&mut lab.inactive)
            .find(|v| v.info.id == s.id.0)
        else {
            continue;
        };
        if factory {
            dest.info.name = s.name;
            dest.info.color = s.color;
        }
        for p in s.pinned_tabs {
            dest.push_tab(p, true)
        }
        for t in s.tabs {
            dest.push_tab(
                Pin {
                    url: t.url,
                    title: t.title,
                },
                false,
            )
        }
    }
    if factory {
        lab.last_normal = snapshot.active_space;
    }
    lab.inactive.extend(new_spaces);
    lab.session = Some(crate::spaces::snapshot(&snapshot));
    lab.next_id = next;
    let restored = active.and_then(|id| {
        let dest = lab.live_spaces().find(|s| s.info.id == id.0)?;
        let source = spaces.iter().find(|s| Some(s.id.0) == legacy_active)?;
        let address = source
            .tabs
            .iter()
            .find(|t| t.active)
            .map(|t| &t.url)
            .or_else(|| source.pinned_tabs.first().map(|t| &t.url))
            .or_else(|| source.tabs.first().map(|t| &t.url));
        let tab = address
            .and_then(|url| dest.state.urls.iter().position(|u| u == url))
            .unwrap_or(dest.state.tab);
        Some(json!({"space":id,"tab":tab}))
    });
    Ok(restored.unwrap_or(Value::Null))
}
