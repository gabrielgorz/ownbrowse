use crate::{assets, policy::*};
use cef::{wrapper::message_router::*, *};
use serde::{Deserialize, Serialize};
use std::{cell::{Cell, RefCell}, path::PathBuf, sync::{Arc, Mutex}};

thread_local! {
    pub static UI_DIR: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
    pub static FAVORITES: RefCell<Option<serde_json::Value>> = const { RefCell::new(None) };
    pub static FAVORITES_COPY: RefCell<Option<(PathBuf, PathBuf)>> = const { RefCell::new(None) };
    pub static SESSION: RefCell<Option<serde_json::Value>> = const { RefCell::new(None) };
    static LAB: RefCell<Option<Lab>> = const { RefCell::new(None) };
    static BROWSERS: Cell<usize> = const { Cell::new(0) };
    static DESTROYED: Cell<bool> = const { Cell::new(false) };
    static STATUS: Cell<i32> = const { Cell::new(0) };
}

#[derive(Default, Serialize)]
struct State {
    tab: usize,
    split: bool,
    urls: [String; 2],
    favorites_writable: bool,
}

#[derive(Deserialize)]
#[serde(tag = "action", content = "payload", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    State {},
    Favorites {},
    FavoriteEdit(crate::favorites::Edit),
    Sessions {},
    Navigate { url: String },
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
    views: [BrowserView; 3],
    panes: Option<[OverlayController; 2]>,
    area: Option<ContentArea>,
    favorites: Option<serde_json::Value>,
    favorites_copy: Option<(PathBuf, PathBuf)>,
    session: Option<serde_json::Value>,
    state: State,
}

impl Lab {
    fn layout(&self, window: &Window) {
        let Some(panes) = &self.panes else { return };
        let bounds = window.client_area_bounds_in_screen();
        let (width, height) = (bounds.width.max(0), bounds.height.max(0));
        let header = 88.min(height);
        let area = self.area.as_ref().map_or(
            Rect { x: 0, y: header, width, height: height - header },
            |area| area.clipped(width, height),
        );
        let left = if self.state.split { area.width / 2 } else { area.width };
        for (tab, pane) in panes.iter().enumerate() {
            let offset = if self.state.split && tab == 1 { left } else { 0 };
            let width = if self.state.split && tab == 1 { area.width - left } else { left };
            let has_area = width > 0 && area.height > 0;
            if has_area {
                pane.set_bounds(Some(&Rect { x: area.x + offset, y: area.y, width, height: area.height }));
            }
            pane.set_visible(i32::from(has_area && !self.state.urls[tab].is_empty() && (self.state.split || self.state.tab == tab)));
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
    let response = LAB.with_borrow_mut(|lab| {
        let lab = lab.as_mut().ok_or("Window unavailable")?;
        if request.len() > 8192 { return Err("Request too large"); }
        let action = serde_json::from_str::<Action>(request).map_err(|_| "Unknown action or invalid payload")?;
        match action {
            Action::State {} => {}
            Action::Favorites {} => {
                return serde_json::to_string(&lab.favorites).map_err(|_| "Cannot encode favorites");
            }
            Action::FavoriteEdit(edit) => {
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
            Action::Select { tab } if tab < 2 => lab.state.tab = tab,
            Action::Select { .. } => return Err("Invalid tab"),
            Action::Split { enabled } => lab.state.split = enabled,
            Action::Area(area) if area.valid() => lab.area = Some(area),
            Action::Area(_) => return Err("Invalid content area"),
            Action::Navigate { url } => {
                let url = web_url(&url).ok_or("An HTTP(S) URL without credentials is required")?;
                let frame = lab.views[lab.state.tab + 1].browser().and_then(|b| b.main_frame()).ok_or("Page view unavailable")?;
                navigation = Some((frame, CefString::from(url.as_str())));
                lab.state.urls[lab.state.tab] = url;
            }
        }
        if let Some(window) = View::from(&lab.views[0]).window() { lab.layout(&window); }
        serde_json::to_string(&lab.state).map_err(|_| "Cannot encode state")
    })?;
    if let Some((frame, url)) = navigation { frame.load_url(Some(&url)); }
    Ok(response)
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
    struct LabClient { router: Option<Arc<BrowserSideRouter>> }
    impl Client {
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(Lifetime::new(self.router.clone()))
        }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(Navigation::new(self.router.clone()))
        }
        fn download_handler(&self) -> Option<DownloadHandler> { Some(NoDownloads::new()) }
        fn permission_handler(&self) -> Option<PermissionHandler> { Some(NoPermissions::new()) }
        fn on_process_message_received(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, source: ProcessId, message: Option<&mut ProcessMessage>) -> i32 {
            let (Some(router), Some(browser), Some(frame)) = (&self.router, browser, frame) else { return 0 };
            if source != ProcessId::RENDERER || !actual_shell_sender(browser, frame) { return 0; }
            router.on_process_message_received(Some(browser.clone()), Some(frame.clone()), source, message.cloned()).into()
        }
    }
}

wrap_request_handler! {
    struct Navigation { router: Option<Arc<BrowserSideRouter>> }
    impl RequestHandler {
        fn on_before_browse(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, request: Option<&mut Request>, _gesture: i32, _redirect: i32) -> i32 {
            let Some(request) = request else { return 1 };
            let url = CefString::from(&request.url()).to_string();
            let allowed = if let Some(router) = &self.router {
                let allowed = url == SHELL_URL && frame.as_ref().is_some_and(|frame| frame.is_main() != 0);
                if allowed { router.on_before_browse(browser.cloned(), frame.cloned()); }
                allowed
            } else {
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
    struct Lifetime { router: Option<Arc<BrowserSideRouter>> }
    impl LifeSpanHandler {
        fn on_before_popup(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _id: i32, _url: Option<&CefString>, _name: Option<&CefString>, _disposition: WindowOpenDisposition, _gesture: i32, _features: Option<&PopupFeatures>, _info: Option<&mut WindowInfo>, _client: Option<&mut Option<Client>>, _settings: Option<&mut BrowserSettings>, _extra: Option<&mut Option<DictionaryValue>>, _no_js: Option<&mut i32>) -> i32 { 1 }
        fn on_after_created(&self, _browser: Option<&mut Browser>) { BROWSERS.set(BROWSERS.get() + 1); }
        fn on_before_close(&self, browser: Option<&mut Browser>) {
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
            let panes = [1, 2].map(|index| window
                .add_overlay_view(Some(&mut View::from(&views[index])), DockingMode::CUSTOM, 1)
                .expect("site overlay"));
            LAB.with_borrow_mut(|lab| lab.as_mut().expect("window lab").panes = Some(panes));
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
            LAB.with(|lab| { lab.take(); });
            if BROWSERS.get() == 0 { quit_message_loop(); }
        }
        fn can_close(&self, _window: Option<&mut Window>) -> i32 { 1 }
    }
}

fn open_window() -> Option<()> {
    let router = BrowserSideRouter::new(MessageRouterConfig::default());
    router.add_handler(Arc::new(Query), false)?;
    let root = UI_DIR.with(|dir| dir.take())?;
    let mut shell_context = request_context_create_context(Some(&RequestContextSettings::default()), None)?;
    if shell_context.register_scheme_handler_factory(Some(&"ownbrowse".into()), Some(&"shell".into()), Some(&mut assets::ShellAssets::new(root))) != 1 { return None; }
    let mut content_context = request_context_create_context(Some(&RequestContextSettings::default()), None)?;
    let mut shell = LabClient::new(Some(router));
    let mut sites = LabClient::new(None);
    let settings = BrowserSettings::default();
    let views = [
        browser_view_create(Some(&mut shell), Some(&SHELL_URL.into()), Some(&settings), None, Some(&mut shell_context), Some(&mut AlloyView::new()))?,
        browser_view_create(Some(&mut sites), Some(&"about:blank".into()), Some(&settings), None, Some(&mut content_context), Some(&mut AlloyView::new()))?,
        browser_view_create(Some(&mut sites), Some(&"about:blank".into()), Some(&settings), None, Some(&mut content_context), Some(&mut AlloyView::new()))?,
    ];
    let favorites = FAVORITES.with_borrow_mut(Option::take);
    let favorites_copy = FAVORITES_COPY.with_borrow_mut(Option::take);
    let session = SESSION.with_borrow_mut(Option::take);
    let state = State { favorites_writable: favorites_copy.is_some(), ..State::default() };
    LAB.with(|lab| lab.replace(Some(Lab { views, panes: None, area: None, favorites, favorites_copy, session, state })));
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
