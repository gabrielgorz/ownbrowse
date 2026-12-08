//! Called only on the CEF UI thread through the shell sender check.
use super::*;
use crate::{
    declarative_plugins::{ApprovedPlugin, PluginOperation},
    plugin_cef::{self, PluginReply},
    plugin_store::{Source, Store},
};
use serde_json::{Value, json};
use std::sync::mpsc;

type Result<T> = std::result::Result<T, &'static str>;
type Pick = Result<Option<(Source, ApprovedPlugin)>>;

struct Live {
    plugin: String,
    view: BrowserView,
    pane: OverlayController,
}
impl Drop for Live {
    fn drop(&mut self) {
        self.pane.destroy();
    }
}

thread_local! {
    static STORE: RefCell<Option<Store>> = const { RefCell::new(None) };
    static PICK: RefCell<Option<mpsc::Receiver<Pick>>> = const { RefCell::new(None) };
    static REVIEW: RefCell<Option<(String, Arc<ApprovedPlugin>, Source)>> = const { RefCell::new(None) };
    static REFRESH: RefCell<Option<mpsc::Receiver<(Arc<ApprovedPlugin>, Source, ApprovedPlugin)>>> = const { RefCell::new(None) };
    static REFRESH_INDEX: Cell<usize> = const { Cell::new(0) };
    static REVISION: Cell<u64> = const { Cell::new(0) };
    static PANEL: RefCell<Option<Live>> = const { RefCell::new(None) };
    static INVOCATION: RefCell<Option<Live>> = const { RefCell::new(None) };
    static GENERATION: Cell<u64> = const { Cell::new(0) };
    static NOTICE: RefCell<String> = const { RefCell::new(String::new()) };
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    List {},
    Themes {},
    Pick {},
    GitFetch { url: String },
    GitUpdate { id: String },
    Review {},
    Cancel {},
    Approve { hash: String, git_origin: Option<String> },
    Revoke { id: String },
    Command { id: String, command: String },
    Panel { id: String, panel: String },
    ClosePanel {},
}

pub(super) fn open(root: &std::path::Path) {
    match Store::open(root) {
        Ok(store) => STORE.with(|s| s.replace(Some(store))),
        Err(_) => {
            eprintln!("Cannot open plugin approvals");
            None
        }
    };
}

fn lifetime(created: bool) {
    if created {
        BROWSERS.set(BROWSERS.get() + 1);
    } else {
        BROWSERS.set(BROWSERS.get().saturating_sub(1));
        if DESTROYED.get() && BROWSERS.get() == 0 {
            quit_message_loop();
        }
    }
}
fn normal() -> bool {
    LAB.with_borrow(|lab| {
        lab.as_ref()
            .is_some_and(|lab| !lab.active.info.private && lab.active.state.private_tabs.get(lab.active.state.tab) == Some(&false))
    })
}
fn plugin(id: &str) -> Result<Arc<ApprovedPlugin>> {
    STORE
        .with_borrow(|s| s.as_ref()?.installed.get(id).cloned())
        .ok_or("Unknown plugin")
}
fn window() -> Result<Window> {
    LAB.with_borrow(|lab| lab.as_ref().and_then(Lab::window))
        .ok_or("Window unavailable")
}

pub(super) fn clear() {
    GENERATION.set(GENERATION.get().wrapping_add(1));
    drop(INVOCATION.take());
    drop(PANEL.take());
    PICK.take();
    REFRESH.take();
    REVIEW.take();
    NOTICE.take();
}
pub(super) fn close_panel() {
    if PANEL.with_borrow(Option::is_some) {
        drop(PANEL.take());
        relayout();
    }
}
pub(super) fn layout(area: &Rect) -> bool {
    PANEL.with_borrow(|slot| {
        let Some(live) = slot else { return false };
        if area.width > 0 && area.height > 0 {
            live.pane.set_bounds(Some(area));
        }
        live.pane
            .set_visible((area.width > 0 && area.height > 0).into());
        true
    })
}
pub(super) fn notice() -> String {
    NOTICE.with_borrow(Clone::clone)
}
pub(super) fn panel_open() -> bool { PANEL.with_borrow(Option::is_some) }

pub(super) fn panel_name() -> Option<String> {
    PANEL.with_borrow(|s| {
        s.as_ref().map(|live| {
            let title = live
                .view
                .browser()
                .and_then(|b| b.host()?.visible_navigation_entry())
                .map(|e| {
                    CefString::from(&e.title())
                        .to_string()
                        .chars()
                        .take(120)
                        .collect::<String>()
                })
                .unwrap_or_default();
            if title.is_empty() {
                live.plugin.clone()
            } else {
                format!("{} · {title}", live.plugin)
            }
        })
    })
}

fn relayout() {
    LAB.with_borrow(|lab| {
        if let Some(lab) = lab
            && let Some(window) = lab.window()
        {
            lab.layout(&window);
        }
    });
}
fn close_for(id: &str) {
    if PANEL.with_borrow(|s| s.as_ref().is_some_and(|live| live.plugin == id)) {
        drop(PANEL.take());
    }
    if INVOCATION.with_borrow(|s| s.as_ref().is_some_and(|live| live.plugin == id)) {
        GENERATION.set(GENERATION.get().wrapping_add(1));
        drop(INVOCATION.take());
    }
    NOTICE.take();
    relayout();
}

fn attach(id: &str, mut page: plugin_cef::PluginView) -> Result<Live> {
    let view = browser_view_create(
        Some(&mut page.client),
        Some(&page.url.as_str().into()),
        Some(&BrowserSettings::default()),
        None,
        Some(&mut page.context),
        Some(&mut AlloyView::new()),
    )
    .ok_or("Cannot open plugin")?;
    let pane = window()?
        .add_overlay_view(Some(&mut View::from(&view)), DockingMode::CUSTOM, 1)
        .ok_or("Cannot attach plugin")?;
    pane.set_visible(0);
    Ok(Live {
        plugin: id.to_owned(),
        view,
        pane,
    })
}

fn dispatch(generation: u64, name: &str, op: PluginOperation) -> Result<PluginReply> {
    if GENERATION.get() != generation || !normal() {
        return Err("Plugin command expired");
    }
    match op {
        PluginOperation::Message(text) => {
            NOTICE.set(format!("{name} · {text}"));
        }
        PluginOperation::ActiveTab if panel_open() => return Ok(PluginReply::NoActiveTab),
        PluginOperation::ActiveTab => {
            return Ok(LAB
                .with_borrow(|lab| {
                    let lab = lab.as_ref()?;
                    let tab = lab.active.state.tab;
                    let url = lab.live_url(tab)?;
                    let title = lab
                        .content_browser(tab)?
                        .host()?
                        .visible_navigation_entry()
                        .filter(|e| {
                            web_url(&CefString::from(&e.url()).to_string()).as_ref() == Some(&url)
                        })
                        .map(|e| {
                            CefString::from(&e.title())
                                .to_string()
                                .chars()
                                .take(256)
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(PluginReply::ActiveTab { title, url })
                })
                .unwrap_or(PluginReply::NoActiveTab));
        }
        PluginOperation::OpenTab(url) => {
            command(Action::NewTab {})?;
            command(Action::Navigate { url: url.into() })?;
        }
        PluginOperation::NavigateTab(_) if panel_open() => return Err("Select a normal web tab"),
        PluginOperation::NavigateTab(url) => {
            command(Action::Navigate { url: url.into() })?;
        }
    }
    Ok(PluginReply::Done(true))
}

wrap_task! {
    struct Expire { generation: u64 }
    impl Task {
        fn execute(&self) {
            if GENERATION.get() == self.generation {
                GENERATION.set(self.generation.wrapping_add(1));
                drop(INVOCATION.take());
            }
        }
    }
}

wrap_run_file_dialog_callback! {
    struct PickFolder { done: mpsc::Sender<Pick>, root: PathBuf }
    impl RunFileDialogCallback {
        fn on_file_dialog_dismissed(&self, paths: Option<&mut CefStringList>) {
            let paths: Vec<_> = paths.into_iter().flat_map(|list|
                CefStringList::from(<*mut cef::sys::_cef_string_list_t>::from(list)).into_iter()).collect();
            let tx = self.done.clone();
            match paths.as_slice() {
                [] => { let _ = tx.send(Ok(None)); }
                [path] => {
                    let path = PathBuf::from(path);
                    if !path.is_absolute() || path.starts_with(&self.root) || self.root.starts_with(&path) {
                        let _ = tx.send(Err("Choose a separate plugin folder")); return
                    }
                    let _ = std::thread::Builder::new().name("plugin-review".into()).spawn(move || {
                        let _ = tx.send(crate::plugin_folder::read(&path).map(|plugin| Some((Source::Local(path), plugin))));
                    });
                }
                _ => { let _ = tx.send(Err("Choose one plugin folder")); }
            }
        }
    }
}

fn begin_git(url: String, expected_id: Option<String>) -> Result<Value> {
    if STORE.with_borrow(Option::is_none)
        || PICK.with_borrow(Option::is_some)
        || REVIEW.with_borrow(Option::is_some)
    {
        return Err("Plugin review unavailable");
    }
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("plugin-git".into())
        .spawn(move || {
            let result = crate::plugin_source::fetch(&url).and_then(|plugin| {
                if expected_id.as_deref().is_some_and(|id| id != plugin.id()) {
                    return Err("Git repository returned a different plugin.");
                }
                Ok(Some((crate::plugin_store::Source::Git(url), plugin)))
            });
            let _ = tx.send(result);
        })
        .map_err(|_| "Plugin review unavailable")?;
    PICK.set(Some(rx));
    Ok(Value::Null)
}

pub(super) fn handle(request: Request) -> Result<String> {
    if !normal() {
        return Err("Plugins require a normal tab");
    }
    if DATA_DIR.with_borrow(|dir|dir.as_deref().is_some_and(crate::customize::factory)) {
        return match request {
            Request::List {} | Request::Themes {} => Ok("[]".into()),
            Request::ClosePanel {} | Request::Cancel {} => { clear(); Ok("null".into()) }
            _ => Err("Plugins are paused in factory view"),
        };
    }
    let result = match request {
        Request::List {} => STORE
            .with_borrow(|slot| {
                slot.as_ref().map(|s| {
                    json!(
                        s.installed
                            .values()
                            .map(|p| {
                                let mut summary = p.summary();
                                if let Some(crate::plugin_store::Source::Git(url)) = s.source(p.id()) {
                                    summary["git_origin"] = json!(url);
                                }
                                summary
                            })
                            .collect::<Vec<_>>()
                    )
                })
            })
            .ok_or("Plugins unavailable")?,
        Request::Themes {} => STORE
            .with_borrow(|slot| {
                slot.as_ref().map(|s| {
                    json!(
                        s.installed
                            .values()
                            .filter_map(|p| std::str::from_utf8(p.theme_css()?).ok())
                            .collect::<Vec<_>>()
                    )
                })
            })
            .ok_or("Plugins unavailable")?,
        Request::Pick {} => {
            if STORE.with_borrow(Option::is_none)
                || PICK.with_borrow(Option::is_some)
                || REVIEW.with_borrow(Option::is_some)
            {
                return Err("Plugin review unavailable");
            }
            let host = LAB
                .with_borrow(|l| l.as_ref()?.shell.browser()?.host())
                .ok_or("Shell unavailable")?;
            let root = DATA_DIR
                .with_borrow(Clone::clone)
                .ok_or("Plugins unavailable")?;
            let (tx, rx) = mpsc::channel();
            PICK.set(Some(rx));
            let examples = std::env::var_os("OWNBROWSE_CEF_UI_DIR")
                .map(PathBuf::from)
                .or_else(|| crate::ui_dir().ok())
                .and_then(|ui| Some(ui.parent()?.join("examples/plugins")))
                .filter(|p| p.is_dir());
            let initial = examples
                .as_deref()
                .and_then(|p| p.to_str())
                .map(CefString::from);
            let mut filters = string_list_alloc().ok_or("Cannot open plugin picker")?;
            host.run_file_dialog(
                FileDialogMode::OPEN_FOLDER,
                None,
                initial.as_ref(),
                Some(&mut filters),
                Some(&mut PickFolder::new(tx, root)),
            );
            Value::Null
        }
        Request::GitFetch { url } => begin_git(crate::plugin_source::origin(&url)?, None)?,
        Request::GitUpdate { id } => {
            let url = STORE.with_borrow(|store| match store.as_ref()?.source(&id)? {
                crate::plugin_store::Source::Git(url) => Some(url.clone()),
                _ => None,
            }).ok_or("Plugin has no approved Git source.")?;
            begin_git(url, Some(id))?
        }
        Request::Review {} => {
            let result = PICK.with_borrow(|rx| rx.as_ref().map(|rx| rx.try_recv()));
            match result {
                Some(Err(mpsc::TryRecvError::Empty)) => json!({"pending":true}),
                Some(result) => {
                    PICK.take();
                    match result.map_err(|_| "Plugin review failed")?? {
                        Some((source, plugin)) => finish_selection(plugin, source)?,
                        None => review(),
                    }
                }
                None => review(),
            }
        }
        Request::Cancel {} => {
            PICK.take();
            REVIEW.take();
            Value::Null
        }
        Request::Approve { hash, git_origin } => {
            approve_review(&hash, git_origin.as_deref())?;
            Value::Null
        }
        Request::Revoke { id } => {
            PICK.take();
            REVIEW.take();
            STORE.with_borrow_mut(|s| {
                s.as_mut()
                    .ok_or("Plugins unavailable")?
                    .revoke(&id)
                    .map_err(|_| "Cannot revoke plugin")
            })?;
            close_for(&id);
            Value::Null
        }
        Request::Panel { id, panel } => {
            let plugin = plugin(&id)?;
            let page =
                plugin_cef::panel(&plugin, &panel, lifetime).ok_or("Unknown plugin panel")?;
            let live = attach(&id, page)?;
            drop(PANEL.replace(Some(live)));
            #[cfg(feature = "native-vault")]
            super::cancel_vault_delivery();
            relayout();
            Value::Null
        }
        Request::ClosePanel {} => {
            drop(PANEL.take());
            relayout();
            Value::Null
        }
        Request::Command { id, command } => {
            let plugin = plugin(&id)?;
            let generation = GENERATION.get().wrapping_add(1);
            let page = plugin_cef::command(
                plugin,
                &command,
                Arc::new(move |name, op| dispatch(generation, name, op)),
                lifetime,
            )
            .ok_or("Unknown plugin command")?;
            GENERATION.set(generation);
            drop(INVOCATION.take());
            if post_delayed_task(ThreadId::UI, Some(&mut Expire::new(generation)), 10_000) == 0 {
                return Err("Cannot schedule plugin command");
            }
            INVOCATION.set(Some(attach(&id, page)?));
            Value::Null
        }
    };
    Ok(result.to_string())
}

fn git_origin(source: &Source) -> Option<&str> {
    match source {
        Source::Git(url) => Some(url),
        Source::Local(_) => None,
    }
}

fn approve_review(hash: &str, origin: Option<&str>) -> Result<()> {
    let (plugin, source) = REVIEW.with_borrow(|r| {
        r.as_ref().filter(|(h, _, source)| h == hash && git_origin(source) == origin)
            .map(|(_, p, source)| (p.clone(), source.clone()))
    }).ok_or("Review changed")?;
    save_selection(plugin, &source)?;
    REVIEW.take();
    Ok(())
}

fn review() -> Value {
    REVIEW.with_borrow(|r| match r {
        Some((hash, p, source)) => {
            json!({"hash":hash,"plugin":p.summary(),"git_origin":git_origin(source)})
        }
        None => Value::Null,
    })
}

fn automatic() -> bool {
    normal() && DATA_DIR.with_borrow(|dir| dir.as_deref().is_some_and(|root| {
        !crate::customize::factory(root) && !crate::security::require_approval(root)
    }))
}

fn check_git_origin(store: &Store, plugin: &ApprovedPlugin, source: &Source) -> Result<()> {
    if matches!(source, Source::Git(_)) && store.installed.contains_key(plugin.id())
        && store.source(plugin.id()) != Some(source) {
        return Err("Plugin origin changed");
    }
    Ok(())
}

fn save_selection(plugin: Arc<ApprovedPlugin>, source: &Source) -> Result<()> {
    STORE.with_borrow_mut(|slot| {
        let store = slot.as_mut().ok_or("Plugins unavailable")?;
        check_git_origin(store, &plugin, source)?;
        store.approve(plugin.clone(), source).map_err(|_| "Cannot save plugin")
    })?;
    close_for(plugin.id());
    Ok(())
}

fn finish_selection(plugin: ApprovedPlugin, source: Source) -> Result<Value> {
    let allowed = STORE.with_borrow(|slot| -> Result<bool> {
        let store = slot.as_ref().ok_or("Plugins unavailable")?;
        check_git_origin(store, &plugin, &source)?;
        Ok(matches!(source, Source::Local(_)) && store.can_approve_selection(&plugin, &source))
    })?;
    let plugin = Arc::new(plugin);
    if allowed && automatic() {
        save_selection(plugin.clone(), &source)?;
        return Ok(json!({"installed":plugin.summary()}));
    }
    REVIEW.set(Some((plugin.fingerprint(), plugin, source)));
    Ok(review())
}

pub(super) fn revision() -> u64 {
    REVISION.get()
}

pub(super) fn refresh_local() {
    if !automatic() || PICK.with_borrow(Option::is_some) || REVIEW.with_borrow(Option::is_some) {
        REFRESH.take();
        return;
    }
    let result = REFRESH.with_borrow(|slot| slot.as_ref().map(|rx| rx.try_recv()));
    match result {
        Some(Err(mpsc::TryRecvError::Empty)) => return,
        Some(result) => {
            REFRESH.take();
            if let Ok((old, source, updated)) = result {
                let unchanged = STORE.with_borrow(|slot| slot.as_ref().is_some_and(|store| {
                    store.installed.get(old.id()).is_some_and(|current| Arc::ptr_eq(current, &old))
                        && store.can_approve_selection(&updated, &source)
                }));
                if unchanged && save_selection(Arc::new(updated), &source).is_ok() {
                    REVISION.set(REVISION.get().wrapping_add(1));
                }
            }
        }
        None => {}
    }
    // shortcut: rescan one opted-in folder per idle sweep, use file events if scans become costly.
    let candidate = STORE.with_borrow(|slot| {
        let store = slot.as_ref()?;
        let mut local = store.installed.values().filter_map(|p| match store.source(p.id())? {
            source @ Source::Local(_) => Some((p, source)),
            Source::Git(_) => None,
        });
        let count = local.clone().count();
        if count == 0 { return None; }
        let index = REFRESH_INDEX.get() % count;
        REFRESH_INDEX.set(index + 1);
        local.nth(index).map(|(p, source)| (p.clone(), source.clone()))
    });
    let Some((old, source)) = candidate else { return };
    let (tx, rx) = mpsc::channel();
    if std::thread::Builder::new().name("plugin-refresh".into()).spawn(move || {
        let Source::Local(path) = &source else { return };
        if let Ok(next) = crate::plugin_folder::read(path)
            && next.id() == old.id() && next.fingerprint() != old.fingerprint()
        {
            let _ = tx.send((old, source, next));
        }
    }).is_ok() {
        REFRESH.set(Some(rx));
    }
}

#[cfg(test)]
mod git_tests {
    use super::*;
    use crate::plugin_source::mock_fetch;

    #[test]
    fn git_review_pins_origin_and_only_explicit_approval_changes_the_store() {
        const URL: &str = "https://example.test/team/repo.git";
        const OTHER: &str = "https://other.test/team/repo.git";
        let dir = tempfile::tempdir().unwrap();
        STORE.set(Some(Store::open(dir.path()).unwrap()));
        let origin = Source::Git(URL.into());
        let approve = || {
            let fingerprint = REVIEW.with_borrow(|r| r.as_ref().unwrap().0.clone());
            assert_eq!(approve_review(&fingerprint, Some(OTHER)), Err("Review changed"));
            assert_eq!(approve_review(&fingerprint, None), Err("Review changed"));
            approve_review(&fingerprint, Some(URL)).unwrap();
        };
        let installed = || {
            Store::open(dir.path()).unwrap().installed.get("theme").cloned()
        };
        let review = finish_selection(mock_fetch(URL, "1.0.0", b"body{}").unwrap(), origin.clone()).unwrap();
        assert_eq!(review["git_origin"], URL);
        assert!(installed().is_none());
        approve();
        assert_eq!(installed().unwrap().theme_css(), Some(b"body{}".as_slice()));
        let reopened = Store::open(dir.path()).unwrap();
        assert_eq!(reopened.source("theme").cloned().map(|source| source == origin), Some(true));

        assert!(matches!(
            finish_selection(mock_fetch(OTHER, "2.0.0", b"html{}").unwrap(), Source::Git(OTHER.into())),
            Err("Plugin origin changed")
        ));
        assert!(REVIEW.with_borrow(Option::is_none));

        let stage_update = || {
            finish_selection(mock_fetch(URL, "2.0.0", b"html{}").unwrap(), origin.clone()).unwrap();
        };
        stage_update();
        REVIEW.take();
        assert_eq!(installed().unwrap().theme_css(), Some(b"body{}".as_slice()));
        stage_update();
        approve();
        assert_eq!(installed().unwrap().theme_css(), Some(b"html{}".as_slice()));
        STORE.with_borrow_mut(|store| store.as_mut().unwrap().revoke("theme").unwrap());
        assert!(installed().is_none());
        assert!(Store::open(dir.path()).unwrap().source("theme").is_none());
        STORE.take();
    }
}
