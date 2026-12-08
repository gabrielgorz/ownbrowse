#[path = "plugin_host.rs"]
mod plugin_host;
use crate::{assets, policy::*, spaces::{NormalSpace, NormalSpaceId, NormalSpaces, Pin, Tab}};
use cef::{wrapper::message_router::*, *};
use serde::{Deserialize, Serialize};
use std::{cell::{Cell, RefCell}, path::PathBuf, rc::Rc, sync::{Arc, Mutex}};
#[cfg(feature = "native-vault")]
use crate::vault_integration as vault;
type ImportResult = Result<Option<crate::bookmark_import::Preview>, crate::bookmark_import::ImportError>;
type PermissionRoute = (Rc<crate::permissions::State>, PermissionHandler);

thread_local! {
    pub static UI_DIR: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
    pub static FAVORITES: RefCell<Option<serde_json::Value>> = const { RefCell::new(None) };
    pub static FAVORITES_COPY: RefCell<Option<(PathBuf, PathBuf)>> = const { RefCell::new(None) };
    pub static SESSION: RefCell<Option<serde_json::Value>> = const { RefCell::new(None) };
    pub static HISTORY: RefCell<Option<crate::history::History>> = const { RefCell::new(None) };
    pub static DATA_DIR: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
    pub static PREFERENCES: RefCell<crate::preferences::Preferences> = RefCell::new(crate::preferences::Preferences::default());
    pub static NOTES: RefCell<crate::notes::Notes> = RefCell::new(crate::notes::Notes::default());
    pub static ARCHIVE: RefCell<crate::archive::Archive> = RefCell::new(crate::archive::Archive::default());
    static DOWNLOADS: crate::downloads::Downloads = crate::downloads::Downloads::default();
    static TERMINAL: RefCell<Option<(String, crate::terminal::Terminal)>> = const { RefCell::new(None) };
    static TERMINAL_TEXT: RefCell<String> = const { RefCell::new(String::new()) };
    static UPDATE: RefCell<crate::update_host::Update> = const { RefCell::new(crate::update_host::Update::new()) };
    static AGENT: RefCell<Option<crate::agent_bridge::AgentBridge>> = const { RefCell::new(None) };
    static IMPORT_PICK: RefCell<Option<std::sync::mpsc::Receiver<ImportResult>>> = const { RefCell::new(None) };
    static IMPORT_PREVIEW: RefCell<Option<crate::bookmark_import::Preview>> = const { RefCell::new(None) };
    #[cfg(feature = "native-vault")]
    static VAULT: RefCell<Option<vault::Integration>> = const { RefCell::new(None) };
    #[cfg(feature = "native-vault")]
    static VAULT_PROMPT: Cell<bool> = const { Cell::new(false) };
    #[cfg(feature = "native-vault")]
    static VAULT_SELECTION: Cell<u64> = const { Cell::new(0) };
    #[cfg(feature = "native-vault")]
    static VAULT_RENDERER: vault::Renderer = vault::Renderer::default();
    static LAB: RefCell<Option<Lab>> = const { RefCell::new(None) };
    static BROWSERS: Cell<usize> = const { Cell::new(0) };
    static INCOMING_URLS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    static DESTROYED: Cell<bool> = const { Cell::new(false) };
    static STATUS: Cell<i32> = const { Cell::new(0) };
}

#[derive(Default, Serialize)]
struct State {
    tab: usize,
    split: bool,
    urls: Vec<String>,
    private_tabs: Vec<bool>,
    pinned_tabs: Vec<bool>,
}

const MAX_TABS: usize = 16;

impl State {
    fn select(&mut self, tab: usize) -> Result<(), &'static str> {
        if tab >= self.urls.len() { return Err("Invalid tab"); }
        self.tab = tab;
        // Split shows only the first two slots. Switching outside the pair exits it.
        self.split &= tab < 2;
        Ok(())
    }

    fn set_split(&mut self, enabled: bool) -> Result<(), &'static str> {
        if enabled {
            if self.urls.len() < 2 { return Err("Split requires two tabs"); }
            if self.private_tabs.iter().take(2).any(|private| *private) { return Err("Private tabs cannot be split"); }
            if self.tab >= 2 { self.tab = 0; }
        }
        self.split = enabled;
        Ok(())
    }

    fn set_tab_pinned(&mut self, tab: usize, pinned: bool, web_page: bool) -> Result<(), &'static str> {
        if self.private_tabs.get(tab) != Some(&false) || (pinned && !web_page) {
            return Err("Only normal web tabs can be pinned");
        }
        *self.pinned_tabs.get_mut(tab).ok_or("Invalid tab")? = pinned;
        Ok(())
    }

    fn close_tab(&mut self, tab: usize) -> Result<(), &'static str> {
        if tab >= self.urls.len() { return Err("Invalid tab"); }
        if self.urls.len() == 1 { return Err("Cannot close the last tab"); }
        self.urls.remove(tab);
        if tab < self.private_tabs.len() { self.private_tabs.remove(tab); }
        if tab < self.pinned_tabs.len() { self.pinned_tabs.remove(tab); }
        // Closing exits split. Keep the active view or select the nearest surviving tab.
        self.split = false;
        self.tab = (self.tab - usize::from(tab < self.tab)).min(self.urls.len() - 1);
        Ok(())
    }
}

#[derive(Default, Serialize)]
struct NavigationState {
    url: String,
    title: String,
    back: bool,
    forward: bool,
    zoom: Option<f64>,
}

#[derive(Serialize)]
struct ShellState<'a> {
    plugin_panel: Option<String>,
    plugin_notice: String,
    #[serde(flatten)]
    state: &'a State,
    navigation: Vec<NavigationState>,
    active_space: i64,
    spaces: Vec<SpaceInfo>,
    favorites_writable: bool,
}

#[derive(Clone, Serialize)]
struct SpaceInfo {
    id: i64,
    name: String,
    color: String,
    private: bool,
}

enum PageCommand {
    Load(Frame, CefString),
    Back(Browser),
    Forward(Browser),
    Reload(Browser),
    Find(Browser, String, bool, bool),
    StopFind(Browser),
    Zoom(Browser, i32),
    Print(Browser),
}

impl PageCommand {
    fn run(self) -> Result<(), &'static str> {
        match self {
            Self::Load(frame, url) => frame.load_url(Some(&url)),
            Self::Back(browser) => browser.go_back(),
            Self::Forward(browser) => browser.go_forward(),
            Self::Reload(browser) => browser.reload(),
            Self::Find(browser, text, forward, next) => crate::page_tools::find(&browser, &text, forward, next)?,
            Self::StopFind(browser) => crate::page_tools::stop_find(&browser),
            Self::Zoom(browser, step) => { crate::page_tools::zoom(&browser, step)?; }
            Self::Print(browser) => browser.host().ok_or("Page view unavailable")?.print(),
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", content = "payload", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Plugin(plugin_host::Request),
    State {},
    PaletteOpen { from_page: bool },
    PaletteClose { restore: bool },
    VaultState {},
    VaultSave {},
    VaultFill {},
    Favorites {},
    FavoriteIcon { url: String },
    ApproveBoost { name: String, url: String, css: String },
    RevokeBoost { name: String, url: String },
    ImportFavorites {},
    ImportFavoritesStatus {},
    ConfirmImportFavorites {},
    CancelImportFavorites {},
    FavoriteEdit(crate::favorites::Edit),
    Sessions {},
    SaveSession {},
    RestoreSession { space: i64 },
    CreateSpace { name: String, private: bool },
    SwitchSpace { space: i64 },
    DeleteSpace { space: i64 },
    TerminalState {},
    TerminalProfiles {},
    TerminalApprove { profile: String },
    TerminalRevoke { profile: String },
    TerminalOpen { profile: String },
    TerminalWrite { text: String },
    TerminalClose {},
    UpdateCheck {},
    UpdateDownload {},
    UpdatePoll {},
    UpdateReveal {},
    AgentAvailable {},
    AgentState {},
    AgentPrepare {},
    AgentApprove { token: String },
    AgentAsk { text: String },
    AgentCancel {},
    AgentUndo { change: String },
    AgentTake { id: u64 },
    History { query: String },
    ClearHistory {},
    Downloads {},
    CancelDownload { id: u32 },
    ShowDownload { id: u32 },
    Permissions {},
    AnswerPermission(crate::permissions::Answer),
    SitePermissions {},
    RevokeSitePermissions { origin: String },
    Preferences {},
    SetPreferences(crate::preferences::Preferences),
    Note {},
    SetNote { url: String, text: String },
    ReopenTab {},
    Navigate { url: String },
    Search { query: String },
    Back {},
    Forward {},
    Reload {},
    Find { text: String, forward: bool, next: bool },
    StopFind {},
    Zoom { step: i32 },
    Print {},
    NewTab {},
    NewPrivateTab {},
    CloseTab { tab: usize },
    SetTabPinned { tab: usize, pinned: bool },
    Select { tab: usize },
    Split { enabled: bool },
    Area(ContentArea),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ContentArea {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl ContentArea {
    fn valid(&self) -> bool {
        let signed = f64::from(i32::MIN)..=f64::from(i32::MAX);
        self.width >= 0.0 && self.height >= 0.0
            && [self.x, self.y, self.width, self.height].into_iter().all(|v| signed.contains(&v))
    }

    fn clipped(&self, width: i32, height: i32) -> Rect {
        let edge = |value: f64, limit| value.clamp(0.0, f64::from(limit)).round() as i32;
        let x = edge(self.x, width);
        let y = edge(self.y, height);
        // Add edges before narrowing to CEF's integer coordinates.
        Rect { x, y, width: edge(self.x + self.width, width) - x,
            height: edge(self.y + self.height, height) - y }
    }
}

struct LiveSpace {
    info: SpaceInfo,
    context: RequestContext,
    permissions: PermissionRoute,
    downloads: crate::downloads::Downloads,
    views: Vec<BrowserView>,
    panes: Vec<OverlayController>,
    tab_permissions: Vec<Rc<crate::permissions::State>>,
    tab_downloads: Vec<crate::downloads::Downloads>,
    suspended: Vec<Option<Pin>>,
    state: State,
}

const DELETED_CACHE: &str = ".ownbrowse-deleted";

fn unused_space_id(first: i64, root: Option<&std::path::Path>) -> Result<i64, &'static str> {
    for id in first..=(1_i64 << 53) - 1 {
        let Some(root) = root else { return Ok(id) };
        match std::fs::symlink_metadata(root.join("chromium").join(format!("space-{id}"))) {
            Ok(_) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(id),
            Err(_) => return Err("Cannot inspect space cache"),
        }
    }
    Err("Space ID limit reached")
}

fn prune_deleted_caches(root: &std::path::Path, saved: Option<&NormalSpaces>) -> std::io::Result<()> {
    // Only after CEF holds the profile lock, before opening any space contexts.
    for entry in std::fs::read_dir(root.join("chromium"))? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(id) = name.strip_prefix("space-").and_then(|text| text.parse::<i64>().ok()) else { continue };
        if name != format!("space-{id}") || !entry.file_type()?.is_dir()
            || saved.is_some_and(|saved| saved.spaces.iter().any(|space| space.id.0 == id)) {
            continue;
        }
        match std::fs::symlink_metadata(entry.path().join(DELETED_CACHE)) {
            Ok(marker) if marker.is_file() => std::fs::remove_dir_all(entry.path())?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err(std::io::Error::other("Invalid deleted space cache marker")),
        }
    }
    Ok(())
}

wrap_task! {
    struct ContextReadyTask { run: Rc<RefCell<Option<Box<dyn FnOnce()>>>> }
    impl Task {
        fn execute(&self) {
            if let Some(run) = self.run.borrow_mut().take() { run(); }
        }
    }
}

wrap_request_context_handler! {
    struct ContextReady { task: Task }
    impl RequestContextHandler {
        fn on_request_context_initialized(&self, _context: Option<&mut RequestContext>) {
            // An in-memory context can notify inline, before the creating Lab call returns.
            post_task(ThreadId::UI, Some(&mut self.task.clone()));
        }
    }
}

impl LiveSpace {
    fn new(space: NormalSpace, private: bool, empty_tabs: usize, ready: Option<Box<dyn FnOnce()>>) -> Option<Self> {
        let mut settings = RequestContextSettings::default();
        if !private && let Some(root) = DATA_DIR.with_borrow(Clone::clone) {
            let path = root.join("chromium").join(format!("space-{}", space.id.0));
            crate::private_dir(&path).ok()?;
            settings.cache_path = path.to_str()?.into();
        }
        let run = Rc::new(RefCell::new(None));
        let mut handler = ready.as_ref().map(|_| ContextReady::new(ContextReadyTask::new(run.clone())));
        let context = request_context_create_context(Some(&settings), handler.as_mut())?;
        let permissions = crate::permissions::State::for_context(context.clone(), private)?;
        *run.borrow_mut() = ready;
        let downloads = if private { crate::downloads::Downloads::default() } else { DOWNLOADS.with(Clone::clone) };
        let mut state = State::default();
        let mut suspended = Vec::new();
        for (page, pinned, active) in space.pinned_tabs.into_iter().map(|pin| (pin, true, false))
            .chain(space.tabs.into_iter().map(|tab| (Pin { url: tab.url, title: tab.title }, false, tab.active))) {
            if active { state.tab = state.urls.len(); }
            state.urls.push(page.url.clone());
            state.pinned_tabs.push(pinned);
            suspended.push(Some(page));
        }
        if state.urls.is_empty() {
            state.urls.resize(empty_tabs, String::new());
            state.pinned_tabs.resize(empty_tabs, false);
            suspended.resize(empty_tabs, None);
        }
        state.private_tabs.resize(state.urls.len(), private);
        Some(Self {
            info: SpaceInfo { id: space.id.0, name: space.name, color: space.color, private },
            tab_permissions: vec![permissions.0.clone(); state.urls.len()],
            tab_downloads: vec![downloads.clone(); state.urls.len()],
            context, permissions, downloads, views: Vec::new(), panes: Vec::new(), suspended, state,
        })
    }

    fn attach(&mut self, window: &Window) -> Result<(), &'static str> {
        while self.views.len() < self.state.urls.len() {
            let (view, pane) = self.make_tab(window)?;
            self.views.push(view);
            self.panes.push(pane);
        }
        Ok(())
    }

    fn make_tab(&mut self, window: &Window) -> Result<(BrowserView, OverlayController), &'static str> {
        let view = site_view(&mut self.context, self.info.private, &self.permissions, self.downloads.clone())
            .ok_or("Cannot create tab view")?;
        let pane = window.add_overlay_view(Some(&mut View::from(&view)), DockingMode::CUSTOM, 1)
            .ok_or("Cannot attach tab view")?;
        pane.set_visible(0);
        Ok((view, pane))
    }

    fn content_browser(&self, tab: usize) -> Option<Browser> {
        self.views.get(tab)?.browser()
    }

    fn new_tab(&mut self, window: &Window) -> Result<(), &'static str> {
        if self.state.urls.len() >= MAX_TABS { return Err("Tab limit reached"); }
        let (view, pane) = self.make_tab(window)?;
        self.views.push(view);
        self.panes.push(pane);
        self.state.tab = self.state.urls.len();
        self.state.urls.push(String::new());
        self.state.private_tabs.push(self.info.private);
        self.state.pinned_tabs.push(false);
        self.tab_permissions.push(self.permissions.0.clone());
        self.tab_downloads.push(self.downloads.clone());
        self.suspended.push(None);
        self.state.split = false;
        Ok(())
    }

    fn snapshot(&self) -> NormalSpace {
        debug_assert!(!self.info.private);
        let mut pinned_tabs = Vec::new();
        let mut tabs = Vec::new();
        for (index, saved) in self.suspended.iter().enumerate() {
            let page = saved.clone().or_else(|| {
                let browser = self.content_browser(index)?;
                let frame = browser.main_frame()?;
                let url = web_url(&CefString::from(&frame.url()).to_string())
                    .or_else(|| web_url(&self.state.urls[index]))?;
                let title = browser.host().and_then(|host| host.visible_navigation_entry())
                    .map(|entry| CefString::from(&entry.title()).to_string()).unwrap_or_default();
                let mut length = 0;
                let title = title.chars().take_while(|ch| {
                    length += ch.len_utf16();
                    length <= 200
                }).collect();
                Some(Pin { url, title })
            });
            if let Some(page) = page {
                if self.state.pinned_tabs[index] {
                    pinned_tabs.push(page);
                } else {
                    tabs.push(Tab { url: page.url, title: page.title, active: index == self.state.tab });
                }
            }
        }
        NormalSpace { id: NormalSpaceId(self.info.id), name: self.info.name.clone(),
            color: self.info.color.clone(), pinned_tabs, tabs }
    }

    fn wake(&mut self, tab: usize) -> Result<Option<PageCommand>, &'static str> {
        let Some(page) = self.suspended.get(tab).and_then(Option::as_ref) else { return Ok(None) };
        let frame = self.content_browser(tab).and_then(|browser| browser.main_frame()).ok_or("Page view unavailable")?;
        let url = CefString::from(page.url.as_str());
        self.suspended[tab] = None;
        Ok(Some(PageCommand::Load(frame, url)))
    }
}

struct Lab {
    shell: BrowserView,
    palette_open: bool,
    palette_page: Option<i32>,
    active: LiveSpace,
    inactive: Vec<LiveSpace>,
    pending_space: Option<LiveSpace>,
    last_normal: NormalSpaceId,
    next_id: i64,
    favorites_writable: bool,
    area: Option<ContentArea>,
    favorites: Option<serde_json::Value>,
    favorites_copy: Option<(PathBuf, PathBuf)>,
    session: Option<serde_json::Value>,
}

pub(crate) fn has_favorite_origin(site: &str) -> bool {
    LAB.with(|slot| slot.try_borrow().ok().is_some_and(|lab| lab.as_ref()
        .and_then(|lab| lab.favorites.as_ref()).and_then(|v| v["items"].as_array())
        .is_some_and(|items| items.iter().filter_map(|item| item["url"].as_str())
            .any(|raw| url::Url::parse(raw).is_ok_and(|url| url.origin().ascii_serialization() == site)))))
}

impl Lab {
    fn window(&self) -> Option<Window> {
        View::from(&self.shell).window()
    }

    fn content_browser(&self, tab: usize) -> Option<Browser> {
        self.active.content_browser(tab)
    }

    fn live_url(&self, tab: usize) -> Option<String> {
        let frame = self.content_browser(tab)?.main_frame()?;
        web_url(&CefString::from(&frame.url()).to_string())
    }

    fn live_spaces(&self) -> impl Iterator<Item = &LiveSpace> {
        std::iter::once(&self.active).chain(&self.inactive)
    }

    fn check_slots(&self, count: usize) -> Result<(), &'static str> {
        if self.live_spaces().map(|space| space.state.urls.len()).sum::<usize>()
            + usize::from(self.pending_space.is_some()) + count > 200 {
            return Err("Total tab limit reached");
        }
        Ok(())
    }

    fn new_tab(&mut self) -> Result<(), &'static str> {
        self.check_slots(1)?;
        let window = self.window().ok_or("Window unavailable")?;
        self.active.new_tab(&window)
    }

    fn prepare_space(&mut self, name: &str, private: bool, ready: Option<Box<dyn FnOnce()>>) -> Result<(), &'static str> {
        if self.pending_space.is_some() { return Err("A space is opening"); }
        if self.inactive.len() >= 19 { return Err("Space limit reached"); }
        self.check_slots(1)?;
        let name = name.trim();
        if name.is_empty() || name.encode_utf16().count() > 40 || name.chars().any(char::is_control) {
            return Err("Invalid space name");
        }
        let id = DATA_DIR.with_borrow(|root| unused_space_id(self.next_id, root.as_deref()))?;
        self.pending_space = Some(LiveSpace::new(crate::spaces::empty(id, name), private, 1, ready)
            .ok_or("Cannot create space context")?);
        self.next_id = id + 1;
        Ok(())
    }

    fn activate_prepared_space(&mut self) -> Result<(), &'static str> {
        let mut space = self.pending_space.take().ok_or("Space unavailable")?;
        let window = self.window().ok_or("Window unavailable")?;
        space.attach(&window)?;
        self.activate(space);
        Ok(())
    }

    fn activate(&mut self, space: LiveSpace) {
        for pane in &self.active.panes { pane.set_visible(0); }
        if !space.info.private { self.last_normal = NormalSpaceId(space.info.id); }
        self.inactive.push(std::mem::replace(&mut self.active, space));
    }

    fn switch_space(&mut self, id: i64) -> Result<Option<PageCommand>, &'static str> {
        if self.active.info.id == id { return Ok(None); }
        let index = self.inactive.iter().position(|space| space.info.id == id).ok_or("Unknown space")?;
        let window = self.window().ok_or("Window unavailable")?;
        let space = &mut self.inactive[index];
        space.attach(&window)?;
        let navigation = space.wake(space.state.tab)?;
        let space = self.inactive.remove(index);
        self.activate(space);
        Ok(navigation)
    }

    fn delete_space(&mut self, id: i64) -> Result<(LiveSpace, Option<PageCommand>), &'static str> {
        let target = self.live_spaces().find(|space| space.info.id == id).ok_or("Unknown space")?;
        let private = target.info.private;
        let replacement = if self.last_normal.0 != id {
            Some(self.last_normal.0)
        } else {
            self.live_spaces().find(|space| !space.info.private && space.info.id != id).map(|space| space.info.id)
        };
        if !private && replacement.is_none() { return Err("Cannot delete the last normal space"); }
        if !private && DATA_DIR.with_borrow(Option::is_some) {
            if id == self.active.info.id {
                let window = self.window().ok_or("Window unavailable")?;
                let fallback = self.inactive.iter_mut()
                    .find(|space| Some(space.info.id) == replacement).ok_or("Unknown space")?;
                fallback.attach(&window)?;
            }
            let mut snapshot = self.normal_snapshot();
            snapshot.spaces.retain(|space| space.id.0 != id);
            snapshot.active_space = NormalSpaceId(replacement.expect("remaining normal space"));
            DATA_DIR.with_borrow(|dir| {
                let root = dir.as_ref().expect("data root");
                // Chromium still owns open files here until the context shuts down.
                let marker = root.join("chromium").join(format!("space-{id}")).join(DELETED_CACHE);
                match std::fs::File::create_new(marker) {
                    Ok(_) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(error) => return Err(error),
                }
                crate::spaces::save(root, &snapshot)
            }).map_err(|_| "Cannot save space deletion")?;
        }
        let navigation = if id == self.active.info.id {
            self.switch_space(replacement.ok_or("No normal space available")?)?
        } else { None };
        if self.last_normal.0 == id {
            self.last_normal = NormalSpaceId(replacement.expect("remaining normal space"));
        }
        let index = self.inactive.iter().position(|space| space.info.id == id).expect("inactive space");
        Ok((self.inactive.remove(index), navigation))
    }

    fn normal_snapshot(&self) -> NormalSpaces {
        let mut spaces: Vec<_> = self.live_spaces().filter(|space| !space.info.private).map(LiveSpace::snapshot).collect();
        spaces.sort_by_key(|space| space.id.0);
        NormalSpaces { active_space: self.last_normal, spaces }
    }

    fn persist_spaces(&self) -> std::io::Result<()> {
        DATA_DIR.with_borrow(|dir| {
            if let Some(dir) = dir { crate::spaces::save(dir, &self.normal_snapshot())?; }
            Ok(())
        })
    }

    fn save_session(&mut self) -> Result<String, &'static str> {
        if DATA_DIR.with_borrow(Option::is_none) { return Err("Select a dedicated CEF data directory first"); }
        self.persist_spaces().map_err(|_| "Cannot save session")?;
        let snapshot = crate::spaces::snapshot(&self.normal_snapshot());
        let reply = serde_json::to_string(&snapshot).map_err(|_| "Cannot encode session")?;
        self.session = Some(snapshot);
        Ok(reply)
    }

    fn restore_session(&mut self, space_id: i64) -> Result<Option<PageCommand>, &'static str> {
        if self.active.info.private { return Err("Cannot restore into a private space"); }
        let saved = self.session.clone().ok_or("No session is available")?;
        let saved: crate::spaces::NormalSpaces = serde_json::from_value(saved).map_err(|_| "Invalid saved space")?;
        let space = saved.spaces.into_iter().find(|space| space.id.0 == space_id).ok_or("Unknown saved space")?;
        let urls: Vec<_> = space.pinned_tabs.into_iter().map(|pin| (pin, true, false))
            .chain(space.tabs.into_iter().map(|tab| (crate::spaces::Pin { url: tab.url, title: tab.title }, false, tab.active))).collect();
        if urls.is_empty() { return Err("The saved space has no open pages"); }
        if self.active.state.urls.len() + urls.len() > MAX_TABS { return Err("The saved space exceeds the remaining tab slots"); }
        if urls.iter().any(|(page, _, _)| web_url(&page.url).is_none()) { return Err("Invalid saved URL"); }
        self.check_slots(urls.len())?;
        let active = urls.iter().position(|(_, _, active)| *active).unwrap_or(0);
        let window = self.window().ok_or("Window unavailable")?;
        let mut tabs: Vec<(BrowserView, OverlayController, crate::spaces::Pin, bool)> = Vec::new();
        for (page, pinned, _) in urls {
            let Ok((view, pane)) = self.active.make_tab(&window) else {
                for (_, pane, _, _) in tabs { pane.destroy(); }
                return Err("Cannot restore tab view");
            };
            tabs.push((view, pane, page, pinned));
        }
        let index = self.active.state.urls.len() + active;
        for (view, pane, page, pinned) in tabs {
            self.active.views.push(view);
            self.active.panes.push(pane);
            self.active.state.urls.push(page.url.clone());
            self.active.state.private_tabs.push(false);
            self.active.state.pinned_tabs.push(pinned);
            self.active.tab_permissions.push(self.active.permissions.0.clone());
            self.active.tab_downloads.push(self.active.downloads.clone());
            self.active.suspended.push(Some(page));
        }
        self.active.state.split = false;
        self.active.state.select(index)?;
        self.active.wake(index)
    }

    fn shell_state(&self) -> Result<String, &'static str> {
        let navigation = (0..self.active.state.urls.len()).map(|tab| {
            let Some(browser) = self.content_browser(tab) else { return NavigationState::default() };
            let url = browser.main_frame()
                .and_then(|frame| web_url(&CefString::from(&frame.url()).to_string()))
                .unwrap_or_default();
            let zoom = browser.host().map(|host| 1.2_f64.powf(host.zoom_level())).filter(|value| value.is_finite());
            let title = browser.host().and_then(|host| host.visible_navigation_entry())
                .filter(|entry| web_url(&CefString::from(&entry.url()).to_string()).as_ref() == Some(&url))
                .map(|entry| CefString::from(&entry.title()).to_string().chars().take(256).collect())
                .unwrap_or_default();
            NavigationState { url, title, back: browser.can_go_back() != 0, forward: browser.can_go_forward() != 0, zoom }
        }).collect();
        let mut spaces: Vec<_> = self.live_spaces().map(|space| space.info.clone()).collect();
        spaces.sort_by_key(|space| space.id);
        serde_json::to_string(&ShellState { plugin_panel: plugin_host::panel_name(), plugin_notice: plugin_host::notice(), state: &self.active.state, navigation, active_space: self.active.info.id,
            spaces, favorites_writable: self.favorites_writable && !self.active.info.private }).map_err(|_| "Cannot encode state")
    }

    fn layout(&self, window: &Window) {
        let bounds = window.client_area_bounds_in_screen();
        let (width, height) = (bounds.width.max(0), bounds.height.max(0));
        let header = 88.min(height);
        let area = self.area.as_ref().map_or(
            Rect { x: 0, y: header, width, height: height - header },
            |area| area.clipped(width, height),
        );
        let area = if self.palette_open { Rect::default() } else { area };
        let panel = plugin_host::layout(&area);
        let left = if self.active.state.split { area.width / 2 } else { area.width };
        for (tab, pane) in self.active.panes.iter().enumerate() {
            let offset = if self.active.state.split && tab == 1 { left } else { 0 };
            let width = if self.active.state.split && tab == 1 { area.width - left } else { left };
            let has_area = width > 0 && area.height > 0;
            if has_area {
                pane.set_bounds(Some(&Rect { x: area.x + offset, y: area.y, width, height: area.height }));
            }
            pane.set_visible(i32::from(!panel && has_area && !self.active.state.urls[tab].is_empty() && (if self.active.state.split { tab < 2 } else { self.active.state.tab == tab })));
        }
    }
}

pub fn exit_status() -> i32 { STATUS.get() }

#[cfg(target_os = "macos")]
pub fn close_window() {
    let window = LAB.with_borrow(|lab| lab.as_ref().and_then(|lab| lab.window()));
    if let Some(window) = window { window.close(); }
}

struct Query;

fn shell_action(browser: Option<Browser>, frame: Option<Frame>, request: &str) -> Result<Action, &'static str> {
    let (Some(browser), Some(frame)) = (browser, frame) else { return Err("Unexpected sender") };
    if !actual_shell_sender(&browser, &frame) { return Err("Unexpected sender"); }
    if request.len() > 128 * 1024 { return Err("Request too large"); }
    let action = serde_json::from_str::<Action>(request).map_err(|_| "Unknown action or invalid payload")?;
    if request.len() > 8192 && !matches!(action, Action::SetNote { .. } | Action::ApproveBoost { .. }) {
        return Err("Request too large");
    }
    Ok(action)
}

fn command(action: Action) -> Result<String, &'static str> {
    if let Action::Plugin(request) = action { return plugin_host::handle(request); }
    if matches!(action, Action::SwitchSpace{..} | Action::CreateSpace{..} | Action::NewPrivateTab{} | Action::DeleteSpace{..}) {
        plugin_host::clear();
    } else if matches!(action, Action::Select{..} | Action::NewTab{} | Action::CloseTab{..} | Action::Navigate{..} | Action::Search{..} | Action::Split{..}) {
        plugin_host::close_panel();
    }
    match action {
        Action::VaultState {} => return Ok(format!(r#"{{"available":{}}}"#, vault_available())),
        Action::VaultSave {} | Action::VaultFill {} =>
            return Ok(format!(r#"{{"accepted":{}}}"#, request_vault(matches!(action, Action::VaultSave {})))),
        _ => {}
    }
    #[cfg(feature = "native-vault")]
    let previous_vault_browser = active_vault_browser().map(|browser| browser.identifier());
    let mut navigation = None;
    let mut second_navigation = None;
    let mut closed = None;
    let mut deleted = None;
    let mut answer = None;
    let response = LAB.with_borrow_mut(|lab| {
        let lab = lab.as_mut().ok_or("Window unavailable")?;
        let save_normal = !lab.active.info.private && matches!(action,
            Action::CloseTab { .. } | Action::RestoreSession { .. } | Action::ReopenTab {} |
            Action::Select { .. } | Action::Split { .. } | Action::SetTabPinned { .. });
        let previous_normal = lab.last_normal;
        let mut save_metadata = false;
        match action {
            Action::State {} => return lab.shell_state(),
            Action::PaletteOpen { from_page } => {
                if !lab.palette_open {
                    if from_page {
                        let tab = lab.active.views.iter().enumerate().position(|(tab, view)|
                            lab.active.panes[tab].is_visible() != 0 && view.browser().is_some_and(|b| Some(b.identifier()) == lab.palette_page)
                        ).ok_or("Command bar source is no longer visible")?;
                        lab.active.state.select(tab)?;
                    } else {
                        lab.palette_page = None;
                    }
                    lab.palette_open = true;
                    lab.shell.request_focus();
                }
            }
            Action::PaletteClose { restore } => {
                lab.palette_open = false;
                if let Some(window) = lab.window() { lab.layout(&window); }
                let origin = lab.palette_page.take();
                if restore && let Some(id) = origin {
                    for (view, pane) in lab.active.views.iter().zip(&lab.active.panes) {
                        if pane.is_visible() != 0 && view.browser().is_some_and(|b| b.identifier() == id) {
                            view.request_focus();
                            return Ok("true".into());
                        }
                    }
                }
                return Ok("false".into());
            }
            Action::Plugin(_) => unreachable!(),
            Action::VaultState {} | Action::VaultSave {} | Action::VaultFill {} => unreachable!(),
            Action::FavoriteIcon { url } => {
                let known = lab.favorites.as_ref().and_then(|v| v["items"].as_array())
                    .is_some_and(|items| items.iter().any(|item| item["url"].as_str() == Some(&url)));
                if !known { return Ok("null".into()); }
                let icon = DATA_DIR.with_borrow(|dir| dir.as_ref().and_then(|dir| crate::favicons::read(dir, &url)));
                return serde_json::to_string(&icon).map_err(|_| "Cannot encode favorite icon");
            }
            Action::Favorites {} => {
                return serde_json::to_string(&lab.favorites).map_err(|_| "Cannot encode favorites");
            }
            Action::ApproveBoost { ref name, ref url, .. } | Action::RevokeBoost { ref name, ref url } => {
                let tab = lab.active.state.tab;
                if lab.active.state.private_tabs[tab] || lab.live_url(tab).as_ref() != Some(url) {
                    return Err("Boost requires the reviewed normal page");
                }
                let root = DATA_DIR.with_borrow(Clone::clone).ok_or("Select a dedicated CEF data directory first")?;
                let mut store = crate::boosts::Store::profile(&root).map_err(|_| "Cannot open boosts")?;
                if let Action::ApproveBoost { ref css, .. } = action {
                    let parsed = url::Url::parse(url).map_err(|_| "Invalid boost page")?;
                    let host = parsed.host_str().ok_or("Invalid boost page")?;
                    let proposal = crate::boosts::Proposal::new(name, &[host], css).map_err(|_| "Unsupported boost CSS")?;
                    store.approve(&proposal, url).map_err(|_| "Cannot save boost")?;
                } else {
                    store.revoke(name, url).map_err(|_| "Cannot revoke boost")?;
                }
                navigation = Some(PageCommand::Reload(lab.content_browser(tab).ok_or("Page view unavailable")?));
                return Ok("null".into());
            }
            Action::CancelImportFavorites {} => {
                IMPORT_PICK.with_borrow_mut(|slot| { slot.take(); });
                IMPORT_PREVIEW.with_borrow_mut(|slot| { slot.take(); });
                return Ok("null".into());
            }
            Action::ImportFavorites {} | Action::ImportFavoritesStatus {} | Action::ConfirmImportFavorites {} => {
                if lab.active.state.private_tabs[lab.active.state.tab] || std::env::var_os("OWNBROWSE_CEF_FAVORITES").is_some() {
                    return Err("Import unavailable in this context");
                }
                let dir = DATA_DIR.with_borrow(Clone::clone).ok_or("Select a dedicated CEF data directory first")?;
                match action {
                    Action::ImportFavorites {} => {
                        if IMPORT_PICK.with_borrow(Option::is_some) || IMPORT_PREVIEW.with_borrow(Option::is_some) {
                            return Err("An import is already open");
                        }
                        let host = lab.shell.browser().and_then(|browser| browser.host()).ok_or("Shell unavailable")?;
                        let (tx, rx) = std::sync::mpsc::channel();
                        IMPORT_PICK.with_borrow_mut(|slot| *slot = Some(rx));
                        crate::bookmark_import::pick(&host, move |result| { let _ = tx.send(result); });
                        return Ok("null".into());
                    }
                    Action::ImportFavoritesStatus {} => {
                        let result = IMPORT_PICK.with_borrow(|slot| slot.as_ref().map(|rx| rx.try_recv()));
                        match result {
                            Some(Err(std::sync::mpsc::TryRecvError::Empty)) => return Ok(r#"{"pending":true}"#.into()),
                            _ => IMPORT_PICK.with_borrow_mut(|slot| { slot.take(); }),
                        }
                        if let Some(Ok(Ok(Some(preview)))) = result {
                            IMPORT_PREVIEW.with_borrow_mut(|slot| *slot = Some(preview));
                        } else if matches!(result, Some(Ok(Err(_)) | Err(_))) {
                            return Err("Cannot read the selected bookmarks export");
                        }
                        return IMPORT_PREVIEW.with_borrow(|slot| serde_json::to_string(&slot.as_ref()
                            .map(|preview| serde_json::json!({"count":preview.count(),"folderCount":preview.folder_count(),"sample":preview.sample()})))
                            .map_err(|_| "Cannot encode import preview"));
                    }
                    _ => {
                        let preview = IMPORT_PREVIEW.with_borrow_mut(Option::take).ok_or("No import to confirm")?;
                        lab.favorites = Some(preview.confirm(&dir).map_err(|_| "Cannot save imported favorites")?);
                        lab.favorites_writable = true;
                        return serde_json::to_string(&lab.favorites).map_err(|_| "Cannot encode favorites");
                    }
                }
            }
            Action::FavoriteEdit(edit) => {
                if lab.active.state.private_tabs.get(lab.active.state.tab) == Some(&true) { return Err("Private tabs cannot change favorites"); }
                let current = lab.favorites.as_ref().ok_or("No favorites snapshot")?;
                let added = match &edit {
                    crate::favorites::Edit::AddItem { url, .. } => Some(url.clone()),
                    _ => None,
                };
                let next = crate::favorites::apply(current, edit).map_err(|_| "Invalid favorite edit")?;
                if let Some((source, target)) = lab.favorites_copy.as_ref() {
                    crate::favorites::save_copy(source, target, &next).map_err(|_| "Cannot save favorite edit")?;
                } else if lab.favorites_writable && std::env::var_os("OWNBROWSE_CEF_FAVORITES").is_none() {
                    let dir = DATA_DIR.with_borrow(Clone::clone).ok_or("Favorites are read-only")?;
                    crate::favorites::save_local(&dir, &next).map_err(|_| "Cannot save favorite edit")?;
                } else {
                    return Err("Favorites are read-only");
                }
                lab.favorites = Some(next);
                if let Some(url) = added && lab.live_url(lab.active.state.tab).as_deref() == Some(&url)
                    && let Some(browser) = lab.content_browser(lab.active.state.tab) {
                    DATA_DIR.with_borrow(|dir| {
                        if let Some(dir) = dir { crate::favicons::cache(&browser, &url, dir); }
                    });
                }
                return serde_json::to_string(&lab.favorites).map_err(|_| "Cannot encode favorites");
            }
            Action::Sessions {} => {
                return serde_json::to_string(&lab.session).map_err(|_| "Cannot encode session");
            }
            Action::SaveSession {} => return lab.save_session(),
            Action::RestoreSession { space } => navigation = lab.restore_session(space)?,
            Action::CreateSpace { private, .. } => {
                lab.activate_prepared_space()?;
                save_metadata = !private;
            }
            Action::SwitchSpace { space } => navigation = lab.switch_space(space)?,
            Action::DeleteSpace { space } => {
                let (removed, wake) = lab.delete_space(space)?;
                deleted = Some(removed);
                navigation = wake;
            }
            Action::TerminalState {} | Action::TerminalProfiles {} | Action::TerminalApprove { .. }
            | Action::TerminalRevoke { .. } | Action::TerminalOpen { .. } | Action::TerminalWrite { .. } | Action::TerminalClose {} => {
                return terminal_action(action, lab.active.state.private_tabs[lab.active.state.tab]);
            }
            Action::UpdateCheck {} | Action::UpdateDownload {} | Action::UpdatePoll {} | Action::UpdateReveal {} => {
                if lab.active.info.private || std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_some() {
                    return Err("Updates unavailable in this context");
                }
                return UPDATE.with_borrow_mut(|update| {
                    match action {
                        Action::UpdatePoll {} => return serde_json::to_string(&update.poll()).map_err(|_| "Cannot read update state"),
                        Action::UpdateReveal {} => {
                            let root = DATA_DIR.with_borrow(Clone::clone).ok_or("No CEF data directory")?;
                            crate::update_host::Update::reveal(&root.join("updates")).map_err(|_| "Cannot open update folder")?;
                        }
                        Action::UpdateDownload {} => {
                            let root = DATA_DIR.with_borrow(Clone::clone).ok_or("Select a dedicated CEF data directory first")?;
                            let directory = root.join("updates");
                            match std::fs::create_dir(&directory) {
                                Ok(()) => {}
                                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                                Err(_) => return Err("Cannot create update directory"),
                            }
                            if !std::fs::symlink_metadata(&directory).is_ok_and(|meta| meta.is_dir()) {
                                return Err("Invalid update directory");
                            }
                            update.start(Some(directory)).map_err(|_| "Cannot download update")?;
                        }
                        _ => update.start(None).map_err(|_| "Cannot check updates")?,
                    }
                    Ok("null".into())
                });
            }
            Action::AgentAvailable {} | Action::AgentState {} | Action::AgentPrepare {} | Action::AgentApprove { .. } |
            Action::AgentAsk { .. } | Action::AgentCancel {} | Action::AgentUndo { .. } | Action::AgentTake { .. } => {
                return agent_action(action, lab.active.state.private_tabs[lab.active.state.tab]);
            }
            Action::History { query } => {
                return HISTORY.with_borrow(|history| {
                    let history = history.as_ref().ok_or("History unavailable")?;
                    serde_json::to_string(&history.search(&query)).map_err(|_| "Cannot encode history")
                });
            }
            Action::ClearHistory {} => {
                if lab.active.state.private_tabs[lab.active.state.tab] { return Err("Private tabs cannot clear history"); }
                return HISTORY.with_borrow_mut(|history| {
                    history.as_mut().ok_or("History unavailable")?.clear().map_err(|_| "Cannot clear history")?;
                    Ok("[]".into())
                });
            }
            Action::Downloads {} => {
                return serde_json::to_string(&lab.active.tab_downloads[lab.active.state.tab].snapshot()).map_err(|_| "Cannot encode downloads");
            }
            Action::ShowDownload { id } => {
                let folder = lab.active.tab_downloads[lab.active.state.tab].folder(id)
                    .ok_or("Download is not available")?;
                crate::update_host::Update::reveal(&folder).map_err(|_| "Cannot show downloaded file")?;
                return Ok("true".into());
            }
            Action::CancelDownload { id } => {
                let downloads = &lab.active.tab_downloads[lab.active.state.tab];
                if !downloads.cancel(id) { return Err("Download is not cancelable"); }
                return serde_json::to_string(&downloads.snapshot()).map_err(|_| "Cannot encode downloads");
            }
            Action::Permissions {} => {
                let browser = lab.content_browser(lab.active.state.tab).ok_or("Page view unavailable")?;
                let prompts: Vec<_> = lab.active.tab_permissions[lab.active.state.tab].poll().into_iter()
                    .filter(|prompt| prompt.browser == browser.identifier()).collect();
                return serde_json::to_string(&prompts).map_err(|_| "Cannot encode permissions");
            }
            Action::SitePermissions {} | Action::RevokeSitePermissions { .. } => {
                if lab.active.info.private { return Err("Site permission settings unavailable in private spaces"); }
                let site = lab.live_url(lab.active.state.tab).and_then(|raw| crate::permissions::site_origin(&raw))
                    .ok_or("No supported site in the active tab")?;
                let broker = &lab.active.tab_permissions[lab.active.state.tab];
                if let Action::RevokeSitePermissions { origin } = action {
                    if site != origin { return Err("The selected site changed"); }
                    broker.revoke(&site).map_err(|_| "Could not forget site permissions")?;
                    let url: CefString = site.as_str().into();
                    for kind in [ContentSettingTypes::MEDIASTREAM_CAMERA, ContentSettingTypes::MEDIASTREAM_MIC,
                        ContentSettingTypes::GEOLOCATION, ContentSettingTypes::NOTIFICATIONS,
                        ContentSettingTypes::CLIPBOARD_READ_WRITE, ContentSettingTypes::MIDI_SYSEX] {
                        lab.active.context.set_content_setting(Some(&url), Some(&url), kind, ContentSettingValues::DEFAULT);
                    }
                }
                return Ok(serde_json::json!({"origin":site,"count":broker.count(&site)}).to_string());
            }
            Action::AnswerPermission(payload) => {
                let browser = lab.content_browser(lab.active.state.tab).ok_or("Page view unavailable")?;
                answer = Some((lab.active.tab_permissions[lab.active.state.tab].clone(), browser.identifier(), payload));
                return Ok("true".into());
            }
            Action::Preferences {} => return PREFERENCES.with_borrow(|value|
                serde_json::to_string(value).map_err(|_| "Cannot encode preferences")),
            Action::SetPreferences(preferences) => {
                if !preferences.accepts() { return Err("Invalid preferences"); }
                DATA_DIR.with_borrow(|dir| -> Result<(), &'static str> {
                    if let Some(dir) = dir {
                        crate::preferences::update(dir, &preferences).map_err(|_| "Cannot save preferences")?;
                    }
                    Ok(())
                })?;
                let reply = serde_json::to_string(&preferences).map_err(|_| "Cannot encode preferences")?;
                let previous = PREFERENCES.with(|slot| slot.replace(preferences));
                if PREFERENCES.with_borrow(|p| previous.agent_provider != p.agent_provider) {
                    let _ = AGENT.with(|slot| slot.take());
                }
                return Ok(reply);
            }
            Action::Note {} | Action::SetNote { .. } => {
                if lab.active.state.private_tabs[lab.active.state.tab] { return Err("Notes unavailable in private tabs"); }
                let url = lab.live_url(lab.active.state.tab).ok_or("No page for a note")?;
                return NOTES.with_borrow_mut(|notes| {
                    if let Action::SetNote { url: expected, text } = action {
                        if url != expected { return Err("The page changed before saving the note"); }
                        notes.set(&url,&text).map_err(|_| "Cannot save note")?;
                    }
                    serde_json::to_string(&serde_json::json!({"url":url,"text":notes.get(&url).unwrap_or_default()}))
                        .map_err(|_| "Cannot encode note")
                });
            }
            Action::ReopenTab {} => {
                if lab.active.state.private_tabs[lab.active.state.tab] { return Err("Archive unavailable in private tabs"); }
                if lab.active.state.urls.len() >= MAX_TABS { return Err("Tab limit reached"); }
                let tab = ARCHIVE.with_borrow_mut(|archive| archive.reopen()).map_err(|_| "Cannot read closed tabs")?
                    .ok_or("No closed tab")?;
                let opened = (|| {
                    lab.check_slots(1)?;
                    let window = lab.window().ok_or("Window unavailable")?;
                    if lab.active.info.id == tab.space.0 {
                        return lab.active.new_tab(&window);
                    }
                    let index = lab.inactive.iter().position(|space| !space.info.private && space.info.id == tab.space.0)
                        .ok_or("The closed tab's space no longer exists")?;
                    let space = &mut lab.inactive[index];
                    space.attach(&window)?;
                    space.new_tab(&window)?;
                    let space = lab.inactive.remove(index);
                    lab.activate(space);
                    Ok(())
                })();
                if let Err(error) = opened {
                    let _ = ARCHIVE.with_borrow_mut(|archive| archive.record(&tab.url, &tab.title, tab.space, false));
                    return Err(error);
                }
                lab.active.state.urls[lab.active.state.tab] = tab.url.clone();
                lab.active.suspended[lab.active.state.tab] = Some(crate::spaces::Pin { url: tab.url, title: tab.title });
                navigation = lab.active.wake(lab.active.state.tab)?;
            }
            Action::NewTab {} => lab.new_tab()?,
            Action::NewPrivateTab {} => {
                if lab.active.info.private {
                    lab.new_tab()?;
                } else if let Some(id) = lab.inactive.iter().find(|space| space.info.private).map(|space| space.info.id) {
                    lab.check_slots(1)?;
                    if lab.inactive.iter().any(|space| space.info.id == id && space.state.urls.len() >= MAX_TABS) {
                        return Err("Tab limit reached");
                    }
                    lab.switch_space(id)?;
                    lab.new_tab()?;
                } else {
                    lab.prepare_space("Private", true, None)?;
                    lab.activate_prepared_space()?;
                }
            }
            Action::SetTabPinned { tab, pinned } => {
                let web_page = lab.live_url(tab).is_some() || lab.active.suspended.get(tab).is_some_and(Option::is_some);
                lab.active.state.set_tab_pinned(tab, pinned, web_page)?;
            }
            Action::CloseTab { tab } if tab == 0 && lab.active.info.private && lab.active.state.urls.len() == 1 => {
                let (removed, wake) = lab.delete_space(lab.active.info.id)?;
                deleted = Some(removed);
                navigation = wake;
            }
            Action::CloseTab { tab } => {
                let save = lab.active.state.private_tabs.get(tab) == Some(&false)
                    && lab.active.state.pinned_tabs.get(tab) == Some(&false)
                    && lab.active.state.urls.len() > 1;
                let url = save.then(|| lab.live_url(tab).or_else(|| lab.active.suspended[tab].as_ref().map(|page| page.url.clone()))).flatten();
                lab.active.state.close_tab(tab)?;
                lab.active.tab_permissions.remove(tab);
                lab.active.tab_downloads.remove(tab);
                lab.active.suspended.remove(tab);
                closed = Some((lab.active.panes.remove(tab), lab.active.views.remove(tab)));
                if let Some(url) = url {
                    let _ = ARCHIVE.with_borrow_mut(|archive| archive.record(&url, "", NormalSpaceId(lab.active.info.id), false));
                }
                navigation = lab.active.wake(lab.active.state.tab)?;
            }
            Action::Select { tab } => {
                lab.active.state.select(tab)?;
                navigation = lab.active.wake(tab)?;
            }
            Action::Split { enabled } => {
                lab.active.state.set_split(enabled)?;
                if enabled {
                    navigation = lab.active.wake(lab.active.state.tab)?;
                    let other = 1 - lab.active.state.tab;
                    second_navigation = lab.active.wake(other)?;
                }
            }
            Action::Area(area) if area.valid() => lab.area = Some(area),
            Action::Area(_) => return Err("Invalid content area"),
            Action::Back {} | Action::Forward {} | Action::Reload {} |
            Action::Find { .. } | Action::StopFind {} | Action::Zoom { .. } | Action::Print {} => {
                let browser = lab.content_browser(lab.active.state.tab).ok_or("Page view unavailable")?;
                navigation = match action {
                    Action::Back {} if browser.can_go_back() != 0 => Some(PageCommand::Back(browser)),
                    Action::Forward {} if browser.can_go_forward() != 0 => Some(PageCommand::Forward(browser)),
                    Action::Reload {} if !lab.active.state.urls[lab.active.state.tab].is_empty() => Some(PageCommand::Reload(browser)),
                    Action::Find { text, forward, next } => Some(PageCommand::Find(browser, text, forward, next)),
                    Action::StopFind {} => Some(PageCommand::StopFind(browser)),
                    Action::Zoom { step } => Some(PageCommand::Zoom(browser, step)),
                    Action::Print {} if !lab.active.state.urls[lab.active.state.tab].is_empty() => Some(PageCommand::Print(browser)),
                    _ => None,
                };
                return lab.shell_state();
            }
            Action::Navigate { url: ref input } | Action::Search { query: ref input } => {
                let url = if matches!(action, Action::Search { .. }) {
                    PREFERENCES.with_borrow(|preferences| preferences.search_url(input))
                } else {
                    web_url(input)
                }.ok_or("An HTTP(S) URL without credentials is required")?;
                let frame = lab.content_browser(lab.active.state.tab).and_then(|b| b.main_frame()).ok_or("Page view unavailable")?;
                navigation = Some(PageCommand::Load(frame, CefString::from(url.as_str())));
                lab.active.state.urls[lab.active.state.tab] = url;
                lab.active.suspended[lab.active.state.tab] = None;
            }
        }
        if (save_normal || save_metadata || lab.last_normal != previous_normal) && lab.persist_spaces().is_err() {
            eprintln!("Could not persist Ownbrowse spaces");
        }
        if let Some(window) = lab.window() { lab.layout(&window); }
        lab.shell_state()
    });
    #[cfg(feature = "native-vault")]
    if previous_vault_browser != active_vault_browser().map(|browser| browser.identifier()) {
        VAULT_SELECTION.set(VAULT_SELECTION.get().wrapping_add(1));
        VAULT.with_borrow_mut(|slot| {
            if let Some(vault) = slot { vault.cancel_delivery(); }
        });
    }
    if let Some((pane, view)) = closed {
        // Destroy detaches the view. Release our reference so CEF can close its browser.
        pane.destroy();
        drop(view);
    }
    if let Some(space) = deleted {
        for pane in &space.panes { pane.destroy(); }
    }
    let response = response?;
    if let Some((broker, browser, payload)) = answer
        && !broker.answer(payload, browser) {
        return Err("Permission request no longer available");
    }
    if let Some(navigation) = navigation { navigation.run()?; }
    if let Some(navigation) = second_navigation { navigation.run()?; }
    Ok(response)
}

#[cfg(feature = "native-vault")]
fn active_vault_browser() -> Option<Browser> {
    LAB.with(|slot| {
        let lab = slot.try_borrow().ok()?;
        let lab = lab.as_ref()?;
        let index = lab.active.state.tab;
        (lab.active.state.private_tabs.get(index) == Some(&false))
            .then(|| lab.content_browser(index)).flatten()
    })
}

#[cfg(feature = "native-vault")]
fn vault_invalidate(browser: Option<&Browser>) {
    if let Some(browser) = browser {
        VAULT.with_borrow_mut(|slot| {
            if let Some(vault) = slot { vault.invalidate(browser.identifier()); }
        });
    }
}

fn vault_available() -> bool {
    #[cfg(feature = "native-vault")]
    {
        return active_vault_browser().is_some_and(|browser|
            VAULT.with_borrow(|slot| slot.as_ref().is_some_and(|vault| vault.target(&browser).is_some())));
    }
    #[cfg(not(feature = "native-vault"))]
    false
}

#[cfg(not(feature = "native-vault"))]
fn request_vault(_save: bool) -> bool { false }

#[cfg(feature = "native-vault")]
fn request_vault(save: bool) -> bool {
    let Some(browser) = active_vault_browser() else { return false; };
    let Some(target) = VAULT.with_borrow(|slot| slot.as_ref()?.idle_target(&browser)) else { return false; };
    let Some(active) = confirm_vault(&target, save) else { return false; };
    VAULT.with_borrow_mut(|slot| slot.as_mut().is_some_and(|vault|
        vault.approve(&active, &target, if save { vault::Action::Save } else { vault::Action::Fill })))
}

#[cfg(feature = "native-vault")]
fn confirm_vault(target: &vault::Target, save: bool) -> Option<Browser> {
    if VAULT_PROMPT.get() { return None; }
    let window = LAB.with_borrow(|slot| slot.as_ref()?.window())?;
    if window.is_active() == 0 { return None; }
    let selection = VAULT_SELECTION.get();
    VAULT_PROMPT.set(true);
    let confirmed = vault::confirm(target.origin(), save);
    VAULT_PROMPT.set(false);
    if !confirmed || VAULT_SELECTION.get() != selection { return None; }
    let active = active_vault_browser()?;
    let window = LAB.with_borrow(|slot| slot.as_ref()?.window())?;
    if window.is_active() == 0 { return None; }
    (post_delayed_task(ThreadId::UI, Some(&mut VaultPoll::new()), 50) != 0).then_some(active)
}

#[cfg(feature = "native-vault")]
wrap_task! {
    struct VaultOffer {}
    impl Task {
        fn execute(&self) {
            let Some(browser) = active_vault_browser() else { return; };
            let Some(offer) = VAULT.with_borrow_mut(|slot| slot.as_mut()?.take_offer(&browser)) else { return; };
            let Some(active) = confirm_vault(&offer.target, true) else { return; };
            VAULT.with_borrow_mut(|slot| {
                if let Some(vault) = slot { vault.approve_offer(&active, offer); }
            });
        }
    }
}

#[cfg(feature = "native-vault")]
wrap_task! {
    struct VaultPoll {}
    impl Task {
        fn execute(&self) {
            let active = active_vault_browser();
            let pending = VAULT.with_borrow_mut(|slot|
                slot.as_mut().is_some_and(|vault| vault.poll(active.as_ref())));
            if pending { post_delayed_task(ThreadId::UI, Some(&mut VaultPoll::new()), 50); }
        }
    }
}

fn agent_action(action: Action, private: bool) -> Result<String, &'static str> {
    {
        use crate::agent_bridge::{AgentBridge, Provider, Request};
        let preferred = std::env::var("OWNBROWSE_CEF_AGENT_PROVIDER").unwrap_or_else(|_|
            PREFERENCES.with_borrow(|p| p.agent_provider.clone()));
        let provider = match preferred.as_str() {
            "auto" => Some(Provider::Auto),
            "claude" => Some(Provider::Claude),
            "codex" => Some(Provider::Codex),
            "gemini" => Some(Provider::Gemini),
            "copilot" => Some(Provider::Copilot),
            _ => None,
        };
        let setup = if private || std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_some() {
            None
        } else {
            crate::update_host::tools_directory().and_then(|dir|
                crate::update_host::node_command(&dir,"OWNBROWSE_CEF_AGENT_NODE")).ok()
                .zip(DATA_DIR.with_borrow(|dir| dir.as_ref().map(|dir| dir.join("agent"))))
                .zip(provider)
        };
        if matches!(action, Action::AgentAvailable {}) {
            return Ok(if setup.is_some() { "true" } else { "false" }.into());
        }
        let ((node, root), provider) = setup.ok_or("Agent unavailable")?;
        AGENT.with_borrow_mut(|slot| {
            if let Action::AgentTake { id } = action {
                let result = slot.as_ref().and_then(|bridge| bridge.take(id)).map(|result| match result {
                    Ok(value) => serde_json::json!({"ok": true, "result":value}),
                    Err(_) => serde_json::json!({"ok": false}),
                });
                return serde_json::to_string(&result).map_err(|_| "Cannot encode agent result");
            }
            if slot.is_none() {
                let exe = std::env::current_exe().map_err(|_| "Agent bundle unavailable")?;
                let directory = exe.parent().ok_or("Agent bundle unavailable")?;
                #[cfg(target_os = "macos")]
                let directory = directory.join("../Resources");
                let bundle = directory.join("toolchain/experiments/rust-cef");
                *slot = Some(AgentBridge::spawn(&node,&bundle,&root,provider).map_err(|_| "Cannot start agent service")?);
            }
            let bridge = slot.as_ref().ok_or("Agent unavailable")?;
            let request = match action {
                Action::AgentState {} => Request::State,
                Action::AgentPrepare {} => Request::Prepare,
                Action::AgentApprove { token } => Request::Approve { token },
                Action::AgentAsk { text } => Request::Ask { text, follow_ups: Vec::new() },
                Action::AgentCancel {} => return bridge.cancel().map(|id| id.to_string()).map_err(|_| "Cannot cancel agent request"),
                Action::AgentUndo { change } => Request::Undo { change },
                _ => return Err("Invalid agent operation"),
            };
            let id = bridge.submit(request).map_err(|_| "Cannot send agent request")?;
            Ok(id.to_string())
        })
    }
}

fn terminal_action(action: Action, private: bool) -> Result<String, &'static str> {
    let fixture_shell = std::env::var_os("OWNBROWSE_CEF_TERMINAL_SHELL").is_some();
    let trusted_ui = std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_none() || fixture_shell;
    let Some(dir) = DATA_DIR.with_borrow(Clone::clone).filter(|_| !private && trusted_ui) else {
        return match action {
            Action::TerminalState {} => Ok(r#"{"available":false,"text":"","running":false}"#.into()),
            _ => Err("Terminal unavailable"),
        };
    };
    let profiles = || crate::terminal::profiles::Profiles::load(&dir).map_err(|_| "Cannot verify terminal profiles");
    match action {
        Action::TerminalState {} => {}
        Action::TerminalProfiles {} => return Ok(profiles()?.list().to_string()),
        Action::TerminalApprove { profile } => {
            let mut store = profiles()?;
            store.update(&dir, &profile, true).map_err(|_| "Cannot approve terminal profile")?;
            return Ok(store.list().to_string());
        }
        Action::TerminalRevoke { profile } => {
            let mut store = profiles()?;
            store.update(&dir, &profile, false).map_err(|_| "Cannot revoke terminal profile")?;
            TERMINAL.with_borrow_mut(|slot| {
                if slot.as_ref().is_some_and(|(id, _)| id == &profile) {
                    slot.take();
                    TERMINAL_TEXT.with_borrow_mut(String::clear);
                }
            });
            return Ok(store.list().to_string());
        }
        Action::TerminalOpen { profile } => {
            let store = profiles()?;
            let selected = store.authorized(&profile).map_err(|_| "Review and approve this terminal profile first")?;
            TERMINAL.with_borrow_mut(|slot| -> Result<(), &'static str> {
                if let Some((id, terminal)) = slot.as_ref() && terminal.running() {
                    return if id == &profile { Ok(()) } else { Err("Another terminal is open") };
                }
                slot.take();
                *slot = Some((profile, crate::terminal::Terminal::open(selected)
                    .map_err(|_| "Cannot open the selected local shell")?));
                TERMINAL_TEXT.with_borrow_mut(String::clear);
                Ok(())
            })?;
        }
        Action::TerminalWrite { text } => {
            TERMINAL.with_borrow(|slot| slot.as_ref().ok_or("Terminal is closed")?.1.write(&text)
                .map_err(|_| "Cannot send terminal input"))?;
        }
        Action::TerminalClose {} => {
            TERMINAL.with(|slot| slot.take());
            TERMINAL_TEXT.with_borrow_mut(String::clear);
        }
        _ => return Err("Terminal unavailable"),
    }
    let packet = TERMINAL.with_borrow(|slot| slot.as_ref().map(|(_, terminal)| terminal.poll()));
    let mut running = false;
    if let Some(packet) = packet {
        running = packet.running;
        TERMINAL_TEXT.with_borrow_mut(|text| {
            text.push_str(&packet.text);
            if text.len() > 65536 {
                let start = (text.len() - 65536..text.len()).find(|offset| text.is_char_boundary(*offset)).unwrap_or(text.len());
                text.drain(..start);
            }
        });
        if !running { TERMINAL.with(|slot| slot.take()); }
    }
    TERMINAL_TEXT.with_borrow(|text|
        serde_json::to_string(&serde_json::json!({ "available": true, "text": text, "running": running }))
            .map_err(|_| "Cannot encode terminal output"))
}

fn reply(callback: &Mutex<dyn BrowserSideCallback>, result: Result<String, &'static str>) {
    let callback = callback.lock().expect("query callback");
    match result {
        Ok(state) => callback.success_str(&state),
        Err(error) => callback.failure(1, error),
    }
}

impl BrowserSideHandler for Query {
    fn on_query_str(&self, browser: Option<Browser>, frame: Option<Frame>, _id: i64, request: &str, persistent: bool, callback: Arc<Mutex<dyn BrowserSideCallback>>) -> bool {
        let result = if persistent { Err("Persistent queries are disabled") } else {
            shell_action(browser, frame, request).and_then(|action| {
                if let Action::CreateSpace { name, private } = &action {
                    let (name, private) = (name.clone(), *private);
                    let completion = callback.clone();
                    let ready = Box::new(move || reply(&*completion, command(action)));
                    LAB.with_borrow_mut(|lab| lab.as_mut().ok_or("Window unavailable")?
                        .prepare_space(&name, private, Some(ready)))?;
                    return Ok(None);
                }
                command(action).map(Some)
            })
        };
        match result {
            Ok(None) => {}
            Ok(Some(state)) => reply(&*callback, Ok(state)),
            Err(error) => reply(&*callback, Err(error)),
        }
        true
    }
}

pub fn renderer_router() -> Arc<RendererSideRouter> {
    RendererSideRouter::new(MessageRouterConfig::default())
}

const INSTALL_BRIDGE: &str = r#"
(() => {
  const query = window.cefQuery;
  Object.defineProperty(window, 'ownbrowse', {
    value: Object.freeze({
      request(action, payload = {}) {
        return new Promise((resolve, reject) => query({
          request: JSON.stringify({action, payload}),
          onSuccess(response) {
            try { resolve(JSON.parse(response)); } catch (error) { reject(error); }
          },
          onFailure(_code, message) { reject(new Error(message)); }
        }));
      }
    })
  });
})();
"#;

fn actual_shell_sender(browser: &Browser, frame: &Frame) -> bool {
    let shell_browser = LAB.with_borrow(|lab| {
        lab.as_ref().and_then(|lab| lab.shell.browser())
            .is_some_and(|shell| shell.identifier() == browser.identifier())
    });
    let actual_main_frame = frame.is_main() != 0
        && browser.main_frame().is_some_and(|main| {
            CefString::from(&main.identifier()).to_string() == CefString::from(&frame.identifier()).to_string()
        });
    shell_sender(shell_browser, actual_main_frame, &CefString::from(&frame.url()).to_string())
}

fn shell_frame(frame: &Frame) -> bool {
    frame.is_main() != 0 && CefString::from(&frame.url()).to_string() == SHELL_URL
}

wrap_render_process_handler! {
    pub struct Renderer { router: Arc<RendererSideRouter> }
    impl RenderProcessHandler {
        #[cfg(feature = "native-vault")]
        fn on_browser_created(&self, browser: Option<&mut Browser>, extra_info: Option<&mut DictionaryValue>) {
            if let Some(browser) = browser
                && extra_info.is_some_and(|info| info.bool(Some(&vault::CONTENT.into())) != 0) {
                VAULT_RENDERER.with(|renderer| renderer.enable(browser.identifier()));
            }
        }
        #[cfg(feature = "native-vault")]
        fn on_browser_destroyed(&self, browser: Option<&mut Browser>) {
            if let Some(browser) = browser {
                VAULT_RENDERER.with(|renderer| renderer.disable(browser.identifier()));
            }
        }
        fn on_context_created(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, context: Option<&mut V8Context>) {
            let (Some(frame), Some(context)) = (frame, context) else { return };
            if crate::plugin_cef::command_frame(frame) {
                self.router.on_context_created(browser.cloned(), Some(frame.clone()), Some(context.clone()));
                return;
            }
            if !shell_frame(frame) {
                #[cfg(feature = "native-vault")]
                if let Some(browser) = browser { VAULT_RENDERER.with(|renderer| renderer.created(browser, frame, context)); }
                return;
            }
            self.router.on_context_created(browser.cloned(), Some(frame.clone()), Some(context.clone()));
            let mut error = None;
            let mut value = None;
            let ok = context.eval(Some(&INSTALL_BRIDGE.into()), Some(&SHELL_URL.into()), 1, Some(&mut value), Some(&mut error));
            if ok == 0 { eprintln!("Cannot install Ownbrowse CEF shell bridge"); }
        }
        fn on_context_released(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, context: Option<&mut V8Context>) {
            #[cfg(feature = "native-vault")]
            if let (Some(browser), Some(frame), Some(context)) = (browser.as_deref(), frame.as_deref(), context.as_deref()) {
                VAULT_RENDERER.with(|renderer| renderer.released(browser, frame, context));
            }
            self.router.on_context_released(browser.cloned(), frame.cloned(), context.cloned());
        }
        fn on_process_message_received(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, source: ProcessId, message: Option<&mut ProcessMessage>) -> i32 {
            if source != ProcessId::BROWSER { return 0; }
            if !frame.as_ref().is_some_and(|frame| shell_frame(frame) || crate::plugin_cef::command_frame(frame)) {
                #[cfg(feature = "native-vault")]
                if let (Some(browser), Some(frame), Some(message)) = (browser, frame, message) {
                    return VAULT_RENDERER.with(|renderer| renderer.on_message(browser, frame, source, message)).into();
                }
                return 0;
            }
            self.router.on_process_message_received(browser.cloned(), frame.cloned(), Some(source), message.cloned()).into()
        }
    }
}

#[cfg(target_os = "macos")]
type PaletteOsEvent<'a> = *mut u8;
#[cfg(target_os = "linux")]
type PaletteOsEvent<'a> = Option<&'a mut cef::sys::XEvent>;
#[cfg(target_os = "windows")]
type PaletteOsEvent<'a> = Option<&'a mut cef::sys::MSG>;

fn palette_shortcut(event: &KeyEvent) -> Option<&'static str> {
    use cef::sys::cef_event_flags_t as Flags;
    let modifier = if cfg!(target_os = "macos") { Flags::EVENTFLAG_COMMAND_DOWN } else { Flags::EVENTFLAG_CONTROL_DOWN };
    let modifiers = Flags::EVENTFLAG_COMMAND_DOWN | Flags::EVENTFLAG_CONTROL_DOWN | Flags::EVENTFLAG_SHIFT_DOWN
        | Flags::EVENTFLAG_ALT_DOWN | Flags::EVENTFLAG_ALTGR_DOWN;
    if !matches!(event.type_, KeyEventType::RAWKEYDOWN | KeyEventType::KEYDOWN)
        || event.modifiers & modifiers.0 as u32 != modifier.0 as u32 { return None; }
    match event.windows_key_code {
        76 => Some("document.dispatchEvent(new Event('ownbrowse-palette-current'))"),
        84 => Some("document.dispatchEvent(new Event('ownbrowse-palette-new'))"),
        _ => None,
    }
}

wrap_keyboard_handler! {
    struct PagePaletteKeys {}
    impl KeyboardHandler {
        fn on_pre_key_event(&self, browser: Option<&mut Browser>, event: Option<&KeyEvent>, _os_event: PaletteOsEvent<'_>, _shortcut: Option<&mut i32>) -> i32 {
            let (Some(browser), Some(event)) = (browser, event) else { return 0 };
            let Some(script) = palette_shortcut(event) else { return 0 };
            let id = browser.identifier();
            let frame = LAB.with_borrow_mut(|slot| {
                let lab = slot.as_mut()?;
                let visible = lab.active.views.iter().zip(&lab.active.panes).any(|(view, pane)|
                    pane.is_visible() != 0 && view.browser().is_some_and(|b| b.identifier() == id));
                if !visible { return None; }
                let frame = lab.shell.browser()?.main_frame().filter(shell_frame)?;
                lab.palette_page = Some(id);
                Some(frame)
            });
            let Some(frame) = frame else { return 0 };
            if event.modifiers & cef::sys::cef_event_flags_t::EVENTFLAG_IS_REPEAT.0 as u32 == 0 {
                frame.execute_java_script(Some(&script.into()), Some(&SHELL_URL.into()), 1);
            }
            1
        }
    }
}

wrap_client! {
    struct LabClient { router: Option<Arc<BrowserSideRouter>>, private: bool, permissions: Option<PermissionRoute>, downloads: Option<crate::downloads::Downloads> }
    impl Client {
        fn keyboard_handler(&self) -> Option<KeyboardHandler> {
            self.router.is_none().then(PagePaletteKeys::new)
        }
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(Lifetime::new(self.router.clone(), self.permissions.as_ref().map(|route| route.0.clone())))
        }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(Navigation::new(self.router.clone(), self.permissions.as_ref().map(|route| route.0.clone())))
        }
        fn frame_handler(&self) -> Option<FrameHandler> {
            self.permissions.as_ref().map(|route| PermissionFrames::new(route.0.clone()))
        }
        fn display_handler(&self) -> Option<DisplayHandler> {
            (self.router.is_none() && !self.private).then(crate::favicons::Icons::new)
        }
        fn load_handler(&self) -> Option<LoadHandler> {
            (self.router.is_none() && !self.private).then(HistoryLoad::new)
        }
        fn download_handler(&self) -> Option<DownloadHandler> {
            Some(self.downloads.as_ref().map_or_else(NoDownloads::new, |downloads| downloads.handler()))
        }
        fn permission_handler(&self) -> Option<PermissionHandler> {
            Some(self.permissions.as_ref().map_or_else(NoPermissions::new, |route| route.1.clone()))
        }
        fn on_process_message_received(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, source: ProcessId, message: Option<&mut ProcessMessage>) -> i32 {
            let (Some(browser), Some(frame)) = (browser, frame) else { return 0; };
            let Some(router) = &self.router else {
                #[cfg(feature = "native-vault")]
                if !self.private && let Some(message) = message {
                    let active = active_vault_browser().is_some_and(|active| active.identifier() == browser.identifier());
                    return VAULT.with_borrow_mut(|slot| slot.as_mut().is_some_and(|vault|
                        vault.on_message(browser, frame, source, message, active && !VAULT_PROMPT.get(),
                            || post_task(ThreadId::UI, Some(&mut VaultOffer::new())) != 0))).into();
                }
                return 0;
            };
            if source != ProcessId::RENDERER || !actual_shell_sender(browser, frame) { return 0; }
            router.on_process_message_received(Some(browser.clone()), Some(frame.clone()), source, message.cloned()).into()
        }
    }
}

wrap_frame_handler! {
    struct PermissionFrames { broker: Rc<crate::permissions::State> }
    impl FrameHandler {
        fn on_frame_detached(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>) {
            if let (Some(browser), Some(frame)) = (browser, frame) {
                self.broker.cancel_frame(browser.identifier(), &CefString::from(&frame.identifier()).to_string());
            }
        }
    }
}

wrap_load_handler! {
    struct HistoryLoad {}
    impl LoadHandler {
        fn on_load_end(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, status_code: i32) {
            let (Some(browser),Some(frame)) = (browser,frame) else { return };
            if frame.is_main() == 0 || !(200..400).contains(&status_code) { return; }
            let Some(url) = web_url(&CefString::from(&frame.url()).to_string()) else { return };
            DATA_DIR.with_borrow(|root| {
                if let Some(root) = root
                    && root.join("boosts-approved.json").is_file()
                    && let Ok(store) = crate::boosts::Store::profile(root) {
                    crate::boosts::apply_main_frame(frame, &store);
                }
            });
            let title = browser.host().and_then(|host| host.visible_navigation_entry())
                .map(|entry| CefString::from(&entry.title()).to_string()).unwrap_or_default();
            LAB.with(|slot| {
                if let Ok(lab) = slot.try_borrow()
                    && let Some(lab) = lab.as_ref()
                    && lab.live_spaces().filter(|space| !space.info.private).any(|space|
                        space.views.iter().any(|view| view.browser().is_some_and(|view_browser|
                            view_browser.identifier() == browser.identifier())))
                    && lab.persist_spaces().is_err() {
                    eprintln!("Could not persist Ownbrowse spaces");
                }
            });
            HISTORY.with_borrow_mut(|history| {
                if let Some(history) = history
                    && history.visit(&url,&title).is_err() {
                    eprintln!("Could not record Ownbrowse history");
                }
            });
        }
    }
}

wrap_request_handler! {
    struct Navigation { router: Option<Arc<BrowserSideRouter>>, permissions: Option<Rc<crate::permissions::State>> }
    impl RequestHandler {
        fn on_before_browse(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, request: Option<&mut Request>, _gesture: i32, _redirect: i32) -> i32 {
            let Some(request) = request else { return 1 };
            let url = CefString::from(&request.url()).to_string();
            let allowed = if let Some(router) = &self.router {
                let allowed = url == SHELL_URL && frame.as_ref().is_some_and(|frame| frame.is_main() != 0);
                if allowed { router.on_before_browse(browser.cloned(), frame.cloned()); }
                allowed
            } else {
                if let (Some(broker), Some(browser), Some(frame)) = (&self.permissions, browser.as_ref(), frame.as_ref()) {
                    if frame.is_main() != 0 { broker.cancel_browser(browser.identifier()); }
                    else { broker.cancel_frame(browser.identifier(), &CefString::from(&frame.identifier()).to_string()); }
                }
                let allowed = url == "about:blank" || web_url(&url).is_some();
                #[cfg(feature = "native-vault")]
                if allowed && frame.as_ref().is_some_and(|frame| frame.is_main() != 0) {
                    vault_invalidate(browser.as_deref());
                }
                allowed
            };
            (!allowed).into()
        }
        fn on_open_urlfrom_tab(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _target: Option<&CefString>, _disposition: WindowOpenDisposition, _gesture: i32) -> i32 { 1 }
        fn resource_request_handler(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _request: Option<&mut Request>, _navigation: i32, _download: i32, _initiator: Option<&CefString>, _disable_default: Option<&mut i32>) -> Option<ResourceRequestHandler> {
            self.router.as_ref().map(|_| assets::OfflineShell::new())
        }
        fn on_render_process_terminated(&self, browser: Option<&mut Browser>, _status: TerminationStatus, _error: i32, _message: Option<&CefString>) {
            #[cfg(feature = "native-vault")]
            vault_invalidate(browser.as_deref());
            if let Some(router) = &self.router { router.on_render_process_terminated(browser.cloned()); }
        }
    }
}

wrap_download_handler! {
    struct NoDownloads;
    impl DownloadHandler {
        fn can_download(&self, _browser: Option<&mut Browser>, _url: Option<&CefString>, _method: Option<&CefString>) -> i32 { 0 }
        fn on_before_download(&self, _browser: Option<&mut Browser>, _download: Option<&mut DownloadItem>, _name: Option<&CefString>, _callback: Option<&mut BeforeDownloadCallback>) -> i32 { 1 }
    }
}

wrap_permission_handler! {
    struct NoPermissions;
    impl PermissionHandler {
        fn on_request_media_access_permission(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _origin: Option<&CefString>, _permissions: u32, callback: Option<&mut MediaAccessCallback>) -> i32 {
            if let Some(callback) = callback { callback.cancel(); }
            1
        }
        fn on_show_permission_prompt(&self, _browser: Option<&mut Browser>, _id: u64, _origin: Option<&CefString>, _permissions: u32, callback: Option<&mut PermissionPromptCallback>) -> i32 {
            if let Some(callback) = callback { callback.cont(PermissionRequestResult::DENY); }
            1
        }
    }
}

wrap_life_span_handler! {
    struct Lifetime { router: Option<Arc<BrowserSideRouter>>, permissions: Option<Rc<crate::permissions::State>> }
    impl LifeSpanHandler {
        fn on_before_popup(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _id: i32, _url: Option<&CefString>, _name: Option<&CefString>, _disposition: WindowOpenDisposition, _gesture: i32, _features: Option<&PopupFeatures>, _info: Option<&mut WindowInfo>, _client: Option<&mut Option<Client>>, _settings: Option<&mut BrowserSettings>, _extra: Option<&mut Option<DictionaryValue>>, _no_js: Option<&mut i32>) -> i32 { 1 }
        fn on_after_created(&self, _browser: Option<&mut Browser>) { BROWSERS.set(BROWSERS.get() + 1); }
        fn on_before_close(&self, browser: Option<&mut Browser>) {
            if let Some(browser) = browser.as_ref() { crate::favicons::forget(browser.identifier()); }
            if let (Some(broker), Some(browser)) = (&self.permissions, browser.as_ref()) {
                broker.cancel_browser(browser.identifier());
            }
            #[cfg(feature = "native-vault")]
            vault_invalidate(browser.as_deref());
            if let Some(router) = &self.router { router.on_before_close(browser.cloned()); }
            BROWSERS.set(BROWSERS.get().saturating_sub(1));
            if DESTROYED.get() && BROWSERS.get() == 0 { quit_message_loop(); }
        }
    }
}

wrap_browser_view_delegate! {
    struct AlloyView {}
    impl ViewDelegate {}
    impl BrowserViewDelegate {
        fn browser_runtime_style(&self) -> RuntimeStyle { RuntimeStyle::ALLOY }
    }
}

wrap_window_delegate! {
    struct LabWindow {}
    impl ViewDelegate {
        fn preferred_size(&self, _view: Option<&mut View>) -> Size { Size { width: 1080, height: 720 } }
        fn minimum_size(&self, _view: Option<&mut View>) -> Size { Size { width: 480, height: 320 } }
    }
    impl PanelDelegate {}
    impl WindowDelegate {
        fn window_runtime_style(&self) -> RuntimeStyle { RuntimeStyle::ALLOY }
        fn on_window_created(&self, window: Option<&mut Window>) {
            let Some(window) = window else { return };
            let shell = LAB.with_borrow(|lab| lab.as_ref().expect("window lab").shell.clone());
            window.set_title(Some(&"Ownbrowse CEF".into()));
            window.add_child_view(Some(&mut View::from(&shell)));
            let navigation = LAB.with_borrow_mut(|lab| {
                let lab = lab.as_mut().expect("window lab");
                lab.active.attach(window)?;
                lab.active.wake(lab.active.state.tab)
            });
            match navigation.and_then(|command| command.map_or(Ok(()), PageCommand::run)) {
                Ok(()) => {}
                Err(error) => {
                    eprintln!("{error}");
                    STATUS.set(1);
                    window.close();
                    return;
                }
            }
            window.show();
            if INCOMING_URLS.with_borrow(|queue| !queue.is_empty()) { post_task(ThreadId::UI, Some(&mut OpenExternal::new())); }
            LAB.with_borrow(|lab| { if let Some(lab) = lab { lab.layout(window); } });
        }
        fn on_window_bounds_changed(&self, window: Option<&mut Window>, _bounds: Option<&Rect>) {
            if let Some(window) = window {
                LAB.with_borrow(|lab| { if let Some(lab) = lab { lab.layout(window); } });
            }
        }
        fn on_window_destroyed(&self, _window: Option<&mut Window>) {
            DESTROYED.set(true);
            plugin_host::clear();
            let _ = TERMINAL.with(|slot| slot.take());
            let _ = AGENT.with(|slot| slot.take());
            #[cfg(feature = "native-vault")]
            let _ = VAULT.with(|slot| slot.take());
            let lab = LAB.with(|lab| lab.take());
            if let Some(lab) = lab {
                for space in lab.live_spaces() {
                    for broker in &space.tab_permissions { broker.shutdown(); }
                }
            }
            if BROWSERS.get() == 0 { quit_message_loop(); }
        }
        fn can_close(&self, _window: Option<&mut Window>) -> i32 {
            LAB.with_borrow(|lab| {
                if lab.as_ref().is_some_and(|lab| lab.persist_spaces().is_err()) {
                    eprintln!("Could not persist Ownbrowse spaces");
                }
            });
            1
        }
    }
}

fn site_view(context: &mut RequestContext, private: bool, permissions: &PermissionRoute, downloads: crate::downloads::Downloads) -> Option<BrowserView> {
    #[cfg(feature = "native-vault")]
    let mut extra = if !private && VAULT.with_borrow(Option::is_some) {
        let extra = dictionary_value_create()?;
        if extra.set_bool(Some(&vault::CONTENT.into()), 1) == 0 { return None; }
        Some(extra)
    } else { None };
    #[cfg(not(feature = "native-vault"))]
    let mut extra = None;
    browser_view_create(Some(&mut LabClient::new(None, private, Some(permissions.clone()), Some(downloads))), Some(&"about:blank".into()),
        Some(&BrowserSettings::default()), extra.as_mut(), Some(context), Some(&mut AlloyView::new()))
}

fn open_window() -> Option<()> {
    DATA_DIR.with_borrow(|dir| { if let Some(root) = dir { plugin_host::open(root); } });
    #[cfg(feature = "native-vault")]
    if vault::native_confirmation_available() && std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_none() {
        let integration = DATA_DIR.with_borrow(|dir| dir.clone().and_then(|dir| vault::Integration::new(dir).ok()));
        VAULT.with(|slot| slot.replace(integration));
    }
    let router = BrowserSideRouter::new(MessageRouterConfig::default());
    router.add_handler(Arc::new(Query), false)?;
    let root = UI_DIR.with(|dir| dir.take())?;
    let mut shell_context = request_context_create_context(Some(&RequestContextSettings::default()), None)?;
    if shell_context.register_scheme_handler_factory(Some(&"ownbrowse".into()), Some(&"shell".into()), Some(&mut assets::ShellAssets::new(root))) != 1 { return None; }
    let mut client = LabClient::new(Some(router), false, None, None);
    let shell = browser_view_create(Some(&mut client), Some(&SHELL_URL.into()), Some(&BrowserSettings::default()),
        None, Some(&mut shell_context), Some(&mut AlloyView::new()))?;
    let favorites = FAVORITES.with_borrow_mut(Option::take);
    let favorites_copy = FAVORITES_COPY.with_borrow_mut(Option::take);
    let session = SESSION.with_borrow_mut(Option::take);
    let saved = DATA_DIR.with_borrow(|dir| match dir {
        Some(dir) => match crate::spaces::load(dir) {
            Ok(saved) => Ok(Some(saved)),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err),
        },
        None => Ok(None),
    }).ok()?;
    if let Some(root) = DATA_DIR.with_borrow(Clone::clone) {
        prune_deleted_caches(&root, saved.as_ref()).ok()?;
    }
    let is_new = saved.is_none();
    let saved = if let Some(saved) = saved { saved } else {
        let id = DATA_DIR.with_borrow(|root| unused_space_id(1, root.as_deref())).ok()?;
        let initial = NormalSpaces {
            active_space: NormalSpaceId(id), spaces: vec![crate::spaces::empty(id, "Default")],
        };
        if let Some(root) = DATA_DIR.with_borrow(Clone::clone) {
            crate::spaces::save(&root, &initial).ok()?;
        }
        initial
    };
    let last_normal = saved.active_space;
    let remaining = Rc::new(Cell::new(saved.spaces.len()));
    let mut inactive = saved.spaces.into_iter().map(|space| {
        let remaining = remaining.clone();
        let ready = Box::new(move || {
            remaining.set(remaining.get() - 1);
            if remaining.get() == 0 && LAB.with_borrow(Option::is_some)
                && window_create_top_level(Some(&mut LabWindow::new())).is_none() {
                STATUS.set(1);
                quit_message_loop();
            }
        });
        LiveSpace::new(space, false, if is_new { 2 } else { 1 }, Some(ready))
    })
        .collect::<Option<Vec<_>>>()?;
    let active = inactive.remove(inactive.iter().position(|space| space.info.id == last_normal.0)?);
    let clock_id = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()
        .and_then(|duration| i64::try_from(duration.as_millis()).ok()).unwrap_or(2);
    let next_id = inactive.iter().map(|space| space.info.id).chain([active.info.id, clock_id]).max()? + 1;
    let favorites_writable = favorites_copy.is_some() || (favorites.is_some() && std::env::var_os("OWNBROWSE_CEF_FAVORITES").is_none());
    LAB.with(|lab| lab.replace(Some(Lab { shell, palette_open: false, palette_page: None, active, inactive, pending_space: None, last_normal, next_id, area: None,
        favorites, favorites_copy, favorites_writable, session })));
    Some(())
}

pub(crate) fn queue_external_url(address: &str) {
    if DESTROYED.get() { return; }
    let Some(url) = web_url(address) else { return };
    INCOMING_URLS.with_borrow_mut(|pending| {
        if pending.len() < 32 { pending.push(url); }
    });
    // The native event may arrive before CEF's UI task runner or its window.
    if LAB.with(|slot| slot.try_borrow().is_ok_and(|lab| lab.as_ref().and_then(Lab::window).is_some())) {
        post_task(ThreadId::UI, Some(&mut OpenExternal::new()));
    }
}

wrap_task! {
    struct OpenExternal {}
    impl Task {
        fn execute(&self) {
            if DESTROYED.get() { return; }
            for url in INCOMING_URLS.with(|slot| slot.take()) {
                let page = LAB.with_borrow_mut(|slot| -> Option<(Frame, Window)> {
                    let lab = slot.as_mut()?;
                    let window = lab.window()?;
                    if lab.active.info.private {
                        let id = lab.last_normal.0;
                        let i = lab.inactive.iter().position(|s| s.info.id == id && !s.info.private)?;
                        lab.inactive[i].attach(&window).ok()?;
                        let space = lab.inactive.remove(i);
                        lab.activate(space);
                    }
                    lab.new_tab().ok()?;
                    let tab = lab.active.state.tab;
                    let frame = lab.content_browser(tab)?.main_frame()?;
                    lab.active.state.urls[tab] = url.clone();
                    lab.layout(&window);
                    Some((frame,window))
                });
                if let Some((frame,window)) = page {
                    frame.load_url(Some(&url.as_str().into()));
                    if window.is_minimized() != 0 { window.restore(); }
                    window.show(); window.activate();
                }
            }
        }
    }
}

wrap_browser_process_handler! {
    pub struct Startup;
    impl BrowserProcessHandler {
        fn on_already_running_app_relaunch(&self, command: Option<&mut CommandLine>, _dir: Option<&CefString>) -> i32 {
            if let Some(command) = command {
                let mut args = CefStringList::new();
                command.arguments(Some(&mut args));
                for arg in args.into_iter().take(32) { queue_external_url(&arg); }
            }
            1
        }
        fn on_context_initialized(&self) {
            for arg in std::env::args_os().skip(1).take(32) {
                if let Some(raw) = arg.to_str() { queue_external_url(raw); }
            }
            if open_window().is_none() {
                eprintln!("Cannot initialize Ownbrowse CEF window");
                STATUS.set(1);
                quit_message_loop();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reclaims_only_deleted_profiles_after_the_session_save() {
        let root = tempfile::tempdir().unwrap();
        let cache = root.path().join("chromium");
        let active = cache.join("space-1");
        let orphan = cache.join("space-2");
        let deleted = cache.join("space-3");
        for dir in [&active, &orphan, &deleted] { crate::private_dir(dir).unwrap(); }
        std::fs::File::create_new(active.join(DELETED_CACHE)).unwrap();
        std::fs::File::create_new(deleted.join(DELETED_CACHE)).unwrap();
        let saved = NormalSpaces { active_space: NormalSpaceId(1), spaces: vec![crate::spaces::empty(1, "Kept")] };
        prune_deleted_caches(root.path(), Some(&saved)).unwrap();
        assert!(active.is_dir() && orphan.is_dir() && !deleted.exists());
        assert_eq!(unused_space_id(1, Some(root.path())).unwrap(), 3);
    }

    #[test]
    fn vault_shell_contract_accepts_only_empty_payloads() {
        for action in ["vault_state", "vault_save", "vault_fill"] {
            assert!(serde_json::from_value::<Action>(serde_json::json!({"action": action, "payload": {}})).is_ok());
            for field in ["origin", "username", "password", "approved", "tab"] {
                assert!(serde_json::from_value::<Action>(serde_json::json!({"action": action, "payload": {(field): true}})).is_err());
            }
        }
    }

    #[test]
    fn tab_selection_tracks_split_and_removed_slots() {
        let mut state = State { tab: 1, split: true, urls: vec!["one".into(), "two".into(), "three".into()], ..State::default() };
        state.select(0).unwrap();
        assert!(state.split);
        assert!(state.select(usize::MAX).is_err());
        assert!(state.close_tab(3).is_err());
        assert!(state.split);
        state.select(2).unwrap();
        assert!(!state.split);
        state.set_split(true).unwrap();
        assert_eq!((state.tab, state.split), (0, true));
        state.select(1).unwrap();
        state.close_tab(0).unwrap();
        assert_eq!((state.tab, state.split), (0, false));
        assert_eq!(state.urls, ["two", "three"]);
        state.close_tab(0).unwrap();
        assert_eq!(state.urls, ["three"]);
        assert!(state.close_tab(0).is_err());
        assert!(state.set_split(true).is_err());
    }

    #[test]
    fn pins_require_normal_web_tabs_and_follow_removed_slots() {
        let mut state = State {
            urls: vec![String::new(); 3],
            private_tabs: vec![false, false, true],
            pinned_tabs: vec![false; 3],
            ..State::default()
        };
        assert!(state.set_tab_pinned(0, true, false).is_err());
        assert!(state.set_tab_pinned(2, true, true).is_err());
        assert!(state.set_tab_pinned(3, true, true).is_err());
        state.set_tab_pinned(1, true, true).unwrap();
        state.close_tab(0).unwrap();
        assert_eq!(state.pinned_tabs, [true, false]);
        state.set_tab_pinned(0, false, false).unwrap();
        assert_eq!(state.pinned_tabs, [false, false]);
    }

    #[test]
    fn content_area_clips_signed_and_extreme_edges() {
        let max = f64::from(i32::MAX);
        for (area, expected) in [
            (ContentArea { x: -20.25, y: 120.25, width: 620.5, height: 400.25 }, (0, 120, 600, 401)),
            (ContentArea { x: -200.0, y: 999.0, width: 100.0, height: 100.0 }, (0, 720, 0, 0)),
            (ContentArea { x: 100.0, y: 100.0, width: max, height: max }, (100, 100, 980, 620)),
            (ContentArea { x: 1080.0, y: 1.0, width: max, height: 0.0 }, (1080, 1, 0, 0)),
        ] {
            assert!(area.valid());
            let r = area.clipped(1080, 720);
            assert_eq!((r.x, r.y, r.width, r.height), expected);
        }
    }
}
