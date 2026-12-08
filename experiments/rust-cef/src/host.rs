#[path = "plugin_host.rs"]
mod plugin_host;
#[path = "terminal_sessions.rs"]
mod terminal_sessions;
#[path="bookmark_import/host.rs"]
mod import_host;
use crate::{assets, product_settings, policy::*, spaces::{NormalSpace, NormalSpaceId, NormalSpaces, Pin, Tab}};
use cef::{wrapper::message_router::*, *};
use serde::{Deserialize, Serialize};
use std::{cell::{Cell, RefCell}, path::PathBuf, rc::Rc, sync::{Arc, Mutex}};
#[cfg(feature = "native-vault")]
use crate::vault_integration as vault;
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
    pub static IDLE_ARCHIVE: RefCell<crate::archive::IdleArchive> = RefCell::new(crate::archive::IdleArchive::default());
    pub static ARCHIVE: RefCell<crate::archive::Archive> = RefCell::new(crate::archive::Archive::default());
    static DOWNLOADS: crate::downloads::Downloads = crate::downloads::Downloads::default();
    static UPDATE: RefCell<crate::update_host::Update> = const { RefCell::new(crate::update_host::Update::new()) };
    static AGENT: RefCell<Option<crate::agent_bridge::AgentBridge>> = const { RefCell::new(None) };
    #[cfg(feature = "native-vault")]
    static VAULT: RefCell<Option<vault::Integration>> = const { RefCell::new(None) };
    #[cfg(feature = "native-vault")]
    static VAULT_PROMPT: Cell<bool> = const { Cell::new(false) };
    #[cfg(feature = "native-vault")]
    static VAULT_SELECTION: Cell<u64> = const { Cell::new(0) };
    #[cfg(feature = "native-vault")]
    static VAULT_RENDERER: vault::Renderer = vault::Renderer::default();
    static LAB: RefCell<Option<Lab>> = const { RefCell::new(None) };
    static SHARED_CONTENT: RefCell<Option<RequestContext>> = const { RefCell::new(None) };
    #[cfg(not(target_os = "macos"))]
    static CUSTOM_TITLE_BAR: Cell<bool> = const { Cell::new(false) };
    static BROWSERS: Cell<usize> = const { Cell::new(0) };
    static INCOMING_URLS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    static DESTROYED: Cell<bool> = const { Cell::new(false) };
    static STATUS: Cell<i32> = const { Cell::new(0) };
}

#[derive(Clone, Default, Serialize)]
struct State {
    tab: usize,
    pair: Option<[usize; 2]>,
    urls: Vec<String>,
    private_tabs: Vec<bool>,
    pinned_tabs: Vec<bool>,
}

const MAX_LOOSE: usize = 200;
const MAX_PINS: usize = 100;

impl State {
    fn visible(&self, tab: usize) -> bool {
        self.pair.map_or(self.tab == tab, |pair| pair.contains(&tab))
    }

    fn select(&mut self, tab: usize) -> Result<(), &'static str> {
        if tab >= self.urls.len() { return Err("Invalid tab"); }
        self.tab = tab;
        self.pair = self.pair.filter(|pair| pair.contains(&tab));
        Ok(())
    }

    fn set_split(&mut self, other: usize) -> Result<(), &'static str> {
        if other == self.tab || self.private_tabs.get(other) != Some(&false)
            || self.private_tabs.get(self.tab) != Some(&false) { return Err("Invalid split tabs"); }
        self.pair = Some([self.tab, other]);
        Ok(())
    }

    fn set_tab_pinned(&mut self, tab: usize, pinned: bool, web_page: bool) -> Result<(), &'static str> {
        if self.private_tabs.get(tab) != Some(&false) || (pinned && !web_page) {
            return Err("Only normal web tabs can be pinned");
        }
        *self.pinned_tabs.get_mut(tab).ok_or("Invalid tab")? = pinned;
        Ok(())
    }

    fn reorder(&mut self, from: usize, to: usize) {
        let remap = |i| {
            if i == from { to } else if from < i && i <= to { i - 1 }
            else if to <= i && i < from { i + 1 } else { i }
        };
        self.tab = remap(self.tab);
        self.pair = self.pair.map(|pair| pair.map(remap));
        move_slot(&mut self.urls, from, to);
        move_slot(&mut self.private_tabs, from, to);
        move_slot(&mut self.pinned_tabs, from, to);
    }

    fn close_tab(&mut self, tab: usize) -> Result<(), &'static str> {
        if tab >= self.urls.len() { return Err("Invalid tab"); }
        if self.urls.len() == 1 { return Err("Cannot close the last tab"); }
        self.urls.remove(tab);
        if tab < self.private_tabs.len() { self.private_tabs.remove(tab); }
        if tab < self.pinned_tabs.len() { self.pinned_tabs.remove(tab); }
        if let Some(pair) = self.pair {
            if pair.contains(&tab) {
                self.tab = if tab == pair[0] { pair[1] } else { pair[0] };
                self.pair = None;
            } else {
                self.pair = Some(pair.map(|i| i - usize::from(tab < i)));
            }
        }
        self.tab = (self.tab - usize::from(tab < self.tab)).min(self.urls.len() - 1);
        Ok(())
    }
}

#[derive(Default, Serialize)]
struct NavigationState {
    id: u64,
    sleeping: bool,
    failure: Option<&'static str>,
    url: String,
    title: String,
    back: bool,
    forward: bool,
    zoom: Option<f64>,
}

fn move_slot<T>(items: &mut Vec<T>, from: usize, to: usize) {
    let item = items.remove(from);
    items.insert(to, item);
}

#[derive(Serialize)]
struct ShellState<'a> {
    #[cfg(target_os="macos")]
    mac_fullscreen: bool,
    #[cfg(target_os="macos")]
    mac_buttons_visible: Option<bool>,
    split: bool,
    can_add_tab: bool,
    handoff_error: bool,
    #[cfg(feature = "native-vault")]
    vault_hint: Option<serde_json::Value>,
    plugin_panel: Option<String>,
    plugin_notice: String,
    ui_update: bool,
    plugin_revision: u64,
    #[serde(flatten)]
    state: &'a State,
    navigation: Vec<NavigationState>,
    active_space: i64,
    spaces: Vec<SpaceInfo>,
    favorites_writable: bool,
    #[cfg(not(target_os = "macos"))]
    custom_title_bar: bool,
}

#[derive(Clone, Serialize)]
struct SpaceInfo {
    id: i64,
    name: String,
    color: String,
    private: bool,
}

enum PageCommand {
    Retire(BrowserView, OverlayController),
    Load(Frame, CefString),
    Back(Browser),
    Forward(Browser),
    Reload(Browser),
    Find(Browser, String, bool, bool),
    StopFind(Browser),
    Zoom(Browser, i32, bool),
    Print(Browser),
}

impl PageCommand {
    fn run(self) -> Result<(), &'static str> {
        match self {
            Self::Retire(view, pane) => { pane.destroy(); drop(view); }
            Self::Load(frame, url) => frame.load_url(Some(&url)),
            Self::Back(browser) => browser.go_back(),
            Self::Forward(browser) => browser.go_forward(),
            Self::Reload(browser) => browser.reload(),
            Self::Find(browser, text, forward, next) => crate::page_tools::find(&browser, &text, forward, next)?,
            Self::StopFind(browser) => crate::page_tools::stop_find(&browser),
            Self::Zoom(browser, step, private) => crate::page_tools::zoom::change(&browser, step, private)?,
            Self::Print(browser) => browser.host().ok_or("Page view unavailable")?.print(),
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", content = "payload", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Customize(crate::customize::Request),
    CloneControl(crate::customize::Control),
    Plugin(plugin_host::Request),
    State {},
    #[cfg(target_os="macos")]
    MacWindowButtons { visible: bool },
    #[cfg(target_os="macos")]
    MacFullscreen { enabled: bool },
    SecurityRead {},
    SecuritySave { require_approval: bool },
    PreviewIssue { improvement: bool, portuguese: bool },
    OpenIssue { body: String },
    DiscardIssue {},
    PaletteOpen { from_page: bool },
    PaletteClose { restore: bool },
    #[cfg(feature = "native-vault")]
    VaultManage(vault::Request),
    VaultState {},
    VaultSave {},
    VaultFill {},
    Favorites {},
    FavoriteIcon { url: String },
    BoostReview { url: String },
    RevokeReviewedBoost { url:String, name:String },
    ToggleProposal { url: String, stamp:String, enabled:bool },
    ApproveProposal { url: String, stamp: String },
    ApproveBoost { name: String, url: String, css: String },
    RevokeBoost { name: String, url: String },
    DiscoverImportProfiles {},
    ReadImportProfile { id: String },
    ApplyBrowserImport { category: import_host::Category },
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
    TerminalState { session: Option<u64>, after: Option<u64> },
    TerminalProfiles {},
    TerminalApprove { profile: String, space:i64 },
    TerminalRevoke { profile: String, space:i64 },
    TerminalOpen { profile: String, space:i64 },
    TerminalWrite { session:u64, text: String },
    TerminalResize { session:u64, cols:u16, rows:u16 },
    TerminalClose { session:u64 },
    UpdateCheck { #[serde(default)] automatic: bool },
    UpdateOpen {},
    UpdateDismiss {},
    UpdateDownload {},
    UpdateDownloadUi {},
    UiUpdateReady {},
    UpdatePoll {},
    UpdateReveal {},
    AgentAvailable {},
    AgentState {},
    AgentPrepare {},
    AgentApprove { token: String },
    AgentAsk {
        text: String,
        #[serde(default, rename = "followUps")] follow_ups: Vec<crate::agent_bridge::FollowUp>,
        #[serde(default, rename = "cloneFirst")] clone_first: bool,
    },
    AgentCancel {},
    AgentUndo { change: String },
    AgentTake { id: u64 },
    History { query: String },
    HistoryPage { query: String, #[serde(default)] offset: usize },
    RemoveHistory { url: String, time: u64, query: String },
    RemoveHistoryDay { start: u64, end: u64, query: String },
    ClearHistory {},
    Downloads {},
    CancelDownload { id: u32 },
    ShowDownload { id: u32 },
    OpenDownload { id: u32 },
    RemoveDownload { id: u32 },
    ClearFinishedDownloads {},
    Permissions {},
    AnswerPermission(crate::permissions::Answer),
    SitePermissions {},
    RevokeSitePermissions { origin: String },
    Preferences {},
    SetPreferences(crate::preferences::Preferences),
    Note { name: String },
    NotesList { #[serde(default)] query: String },
    CreateNote { name: String, text: String, url: Option<String>, #[serde(default)] portuguese: bool },
    RemoveNote { name: String, revision: String },
    IdleList {},
    IdleClear {},
    IdleOpen { url: String, at: u64 },
    ArchiveList {},
    ArchiveClear {},
    ArchiveOpen { url: String, space: i64 },
    SetNote { name: String, revision: String, text: String },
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
    HomeTab {},
    QuickLink { index: usize },
    ProductLogo {},
    #[cfg(not(target_os = "macos"))]
    WindowControl { control: WindowControl },
    NewPrivateTab {},
    CloseTab { tab: usize },
    SetTabPinned { tab: usize, pinned: bool },
    ReorderTab { id: u64, before: Option<u64>, pinned: bool },
    SetSidebar { collapsed: bool },
    Select { tab: usize },
    Split { enabled: bool, other: Option<u64> },
    Retry { id: u64 },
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

struct TabSlot {
    id: u64,
    live: Option<(BrowserView, OverlayController)>,
    title: String,
    last_used: std::time::Instant,
    failure: Option<&'static str>,
    played_audio: bool,
    pending_url: Option<String>,
}

impl TabSlot {
    fn new(title: String) -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        Self { id: NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed), live: None, title,
            last_used: std::time::Instant::now(), failure: None, played_audio: false, pending_url: None }
    }
}

#[cfg(not(target_os = "macos"))]
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum WindowControl { Minimize, MaximizeOrRestore, Close }

struct LiveSpace {
    info: SpaceInfo,
    context: RequestContext,
    permissions: PermissionRoute,
    downloads: crate::downloads::Downloads,
    slots: Vec<TabSlot>,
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
    struct ContextReady { task: Option<Task> }
    impl RequestContextHandler {
        fn on_request_context_initialized(&self, context: Option<&mut RequestContext>) {
            if let Some(context) = context {
                crate::page_tools::apply_spellcheck(context);
                PREFERENCES.with_borrow(|p| product_settings::apply_theme(context, &p.theme));
            }
            // An in-memory context can notify inline, before the creating Lab call returns.
            if let Some(mut task) = self.task.clone() { post_task(ThreadId::UI, Some(&mut task)); }
        }
    }
}

impl LiveSpace {
    fn new(space: NormalSpace, private: bool, empty_tabs: usize, ready: Option<Box<dyn FnOnce()>>) -> Option<Self> {
        let mut settings = RequestContextSettings::default();
        let share = !private && PREFERENCES.with_borrow(|prefs| !prefs.session_per_space);
        let space_dir = DATA_DIR.with_borrow(Clone::clone).filter(|_| !private)
            .map(|root| root.join("chromium").join(if share { "shared".into() } else { format!("space-{}", space.id.0) }));
        if let Some(path) = &space_dir {
            crate::private_dir(path).ok()?;
            settings.cache_path = path.to_str()?.into();
        }
        let run = Rc::new(RefCell::new(None));
        let task = ready.as_ref().map(|_| ContextReadyTask::new(run.clone()));
        let mut handler = ContextReady::new(task);
        let context = if share {
            SHARED_CONTENT.with_borrow_mut(|shared| {
                if let Some(existing) = shared {
                    return request_context_cef_create_context_shared(Some(existing), Some(&mut handler));
                }
                let first = request_context_create_context(Some(&settings), Some(&mut handler))?;
                *shared = Some(first.clone());
                Some(first)
            })?
        } else { request_context_create_context(Some(&settings), Some(&mut handler))? };
        let permissions = crate::permissions::State::for_context(context.clone(), private, space_dir.as_deref(), share)?;
        *run.borrow_mut() = ready;
        let downloads = if private { crate::downloads::Downloads::default() } else { DOWNLOADS.with(Clone::clone) };
        let mut state = State::default();
        let mut slots = Vec::new();
        let restore = PREFERENCES.with_borrow(|p| p.restore_tabs);
        for (page, pinned, active) in space.pinned_tabs.into_iter().map(|pin| (pin, true, false))
            .chain(space.tabs.into_iter().filter(|_| restore).map(|tab| (Pin { url: tab.url, title: tab.title }, false, tab.active))) {
            if active { state.tab = state.urls.len(); }
            state.urls.push(page.url.clone());
            state.pinned_tabs.push(pinned);
            slots.push(TabSlot::new(page.title));
        }
        if state.urls.is_empty() {
            state.urls.resize(empty_tabs, String::new());
            state.pinned_tabs.resize(empty_tabs, false);
            slots.resize_with(empty_tabs, || TabSlot::new(String::new()));
        }
        state.private_tabs.resize(state.urls.len(), private);
        Some(Self {
            info: SpaceInfo { id: space.id.0, name: space.name, color: space.color, private },
            context, permissions, downloads, slots, state,
        })
    }

    fn make_tab(&mut self, window: &Window, url: &str) -> Result<(BrowserView, OverlayController), &'static str> {
        let view = site_view(&mut self.context, self.info.private, &self.permissions, self.downloads.clone(), url)
            .ok_or("Cannot create tab view")?;
        let pane = window.add_overlay_view(Some(&mut View::from(&view)), DockingMode::CUSTOM, 1)
            .ok_or("Cannot attach tab view")?;
        pane.set_visible(0);
        Ok((view, pane))
    }

    fn content_browser(&self, tab: usize) -> Option<Browser> {
        self.slots.get(tab)?.live.as_ref()?.0.browser()
    }

    fn browser_tab(&self, id: i32) -> Option<usize> {
        (0..self.slots.len()).find(|&i| self.content_browser(i).is_some_and(|b| b.identifier() == id))
    }

    fn wake(&mut self, window: &Window, tab: usize) -> Result<(), &'static str> {
        if self.slots[tab].live.is_none() {
            let url = self.state.urls[tab].clone();
            // The shell owns the empty tab. Attach a native page only when there is a site to show.
            if !url.is_empty() {
                self.slots[tab].live = Some(self.make_tab(window, &url)?);
            }
        } else if !self.info.private && let Some(browser) = self.content_browser(tab) {
            crate::page_tools::zoom::restore_current(&browser);
        }
        self.slots[tab].last_used = std::time::Instant::now();
        Ok(())
    }

    fn touch_visible(&mut self) {
        for (i, slot) in self.slots.iter_mut().enumerate() {
            if self.state.visible(i) { slot.last_used = std::time::Instant::now(); }
        }
    }

    fn select(&mut self, window: &Window, tab: usize) -> Result<(), &'static str> {
        if tab >= self.slots.len() { return Err("Invalid tab"); }
        self.wake(window, tab)?;
        self.touch_visible();
        self.state.select(tab)
    }

    fn push_tab(&mut self, page: Pin, pinned: bool) {
        self.slots.push(TabSlot::new(page.title));
        self.state.urls.push(page.url);
        self.state.private_tabs.push(self.info.private);
        self.state.pinned_tabs.push(pinned);
    }

    fn new_tab(&mut self, window: &Window, page: Pin) -> Result<(), &'static str> {
        let live = if page.url.is_empty() { None } else { Some(self.make_tab(window, &page.url)?) };
        self.touch_visible();
        self.state.tab = self.slots.len();
        self.state.pair = None;
        self.push_tab(page, false);
        self.slots[self.state.tab].live = live;
        Ok(())
    }

    fn page_at(&self, index: usize) -> Option<Pin> {
        let slot = self.slots.get(index)?;
        let browser = self.content_browser(index);
        let entry = browser.as_ref().and_then(|b| b.host()?.visible_navigation_entry());
        let live_url = browser.and_then(|b| b.main_frame()).and_then(|f| web_url(&CefString::from(&f.url()).to_string()));
        let url = if slot.failure.is_some() { None } else { live_url }.or_else(|| web_url(&self.state.urls[index]))?;
        let title = entry.filter(|e| web_url(&CefString::from(&e.url()).to_string()).as_ref() == Some(&url))
            .map(|e| CefString::from(&e.title()).to_string()).filter(|t| !t.is_empty()).unwrap_or_else(|| slot.title.clone());
        let mut units = 0;
        let title = title.chars().take_while(|c| { units += c.len_utf16(); units <= 200 }).collect();
        Some(Pin { url, title })
    }

    fn snapshot(&self) -> NormalSpace {
        debug_assert!(!self.info.private);
        let mut pinned_tabs = Vec::new();
        let mut tabs = Vec::new();
        let mut last = None;
        let restore = PREFERENCES.with_borrow(|p| p.restore_tabs);
        for index in 0..self.slots.len() {
            if let Some(page) = self.page_at(index) {
                if self.state.pinned_tabs[index] {
                    pinned_tabs.push(page);
                } else if restore {
                    let rank = (index == self.state.tab, self.slots[index].last_used);
                    if last.is_none_or(|(_, prev)| rank > prev) { last = Some((tabs.len(), rank)); }
                    tabs.push(Tab { url: page.url, title: page.title, active: false });
                }
            }
        }
        if let Some((i, _)) = last { tabs[i].active = true; }
        NormalSpace { id: NormalSpaceId(self.info.id), name: self.info.name.clone(),
            color: self.info.color.clone(), pinned_tabs, tabs }
    }

}

struct Lab {
    handoff_error: bool,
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

    fn visible_page(&self, source: &Browser) -> Option<usize> {
        self.active.slots.iter().position(|slot| slot.live.as_ref().is_some_and(|(view, pane)|
            pane.is_visible() != 0 && view.browser().is_some_and(|b| b.identifier() == source.identifier())))
    }

    fn retry(&mut self, tab: usize) -> Result<PageCommand, &'static str> {
        let failure = self.active.slots[tab].failure.ok_or("No failed page")?;
        let url = web_url(&self.active.state.urls[tab]).ok_or("Invalid retry address")?;
        let command = if failure == "crash" {
            let window = self.window().ok_or("Window unavailable")?;
            let replacement = self.active.make_tab(&window, &url)?;
            let (view, pane) = self.active.slots[tab].live.replace(replacement).expect("crashed browser");
            self.active.slots[tab].played_audio = false;
            PageCommand::Retire(view, pane)
        } else {
            let frame = self.content_browser(tab).and_then(|b| b.main_frame()).ok_or("Page frame unavailable")?;
            PageCommand::Load(frame, url.as_str().into())
        };
        self.active.slots[tab].failure = None;
        if let Some(window) = self.window() { self.layout(&window); }
        Ok(command)
    }

    fn live_url(&self, tab: usize) -> Option<String> {
        if self.active.slots.get(tab)?.failure.is_some() { return None; }
        let frame = self.content_browser(tab)?.main_frame()?;
        web_url(&CefString::from(&frame.url()).to_string())
    }

    fn live_spaces_mut(&mut self) -> impl Iterator<Item = &mut LiveSpace> {
        std::iter::once(&mut self.active).chain(&mut self.inactive)
    }

    fn live_spaces(&self) -> impl Iterator<Item = &LiveSpace> {
        std::iter::once(&self.active).chain(&self.inactive)
    }

    fn check_slots(&self, count: usize) -> Result<(), &'static str> {
        if self.live_spaces().map(|space| space.state.pinned_tabs.iter().filter(|pin| !**pin).count()).sum::<usize>()
            + usize::from(self.pending_space.is_some()) + count > MAX_LOOSE {
            return Err("Total tab limit reached");
        }
        Ok(())
    }

    fn pin_tab(&mut self, tab: usize, pinned: bool) -> Result<(), &'static str> {
        let web_page = self.active.page_at(tab).is_some();
        if self.active.state.pinned_tabs.get(tab) == Some(&!pinned) {
            if pinned && self.active.state.pinned_tabs.iter().filter(|p| **p).count() >= MAX_PINS {
                return Err("Too many pinned tabs");
            }
            if !pinned { self.check_slots(1)?; }
        }
        self.active.state.set_tab_pinned(tab, pinned, web_page)
    }

    fn new_tab(&mut self, url: String) -> Result<(), &'static str> {
        self.check_slots(1)?;
        let window = self.window().ok_or("Window unavailable")?;
        self.active.new_tab(&window, Pin { url, title: String::new() })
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
        space.wake(&window, space.state.tab)?;
        self.activate(space);
        Ok(())
    }

    fn activate(&mut self, space: LiveSpace) {
        self.active.touch_visible();
        for (_, pane) in self.active.slots.iter().filter_map(|slot| slot.live.as_ref()) { pane.set_visible(0); }
        self.active.state.pair = None;
        if !space.info.private { self.last_normal = NormalSpaceId(space.info.id); }
        self.inactive.push(std::mem::replace(&mut self.active, space));
    }

    fn switch_space(&mut self, id: i64) -> Result<(), &'static str> {
        if self.active.info.id == id { return Ok(()); }
        let index = self.inactive.iter().position(|space| space.info.id == id).ok_or("Unknown space")?;
        let window = self.window().ok_or("Window unavailable")?;
        let space = &mut self.inactive[index];
        space.wake(&window, space.state.tab)?;
        let space = self.inactive.remove(index);
        self.activate(space);
        Ok(())
    }

    fn delete_space(&mut self, id: i64) -> Result<LiveSpace, &'static str> {
        let target = self.live_spaces().find(|space| space.info.id == id).ok_or("Unknown space")?;
        let private = target.info.private;
        let replacement = if self.last_normal.0 != id {
            Some(self.last_normal.0)
        } else {
            self.live_spaces().find(|space| !space.info.private && space.info.id != id).map(|space| space.info.id)
        };
        if !private && replacement.is_none() { return Err("Cannot delete the last normal space"); }
        if terminal_sessions::space_running(id) { return Err("Close the terminals of this space first"); }
        if !private && DATA_DIR.with_borrow(Option::is_some) {
            if id == self.active.info.id {
                let window = self.window().ok_or("Window unavailable")?;
                let fallback = self.inactive.iter_mut()
                    .find(|space| Some(space.info.id) == replacement).ok_or("Unknown space")?;
                fallback.wake(&window, fallback.state.tab)?;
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
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
                crate::spaces::save(root, &snapshot)
            }).map_err(|_| "Cannot save space deletion")?;
        }
        if id == self.active.info.id {
            self.switch_space(replacement.ok_or("No normal space available")?)?;
        }
        if self.last_normal.0 == id {
            self.last_normal = NormalSpaceId(replacement.expect("remaining normal space"));
        }
        let index = self.inactive.iter().position(|space| space.info.id == id).expect("inactive space");
        Ok(self.inactive.remove(index))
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

    fn restore_session(&mut self, space_id: i64) -> Result<(), &'static str> {
        if self.active.info.private { return Err("Cannot restore into a private space"); }
        let saved = self.session.clone().ok_or("No session is available")?;
        let saved: crate::spaces::NormalSpaces = serde_json::from_value(saved).map_err(|_| "Invalid saved space")?;
        let space = saved.spaces.into_iter().find(|space| space.id.0 == space_id).ok_or("Unknown saved space")?;
        let urls: Vec<_> = space.pinned_tabs.into_iter().map(|pin| (pin, true, false))
            .chain(space.tabs.into_iter().map(|tab| (crate::spaces::Pin { url: tab.url, title: tab.title }, false, tab.active))).collect();
        if urls.is_empty() { return Err("The saved space has no open pages"); }
        let pins = urls.iter().filter(|(_, pinned, _)| *pinned).count();
        if pins + self.active.state.pinned_tabs.iter().filter(|p| **p).count() > MAX_PINS {
            return Err("Too many pinned tabs");
        }
        if urls.iter().any(|(page, _, _)| web_url(&page.url).is_none()) { return Err("Invalid saved URL"); }
        self.check_slots(urls.len() - pins)?;
        let active = urls.iter().rposition(|(_, _, active)| *active).unwrap_or(0);
        let window = self.window().ok_or("Window unavailable")?;
        let live = self.active.make_tab(&window, &urls[active].0.url)?;
        let index = self.active.slots.len() + active;
        self.active.touch_visible();
        for (page, pinned, _) in urls { self.active.push_tab(page, pinned); }
        self.active.state.pair = None;
        self.active.state.select(index)?;
        self.active.slots[index].live = Some(live);
        Ok(())
    }

    fn shell_state(&self) -> Result<String, &'static str> {
        let navigation = (0..self.active.state.urls.len()).map(|tab| {
            let slot = &self.active.slots[tab];
            let base = NavigationState { id: slot.id, sleeping: slot.live.is_none(), failure: slot.failure,
                title: slot.title.clone(), url: self.active.state.urls[tab].clone(), ..Default::default() };
            let Some(browser) = self.content_browser(tab) else { return base };
            let url = browser.main_frame()
                .and_then(|frame| web_url(&CefString::from(&frame.url()).to_string()))
                .filter(|_| slot.failure.is_none()).unwrap_or_else(|| if slot.failure.is_some() { base.url.clone() } else { String::new() });
            let zoom = browser.host().map(|host| 1.2_f64.powf(host.zoom_level())).filter(|value| value.is_finite());
            let title = browser.host().and_then(|host| host.visible_navigation_entry())
                .filter(|entry| web_url(&CefString::from(&entry.url()).to_string()).as_ref() == Some(&url))
                .map(|entry| CefString::from(&entry.title()).to_string().chars().take(256).collect())
                .filter(|t: &String| !t.is_empty()).unwrap_or_else(|| base.title.clone());
            NavigationState { url, title, back: browser.can_go_back() != 0, forward: browser.can_go_forward() != 0, zoom, ..base }
        }).collect();
        let mut spaces: Vec<_> = self.live_spaces().map(|space| space.info.clone()).collect();
        spaces.sort_by_key(|space| space.id);
        serde_json::to_string(&ShellState {
            #[cfg(target_os="macos")]
            mac_fullscreen: crate::mac::fullscreen(),
            #[cfg(target_os="macos")]
            mac_buttons_visible: self.window().and_then(|w|crate::mac::native_buttons(&w,None)),
            split: self.active.state.pair.is_some(), can_add_tab: self.check_slots(1).is_ok(), handoff_error: self.handoff_error,
            #[cfg(feature = "native-vault")]
            vault_hint: if self.active.slots[self.active.state.tab].failure.is_some() || plugin_host::panel_open() || self.active.info.private || self.active.state.private_tabs.get(self.active.state.tab) != Some(&false) { None } else {
                self.content_browser(self.active.state.tab).and_then(|b| VAULT.with_borrow(|slot| Some(slot.as_ref()?.hint(&b))))
            },
            ui_update: crate::ui_update::resources().is_some(), plugin_panel: plugin_host::panel_name(), plugin_notice: plugin_host::notice(), plugin_revision: plugin_host::revision(), state: &self.active.state, navigation, active_space: self.active.info.id,
            spaces, favorites_writable: self.favorites_writable && !self.active.info.private,
            #[cfg(not(target_os = "macos"))]
            custom_title_bar: CUSTOM_TITLE_BAR.get(),
        }).map_err(|_| "Cannot encode state")
    }

    fn layout(&self, window: &Window) {
        let bounds = window.client_area_bounds_in_screen();
        let (width, height) = (bounds.width.max(0), bounds.height.max(0));
        let header = 88;
        #[cfg(not(target_os = "macos"))]
        let header = header + if CUSTOM_TITLE_BAR.get() { product_settings::TITLE_HEIGHT } else { 0 };
        let header = header.min(height);
        let area = self.area.as_ref().map_or(
            Rect { x: 0, y: header, width, height: height - header },
            |area| area.clipped(width, height),
        );
        let area = if self.palette_open { Rect::default() } else { area };
        let panel = plugin_host::layout(&area);
        let left = if self.active.state.pair.is_some() { area.width / 2 } else { area.width };
        for (tab, slot) in self.active.slots.iter().enumerate() {
            let Some((_, pane)) = &slot.live else { continue };
            let offset = if self.active.state.pair.is_some_and(|pair| pair[1] == tab) { left } else { 0 };
            let width = if self.active.state.pair.is_some_and(|pair| pair[1] == tab) { area.width - left } else { left };
            let has_area = width > 0 && area.height > 0;
            if has_area {
                pane.set_bounds(Some(&Rect { x: area.x + offset, y: area.y, width, height: area.height }));
            }
            pane.set_visible(i32::from(!panel && has_area && !self.active.state.urls[tab].is_empty() && slot.failure.is_none() && self.active.state.visible(tab)));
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
    #[cfg(feature = "native-vault")]
    if matches!(action, Action::VaultManage(vault::Request::Edit { .. })) { return Ok(action); }
    if request.len() > 8192 && !matches!(action, Action::AgentAsk { .. } | Action::Navigate { .. } | Action::TerminalWrite { .. } | Action::SetPreferences(_) | Action::SetNote { .. } | Action::CreateNote { .. } | Action::ApproveBoost { .. } | Action::Customize(crate::customize::Request::Save { .. })) {
        return Err("Request too large");
    }
    Ok(action)
}

fn refresh_open_boosts(lab: &Lab, root: &std::path::Path) {
    use std::time::SystemTime;
    type Stamp = Option<(SystemTime,u64)>;
    thread_local! { static SEEN: RefCell<Option<(Stamp,Stamp,Stamp,bool)>> = const { RefCell::new(None) }; }
    let stamp=|name:&str| {
        let meta=std::fs::symlink_metadata(root.join(name)).ok()?;
        Some((meta.modified().ok()?,meta.len()))
    };
    let sealed=stamp("boosts-approved.json");
    let proposed=stamp("agent/cef-config/boosts.json");
    let signature=Some((sealed,proposed,stamp("boosts-disabled.json"),crate::security::require_approval(root)));
    if SEEN.with(|slot| slot.replace(signature)) == signature { return; }
    let store=crate::boosts::Store::profile(root).ok();
    apply_live_boosts(lab,store.as_ref());
}

fn apply_live_boosts(lab: &Lab, store: Option<&crate::boosts::Store>) {
    for space in lab.live_spaces().filter(|s| !s.info.private) {
        for (tab, private) in space.state.private_tabs.iter().enumerate() {
            if !private && let Some(frame)=space.content_browser(tab).and_then(|b|b.main_frame()) {
                crate::boosts::refresh_frame(&frame,store);
            }
        }
    }
}

fn install_preferences(lab:&mut Lab, preferences:crate::preferences::Preferences) -> Result<(), &'static str> {
    let restore = preferences.restore_tabs;
    let previous = PREFERENCES.with(|slot| slot.replace(preferences));
    if !restore && previous.restore_tabs {
        strip_loose_tabs(&mut lab.session);
        lab.persist_spaces().map_err(|_| "Cannot save tab restoration preference")?;
    }
    #[cfg(feature = "native-vault")]
    PREFERENCES.with_borrow(|p| {
        if previous.password_manager != p.password_manager {
            VAULT.with_borrow_mut(|s| { if let Some(v) = s { v.set_enabled(p.password_manager); } });
        }
    });
    PREFERENCES.with_borrow(|p| {
        if previous.theme != p.theme {
            product_settings::update_dark(&p.theme, lab.window().as_ref());
            if let Some(context) = lab.shell.browser().and_then(|browser| browser.host()).and_then(|host| host.request_context()) {
                product_settings::apply_theme(&context, &p.theme);
            }
            for space in lab.live_spaces().chain(&lab.pending_space) {
                product_settings::apply_theme(&space.context, &p.theme);
                for (view, _) in space.slots.iter().filter_map(|slot| slot.live.as_ref()) {
                    view.set_background_color(product_settings::background());
                }
            }
        }
    });
    if PREFERENCES.with_borrow(|p| previous.spellcheck != p.spellcheck || previous.language != p.language) {
        for space in lab.live_spaces().chain(&lab.pending_space) {
            crate::page_tools::apply_spellcheck(&space.context);
        }
    }
    if PREFERENCES.with_borrow(|p| previous.agent_provider != p.agent_provider) {
        let _ = AGENT.with(|slot| slot.take());
    }
    Ok(())
}

fn command(action: Action) -> Result<String, &'static str> {
    #[cfg(target_os="macos")]
    if matches!(action,Action::MacWindowButtons{..}|Action::MacFullscreen{..}) {
        let window=LAB.with_borrow(|lab|lab.as_ref().and_then(Lab::window)).ok_or("Window unavailable")?;
        return match action {
            Action::MacWindowButtons{visible} => Ok(crate::mac::show_buttons(&window,visible).to_string()),
            Action::MacFullscreen{enabled} => {window.set_fullscreen(i32::from(enabled)); Ok("null".into())}
            _=>unreachable!(),
        };
    }
    #[cfg(not(target_os = "macos"))]
    if let Action::WindowControl { control } = action {
        if !CUSTOM_TITLE_BAR.get() { return Err("Custom title bar is not active"); }
        let window = LAB.with_borrow(|lab| lab.as_ref().and_then(Lab::window)).ok_or("Window unavailable")?;
        match control {
            WindowControl::Minimize => window.minimize(),
            WindowControl::MaximizeOrRestore if window.is_maximized() != 0 => window.restore(),
            WindowControl::MaximizeOrRestore => window.maximize(),
            WindowControl::Close => window.close(),
        }
        return Ok("null".into());
    }
    if let Action::CloneControl(control) = action {
        if !LAB.with_borrow(|lab| lab.as_ref().is_some_and(|lab| !lab.active.info.private && lab.active.state.private_tabs.get(lab.active.state.tab)==Some(&false))) {
            return Err("Clone controls unavailable");
        }
        use crate::customize::Control;
        let action = match control {
            Control::State {} => None, Control::Back {} => Some(Action::Back {}),
            Control::Forward {} => Some(Action::Forward {}), Control::Reload {} => Some(Action::Reload {}),
            Control::NewTab {} => Some(Action::NewTab {}), Control::Select { tab } => Some(Action::Select { tab }),
            Control::Navigate { url } => Some(Action::Navigate { url }),
            Control::Close {} => LAB.with_borrow(|lab| lab.as_ref().map(|l| Action::CloseTab {tab:l.active.state.tab})),
        };
        if let Some(action) = action { command(action)?; }
        return LAB.with_borrow(|lab| {
            let lab = lab.as_ref().ok_or("Window unavailable")?;
            Ok(serde_json::json!({"tab":lab.active.state.tab,"count":lab.active.state.urls.len()}).to_string())
        });
    }
    #[cfg(feature = "native-vault")]
    if matches!(action, Action::State {} | Action::VaultState {}) { poll_vault(); }
    if let Action::Plugin(request) = action { return plugin_host::handle(request); }
    if matches!(action, Action::SwitchSpace{..} | Action::CreateSpace{..} | Action::NewPrivateTab{} | Action::DeleteSpace{..}) {
        plugin_host::clear();
    } else if matches!(action, Action::Select{..} | Action::NewTab{} | Action::HomeTab{} | Action::QuickLink{..} | Action::CloseTab{..} | Action::Navigate{..} | Action::Search{..} | Action::Split{..}) {
        plugin_host::close_panel();
    }
    match action {
        #[cfg(feature = "native-vault")]
        Action::VaultManage(request) => return vault_manage(request),
        Action::VaultState {} => return Ok(vault_state()),
        Action::VaultSave {} | Action::VaultFill {} =>
            return Ok(format!(r#"{{"accepted":{}}}"#, request_vault(matches!(action, Action::VaultSave {})))),
        _ => {}
    }
    #[cfg(feature = "native-vault")]
    let previous_vault_browser = active_vault_browser().map(|browser| browser.identifier());
    let mut navigation = None;
    let mut closed = None;
    let mut deleted = None;
    let mut answer = None;
    let response = LAB.with_borrow_mut(|lab| {
        let lab = lab.as_mut().ok_or("Window unavailable")?;
        let retry_handoff = lab.handoff_error && matches!(action, Action::CloseTab {..} | Action::DeleteSpace {..} | Action::SetTabPinned {..} | Action::ReorderTab {..});
        let save_normal = !lab.active.info.private && matches!(action,
            Action::CloseTab { .. } | Action::RestoreSession { .. } | Action::ReopenTab {} | Action::ArchiveOpen { .. } |
            Action::Select { .. } | Action::Split { .. } | Action::SetTabPinned { .. } | Action::ReorderTab { .. });
        let previous_normal = lab.last_normal;
        let mut save_metadata = false;
        match action {
            #[cfg(target_os="macos")]
            Action::MacWindowButtons{..}|Action::MacFullscreen{..} => unreachable!(),
            Action::State {} => {
                DATA_DIR.with_borrow(|root| {
                    if let Some(root) = root { refresh_open_boosts(lab,root); }
                });
                return lab.shell_state();
            }
            Action::UiUpdateReady {} => {
                if let Some(root) = DATA_DIR.with_borrow(Clone::clone) {
                    crate::ui_update::ready(&root).map_err(|_| "Cannot confirm UI update")?;
                }
                return Ok("true".into());
            }
            Action::SecurityRead {} | Action::SecuritySave { .. } => {
                if lab.active.info.private || lab.active.state.private_tabs.get(lab.active.state.tab) != Some(&false) {
                    return Err("Security settings require a normal tab");
                }
                let root = DATA_DIR.with_borrow(Clone::clone).ok_or("No CEF data directory")?;
                if let Action::SecuritySave { require_approval } = action {
                    crate::security::set(&root, require_approval).map_err(|_| "Cannot save security settings")?;
                    refresh_open_boosts(lab, &root);
                }
                return Ok(serde_json::json!({"require_approval": crate::security::require_approval(&root)}).to_string());
            }
            #[cfg(not(target_os = "macos"))]
            Action::WindowControl { .. } => unreachable!(),
            Action::ProductLogo {} => return DATA_DIR.with_borrow(|root|
                serde_json::to_string(&product_settings::logo(root.as_deref())).map_err(|_| "Cannot encode logo")),
            Action::PreviewIssue { improvement, portuguese } => return Ok(crate::help::preview(improvement, portuguese)),
            Action::DiscardIssue {} => { crate::help::discard(); return Ok("null".into()); }
            Action::OpenIssue { body } => {
                let url = crate::help::consume(&body).ok_or("Review the issue first")?;
                crate::help::open(&url).map_err(|_| "Cannot open system browser")?;
                return Ok("true".into());
            }
            Action::CloneControl(_) => unreachable!(),
            Action::Customize(request) => {
                if lab.active.info.private || lab.active.state.private_tabs[lab.active.state.tab] { return Err("Customization unavailable in private space"); }
                if AGENT.with_borrow(|bridge| bridge.as_ref().is_some_and(|b| b.pending())) {
                    return Err("Wait for the agent before changing customization files");
                }
                let root = DATA_DIR.with_borrow(Clone::clone).ok_or("No CEF data directory")?;
                let pause_plugins=matches!(request, crate::customize::Request::Factory{enabled:true});
                let result=crate::customize::handle(&root, request).map_err(|_| "Could not apply interface customization")?;
                if pause_plugins { plugin_host::clear(); }
                let mut state:serde_json::Value=serde_json::from_str(&result).map_err(|_| "Invalid customization state")?;
                match crate::customize::effective_preferences(&root) {
                    Ok(prefs) => {
                        state["preferences"]=serde_json::to_value(&prefs).map_err(|_| "Invalid preferences")?;
                        if PREFERENCES.with_borrow(|current|current!=&prefs) { install_preferences(lab,prefs)?; }
                    }
                    Err(_) => state["invalid"]=true.into(),
                }
                return Ok(state.to_string());
            }
            Action::PaletteOpen { from_page } => {
                if !lab.palette_open {
                    if from_page {
                        let tab = lab.active.slots.iter().position(|s| s.live.as_ref().is_some_and(|(v,p)|
                            p.is_visible() != 0 && v.browser().is_some_and(|b| Some(b.identifier()) == lab.palette_page))).ok_or("Command bar source is no longer visible")?;
                        lab.active.state.select(tab)?;
                    } else {
                        lab.palette_page = None;
                    }
                    lab.palette_open = true;
                    lab.shell.request_focus();
                }
                if let Some(window) = lab.window() { lab.layout(&window); }
                let mut tabs = Vec::new();
                if !lab.active.info.private {
                    for space in lab.inactive.iter().filter(|space| !space.info.private) {
                        for tab in 0..space.state.urls.len() {
                            if !space.state.private_tabs[tab] && let Some(page) = space.page_at(tab) {
                                tabs.push(serde_json::json!({"space": space.info.id, "tab": tab, "url": page.url, "title": page.title}));
                            }
                        }
                    }
                }
                return Ok(format!(r#"{{"state":{},"tabs":{}}}"#, lab.shell_state()?, serde_json::Value::Array(tabs)));
            }
            Action::PaletteClose { restore } => {
                lab.palette_open = false;
                if let Some(window) = lab.window() { lab.layout(&window); }
                let origin = lab.palette_page.take();
                if restore && let Some(id) = origin {
                    for (view, pane) in lab.active.slots.iter().filter_map(|s| s.live.as_ref()) {
                        if pane.is_visible() != 0 && view.browser().is_some_and(|b| b.identifier() == id) {
                            view.request_focus();
                            return Ok("true".into());
                        }
                    }
                }
                return Ok("false".into());
            }
            Action::Plugin(_) => unreachable!(),
            #[cfg(feature = "native-vault")]
            Action::VaultManage(_) => unreachable!(),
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
            Action::BoostReview {ref url} | Action::ApproveProposal {ref url,..}
            | Action::ToggleProposal {ref url,..} | Action::RevokeReviewedBoost {ref url,..} => {
                let tab = lab.active.state.tab;
                if lab.active.info.private || lab.active.state.private_tabs[tab] || lab.live_url(tab).as_ref() != Some(url) {
                    return Err("Boost requires the reviewed normal page");
                }
                let root = DATA_DIR.with_borrow(Clone::clone).ok_or("No CEF data directory")?;
                let mut store = crate::boosts::Store::profile(&root).map_err(|_| "Cannot open boosts")?;
                match action {
                    Action::ToggleProposal {ref stamp, enabled,..} =>
                        store.toggle(&root,url,stamp,enabled).map_err(|_| "Could not change automatic style")?,
                    Action::ApproveProposal {ref stamp,..} =>
                        store.approve_review(&root,url,stamp).map_err(|_| "Boost changed; review again")?,
                    Action::RevokeReviewedBoost {ref name,..} =>
                        store.revoke(name,url).map_err(|_| "Cannot revoke boost")?,
                    _ => return store.review(&root,url).map(|v|v.to_string()).map_err(|_| "Could not list boost proposals"),
                }
                apply_live_boosts(lab,Some(&store));
                return Ok("true".into());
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
            Action::ImportFavorites {} | Action::ImportFavoritesStatus {} | Action::ConfirmImportFavorites {}
            | Action::CancelImportFavorites {} | Action::DiscoverImportProfiles {} | Action::ReadImportProfile { .. }
            | Action::ApplyBrowserImport { .. } => return import_host::handle(lab, action),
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
            Action::RestoreSession { space } => lab.restore_session(space)?,
            Action::CreateSpace { private, .. } => {
                lab.activate_prepared_space()?;
                save_metadata = !private;
            }
            Action::SwitchSpace { space } => lab.switch_space(space)?,
            Action::DeleteSpace { space } => {
                deleted = Some(lab.delete_space(space)?);
            }
            Action::TerminalState { .. } | Action::TerminalProfiles {} | Action::TerminalApprove { .. }
            | Action::TerminalRevoke { .. } | Action::TerminalOpen { .. } | Action::TerminalWrite { .. } | Action::TerminalResize { .. } | Action::TerminalClose { .. } => {
                return terminal_sessions::action(action, lab.active.info.id, lab.active.info.private || lab.active.state.private_tabs[lab.active.state.tab]);
            }
            Action::UpdateCheck { .. } | Action::UpdateDownload {} | Action::UpdateDownloadUi {} | Action::UpdatePoll {} | Action::UpdateReveal {}
            | Action::UpdateOpen {} | Action::UpdateDismiss {} => {
                if lab.active.info.private || lab.active.state.private_tabs[lab.active.state.tab]
                    || std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_some() {
                    return Err("Updates unavailable in this context");
                }
                let root = DATA_DIR.with_borrow(Clone::clone).ok_or("No CEF data directory")?;
                return UPDATE.with_borrow_mut(|update| {
                    let (mode, automatic) = match action {
                        Action::UpdatePoll {} => return Ok(update.poll(&root).to_string()),
                        Action::UpdateDismiss {} => {
                            update.dismiss(&root).map_err(|_| "Cannot dismiss update")?;
                            return Ok("true".into());
                        }
                        Action::UpdateCheck { automatic } => {
                            if automatic && !PREFERENCES.with_borrow(|p| p.check_updates) { return Ok("false".into()); }
                            ("check", automatic)
                        }
                        Action::UpdateOpen {} => ("open", false),
                        Action::UpdateDownloadUi {} => ("download-ui", false),
                        Action::UpdateReveal {} => ("reveal", false),
                        _ => ("download", false),
                    };
                    update.start(&root, mode, automatic).map(|started| started.to_string()).map_err(|_| "Cannot start update operation")
                });
            }
            Action::AgentAvailable {} | Action::AgentState {} | Action::AgentPrepare {} | Action::AgentApprove { .. } |
            Action::AgentAsk { .. } | Action::AgentCancel {} | Action::AgentUndo { .. } | Action::AgentTake { .. } => {
                return agent_action(action, lab.active.state.private_tabs[lab.active.state.tab]);
            }
            Action::HistoryPage { ref query, .. } | Action::RemoveHistory { ref query, .. } | Action::RemoveHistoryDay { ref query, .. } => {
                if lab.active.info.private { return Err("History unavailable in private spaces"); }
                return HISTORY.with_borrow_mut(|history| {
                    let history = history.as_mut().ok_or("History unavailable")?;
                    let offset = match &action {
                        Action::HistoryPage { offset, .. } => *offset,
                        Action::RemoveHistory { url, time, .. } => {
                            if !history.remove(url, *time).map_err(|_| "Cannot delete history entry")? {
                                return Err("History entry changed");
                            }
                            0
                        }
                        Action::RemoveHistoryDay { start, end, .. } => {
                            history.remove_day(*start, *end).map_err(|_| "Cannot delete history day")?;
                            0
                        }
                        _ => unreachable!(),
                    };
                    serde_json::to_string(&history.matching(query, offset, 101)).map_err(|_| "Cannot encode history")
                });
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
                return serde_json::to_string(&lab.active.downloads.snapshot()).map_err(|_| "Cannot encode downloads");
            }
            Action::ShowDownload { id } => {
                let folder = lab.active.downloads.folder(id)
                    .ok_or("Download is not available")?;
                crate::update_host::Update::reveal(&folder).map_err(|_| "Cannot show downloaded file")?;
                return Ok("true".into());
            }
            Action::OpenDownload { id } => {
                let path = lab.active.downloads.document(id).ok_or("Cannot open this file")?;
                crate::update_host::Update::open_path(&path).map_err(|_| "Could not open document")?;
                return Ok("true".into());
            }
            Action::RemoveDownload { id: _ } | Action::ClearFinishedDownloads {} => {
                let downloads = &lab.active.downloads;
                let id = if let Action::RemoveDownload { id } = action { Some(id) } else { None };
                if !downloads.remove_finished(id) { return Err("Cannot remove an active download"); }
                return serde_json::to_string(&downloads.snapshot()).map_err(|_| "Cannot encode downloads");
            }
            Action::CancelDownload { id } => {
                let downloads = &lab.active.downloads;
                if !downloads.cancel(id) { return Err("Download is not cancelable"); }
                return serde_json::to_string(&downloads.snapshot()).map_err(|_| "Cannot encode downloads");
            }
            Action::Permissions {} => {
                let browser = lab.content_browser(lab.active.state.tab).ok_or("Page view unavailable")?;
                let prompts: Vec<_> = lab.active.permissions.0.poll().into_iter()
                    .filter(|prompt| prompt.browser == browser.identifier()).collect();
                return serde_json::to_string(&prompts).map_err(|_| "Cannot encode permissions");
            }
            Action::SitePermissions {} | Action::RevokeSitePermissions { .. } => {
                if lab.active.info.private { return Err("Site permission settings unavailable in private spaces"); }
                let site = lab.live_url(lab.active.state.tab).and_then(|raw| crate::permissions::site_origin(&raw))
                    .ok_or("No supported site in the active tab")?;
                let broker = &lab.active.permissions.0;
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
                answer = Some((lab.active.permissions.0.clone(), browser.identifier(), payload));
                return Ok("true".into());
            }
            Action::SetSidebar { collapsed } => {
                if lab.active.info.private { return Err("Private sidebar state is temporary"); }
                DATA_DIR.with_borrow(|dir| -> std::io::Result<()> {
                    if let Some(dir) = dir {
                        let mut base = crate::preferences::read(dir)?;
                        base.sidebar_collapsed = collapsed;
                        crate::preferences::update(dir, &base)?;
                    }
                    Ok(())
                }).map_err(|_| "Cannot save sidebar state")?;
                PREFERENCES.with_borrow_mut(|prefs| prefs.sidebar_collapsed = collapsed);
                return Ok("true".into());
            }
            Action::Preferences {} => return PREFERENCES.with_borrow(|value|
                serde_json::to_string(value).map_err(|_| "Cannot encode preferences")),
            Action::SetPreferences(preferences) => {
                if (lab.active.info.private || lab.active.state.private_tabs[lab.active.state.tab])
                    && PREFERENCES.with_borrow(|p| p.check_updates != preferences.check_updates) {
                    return Err("Update preferences unavailable in private tabs");
                }
                if !preferences.accepts() { return Err("Invalid preferences"); }
                DATA_DIR.with_borrow(|dir| -> Result<(), &'static str> {
                    if let Some(dir) = dir {
                        crate::customize::sync_settings(dir,&preferences).map_err(|_| "Cannot synchronize user settings")?;
                        crate::preferences::update(dir, &preferences).map_err(|_| "Cannot save preferences")?;
                    }
                    Ok(())
                })?;
                let reply = serde_json::to_string(&preferences).map_err(|_| "Cannot encode preferences")?;
                install_preferences(lab,preferences)?;
                return Ok(reply);
            }
            Action::NotesList { .. } | Action::Note { .. } | Action::CreateNote { .. }
            | Action::SetNote { .. } | Action::RemoveNote { .. } => {
                let tab = lab.active.state.tab;
                if lab.active.info.private || lab.active.state.private_tabs[tab] {
                    return Err("Notes unavailable in private tabs");
                }
                return NOTES.with_borrow_mut(|notes| {
                    let result = match action {
                        Action::NotesList { query } => serde_json::to_string(&notes.list(&query).map_err(|_| "Cannot list notes")?),
                        Action::Note { name } => serde_json::to_string(&notes.get(&name).map_err(|_| "Cannot read note")?),
                        Action::CreateNote { name, text, url, portuguese } => {
                            let page = if let Some(expected) = url {
                                if lab.live_url(tab).as_ref() != Some(&expected) { return Err("The page changed before saving the note"); }
                                let title = lab.content_browser(tab).and_then(|b| b.host()).and_then(|h| h.visible_navigation_entry())
                                    .filter(|entry| web_url(&CefString::from(&entry.url()).to_string()).as_ref() == Some(&expected))
                                    .map(|entry| CefString::from(&entry.title()).to_string()).unwrap_or_default();
                                Some((expected, title))
                            } else { None };
                            let note = notes.create(&name, &text, page.as_ref().map(|(url, title)| (url.as_str(), title.as_str())), portuguese)
                                .map_err(|_| "Cannot create note")?;
                            serde_json::to_string(&note)
                        }
                        Action::SetNote { name, revision, text } => serde_json::to_string(
                            &notes.edit(&name, &revision, &text).map_err(|_| "Cannot edit note")?),
                        Action::RemoveNote { name, revision } => {
                            notes.remove(&name, &revision).map_err(|_| "Cannot archive note")?;
                            return Ok("true".into());
                        }
                        _ => unreachable!(),
                    };
                    result.map_err(|_| "Cannot encode notes")
                });
            }
            Action::IdleList {} | Action::IdleClear {} => {
                if lab.active.info.private { return Err("Archive unavailable in private spaces"); }
                return IDLE_ARCHIVE.with_borrow_mut(|archive| {
                    if matches!(action, Action::IdleClear {}) { archive.clear().map_err(|_| "Cannot clear idle archive")?; }
                    serde_json::to_string(archive.list()).map_err(|_| "Cannot encode idle archive")
                });
            }
            Action::IdleOpen { ref url, at } => {
                if lab.active.info.private { return Err("Archive unavailable in private spaces"); }
                let page = IDLE_ARCHIVE.with_borrow(|a| a.list().iter().find(|t| t.url == *url && t.at == at)
                    .map(|t| Pin { url: t.url.clone(), title: t.title.clone() })).ok_or("Archived tab no longer available")?;
                lab.check_slots(1)?;
                let window = lab.window().ok_or("Window unavailable")?;
                lab.active.new_tab(&window, page)?;
                lab.persist_spaces().map_err(|_| "Cannot save reopened tab")?;
                IDLE_ARCHIVE.with_borrow_mut(|a| a.forget(url, at)).map_err(|_| "Cannot update idle archive")?;
            }
            Action::ArchiveList {} | Action::ArchiveClear {} => {
                if lab.active.info.private { return Err("Archive unavailable in private tabs"); }
                return ARCHIVE.with_borrow_mut(|archive| {
                    if matches!(action,Action::ArchiveClear {}) { archive.clear().map_err(|_| "Cannot clear archive")?; }
                    let tabs: Vec<_> = archive.list().filter(|tab| lab.live_spaces().any(|s| !s.info.private && s.info.id == tab.space.0)).collect();
                    serde_json::to_string(&tabs).map_err(|_| "Cannot encode archive")
                });
            }
            Action::ReopenTab {} | Action::ArchiveOpen { .. } => {
                if lab.active.state.private_tabs[lab.active.state.tab] { return Err("Archive unavailable in private tabs"); }
                lab.check_slots(1)?;
                let tab = ARCHIVE.with_borrow_mut(|archive| match &action {
                    Action::ArchiveOpen { url, space } => archive.take(url,NormalSpaceId(*space)),
                    _ => archive.reopen(),
                }).map_err(|_| "Cannot read closed tabs")?
                    .ok_or("No closed tab")?;
                let opened = (|| {
                    let page = Pin { url: tab.url.clone(), title: tab.title.clone() };
                    let window = lab.window().ok_or("Window unavailable")?;
                    if lab.active.info.id == tab.space.0 {
                        return lab.active.new_tab(&window, page);
                    }
                    let index = lab.inactive.iter().position(|space| !space.info.private && space.info.id == tab.space.0)
                        .ok_or("The closed tab's space no longer exists")?;
                    let space = &mut lab.inactive[index];
                    space.new_tab(&window, page)?;
                    let space = lab.inactive.remove(index);
                    lab.activate(space);
                    Ok(())
                })();
                if let Err(error) = opened {
                    let _ = ARCHIVE.with_borrow_mut(|archive| archive.record(&tab.url, &tab.title, tab.space, false));
                    return Err(error);
                }
            }
            Action::NewTab {} => lab.new_tab(String::new())?,
            Action::HomeTab {} => {
                let url = if lab.active.info.private { String::new() } else {
                    PREFERENCES.with_borrow(|p| product_settings::configured_url(&p.home)).ok_or("Invalid home URL")?
                };
                lab.new_tab(url)?;
            }
            Action::QuickLink { index } => {
                if lab.active.info.private { return Err("Quick links are not available in private spaces"); }
                let url = PREFERENCES.with_borrow(|p| p.quick_links.get(index)
                    .and_then(|link| product_settings::configured_url(&link.url))).ok_or("Invalid quick link")?;
                lab.new_tab(url)?;
            },
            Action::NewPrivateTab {} => {
                if lab.active.info.private {
                    lab.new_tab(String::new())?;
                } else if let Some(id) = lab.inactive.iter().find(|space| space.info.private).map(|space| space.info.id) {
                    lab.check_slots(1)?;
                    let i = lab.inactive.iter().position(|s| s.info.id == id).unwrap();
                    let window = lab.window().ok_or("Window unavailable")?;
                    lab.inactive[i].new_tab(&window, Pin { url: String::new(), title: String::new() })?;
                    let space = lab.inactive.remove(i);
                    lab.activate(space);
                } else {
                    lab.prepare_space("Private", true, None)?;
                    lab.activate_prepared_space()?;
                }
            }
            Action::SetTabPinned { tab, pinned } => lab.pin_tab(tab, pinned)?,
            Action::ReorderTab { id, before, pinned } => {
                let slots = &lab.active.slots;
                let from = slots.iter().position(|s| s.id == id).ok_or("Tab no longer exists")?;
                let insertion = if let Some(target) = before {
                    let i = slots.iter().position(|s| s.id == target).ok_or("Drop target no longer exists")?;
                    if lab.active.state.pinned_tabs[i] != pinned { return Err("Drop target changed group"); }
                    i
                } else {
                    lab.active.state.pinned_tabs.iter().rposition(|&p| p == pinned).map_or(slots.len(), |i| i + 1)
                };
                if lab.active.state.pinned_tabs[from] != pinned { lab.pin_tab(from, pinned)?; }
                let to = insertion - usize::from(insertion > from);
                lab.active.state.reorder(from, to);
                move_slot(&mut lab.active.slots, from, to);
            }
            Action::CloseTab { tab } if tab == 0 && lab.active.info.private && lab.active.state.urls.len() == 1 => {
                deleted = Some(lab.delete_space(lab.active.info.id)?);
            }
            Action::CloseTab { tab } => {
                let window = lab.window().ok_or("Window unavailable")?;
                let pinned = *lab.active.state.pinned_tabs.get(tab).ok_or("Invalid tab")?;
                let page = lab.active.page_at(tab);
                if pinned {
                    if lab.active.state.tab == tab {
                        let awake = (0..lab.active.slots.len()).filter(|&i| i != tab && lab.active.slots[i].live.is_some())
                            .max_by_key(|&i| lab.active.slots[i].last_used);
                        if let Some(other) = awake { lab.active.select(&window, other)?; }
                        else if lab.check_slots(1).is_ok() { lab.new_tab(String::new())?; }
                        else if let Some(other) = (0..lab.active.slots.len()).find(|&i| i != tab) {
                            lab.active.select(&window, other)?;
                        } else { return Err("No available tab"); }
                    }
                    if lab.active.state.pair.is_some_and(|pair| pair.contains(&tab)) { lab.active.state.pair = None; }
                    if let Some(page) = page {
                        lab.active.state.urls[tab] = page.url;
                        lab.active.slots[tab].title = page.title;
                    }
                    lab.active.slots[tab].failure = None;
                    lab.active.slots[tab].played_audio = false;
                    closed = lab.active.slots[tab].live.take();
                } else {
                    if lab.active.slots.len() == 1 {
                        lab.active.new_tab(&window, Pin { url: String::new(), title: String::new() })?;
                    }
                    let mut after = lab.active.state.clone();
                    after.close_tab(tab)?;
                    let survivor = after.tab + usize::from(after.tab >= tab);
                    lab.active.wake(&window, survivor)?;
                    lab.active.state = after;
                    closed = lab.active.slots.remove(tab).live;
                    if !lab.active.info.private && let Some(page) = page {
                        let _ = ARCHIVE.with_borrow_mut(|a| a.record(&page.url, &page.title, NormalSpaceId(lab.active.info.id), false));
                    }
                }
            }
            Action::Select { tab } => {
                let window = lab.window().ok_or("Window unavailable")?;
                lab.active.select(&window, tab)?;
            }
            Action::Split { enabled, other } => {
                lab.active.touch_visible();
                if enabled {
                    let tab = lab.active.state.tab;
                    let other = match other {
                        Some(id) => lab.active.slots.iter().position(|slot| slot.id == id).ok_or("Unknown split tab")?,
                        None => usize::from(tab == 0),
                    };
                    let window = lab.window().ok_or("Window unavailable")?;
                    let mut state = lab.active.state.clone();
                    state.set_split(other)?;
                    lab.active.wake(&window, other)?;
                    lab.active.state = state;
                } else { lab.active.state.pair = None; }
            }
            Action::Retry { id } => {
                let tab = lab.active.slots.iter().position(|slot| slot.id == id).ok_or("Unknown tab")?;
                if !lab.active.state.visible(tab) { return Err("Tab is not visible"); }
                navigation = Some(lab.retry(tab)?);
            }
            Action::Area(area) if area.valid() => lab.area = Some(area),
            Action::Area(_) => return Err("Invalid content area"),
            Action::Back {} | Action::Forward {} | Action::Reload {} |
            Action::Find { .. } | Action::StopFind {} | Action::Zoom { .. } | Action::Print {} => {
                let browser = lab.content_browser(lab.active.state.tab).ok_or("Page view unavailable")?;
                navigation = match action {
                    Action::Back {} if browser.can_go_back() != 0 => Some(PageCommand::Back(browser)),
                    Action::Forward {} if browser.can_go_forward() != 0 => Some(PageCommand::Forward(browser)),
                    Action::Reload {} if lab.active.slots[lab.active.state.tab].failure.is_some() => Some(lab.retry(lab.active.state.tab)?),
                    Action::Reload {} if !lab.active.state.urls[lab.active.state.tab].is_empty() => Some(PageCommand::Reload(browser)),
                    Action::Find { text, forward, next } => Some(PageCommand::Find(browser, text, forward, next)),
                    Action::StopFind {} => Some(PageCommand::StopFind(browser)),
                    Action::Zoom { step } => Some(PageCommand::Zoom(browser, step, lab.active.info.private)),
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
                let tab = lab.active.state.tab;
                if lab.active.slots[tab].live.is_some() {
                    let frame = lab.content_browser(tab).and_then(|b| b.main_frame()).ok_or("Page view unavailable")?;
                    navigation = Some(PageCommand::Load(frame, CefString::from(url.as_str())));
                } else {
                    let window = lab.window().ok_or("Window unavailable")?;
                    lab.active.slots[tab].live = Some(lab.active.make_tab(&window, &url)?);
                }
                lab.active.state.urls[lab.active.state.tab] = url;
                lab.active.slots[lab.active.state.tab].failure = None;
            }
        }
        if retry_handoff {
            post_task(ThreadId::UI, Some(&mut OpenExternal::new()));
        }
        if (save_normal || save_metadata || lab.last_normal != previous_normal) && lab.persist_spaces().is_err() {
            eprintln!("Could not persist Ownbrowse spaces");
        }
        if let Some(window) = lab.window() { lab.layout(&window); }
        lab.shell_state()
    });
    #[cfg(feature = "native-vault")]
    if previous_vault_browser != active_vault_browser().map(|browser| browser.identifier()) {
        cancel_vault_delivery();
    }
    if let Some((view, pane)) = closed {
        // Destroy detaches the view. Release our reference so CEF can close its browser.
        pane.destroy();
        drop(view);
    }
    if let Some(space) = deleted {
        terminal_sessions::close_space(space.info.id);
        for (_, pane) in space.slots.into_iter().filter_map(|slot| slot.live) { pane.destroy(); }
    }
    let response = response?;
    if let Some((broker, browser, payload)) = answer
        && !broker.answer(payload, browser) {
        return Err("Permission request no longer available");
    }
    if let Some(navigation) = navigation { navigation.run()?; }
    Ok(response)
}

#[cfg(feature = "native-vault")]
fn cancel_vault_delivery() {
    VAULT_SELECTION.set(VAULT_SELECTION.get().wrapping_add(1));
    VAULT.with_borrow_mut(|slot| { if let Some(vault) = slot { vault.cancel_delivery(); } });
}

#[cfg(feature = "native-vault")]
fn active_vault_browser() -> Option<Browser> {
    if plugin_host::panel_open() { return None; }
    LAB.with(|slot| {
        let lab = slot.try_borrow().ok()?;
        let lab = lab.as_ref()?;
        let index = lab.active.state.tab;
        (!lab.active.info.private && lab.active.slots[index].failure.is_none() && lab.active.state.private_tabs.get(index) == Some(&false))
            .then(|| lab.content_browser(index)).flatten()
    })
}

#[cfg(feature = "native-vault")]
fn vault_invalidate(browser: Option<&Browser>, destination: Option<&str>) {
    if let Some(browser) = browser {
        VAULT.with_borrow_mut(|slot| {
            if let Some(vault) = slot { vault.invalidate(browser.identifier(), destination); }
        });
    }
}

fn vault_state() -> String {
    #[cfg(feature = "native-vault")]
    if let Some(browser) = active_vault_browser() && let Some(state) = VAULT.with_borrow(|slot| slot.as_ref().map(|v| v.state(&browser))) {
        return state.to_string();
    }
    r#"{"available":false}"#.into()
}

#[cfg(feature = "native-vault")]
fn vault_window_active() -> bool {
    let Some(window) = LAB.with_borrow(|slot| slot.as_ref().and_then(|l| l.window())) else { return false };
    #[cfg(target_os = "macos")]
    { active_vault_browser().is_some_and(|content| crate::vault_dialog::window_active(&window, &content)) }
    #[cfg(not(target_os = "macos"))]
    { window.is_active() != 0 }
}

#[cfg(feature = "native-vault")]
fn vault_tr(text: &'static str) -> &'static str {
    let pt = PREFERENCES.with_borrow(|p| match p.language {
        crate::preferences::Language::PtBr => true,
        crate::preferences::Language::En => false,
        crate::preferences::Language::Auto => std::env::var("LANG").is_ok_and(|s| s.starts_with("pt")),
    });
    if !pt { return text; }
    match text {
        "Save login" => "Salvar login", "Fill login" => "Preencher login", "Update login" => "Atualizar login",
        "Never save" => "Nunca salvar", "Reveal password" => "Revelar senha", "Copy password" => "Copiar senha",
        "Edit login" => "Editar login", "Delete login permanently" => "Excluir login permanentemente",
        "Export passwords as a plaintext CSV" => "Exportar senhas em um CSV sem criptografia",
        "Import logins" => "Importar logins", "Cancel" => "Cancelar", "Close" => "Fechar", _ => text,
    }
}

#[cfg(feature = "native-vault")]
fn vault_manage(request: vault::Request) -> Result<String, &'static str> {
    if VAULT_PROMPT.get() { return Err("Password confirmation in progress"); }
    let browser = active_vault_browser().ok_or("Password manager unavailable")?;
    let confirmation = VAULT.with_borrow(|slot| slot.as_ref().ok_or("Password manager unavailable")?.confirmation(&browser,&request))?;
    if let Some((action, detail)) = confirmation {
        if !vault_window_active() { return Err("Password manager unavailable"); }
        let selection = VAULT_SELECTION.get();
        let action = vault_tr(action);
        VAULT_PROMPT.set(true);
        let accepted = crate::vault_dialog::alert(&format!("{action}?\n{detail}"),Some(action),vault_tr("Cancel"))
            && (!matches!(request,vault::Request::Reveal { .. } | vault::Request::Copy { .. }) || crate::vault_dialog::authenticate(action));
        VAULT_PROMPT.set(false);
        if !accepted || selection != VAULT_SELECTION.get() || !vault_window_active()
            || active_vault_browser().is_none_or(|b| b.identifier() != browser.identifier()) {
            return Err("Password request not approved");
        }
    }
    if let vault::Request::Enabled { value } = &request {
        let mut prefs = DATA_DIR.with_borrow(|dir| crate::preferences::read(dir.as_ref().ok_or("Missing data directory")?)
            .map_err(|_| "Cannot read preferences"))?;
        prefs.password_manager = *value;
        command(Action::SetPreferences(prefs))?;
    }
    VAULT.with_borrow_mut(|slot| {
        let vault = slot.as_mut().ok_or("Password manager unavailable")?;
        vault.manage(&browser, request)?;
        Ok(vault.state(&browser).to_string())
    })
}

fn request_vault(save: bool) -> bool {
    #[cfg(feature = "native-vault")]
    if let Some(browser) = active_vault_browser() && !VAULT_PROMPT.get() && vault_window_active() {
        if save {
            return VAULT.with_borrow_mut(|slot| slot.as_mut().is_some_and(|v| v.capture(&browser)));
        }
        let selection = VAULT.with_borrow(|slot| slot.as_ref()?.single_choice(&browser));
        return selection.is_some_and(|request| vault_manage(request).is_ok());
    }
    false
}

#[cfg(feature = "native-vault")]
fn poll_vault() {
    if VAULT_PROMPT.get() { return; }
    let active = active_vault_browser();
    let secret = VAULT.with_borrow_mut(|slot| slot.as_mut()?.poll(active.as_ref()));
    if let Some((copy,secret)) = secret && vault_window_active() {
        VAULT_PROMPT.set(true);
        if copy {
            if !crate::vault_dialog::copy(&secret) {
                VAULT.with_borrow_mut(|slot| { if let Some(v) = slot { v.copy_failed(); } });
            }
        } else { crate::vault_dialog::alert(&secret,None,vault_tr("Close")); }
        VAULT_PROMPT.set(false);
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
                Action::AgentAsk { text, follow_ups, clone_first } => Request::Ask { text, follow_ups, clone_first },
                Action::AgentCancel {} => return bridge.cancel().map(|id| id.to_string()).map_err(|_| "Cannot cancel agent request"),
                Action::AgentUndo { change } => Request::Undo { change },
                _ => return Err("Invalid agent operation"),
            };
            let id = bridge.submit(request).map_err(|_| "Cannot send agent request")?;
            Ok(id.to_string())
        })
    }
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
                VAULT_RENDERER.with(|renderer| renderer.enable(browser));
            }
        }
        #[cfg(feature = "native-vault")]
        fn on_browser_destroyed(&self, browser: Option<&mut Browser>) {
            if let Some(browser) = browser {
                VAULT_RENDERER.with(|renderer| renderer.disable(browser));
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

wrap_client! { struct InterfaceInspector {} impl Client {} }

// The keyboard handler has already selected the originating tab in split view.
fn page_shortcut(action: &str) -> bool {
    let action = match action {
        "zoom-in" => Action::Zoom { step: 1 },
        "zoom-out" => Action::Zoom { step: -1 },
        "zoom-reset" => Action::Zoom { step: 0 },
        "print-page" => Action::Print {},
        "reopen-tab" => Action::ReopenTab {},
        _ => return false,
    };
    if let Err(reason) = command(action) { eprintln!("{reason}"); }
    true
}

wrap_keyboard_handler! {
    struct PagePaletteKeys {}
    impl KeyboardHandler {
        fn on_pre_key_event(&self, browser: Option<&mut Browser>, event: Option<&KeyEvent>, _os_event: PaletteOsEvent<'_>, _shortcut: Option<&mut i32>) -> i32 {
            let (Some(browser), Some(event)) = (browser, event) else { return 0 };
            let Some(action) = crate::customize::keys::action(event) else { return 0 };
            if action != "recover-interface" && browser.focused_frame().is_some_and(|f| CefString::from(&f.url()).to_string() == assets::TERMINAL_URL) {
                return 0;
            }
            let id=browser.identifier();
            let target=LAB.with_borrow_mut(|slot| {
                let lab=slot.as_mut()?;
                let shell=lab.shell.browser()?;
                let page=lab.visible_page(browser);
                if page.is_none() && shell.identifier()!=id { return None; }
                let frame=shell.main_frame().filter(shell_frame)?;
                if let Some(tab)=page {
                    if matches!(action,"palette-new-tab"|"palette-address"|"focus-address") { lab.palette_page=Some(id); }
                    else { let _=lab.active.state.select(tab); }
                }
                Some((shell,frame,page.is_some()))
            });
            let Some((shell,frame,from_page))=target else {return 0};
            if event.modifiers & cef::sys::cef_event_flags_t::EVENTFLAG_IS_REPEAT.0 as u32 != 0 {return 1;}
            if page_shortcut(action) { return 1; }
            if action=="inspect-interface" {
                if let Some(host)=shell.host() {host.show_dev_tools(None,Some(&mut InterfaceInspector::new()),Some(&BrowserSettings::default()),None);}
                return 1;
            }
            let detail=serde_json::json!({"action":action,"page":from_page});
            let script=format!("document.dispatchEvent(new CustomEvent('ownbrowse-shortcut',{{detail:{detail}}}))");
            frame.execute_java_script(Some(&script.as_str().into()),Some(&SHELL_URL.into()),1);
            1
        }
    }
}

wrap_client! {
    struct LabClient { router: Option<Arc<BrowserSideRouter>>, private: bool, permissions: Option<PermissionRoute>, downloads: Option<crate::downloads::Downloads>, identity: Option<(String, String)> }
    impl Client {
        fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
            self.router.is_none().then(crate::page_tools::PageMenu::new)
        }
        fn keyboard_handler(&self) -> Option<KeyboardHandler> {
            Some(PagePaletteKeys::new())
        }
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(Lifetime::new(self.router.clone(), self.permissions.as_ref().map(|route| route.0.clone()), self.identity.clone()))
        }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(Navigation::new(self.router.clone(), self.permissions.as_ref().map(|route| route.0.clone()), self.identity.is_some()))
        }
        fn frame_handler(&self) -> Option<FrameHandler> {
            self.permissions.as_ref().map(|route| PermissionFrames::new(route.0.clone()))
        }
        fn display_handler(&self) -> Option<DisplayHandler> {
            (self.router.is_none() && !self.private).then(crate::favicons::Icons::new)
        }
        fn audio_handler(&self) -> Option<AudioHandler> {
            self.router.is_none().then(PageAudio::new)
        }
        fn focus_handler(&self) -> Option<FocusHandler> {
            self.router.is_none().then(PageFocus::new)
        }
        fn load_handler(&self) -> Option<LoadHandler> {
            self.router.is_none().then(|| HistoryLoad::new(self.private))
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
                        vault.on_message(browser, frame, source, message, active && !VAULT_PROMPT.get()))).into();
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

fn with_site_tab(browser: &Browser, update: impl FnOnce(&mut LiveSpace, usize)) {
    LAB.with(|slot| {
        let Ok(mut borrow) = slot.try_borrow_mut() else { return };
        let Some(lab) = borrow.as_mut() else { return };
        for space in lab.live_spaces_mut() {
            if let Some(tab) = space.browser_tab(browser.identifier()) {
                update(space, tab);
                break;
            }
        }
    });
}

fn sync_layout() {
    LAB.with(|slot| {
        if let Ok(lab) = slot.try_borrow() && let Some(lab) = lab.as_ref()
            && let Some(window) = lab.window() { lab.layout(&window); }
    });
}

wrap_audio_handler! {
    struct PageAudio;
    impl AudioHandler {
        fn audio_parameters(&self, browser: Option<&mut Browser>, _params: Option<&mut AudioParameters>) -> i32 {
            // Alloy reports audible onset here. Decline capture so sound keeps playing normally.
            if let Some(browser) = browser { with_site_tab(browser, |s, i| s.slots[i].played_audio = true); }
            0
        }
    }
}

wrap_focus_handler! {
    struct PageFocus;
    impl FocusHandler {
        fn on_got_focus(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser else { return };
            LAB.with(|slot| {
                if let Ok(mut lab) = slot.try_borrow_mut() && let Some(lab) = lab.as_mut()
                    && lab.active.state.pair.is_some() && let Some(i) = lab.visible_page(browser) {
                    lab.active.touch_visible();
                    let _ = lab.active.state.select(i);
                }
            });
        }
    }
}

wrap_load_handler! {
    struct HistoryLoad { private: bool }
    impl LoadHandler {
        fn on_load_start(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, _transition: TransitionType) {
            if let (Some(browser), Some(frame)) = (browser, frame) && frame.is_main() != 0 {
                if let Some(url) = web_url(&CefString::from(&frame.url()).to_string()) {
                    with_site_tab(browser, |s,i| {
                        if s.slots[i].failure.is_none() { s.slots[i].pending_url = Some(url.clone()); }
                        s.slots[i].played_audio = false;
                        if !self.private && s.state.visible(i) { crate::page_tools::zoom::restore(browser, &url); }
                    });
                }
            }
        }
        fn on_load_error(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, code: Errorcode,
            _description: Option<&CefString>, failed_url: Option<&CefString>) {
            if code == Errorcode::ABORTED || !frame.is_some_and(|f| f.is_main() != 0) { return; }
            let (Some(browser),Some(url)) = (browser, failed_url.and_then(|s| web_url(&s.to_string()))) else { return };
            with_site_tab(browser, |space,tab| {
                if space.slots[tab].failure == Some("crash") { return; }
                space.state.urls[tab] = url;
                space.slots[tab].failure = Some("load");
            });
            sync_layout();
        }
        fn on_load_end(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, status_code: i32) {
            let (Some(browser),Some(frame)) = (browser,frame) else { return };
            if frame.is_main() == 0 || status_code <= 0 { return; }
            with_site_tab(browser, |s,i| s.slots[i].pending_url = None);
            if self.private || !(200..400).contains(&status_code) { return; }
            let Some(url) = web_url(&CefString::from(&frame.url()).to_string()) else { return };
            DATA_DIR.with_borrow(|root| {
                if let Some(root) = root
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
                        space.browser_tab(browser.identifier()).is_some())
                    && lab.persist_spaces().is_err() {
                    eprintln!("Could not persist Ownbrowse spaces");
                }
            });
            HISTORY.with_borrow_mut(|history| {
                if PREFERENCES.with_borrow(|prefs| prefs.history) && let Some(history) = history
                    && history.visit(&url,&title).is_err() {
                    eprintln!("Could not record Ownbrowse history");
                }
            });
        }
    }
}

wrap_request_handler! {
    struct Navigation { router: Option<Arc<BrowserSideRouter>>, permissions: Option<Rc<crate::permissions::State>>, custom_ua: bool }
    impl RequestHandler {
        fn on_before_browse(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, request: Option<&mut Request>, _gesture: i32, _redirect: i32) -> i32 {
            let Some(request) = request else { return 1 };
            let url = CefString::from(&request.url()).to_string();
            let allowed = if let Some(router) = &self.router {
                let allowed = frame.as_ref().is_some_and(|frame| if frame.is_main() != 0 {
                    url == SHELL_URL
                } else {
                    (url == assets::TERMINAL_URL || crate::customize::asset(&url) == Some(("index.html", "text/html"))) && frame.parent().is_some_and(|parent| shell_frame(&parent))
                });
                if allowed && url == SHELL_URL { router.on_before_browse(browser.cloned(), frame.cloned()); }
                allowed
            } else {
                if let (Some(broker), Some(browser), Some(frame)) = (&self.permissions, browser.as_ref(), frame.as_ref()) {
                    if frame.is_main() != 0 { broker.cancel_browser(browser.identifier()); }
                    else { broker.cancel_frame(browser.identifier(), &CefString::from(&frame.identifier()).to_string()); }
                }
                let allowed = url == "about:blank" || web_url(&url).is_some()
                    || crate::page_tools::pdf_viewer_frame(&url, frame.as_deref());
                if frame.as_ref().is_some_and(|frame| frame.is_main() != 0)
                    && let Some(browser) = browser.as_deref() && let Some(dest) = web_url(&url) {
                    if product_settings::defer_navigation(browser, &dest) { return 1; }
                    with_site_tab(browser, |space, tab| {
                        if space.state.urls[tab] != dest { space.slots[tab].title.clear(); }
                        space.slots[tab].pending_url = Some(dest);
                        space.slots[tab].failure = None;
                    });
                }
                #[cfg(feature = "native-vault")]
                if allowed && frame.as_ref().is_some_and(|frame| frame.is_main() != 0) {
                    vault_invalidate(browser.as_deref(), Some(&url));
                }
                allowed
            };
            (!allowed).into()
        }
        fn on_open_urlfrom_tab(&self, browser: Option<&mut Browser>, _frame: Option<&mut Frame>, target: Option<&CefString>, disposition: WindowOpenDisposition, _gesture: i32) -> i32 {
            if self.router.is_none() { queue_site_popup(browser.as_deref(), target, disposition); }
            1
        }
        fn resource_request_handler(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _request: Option<&mut Request>, navigation: i32, _download: i32, _initiator: Option<&CefString>, _disable_default: Option<&mut i32>) -> Option<ResourceRequestHandler> {
            if self.router.is_some() { Some(assets::OfflineShell::new()) }
            else if navigation != 0 || self.custom_ua { Some(product_settings::SiteHeaders::new(navigation != 0, self.custom_ua)) }
            else { None }
        }
        fn on_render_process_terminated(&self, browser: Option<&mut Browser>, _status: TerminationStatus, _error: i32, _message: Option<&CefString>) {
            #[cfg(feature = "native-vault")]
            vault_invalidate(browser.as_deref(), None);
            if let Some(router) = &self.router { router.on_render_process_terminated(browser.cloned()); }
            else if let Some(browser) = browser {
                with_site_tab(browser, |s, i| {
                    if let Some(page) = s.page_at(i) {
                        s.state.urls[i] = if s.slots[i].failure.is_some() { page.url } else { s.slots[i].pending_url.clone().unwrap_or(page.url) };
                        s.slots[i].title = page.title;
                        s.slots[i].failure = Some("crash");
                    }
                });
                sync_layout();
            }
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

pub(crate) fn queue_site_popup(browser: Option<&Browser>, target: Option<&CefString>, disposition: WindowOpenDisposition) {
    let (Some(browser), Some(url)) = (browser, target.and_then(|url| web_url(&url.to_string()))) else { return };
    if !matches!(disposition, WindowOpenDisposition::NEW_FOREGROUND_TAB | WindowOpenDisposition::NEW_BACKGROUND_TAB
        | WindowOpenDisposition::NEW_POPUP | WindowOpenDisposition::NEW_WINDOW) { return; }
    post_task(ThreadId::UI, Some(&mut SitePopup::new(browser.identifier(), url,
        disposition == WindowOpenDisposition::NEW_BACKGROUND_TAB)));
}

wrap_task! {
    struct SitePopup { source: i32, url: String, background: bool }
    impl Task {
        fn execute(&self) {
            LAB.with_borrow_mut(|lab| {
                let Some(lab) = lab else { return };
                if lab.check_slots(1).is_err() { return; }
                let active = lab.active.info.id;
                let Some(window) = lab.window() else { return };
                let Some(space) = lab.live_spaces_mut().find(|s| s.browser_tab(self.source).is_some()) else { return };
                let page = Pin { url: self.url.clone(), title: String::new() };
                if space.info.id != active || self.background {
                    space.push_tab(page, false);
                } else if space.new_tab(&window, page).is_err() { return; }
                if !space.info.private && lab.persist_spaces().is_err() { eprintln!("Could not persist popup tab"); }
                lab.layout(&window);
            });
        }
    }
}

wrap_life_span_handler! {
    struct Lifetime { router: Option<Arc<BrowserSideRouter>>, permissions: Option<Rc<crate::permissions::State>>, identity: Option<(String, String)> }
    impl LifeSpanHandler {
        fn on_before_popup(&self, browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _id: i32, url: Option<&CefString>, _name: Option<&CefString>, disposition: WindowOpenDisposition, _gesture: i32, _features: Option<&PopupFeatures>, _info: Option<&mut WindowInfo>, _client: Option<&mut Option<Client>>, _settings: Option<&mut BrowserSettings>, _extra: Option<&mut Option<DictionaryValue>>, _no_js: Option<&mut i32>) -> i32 {
            if self.router.is_none() { queue_site_popup(browser.as_deref(), url, disposition); }
            1
        }
        fn on_after_created(&self, browser: Option<&mut Browser>) {
            BROWSERS.set(BROWSERS.get() + 1);
            if let (Some(browser), Some((ua, url))) = (browser, &self.identity) {
                product_settings::set_identity(browser, ua, url);
            }
        }
        fn on_before_close(&self, browser: Option<&mut Browser>) {
            if let Some(browser) = browser.as_ref() {
                product_settings::forget_identity(browser.identifier());
                crate::favicons::forget(browser.identifier());
            }
            if let (Some(broker), Some(browser)) = (&self.permissions, browser.as_ref()) {
                broker.cancel_browser(browser.identifier());
            }
            #[cfg(feature = "native-vault")]
            vault_invalidate(browser.as_deref(), None);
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
        #[cfg(not(target_os = "macos"))]
        fn is_frameless(&self, _window: Option<&mut Window>) -> i32 { CUSTOM_TITLE_BAR.get().into() }
        fn on_theme_colors_changed(&self, window: Option<&mut Window>, _chrome_theme: i32) {
            PREFERENCES.with_borrow(|p| product_settings::update_dark(&p.theme, window.as_deref()));
        }

        #[cfg(target_os="macos")]
        fn is_frameless(&self, _window: Option<&mut Window>) -> i32 { 1 }
        #[cfg(target_os="macos")]
        fn with_standard_window_buttons(&self, _window: Option<&mut Window>) -> i32 { 1 }
        #[cfg(target_os="macos")]
        fn titlebar_height(&self, _window: Option<&mut Window>, height: Option<&mut f32>) -> i32 {
            if let Some(height)=height { *height=50.0; return 1; }
            0
        }
        fn can_resize(&self, _window: Option<&mut Window>) -> i32 { 1 }
        fn can_maximize(&self, _window: Option<&mut Window>) -> i32 { 1 }
        fn can_minimize(&self, _window: Option<&mut Window>) -> i32 { 1 }
        #[cfg(target_os="macos")]
        fn on_window_fullscreen_transition(&self, window:Option<&mut Window>,completed:i32) {
            if completed!=0 && let Some(window)=window { crate::mac::completed(window); }
        }
        fn on_window_created(&self, window: Option<&mut Window>) {
            let Some(window) = window else { return };
            let shell = LAB.with_borrow(|lab| lab.as_ref().expect("window lab").shell.clone());
            window.set_title(Some(&"Ownbrowse CEF".into()));
            window.add_child_view(Some(&mut View::from(&shell)));
            PREFERENCES.with_borrow(|p| product_settings::update_dark(&p.theme, Some(window)));
            #[cfg(not(target_os = "macos"))]
            if CUSTOM_TITLE_BAR.get() { title_drag_region(window); }
            let navigation = LAB.with_borrow_mut(|lab| {
                let lab = lab.as_mut().expect("window lab");
                lab.active.wake(window, lab.active.state.tab)
            });
            match navigation {
                Ok(()) => {}
                Err(error) => {
                    eprintln!("{error}");
                    STATUS.set(1);
                    window.close();
                    return;
                }
            }
            window.show();
            #[cfg(target_os="macos")]
            crate::mac::completed(window);
            post_delayed_task(ThreadId::UI, Some(&mut IdleSweep::new()), 5000);
            if INCOMING_URLS.with_borrow(|queue| !queue.is_empty()) { post_task(ThreadId::UI, Some(&mut OpenExternal::new())); }
            LAB.with_borrow(|lab| { if let Some(lab) = lab { lab.layout(window); } });
        }
        fn on_window_bounds_changed(&self, window: Option<&mut Window>, _bounds: Option<&Rect>) {
            if let Some(window) = window {
                #[cfg(not(target_os = "macos"))]
                if CUSTOM_TITLE_BAR.get() { title_drag_region(window); }
                LAB.with_borrow(|lab| { if let Some(lab) = lab { lab.layout(window); } });
            }
        }
        fn on_window_destroyed(&self, _window: Option<&mut Window>) {
            DESTROYED.set(true);
            plugin_host::clear();
            terminal_sessions::shutdown();
            let _ = AGENT.with(|slot| slot.take());
            #[cfg(feature = "native-vault")]
            { crate::vault_dialog::clear(); let _ = VAULT.with(|slot| slot.take()); }
            let lab = LAB.with(|lab| lab.take());
            SHARED_CONTENT.with(|slot| slot.take());
            if let Some(lab) = lab {
                for space in lab.live_spaces() {
                    space.permissions.0.shutdown();
                }
            }
            if BROWSERS.get() == 0 { quit_message_loop(); }
        }
        fn can_close(&self, _window: Option<&mut Window>) -> i32 {
            let inspectors = LAB.with_borrow(|slot| {
                let Some(lab) = slot else { return Vec::new() };
                if lab.persist_spaces().is_err() { eprintln!("Could not persist Ownbrowse spaces"); }
                lab.live_spaces().flat_map(|s| s.slots.iter()).filter_map(|slot|
                    slot.live.as_ref()?.0.browser()?.host()).filter(|host| host.has_dev_tools() != 0).collect()
            });
            for host in inspectors { host.close_dev_tools(); }
            1
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn title_drag_region(window: &Window) {
    let width = (window.client_area_bounds_in_screen().width - 120).max(0);
    window.set_draggable_regions(Some(&[DraggableRegion {
        bounds: Rect { x: 0, y: 0, width, height: product_settings::TITLE_HEIGHT },
        draggable: 1,
    }]));
}

fn site_view(context: &mut RequestContext, private: bool, permissions: &PermissionRoute, downloads: crate::downloads::Downloads, url: &str) -> Option<BrowserView> {
    #[cfg(feature = "native-vault")]
    let mut extra = if !private && VAULT.with_borrow(Option::is_some) {
        let extra = dictionary_value_create()?;
        if extra.set_bool(Some(&vault::CONTENT.into()), 1) == 0 { return None; }
        Some(extra)
    } else { None };
    #[cfg(not(feature = "native-vault"))]
    let mut extra = None;
    let identity = PREFERENCES.with_borrow(|prefs| (!prefs.user_agent.is_empty()).then(|| (prefs.user_agent.clone(), url.to_owned())));
    let initial = if url.is_empty() || identity.is_some() { "about:blank" } else { url };
    browser_view_create(Some(&mut LabClient::new(None, private, Some(permissions.clone()), Some(downloads), identity)), Some(&initial.into()),
        Some(&BrowserSettings { background_color: product_settings::background(), ..Default::default() }), extra.as_mut(), Some(context), Some(&mut AlloyView::new()))
}

fn strip_loose_tabs(session: &mut Option<serde_json::Value>) {
    if let Some(spaces) = session.as_mut().and_then(|s| s["spaces"].as_array_mut()) {
        for space in spaces { space["tabs"] = serde_json::json!([]); }
    }
}

fn open_window() -> Option<()> {
    DATA_DIR.with_borrow(|dir| if let Some(root)=dir {
        if crate::customize::initialize(root).is_err() {eprintln!("Could not initialize CEF customization guide");}
        let _=crate::customize::handle(root,crate::customize::Request::State{});
        if let Ok(prefs)=crate::customize::effective_preferences(root) { PREFERENCES.with(|p|p.replace(prefs)); }
    });
    DATA_DIR.with_borrow(|dir| { if let Some(root) = dir { plugin_host::open(root); } });
    #[cfg(feature = "native-vault")]
    if vault::native_confirmation_available() && std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_none() {
        let integration = DATA_DIR.with_borrow(|dir| dir.clone().and_then(|dir| vault::Integration::new(dir, PREFERENCES.with_borrow(|p| p.password_manager)).ok()));
        VAULT.with(|slot| slot.replace(integration));
    }
    let router = BrowserSideRouter::new(MessageRouterConfig::default());
    router.add_handler(Arc::new(Query), false)?;
    let root = UI_DIR.with(|dir| dir.take())?;
    let mut shell_context = request_context_create_context(Some(&RequestContextSettings::default()), None)?;
    if shell_context.register_scheme_handler_factory(Some(&"ownbrowse".into()), Some(&"shell".into()), Some(&mut assets::ShellAssets::new(root, crate::ui_update::resources()))) != 1 { return None; }
    let terminal_ui = crate::update_host::tools_directory().ok()?.join("terminal-ui");
    if shell_context.register_scheme_handler_factory(Some(&"ownbrowse".into()), Some(&"terminal".into()), Some(&mut assets::ShellAssets::new(terminal_ui, None))) != 1 { return None; }
    if let Some(dir) = DATA_DIR.with_borrow(Clone::clone)
        && shell_context.register_scheme_handler_factory(Some(&"ownbrowse".into()), Some(&"interface".into()),
            Some(&mut assets::CloneAssets::new(dir))) != 1 { return None; }
    PREFERENCES.with_borrow(|p| {
        product_settings::apply_theme(&shell_context, &p.theme);
        #[cfg(not(target_os = "macos"))]
        CUSTOM_TITLE_BAR.set(p.title_bar == product_settings::TitleBar::Custom);
    });
    let mut client = LabClient::new(Some(router), false, None, None, None);
    let shell = browser_view_create(Some(&mut client), Some(&SHELL_URL.into()), Some(&BrowserSettings::default()),
        None, Some(&mut shell_context), Some(&mut AlloyView::new()))?;
    let favorites = FAVORITES.with_borrow_mut(Option::take);
    let favorites_copy = FAVORITES_COPY.with_borrow_mut(Option::take);
    let mut session = SESSION.with_borrow_mut(Option::take);
    if !PREFERENCES.with_borrow(|p| p.restore_tabs) { strip_loose_tabs(&mut session); }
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
        crate::page_tools::zoom::load(&root);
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
    let resume_active = PREFERENCES.with_borrow(|p| p.restore_tabs)
        && saved.spaces.iter().find(|s| s.id == last_normal).is_some_and(|s| s.tabs.iter().any(|t| t.active));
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
    let mut active = inactive.remove(inactive.iter().position(|space| space.info.id == last_normal.0)?);
    // Pins remain asleep on relaunch until selected. An empty page owns the initial focus.
    if !resume_active && !active.state.urls[active.state.tab].is_empty() {
        let loose = active.state.pinned_tabs.iter().filter(|p| !**p).count();
        if loose == MAX_LOOSE {
            active.state.tab = active.state.pinned_tabs.iter().position(|p| !*p)?;
        } else {
            active.state.tab = active.slots.len();
            active.push_tab(Pin { url: String::new(), title: String::new() }, false);
        }
    }
    let clock_id = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()
        .and_then(|duration| i64::try_from(duration.as_millis()).ok()).unwrap_or(2);
    let next_id = inactive.iter().map(|space| space.info.id).chain([active.info.id, clock_id]).max()? + 1;
    let favorites_writable = favorites_copy.is_some() || (favorites.is_some() && std::env::var_os("OWNBROWSE_CEF_FAVORITES").is_none());
    LAB.with(|lab| lab.replace(Some(Lab { handoff_error: false, shell, palette_open: false, palette_page: None, active, inactive, pending_space: None, last_normal, next_id, area: None,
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
            let mut urls = INCOMING_URLS.with(|slot| slot.take()).into_iter();
            while let Some(url) = urls.next() {
                let opened = LAB.with_borrow_mut(|slot| -> Option<(Option<PageCommand>, Window)> {
                    let lab = slot.as_mut()?;
                    let window = lab.window()?;
                    let primary = lab.last_normal.0;
                    let (id, empty) = if lab.check_slots(1).is_ok() { (primary, None) } else {
                        lab.live_spaces().filter(|s| !s.info.private)
                            .filter_map(|s| Some((s.info.id, Some(s.state.urls.iter().position(String::is_empty)?))))
                            .max_by_key(|(id,_)| *id == primary)?
                    };
                    let space = lab.live_spaces_mut().find(|s| s.info.id == id && !s.info.private)?;
                    let navigation = if let Some(tab) = empty {
                        space.select(&window, tab).ok()?;
                        let frame = space.content_browser(tab)?.main_frame()?;
                        space.state.urls[tab] = url.clone();
                        Some(PageCommand::Load(frame, url.as_str().into()))
                    } else {
                        space.new_tab(&window, Pin { url: url.clone(), title: String::new() }).ok()?;
                        None
                    };
                    if lab.active.info.id != id {
                        let i = lab.inactive.iter().position(|s| s.info.id == id)?;
                        let space = lab.inactive.remove(i);
                        lab.activate(space);
                        plugin_host::clear();
                    }
                    lab.handoff_error = false;
                    lab.layout(&window);
                    Some((navigation,window))
                });
                if let Some((navigation,window)) = opened {
                    if let Some(command) = navigation { let _ = command.run(); }
                    if window.is_minimized() != 0 { window.restore(); }
                    window.show(); window.activate();
                } else {
                    eprintln!("Cannot open external link: no normal tab available");
                    LAB.with_borrow_mut(|lab| { if let Some(lab) = lab { lab.handoff_error = true; } });
                    INCOMING_URLS.with_borrow_mut(|pending| pending.extend(std::iter::once(url).chain(urls)));
                    break;
                }
            }
        }
    }
}

wrap_task! {
    struct IdleSweep;
    impl Task {
        fn execute(&self) {
            if DESTROYED.get() { return; }
            plugin_host::refresh_local();
            let (sleep, archive) = PREFERENCES.with_borrow(|p| (p.sleep_after_min * 60.0, p.archive_after_hours * 3600.0));
            if sleep > 0.0 || archive > 0.0 {
                let mut retired = Vec::new();
                LAB.with_borrow_mut(|lab| {
                    let Some(lab) = lab else { return };
                    let active = lab.active.info.id;
                    let mut pages = Vec::new();
                    let mut archived = std::collections::HashSet::new();
                    for space in lab.live_spaces_mut() {
                        for i in 0..space.slots.len() {
                            let slot = &space.slots[i];
                            if (space.info.id == active && space.state.visible(i)) || slot.failure.is_some()
                                || slot.played_audio || space.content_browser(i).is_some_and(|b| b.is_loading() != 0) { continue; }
                            let age = slot.last_used.elapsed().as_secs_f64();
                            if archive > 0.0 && age >= archive && !space.info.private && !space.state.pinned_tabs[i]
                                && let Some(page) = space.page_at(i) {
                                pages.push(page);
                                archived.insert(slot.id);
                            } else if sleep > 0.0 && age >= sleep && slot.live.is_some() {
                                if let Some(page) = space.page_at(i) {
                                    space.state.urls[i] = page.url;
                                    space.slots[i].title = page.title;
                                }
                                retired.push(space.slots[i].live.take().expect("live idle tab"));
                            }
                        }
                    }
                    if !pages.is_empty() {
                        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
                        if IDLE_ARCHIVE.with_borrow_mut(|a| a.record(pages, at)).is_err() {
                            eprintln!("Could not save idle archive");
                            return;
                        }
                        for space in lab.live_spaces_mut() {
                            for i in (0..space.slots.len()).rev() {
                                if !archived.contains(&space.slots[i].id) { continue; }
                                if let Some(live) = space.slots[i].live.take() { retired.push(live); }
                                if space.slots.len() == 1 {
                                    space.state.urls[i].clear();
                                    space.slots[i] = TabSlot::new(String::new());
                                } else {
                                    space.state.close_tab(i).expect("valid idle tab");
                                    space.slots.remove(i);
                                }
                            }
                        }
                        if lab.persist_spaces().is_err() { eprintln!("Cannot persist archived tab removal"); }
                        if lab.handoff_error { post_task(ThreadId::UI, Some(&mut OpenExternal::new())); }
                    }
                });
                for (_, pane) in retired { pane.destroy(); }
            }
            post_delayed_task(ThreadId::UI, Some(&mut IdleSweep::new()), 5000);
        }
    }
}

wrap_browser_process_handler! {
    pub struct Startup;
    impl BrowserProcessHandler {
        fn on_already_running_app_relaunch(&self, command: Option<&mut CommandLine>, _dir: Option<&CefString>) -> i32 {
            if let Some(command) = command {
                for i in 0..32 {
                    let name = CefString::from(format!("ownbrowse-open-{i}").as_str());
                    if command.has_switch(Some(&name)) == 0 { break; }
                    queue_external_url(&CefString::from(&command.switch_value(Some(&name))).to_string());
                }
            }
            1
        }
        fn on_context_initialized(&self) {
            // A URL handoff from a second process must not consume a pending update's boot attempt.
            DATA_DIR.with_borrow(|dir| dir.as_deref().and_then(crate::ui_update::boot));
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
    fn palette_open_rejects_forged_browser_field() {
        assert!(serde_json::from_value::<Action>(serde_json::json!({"action":"palette_open", "payload":{"from_page":true,"browser":3}})).is_err());
    }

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
        let mut state = State { tab: 2, urls: vec![String::new(); 4], private_tabs: vec![false; 4], ..State::default() };
        state.set_split(1).unwrap();
        assert_eq!(state.pair, Some([2,1]));
        state.close_tab(0).unwrap();
        assert_eq!((state.tab, state.pair), (1, Some([1,0])));
        state.select(0).unwrap();
        assert!(state.pair.is_some());
        assert!(state.select(99).is_err());
        state.select(2).unwrap();
        assert!(state.pair.is_none());
        assert!(state.set_split(2).is_err());
        state.set_split(0).unwrap();
        state.close_tab(2).unwrap();
        assert_eq!((state.tab, state.pair), (0, None));
        state.close_tab(1).unwrap();
        assert!(state.close_tab(0).is_err());
    }

    #[test]
    fn agent_followups_accept_answers_and_clone_decision_only() {
        let ask = |payload| serde_json::from_value::<Action>(serde_json::json!({"action":"agent_ask","payload":payload}));
        assert!(ask(serde_json::json!({"text":"old caller"})).is_ok());
        assert!(ask(serde_json::json!({"text":"fixture","followUps":[{"question":"q","answer":"a"}],"cloneFirst":true})).is_ok());
        for invalid in [
            serde_json::json!({"text":"fixture","cloneFirst":"/tmp/custom"}),
            serde_json::json!({"text":"fixture","followUps":[{"question":"q","answer":"a","approved":true}]}),
            serde_json::json!({"text":"fixture","cwd":"/tmp/custom"}),
        ] { assert!(ask(invalid).is_err()); }
    }

    #[test]
    fn reordering_keeps_active_and_split_tabs_attached_to_their_pages() {
        let mut state = State { urls: ["a","b","c","d"].map(String::from).into(),
            tab: 1, pair: Some([1,3]), pinned_tabs: vec![true,false,false,false], private_tabs: vec![false;4] };
        state.reorder(1,3);
        assert_eq!(state.urls, ["a","c","d","b"]);
        assert_eq!((state.tab,state.pair), (3,Some([3,2])));
        state.reorder(2,0);
        assert_eq!(state.urls, ["d","a","c","b"]);
        assert_eq!((state.tab,state.pair), (3,Some([3,0])));
        assert_eq!(state.pinned_tabs, [false,true,false,false]);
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
