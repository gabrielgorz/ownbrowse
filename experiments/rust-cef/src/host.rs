use crate::{assets, policy::*};
use cef::{wrapper::message_router::*, *};
use serde::{Deserialize, Serialize};
use std::{cell::{Cell, RefCell}, path::PathBuf, rc::Rc, sync::{Arc, Mutex}};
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
    static TERMINAL: RefCell<Option<crate::terminal::Terminal>> = const { RefCell::new(None) };
    static TERMINAL_TEXT: RefCell<String> = const { RefCell::new(String::new()) };
    static AGENT: RefCell<Option<crate::agent_bridge::AgentBridge>> = const { RefCell::new(None) };
    static LAB: RefCell<Option<Lab>> = const { RefCell::new(None) };
    static BROWSERS: Cell<usize> = const { Cell::new(0) };
    static DESTROYED: Cell<bool> = const { Cell::new(false) };
    static STATUS: Cell<i32> = const { Cell::new(0) };
}

#[derive(Default, Serialize)]
struct State {
    tab: usize,
    split: bool,
    urls: Vec<String>,
    private_tabs: Vec<bool>,
    favorites_writable: bool,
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

    fn close_tab(&mut self, tab: usize) -> Result<(), &'static str> {
        if tab >= self.urls.len() { return Err("Invalid tab"); }
        if self.urls.len() == 1 { return Err("Cannot close the last tab"); }
        self.urls.remove(tab);
        if tab < self.private_tabs.len() { self.private_tabs.remove(tab); }
        // Closing exits split. Keep the active view or select the nearest surviving tab.
        self.split = false;
        self.tab = (self.tab - usize::from(tab < self.tab)).min(self.urls.len() - 1);
        Ok(())
    }
}

#[derive(Default, Serialize)]
struct NavigationState {
    url: String,
    back: bool,
    forward: bool,
    zoom: Option<f64>,
}

#[derive(Serialize)]
struct ShellState<'a> {
    #[serde(flatten)]
    state: &'a State,
    navigation: Vec<NavigationState>,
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
    State {},
    Favorites {},
    FavoriteEdit(crate::favorites::Edit),
    Sessions {},
    SaveSession {},
    RestoreSession { space: i64 },
    TerminalState {},
    TerminalOpen {},
    TerminalWrite { text: String },
    TerminalClose {},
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
    Permissions {},
    AnswerPermission(crate::permissions::Answer),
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

struct Lab {
    views: Vec<BrowserView>, // Shell first, followed by one view per content slot.
    panes: Vec<OverlayController>,
    content_context: RequestContext,
    normal_permissions: PermissionRoute,
    tab_permissions: Vec<Rc<crate::permissions::State>>,
    tab_downloads: Vec<crate::downloads::Downloads>,
    suspended: Vec<Option<String>>,
    area: Option<ContentArea>,
    favorites: Option<serde_json::Value>,
    favorites_copy: Option<(PathBuf, PathBuf)>,
    session: Option<serde_json::Value>,
    state: State,
}

impl Lab {
    fn content_browser(&self, tab: usize) -> Option<Browser> {
        self.views.get(tab.checked_add(1)?)?.browser()
    }

    fn live_url(&self, tab: usize) -> Option<String> {
        let frame = self.content_browser(tab)?.main_frame()?;
        web_url(&CefString::from(&frame.url()).to_string())
    }

    fn new_tab(&mut self, private: bool) -> Result<(), &'static str> {
        if self.state.urls.len() >= MAX_TABS { return Err("Tab limit reached"); }
        let window = View::from(&self.views[0]).window().ok_or("Window unavailable")?;
        let downloads = if private { crate::downloads::Downloads::default() } else { DOWNLOADS.with(Clone::clone) };
        let (view, broker) = if private {
            let mut context = request_context_create_context(Some(&RequestContextSettings::default()), None)
                .ok_or("Cannot create private context")?;
            let route = crate::permissions::State::for_context(context.clone(), true);
            (site_view(&mut context, true, &route, downloads.clone()), route.0)
        } else {
            (site_view(&mut self.content_context, false, &self.normal_permissions, downloads.clone()), self.normal_permissions.0.clone())
        };
        let view = view.ok_or("Cannot create tab view")?;
        let pane = window.add_overlay_view(Some(&mut View::from(&view)), DockingMode::CUSTOM, 1)
            .ok_or("Cannot attach tab view")?;
        self.views.push(view);
        self.panes.push(pane);
        self.state.tab = self.state.urls.len();
        self.state.urls.push(String::new());
        self.state.private_tabs.push(private);
        self.tab_permissions.push(broker);
        self.tab_downloads.push(downloads);
        self.suspended.push(None);
        self.state.split = false;
        Ok(())
    }

    fn save_session(&mut self) -> Result<String, &'static str> {
        use crate::spaces::{NormalSpace, NormalSpaceId, NormalSpaces, Tab};
        DATA_DIR.with_borrow(|dir| {
            let dir = dir.as_ref().ok_or("Select a dedicated CEF data directory first")?;
            let tabs = self.state.private_tabs.iter().enumerate().filter_map(|(index, private)| {
                if *private { return None; }
                if let Some(url) = self.suspended[index].clone() {
                    return Some(Tab { url, title: String::new(), active: index == self.state.tab });
                }
                let browser = self.content_browser(index)?;
                let frame = browser.main_frame()?;
                let url = web_url(&CefString::from(&frame.url()).to_string())?;
                let title = browser.host().and_then(|host| host.visible_navigation_entry())
                    .map(|entry| CefString::from(&entry.title()).to_string()).unwrap_or_default();
                Some(Tab { url, title: title.chars().take(160).collect(), active: index == self.state.tab })
            }).collect();
            let id = NormalSpaceId(1);
            let saved = NormalSpaces { active_space: id, spaces: vec![NormalSpace {
                id, name: "Saved session".into(), color: "#7c7cf5".into(), pinned_tabs: Vec::new(), tabs,
            }] };
            crate::spaces::save(dir, &saved).map_err(|_| "Cannot save session")?;
            let snapshot = crate::spaces::snapshot(&saved);
            let reply = serde_json::to_string(&snapshot).map_err(|_| "Cannot encode session")?;
            self.session = Some(snapshot);
            Ok(reply)
        })
    }

    fn restore_session(&mut self, space_id: i64) -> Result<Option<PageCommand>, &'static str> {
        let saved = self.session.clone().ok_or("No session is available")?;
        let saved: crate::spaces::NormalSpaces = serde_json::from_value(saved).map_err(|_| "Invalid saved space")?;
        let space = saved.spaces.into_iter().find(|space| space.id.0 == space_id).ok_or("Unknown saved space")?;
        let urls: Vec<_> = space.pinned_tabs.into_iter().map(|pin| (pin.url, false))
            .chain(space.tabs.into_iter().map(|tab| (tab.url, tab.active))).collect();
        if urls.is_empty() { return Err("The saved space has no open pages"); }
        if self.state.urls.len() + urls.len() > MAX_TABS { return Err("The saved space exceeds the remaining tab slots"); }
        if urls.iter().any(|(url, _)| web_url(url).is_none()) { return Err("Invalid saved URL"); }
        let active = urls.iter().position(|(_, active)| *active).unwrap_or(0);
        let window = View::from(&self.views[0]).window().ok_or("Window unavailable")?;
        let mut context = request_context_create_context(Some(&RequestContextSettings::default()), None)
            .ok_or("Cannot create restored space context")?;
        let route = crate::permissions::State::for_context(context.clone(), false);
        let mut tabs: Vec<(BrowserView, OverlayController, String)> = Vec::new();
        for (url, _) in urls {
            let tab = site_view(&mut context, false, &route, DOWNLOADS.with(Clone::clone)).and_then(|view|
                window.add_overlay_view(Some(&mut View::from(&view)), DockingMode::CUSTOM, 1)
                    .map(|pane| (view,pane,url)));
            let Some(tab) = tab else {
                for (_, pane, _) in tabs { pane.destroy(); }
                return Err("Cannot restore tab view");
            };
            tabs.push(tab);
        }
        let index = self.state.urls.len() + active;
        for (view, pane, url) in tabs {
            self.views.push(view);
            self.panes.push(pane);
            self.state.urls.push(url.clone());
            self.state.private_tabs.push(false);
            self.tab_permissions.push(route.0.clone());
            self.tab_downloads.push(DOWNLOADS.with(Clone::clone));
            self.suspended.push(Some(url));
        }
        self.state.split = false;
        self.state.select(index)?;
        self.wake(index)
    }

    fn wake(&mut self, tab: usize) -> Result<Option<PageCommand>, &'static str> {
        let Some(url) = self.suspended.get(tab).and_then(Option::as_ref) else { return Ok(None) };
        let frame = self.content_browser(tab).and_then(|browser| browser.main_frame()).ok_or("Page view unavailable")?;
        let url = CefString::from(url.as_str());
        self.suspended[tab] = None;
        Ok(Some(PageCommand::Load(frame,url)))
    }

    fn shell_state(&self) -> Result<String, &'static str> {
        let navigation = (0..self.state.urls.len()).map(|tab| {
            let Some(browser) = self.content_browser(tab) else { return NavigationState::default() };
            let url = browser.main_frame()
                .and_then(|frame| web_url(&CefString::from(&frame.url()).to_string()))
                .unwrap_or_default();
            let zoom = browser.host().map(|host| 1.2_f64.powf(host.zoom_level())).filter(|value| value.is_finite());
            NavigationState { url, back: browser.can_go_back() != 0, forward: browser.can_go_forward() != 0, zoom }
        }).collect();
        serde_json::to_string(&ShellState { state: &self.state, navigation }).map_err(|_| "Cannot encode state")
    }

    fn layout(&self, window: &Window) {
        let bounds = window.client_area_bounds_in_screen();
        let (width, height) = (bounds.width.max(0), bounds.height.max(0));
        let header = 88.min(height);
        let area = self.area.as_ref().map_or(
            Rect { x: 0, y: header, width, height: height - header },
            |area| area.clipped(width, height),
        );
        let left = if self.state.split { area.width / 2 } else { area.width };
        for (tab, pane) in self.panes.iter().enumerate() {
            let offset = if self.state.split && tab == 1 { left } else { 0 };
            let width = if self.state.split && tab == 1 { area.width - left } else { left };
            let has_area = width > 0 && area.height > 0;
            if has_area {
                pane.set_bounds(Some(&Rect { x: area.x + offset, y: area.y, width, height: area.height }));
            }
            pane.set_visible(i32::from(has_area && !self.state.urls[tab].is_empty() && (if self.state.split { tab < 2 } else { self.state.tab == tab })));
        }
    }
}

pub fn exit_status() -> i32 { STATUS.get() }

#[cfg(target_os = "macos")]
pub fn close_window() {
    let window = LAB.with_borrow(|lab| lab.as_ref().and_then(|lab| View::from(&lab.views[0]).window()));
    if let Some(window) = window { window.close(); }
}

struct Query;

fn command(browser: Option<Browser>, frame: Option<Frame>, request: &str) -> Result<String, &'static str> {
    let (Some(browser), Some(frame)) = (browser, frame) else { return Err("Unexpected sender") };
    if !actual_shell_sender(&browser, &frame) { return Err("Unexpected sender"); }
    let mut navigation = None;
    let mut closed = None;
    let mut answer = None;
    let response = LAB.with_borrow_mut(|lab| {
        let lab = lab.as_mut().ok_or("Window unavailable")?;
        if request.len() > 128 * 1024 { return Err("Request too large"); }
        let action = serde_json::from_str::<Action>(request).map_err(|_| "Unknown action or invalid payload")?;
        if request.len() > 8192 && !matches!(action, Action::SetNote { .. }) {
            return Err("Request too large");
        }
        match action {
            Action::State {} => return lab.shell_state(),
            Action::Favorites {} => {
                return serde_json::to_string(&lab.favorites).map_err(|_| "Cannot encode favorites");
            }
            Action::FavoriteEdit(edit) => {
                if lab.state.private_tabs.get(lab.state.tab) == Some(&true) { return Err("Private tabs cannot change favorites"); }
                let (source, target) = lab.favorites_copy.as_ref().ok_or("Favorites are read-only")?;
                let current = lab.favorites.as_ref().ok_or("No favorites snapshot")?;
                let next = crate::favorites::apply(current, edit).map_err(|_| "Invalid favorite edit")?;
                crate::favorites::save_copy(source, target, &next).map_err(|_| "Cannot save favorite edit")?;
                lab.favorites = Some(next);
                return serde_json::to_string(&lab.favorites).map_err(|_| "Cannot encode favorites");
            }
            Action::Sessions {} => {
                return serde_json::to_string(&lab.session).map_err(|_| "Cannot encode session");
            }
            Action::SaveSession {} => return lab.save_session(),
            Action::RestoreSession { space } => navigation = lab.restore_session(space)?,
            Action::TerminalState {} | Action::TerminalOpen {} | Action::TerminalWrite { .. } | Action::TerminalClose {} => {
                return terminal_action(action, lab.state.private_tabs[lab.state.tab]);
            }
            Action::AgentAvailable {} | Action::AgentState {} | Action::AgentPrepare {} | Action::AgentApprove { .. } |
            Action::AgentAsk { .. } | Action::AgentCancel {} | Action::AgentUndo { .. } | Action::AgentTake { .. } => {
                return agent_action(action, lab.state.private_tabs[lab.state.tab]);
            }
            Action::History { query } => {
                return HISTORY.with_borrow(|history| {
                    let history = history.as_ref().ok_or("History unavailable")?;
                    serde_json::to_string(&history.search(&query)).map_err(|_| "Cannot encode history")
                });
            }
            Action::ClearHistory {} => {
                if lab.state.private_tabs[lab.state.tab] { return Err("Private tabs cannot clear history"); }
                return HISTORY.with_borrow_mut(|history| {
                    history.as_mut().ok_or("History unavailable")?.clear().map_err(|_| "Cannot clear history")?;
                    Ok("[]".into())
                });
            }
            Action::Downloads {} => {
                return serde_json::to_string(&lab.tab_downloads[lab.state.tab].snapshot()).map_err(|_| "Cannot encode downloads");
            }
            Action::CancelDownload { id } => {
                let downloads = &lab.tab_downloads[lab.state.tab];
                if !downloads.cancel(id) { return Err("Download is not cancelable"); }
                return serde_json::to_string(&downloads.snapshot()).map_err(|_| "Cannot encode downloads");
            }
            Action::Permissions {} => {
                let browser = lab.content_browser(lab.state.tab).ok_or("Page view unavailable")?;
                let prompts: Vec<_> = lab.tab_permissions[lab.state.tab].poll().into_iter()
                    .filter(|prompt| prompt.browser == browser.identifier()).collect();
                return serde_json::to_string(&prompts).map_err(|_| "Cannot encode permissions");
            }
            Action::AnswerPermission(payload) => {
                let browser = lab.content_browser(lab.state.tab).ok_or("Page view unavailable")?;
                answer = Some((lab.tab_permissions[lab.state.tab].clone(), browser.identifier(), payload));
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
                PREFERENCES.with(|slot| slot.replace(preferences));
                return Ok(reply);
            }
            Action::Note {} | Action::SetNote { .. } => {
                if lab.state.private_tabs[lab.state.tab] { return Err("Notes unavailable in private tabs"); }
                let url = lab.live_url(lab.state.tab).ok_or("No page for a note")?;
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
                if lab.state.private_tabs[lab.state.tab] { return Err("Archive unavailable in private tabs"); }
                if lab.state.urls.len() >= MAX_TABS { return Err("Tab limit reached"); }
                let tab = ARCHIVE.with_borrow_mut(|archive| archive.reopen()).map_err(|_| "Cannot read closed tabs")?
                    .ok_or("No closed tab")?;
                if let Err(error) = lab.new_tab(false) {
                    let _ = ARCHIVE.with_borrow_mut(|archive| archive.record(&tab.url, &tab.title, tab.space, false));
                    return Err(error);
                }
                lab.state.urls[lab.state.tab] = tab.url.clone();
                lab.suspended[lab.state.tab] = Some(tab.url);
                navigation = lab.wake(lab.state.tab)?;
            }
            Action::NewTab {} | Action::NewPrivateTab {} => {
                lab.new_tab(matches!(action, Action::NewPrivateTab {}))?;
            }
            Action::CloseTab { tab } => {
                let save = lab.state.private_tabs.get(tab) == Some(&false)
                    && lab.state.urls.len() > 1;
                let url = save.then(|| lab.live_url(tab).or_else(|| lab.suspended[tab].clone())).flatten();
                lab.state.close_tab(tab)?;
                lab.tab_permissions.remove(tab);
                lab.tab_downloads.remove(tab);
                lab.suspended.remove(tab);
                closed = Some((lab.panes.remove(tab), lab.views.remove(tab + 1)));
                if let Some(url) = url {
                    let _ = ARCHIVE.with_borrow_mut(|archive| archive.record(&url, "", crate::spaces::NormalSpaceId(1), false));
                }
            }
            Action::Select { tab } => {
                lab.state.select(tab)?;
                navigation = lab.wake(tab)?;
            }
            Action::Split { enabled } => lab.state.set_split(enabled)?,
            Action::Area(area) if area.valid() => lab.area = Some(area),
            Action::Area(_) => return Err("Invalid content area"),
            Action::Back {} | Action::Forward {} | Action::Reload {} |
            Action::Find { .. } | Action::StopFind {} | Action::Zoom { .. } | Action::Print {} => {
                let browser = lab.content_browser(lab.state.tab).ok_or("Page view unavailable")?;
                navigation = match action {
                    Action::Back {} if browser.can_go_back() != 0 => Some(PageCommand::Back(browser)),
                    Action::Forward {} if browser.can_go_forward() != 0 => Some(PageCommand::Forward(browser)),
                    Action::Reload {} if !lab.state.urls[lab.state.tab].is_empty() => Some(PageCommand::Reload(browser)),
                    Action::Find { text, forward, next } => Some(PageCommand::Find(browser, text, forward, next)),
                    Action::StopFind {} => Some(PageCommand::StopFind(browser)),
                    Action::Zoom { step } => Some(PageCommand::Zoom(browser, step)),
                    Action::Print {} if !lab.state.urls[lab.state.tab].is_empty() => Some(PageCommand::Print(browser)),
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
                let frame = lab.content_browser(lab.state.tab).and_then(|b| b.main_frame()).ok_or("Page view unavailable")?;
                navigation = Some(PageCommand::Load(frame, CefString::from(url.as_str())));
                lab.state.urls[lab.state.tab] = url;
                lab.suspended[lab.state.tab] = None;
            }
        }
        if let Some(window) = View::from(&lab.views[0]).window() { lab.layout(&window); }
        lab.shell_state()
    });
    if let Some((pane, view)) = closed {
        // Destroy detaches the view. Release our reference so CEF can close its browser.
        pane.destroy();
        drop(view);
    }
    let response = response?;
    if let Some((broker, browser, payload)) = answer
        && !broker.answer(payload, browser) {
        return Err("Permission request no longer available");
    }
    if let Some(navigation) = navigation { navigation.run()?; }
    Ok(response)
}

fn agent_action(action: Action, private: bool) -> Result<String, &'static str> {
    {
        use crate::agent_bridge::{AgentBridge, Provider, Request};
        let provider = match std::env::var("OWNBROWSE_CEF_AGENT_PROVIDER").as_deref() {
            Ok("claude") => Some(Provider::Claude),
            Ok("codex") => Some(Provider::Codex),
            Ok("gemini") => Some(Provider::Gemini),
            Ok("copilot") => Some(Provider::Copilot),
            _ => None,
        };
        let setup = if private || std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_some() {
            None
        } else {
            std::env::var_os("OWNBROWSE_CEF_AGENT_NODE").map(PathBuf::from)
                .filter(|node| node.is_absolute())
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
    {
        let shell = std::env::var_os("OWNBROWSE_CEF_TERMINAL_SHELL");
        let available = !private && shell.is_some();
        match action {
            Action::TerminalState {} => {}
            Action::TerminalOpen {} if available => {
                TERMINAL.with_borrow_mut(|slot| -> Result<(), &'static str> {
                    if slot.as_ref().is_some_and(|terminal| !terminal.running()) {
                        let _ = slot.take();
                    }
                    if slot.is_none() {
                        *slot = Some(crate::terminal::Terminal::open(&PathBuf::from(shell.unwrap()))
                            .map_err(|_| "Cannot open the selected local shell")?);
                        TERMINAL_TEXT.with_borrow_mut(String::clear);
                    }
                    Ok(())
                })?;
            }
            Action::TerminalWrite { text } if available => {
                TERMINAL.with_borrow(|slot| slot.as_ref().ok_or("Terminal is closed")?.write(&text)
                    .map_err(|_| "Cannot send terminal input"))?;
            }
            Action::TerminalClose {} if available => {
                let _ = TERMINAL.with(|slot| slot.take());
                TERMINAL_TEXT.with_borrow_mut(String::clear);
            }
            _ => return Err("Terminal unavailable"),
        }
        if !available { return Ok(r#"{"available":false,"text":"","running":false}"#.into()); }
        let packet = TERMINAL.with_borrow(|slot| slot.as_ref().map(|terminal| terminal.poll()));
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
            if !running { let _ = TERMINAL.with(|slot| slot.take()); }
        }
        return TERMINAL_TEXT.with_borrow(|text|
            serde_json::to_string(&serde_json::json!({ "available": true, "text": text, "running": running }))
                .map_err(|_| "Cannot encode terminal output"));
    }
}

impl BrowserSideHandler for Query {
    fn on_query_str(&self, browser: Option<Browser>, frame: Option<Frame>, _id: i64, request: &str, persistent: bool, callback: Arc<Mutex<dyn BrowserSideCallback>>) -> bool {
        let callback = callback.lock().expect("query callback");
        if persistent {
            callback.failure(1, "Persistent queries are disabled");
        } else {
            match command(browser, frame, request) {
                Ok(state) => callback.success_str(&state),
                Err(error) => callback.failure(1, error),
            }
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
        lab.as_ref().and_then(|lab| lab.views[0].browser())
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
        fn on_context_created(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, context: Option<&mut V8Context>) {
            let (Some(frame), Some(context)) = (frame, context) else { return };
            if !shell_frame(frame) { return; }
            self.router.on_context_created(browser.cloned(), Some(frame.clone()), Some(context.clone()));
            let mut error = None;
            let mut value = None;
            let ok = context.eval(Some(&INSTALL_BRIDGE.into()), Some(&SHELL_URL.into()), 1, Some(&mut value), Some(&mut error));
            if ok == 0 { eprintln!("Cannot install Ownbrowse CEF shell bridge"); }
        }
        fn on_context_released(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, context: Option<&mut V8Context>) {
            self.router.on_context_released(browser.cloned(), frame.cloned(), context.cloned());
        }
        fn on_process_message_received(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, source: ProcessId, message: Option<&mut ProcessMessage>) -> i32 {
            if source != ProcessId::BROWSER || !frame.as_ref().is_some_and(|frame| shell_frame(frame)) { return 0; }
            self.router.on_process_message_received(browser.cloned(), frame.cloned(), Some(source), message.cloned()).into()
        }
    }
}

wrap_client! {
    struct LabClient { router: Option<Arc<BrowserSideRouter>>, private: bool, permissions: Option<PermissionRoute>, downloads: Option<crate::downloads::Downloads> }
    impl Client {
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(Lifetime::new(self.router.clone(), self.permissions.as_ref().map(|route| route.0.clone())))
        }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(Navigation::new(self.router.clone(), self.permissions.as_ref().map(|route| route.0.clone())))
        }
        fn frame_handler(&self) -> Option<FrameHandler> {
            self.permissions.as_ref().map(|route| PermissionFrames::new(route.0.clone()))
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
            let (Some(router), Some(browser), Some(frame)) = (&self.router, browser, frame) else { return 0 };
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
            let title = browser.host().and_then(|host| host.visible_navigation_entry())
                .map(|entry| CefString::from(&entry.title()).to_string()).unwrap_or_default();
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
                url == "about:blank" || web_url(&url).is_some()
            };
            (!allowed).into()
        }
        fn on_open_urlfrom_tab(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _target: Option<&CefString>, _disposition: WindowOpenDisposition, _gesture: i32) -> i32 { 1 }
        fn resource_request_handler(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _request: Option<&mut Request>, _navigation: i32, _download: i32, _initiator: Option<&CefString>, _disable_default: Option<&mut i32>) -> Option<ResourceRequestHandler> {
            self.router.as_ref().map(|_| assets::OfflineShell::new())
        }
        fn on_render_process_terminated(&self, browser: Option<&mut Browser>, _status: TerminationStatus, _error: i32, _message: Option<&CefString>) {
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
            if let (Some(broker), Some(browser)) = (&self.permissions, browser.as_ref()) {
                broker.cancel_browser(browser.identifier());
            }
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
            let views = LAB.with_borrow(|lab| lab.as_ref().map(|lab| lab.views.clone())).expect("window views");
            window.set_title(Some(&"Ownbrowse CEF".into()));
            window.add_child_view(Some(&mut View::from(&views[0])));
            // Only the shell participates in the window's default FillLayout.
            let panes = views[1..].iter().map(|view| window
                .add_overlay_view(Some(&mut View::from(view)), DockingMode::CUSTOM, 1)
                .expect("site overlay")).collect();
            LAB.with_borrow_mut(|lab| lab.as_mut().expect("window lab").panes = panes);
            window.show();
            LAB.with_borrow(|lab| { if let Some(lab) = lab { lab.layout(window); } });
        }
        fn on_window_bounds_changed(&self, window: Option<&mut Window>, _bounds: Option<&Rect>) {
            if let Some(window) = window {
                LAB.with_borrow(|lab| { if let Some(lab) = lab { lab.layout(window); } });
            }
        }
        fn on_window_destroyed(&self, _window: Option<&mut Window>) {
            DESTROYED.set(true);
            let _ = TERMINAL.with(|slot| slot.take());
            let _ = AGENT.with(|slot| slot.take());
            let lab = LAB.with(|lab| lab.take());
            if let Some(lab) = lab {
                for broker in &lab.tab_permissions { broker.shutdown(); }
            }
            if BROWSERS.get() == 0 { quit_message_loop(); }
        }
        fn can_close(&self, _window: Option<&mut Window>) -> i32 { 1 }
    }
}

fn site_view(context: &mut RequestContext, private: bool, permissions: &PermissionRoute, downloads: crate::downloads::Downloads) -> Option<BrowserView> {
    browser_view_create(Some(&mut LabClient::new(None, private, Some(permissions.clone()), Some(downloads))), Some(&"about:blank".into()),
        Some(&BrowserSettings::default()), None, Some(context), Some(&mut AlloyView::new()))
}

fn open_window() -> Option<()> {
    let router = BrowserSideRouter::new(MessageRouterConfig::default());
    router.add_handler(Arc::new(Query), false)?;
    let root = UI_DIR.with(|dir| dir.take())?;
    let mut shell_context = request_context_create_context(Some(&RequestContextSettings::default()), None)?;
    if shell_context.register_scheme_handler_factory(Some(&"ownbrowse".into()), Some(&"shell".into()), Some(&mut assets::ShellAssets::new(root))) != 1 { return None; }
    let mut content_context = request_context_create_context(Some(&RequestContextSettings::default()), None)?;
    let normal_permissions = crate::permissions::State::for_context(content_context.clone(), false);
    let mut shell = LabClient::new(Some(router), false, None, None);
    let settings = BrowserSettings::default();
    let views = vec![
        browser_view_create(Some(&mut shell), Some(&SHELL_URL.into()), Some(&settings), None, Some(&mut shell_context), Some(&mut AlloyView::new()))?,
        site_view(&mut content_context, false, &normal_permissions, DOWNLOADS.with(Clone::clone))?,
        site_view(&mut content_context, false, &normal_permissions, DOWNLOADS.with(Clone::clone))?,
    ];
    let favorites = FAVORITES.with_borrow_mut(Option::take);
    let favorites_copy = FAVORITES_COPY.with_borrow_mut(Option::take);
    let session = SESSION.with_borrow_mut(Option::take);
    let state = State { urls: vec![String::new(); views.len() - 1], private_tabs: vec![false; views.len() - 1], favorites_writable: favorites_copy.is_some(), ..State::default() };
    let tab_permissions = vec![normal_permissions.0.clone(); state.urls.len()];
    let tab_downloads = vec![DOWNLOADS.with(Clone::clone); state.urls.len()];
    let suspended = vec![None; state.urls.len()];
    LAB.with(|lab| lab.replace(Some(Lab { views, panes: Vec::new(), content_context, normal_permissions, tab_permissions, tab_downloads, suspended, area: None, favorites, favorites_copy, session, state })));
    window_create_top_level(Some(&mut LabWindow::new()))?;
    Some(())
}

wrap_browser_process_handler! {
    pub struct Startup;
    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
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
