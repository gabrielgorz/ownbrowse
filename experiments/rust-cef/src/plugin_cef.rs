use crate::declarative_plugins::{ApprovedPlugin, PluginAsset, PluginOperation, plugin_asset};
use cef::{
    wrapper::{
        message_router::{
            BrowserSideCallback, BrowserSideHandler, BrowserSideRouter, MessageRouterBrowserSide,
            MessageRouterBrowserSideHandlerCallbacks, MessageRouterConfig,
        },

    },
    *,
};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Serialize;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};

const PANEL_CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-scripts";
const COMMAND_CSP: &str = "default-src 'none'; script-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const COMMAND_HTML: &[u8] = b"<!doctype html><script defer src='bridge.js'></script><script defer src='command.js'></script><script defer src='invoke.js'></script>";
const BRIDGE: &[u8] = br#"
(() => {
  const query = window.cefQuery;
  let handler;
  function send(op, args = {}) {
    return new Promise((resolve, reject) => query({
      request: JSON.stringify({ op, ...args }),
      onSuccess: value => { try { resolve(JSON.parse(value)); } catch (error) { reject(error); } },
      onFailure: (_code, message) => reject(new Error(message))
    }));
  }
  Object.defineProperty(window, 'plugin', { value: Object.freeze({
    onCommand(fn) { if (typeof fn === 'function') handler = fn; },
    message: text => send('message', { text }),
    tabs: Object.freeze({
      active: () => send('tabs.active'),
      open: url => send('tabs.open', { url }),
      navigate: url => send('tabs.navigate', { url })
    })
  }) });
  Object.defineProperty(window, 'invokeApprovedPlugin', { value: id => handler?.(id) });
})();
"#;

#[derive(Serialize)]
#[serde(untagged)]
pub enum PluginReply {
    Done(bool),
    ActiveTab { title: String, url: String },
    NoActiveTab,
}

pub type Dispatch =
    Arc<dyn Fn(&str, PluginOperation) -> Result<PluginReply, &'static str> + Send + Sync>;

pub struct PluginView {
    pub context: RequestContext,
    pub client: Client,
    pub url: String,
}

struct Page {
    origin: String,
    entry: String,
    started: AtomicBool,
    html: Arc<[u8]>,
    command: Option<(Arc<[u8]>, Arc<[u8]>)>,
}

impl Page {
    fn new(html: &[u8], command: Option<(Arc<[u8]>, Arc<[u8]>)>) -> Option<Self> {
        let mut random = [0; 16];
        SystemRandom::new().fill(&mut random).ok()?;
        let token: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
        let origin = format!("ownbrowse://plugin-{token}/");
        let kind = if command.is_some() {
            "command"
        } else {
            "panel"
        };
        let entry = format!("{origin}{kind}.html");
        Some(Self {
            origin,
            entry,
            started: AtomicBool::new(false),
            html: Arc::from(html),
            command,
        })
    }

    fn asset(&self, method: &str, url: &str) -> Option<(Arc<[u8]>, &'static str)> {
        let data = match plugin_asset(&self.origin, self.command.is_some(), method, url)? {
            PluginAsset::Document => return Some((self.html.clone(), "text/html")),
            PluginAsset::Bridge => Arc::from(BRIDGE),
            PluginAsset::Command => self.command.as_ref()?.0.clone(),
            PluginAsset::Invoke => self.command.as_ref()?.1.clone(),
        };
        Some((data, "text/javascript"))
    }

    fn view(self, router: Option<Arc<BrowserSideRouter>>, lifetime: fn(bool)) -> Option<PluginView> {
        let url = self.entry.clone();
        // A new context with empty cache_path is not the shell or profile context.
        let context =
            request_context_create_context(Some(&RequestContextSettings::default()), None)?;
        let page = Arc::new(self);
        let host = page
            .origin
            .strip_prefix("ownbrowse://")?
            .strip_suffix('/')?;
        let mut factory = PluginAssets::new(page.clone());
        if context.register_scheme_handler_factory(
            Some(&"ownbrowse".into()),
            Some(&host.into()),
            Some(&mut factory),
        ) == 0
        {
            return None;
        }
        let client = PluginClient::new(page, router, Arc::new(Mutex::new(None)), lifetime);
        Some(PluginView {
            context,
            client,
            url,
        })
    }
}

pub fn panel(plugin: &ApprovedPlugin, id: &str, lifetime: fn(bool)) -> Option<PluginView> {
    Page::new(plugin.panel_html(id)?, None)?.view(None, lifetime)
}

// Use a dedicated BrowserView per command invocation. Never attach it to the shell view.
pub fn command(plugin: Arc<ApprovedPlugin>, id: &str, dispatch: Dispatch, lifetime: fn(bool)) -> Option<PluginView> {
    let code = Arc::from(plugin.command_code(id)?);
    let invoke = format!(
        "window.invokeApprovedPlugin({});",
        serde_json::to_string(id).ok()?
    );
    let page = Page::new(COMMAND_HTML, Some((code, Arc::from(invoke.into_bytes()))))?;
    let router = BrowserSideRouter::new(MessageRouterConfig::default());
    router.add_handler(Arc::new(Query { plugin, dispatch }), false)?;
    page.view(Some(router), lifetime)
}

// Renderer hook: only register the command router here, never the shell bridge.
pub fn command_frame(frame: &Frame) -> bool {
    if frame.is_main() == 0 {
        return false;
    }
    let url = CefString::from(&frame.url()).to_string();
    let Some(token) = url
        .strip_prefix("ownbrowse://plugin-")
        .and_then(|url| url.strip_suffix("/command.html"))
    else {
        return false;
    };
    token.len() == 32
        && token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

struct Query {
    plugin: Arc<ApprovedPlugin>,
    dispatch: Dispatch,
}

impl BrowserSideHandler for Query {
    fn on_query_str(
        &self,
        _browser: Option<Browser>,
        _frame: Option<Frame>,
        _id: i64,
        request: &str,
        persistent: bool,
        callback: Arc<Mutex<dyn BrowserSideCallback>>,
    ) -> bool {
        let Ok(callback) = callback.lock() else {
            return false;
        };
        let result = if persistent {
            Err("Persistent plugin requests are disabled")
        } else {
            self.plugin
                .operation(request)
                .ok_or("Plugin operation not approved")
                .and_then(|operation| (self.dispatch)(self.plugin.name(), operation))
                .and_then(|reply| {
                    serde_json::to_string(&reply).map_err(|_| "Invalid plugin response")
                })
        };
        match result {
            Ok(reply) => callback.success_str(&reply),
            Err(error) => callback.failure(1, error),
        }
        true
    }
}

wrap_scheme_handler_factory! {
    struct PluginAssets { page: Arc<Page> }
    impl SchemeHandlerFactory {
        fn create(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _scheme: Option<&CefString>, request: Option<&mut Request>) -> Option<ResourceHandler> {
            let request = request?;
            let (bytes, mime) = self.page.asset(&CefString::from(&request.method()).to_string(), &CefString::from(&request.url()).to_string())?;
            let mut reader = Bytes::new(bytes, Arc::new(Mutex::new(0)));
            let stream = stream_reader_create_for_handler(Some(&mut reader))?;
            Some(AssetResponse::new(stream, mime, self.page.command.is_some()))
        }
    }
}

wrap_resource_handler! {
    struct AssetResponse { stream: StreamReader, mime: &'static str, command: bool }
    impl ResourceHandler {
        fn open(&self, _request: Option<&mut Request>, handle: Option<&mut i32>, _callback: Option<&mut Callback>) -> i32 {
            if let Some(handle) = handle { *handle = 1; }
            1
        }
        fn response_headers(&self, response: Option<&mut Response>, length: Option<&mut i64>, _redirect: Option<&mut CefString>) {
            let Some(response) = response else { return };
            response.set_status(200);
            response.set_mime_type(Some(&self.mime.into()));
            for (name, value) in [
                ("Content-Security-Policy", if self.command { COMMAND_CSP } else { PANEL_CSP }),
                ("Connection-Allowlist", if self.command { "(response-origin)" } else { "()" }),
                ("X-DNS-Prefetch-Control", "off"),
                ("X-Content-Type-Options", "nosniff"),
                ("Cache-Control", "no-store"),
            ] {
                response.set_header_by_name(Some(&name.into()), Some(&value.into()), 1);
            }
            if let Some(length) = length { *length = -1; }
        }
        fn read(&self, data: *mut u8, count: i32, size: Option<&mut i32>, _callback: Option<&mut ResourceReadCallback>) -> i32 {
            let Some(size) = size else { return 0 };
            *size = self.stream.read(data,1,count.max(0) as usize) as i32;
            (*size > 0).into()
        }
    }
}

wrap_read_handler! {
    struct Bytes { bytes: Arc<[u8]>, offset: Arc<Mutex<usize>> }
    impl ReadHandler {
        fn read(&self, ptr: *mut u8, size: usize, n: usize) -> usize {
            if size == 0 || ptr.is_null() { return 0; }
            let Ok(mut offset) = self.offset.lock() else { return 0; };
            let count = n.min((self.bytes.len() - *offset) / size);
            let len = count * size;
            // CEF owns a destination buffer of at least size * n bytes.
            unsafe { std::ptr::copy_nonoverlapping(self.bytes.as_ptr().add(*offset), ptr, len); }
            *offset += len;
            count
        }

        fn eof(&self) -> i32 {
            self.offset.lock().map_or(1, |offset| (*offset == self.bytes.len()).into())
        }
    }
}

wrap_client! {
    struct PluginClient { page: Arc<Page>, router: Option<Arc<BrowserSideRouter>>, browser_id: Arc<Mutex<Option<i32>>>, lifetime: fn(bool) }
    impl Client {
        fn display_handler(&self) -> Option<DisplayHandler> { Some(Diagnostics::new()) }
        fn load_handler(&self) -> Option<LoadHandler> { Some(LoadDiagnostics::new()) }
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(Lifetime::new(self.router.clone(), self.browser_id.clone(), self.lifetime))
        }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(Navigation::new(self.page.clone(), self.router.clone()))
        }
        fn dialog_handler(&self) -> Option<DialogHandler> { Some(NoFiles::new()) }
        fn drag_handler(&self) -> Option<DragHandler> { Some(NoDrop::new()) }
        fn context_menu_handler(&self) -> Option<ContextMenuHandler> { Some(NoMenu::new()) }
        fn jsdialog_handler(&self) -> Option<JsdialogHandler> { Some(NoPrompts::new()) }
        fn permission_handler(&self) -> Option<PermissionHandler> { Some(NoPermissions::new()) }
        fn download_handler(&self) -> Option<DownloadHandler> { Some(NoDownloads::new()) }

        fn on_process_message_received(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, source: ProcessId, message: Option<&mut ProcessMessage>) -> i32 {
            let (Some(router), Some(browser), Some(frame)) = (&self.router, browser, frame) else { return 0 };
            if source != ProcessId::RENDERER
                || !self.browser_id.lock().is_ok_and(|id| *id == Some(browser.identifier()))
                || frame.is_main() == 0
                || !browser.main_frame().is_some_and(|main| CefString::from(&main.identifier()).to_string() == CefString::from(&frame.identifier()).to_string())
                || CefString::from(&frame.url()).to_string() != self.page.entry
            {
                return 0;
            }
            router.on_process_message_received(Some(browser.clone()), Some(frame.clone()), source, message.cloned()).into()
        }
    }
}

wrap_display_handler! {
    struct Diagnostics;
    impl DisplayHandler {
        fn on_console_message(&self, _browser: Option<&mut Browser>, _level: LogSeverity, message: Option<&CefString>, _source: Option<&CefString>, _line: i32) -> i32 {
            if std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_some() { eprintln!("fixture plugin console {:?}",message.map(ToString::to_string)); }
            0
        }
    }
}
wrap_load_handler! {
    struct LoadDiagnostics;
    impl LoadHandler {
        fn on_load_end(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, status: i32) {
            if std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_some() { eprintln!("fixture plugin loaded {status} {:?}",frame.map(|f| CefString::from(&f.url()).to_string())); }
        }
    }
}
wrap_request_handler! {
    struct Navigation { page: Arc<Page>, router: Option<Arc<BrowserSideRouter>> }
    impl RequestHandler {
        fn on_before_browse(&self, browser: Option<&mut Browser>, frame: Option<&mut Frame>, request: Option<&mut Request>, _gesture: i32, redirect: i32) -> i32 {
            let allowed = redirect == 0 && frame.as_ref().is_some_and(|frame| frame.is_main() != 0)
                && request.is_some_and(|request| CefString::from(&request.url()).to_string() == self.page.entry
                    && CefString::from(&request.method()).to_string() == "GET")
                && !self.page.started.swap(true, Ordering::Relaxed);
            if allowed && let Some(router) = &self.router { router.on_before_browse(browser.cloned(), frame.cloned()); }
            (!allowed).into()
        }

        fn on_open_urlfrom_tab(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _target: Option<&CefString>, _disposition: WindowOpenDisposition, _gesture: i32) -> i32 { 1 }

        fn resource_request_handler(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _request: Option<&mut Request>, _navigation: i32, _download: i32, _initiator: Option<&CefString>, _disable_default: Option<&mut i32>) -> Option<ResourceRequestHandler> {
            Some(Offline::new(self.page.clone()))
        }

        fn on_render_process_terminated(&self, browser: Option<&mut Browser>, _status: TerminationStatus, _error: i32, _message: Option<&CefString>) {
            if let Some(router) = &self.router { router.on_render_process_terminated(browser.cloned()); }
        }
    }
}

wrap_resource_request_handler! {
    struct Offline { page: Arc<Page> }
    impl ResourceRequestHandler {
        fn on_before_resource_load(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, request: Option<&mut Request>, _callback: Option<&mut Callback>) -> ReturnValue {
            if request.is_some_and(|request| self.page.asset(&CefString::from(&request.method()).to_string(), &CefString::from(&request.url()).to_string()).is_some()) {
                ReturnValue::CONTINUE
            } else {
                ReturnValue::CANCEL
            }
        }

        fn on_protocol_execution(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _request: Option<&mut Request>, allow: Option<&mut i32>) {
            if let Some(allow) = allow { *allow = 0; }
        }
    }
}

wrap_dialog_handler! {
    struct NoFiles;
    impl DialogHandler {
        fn on_file_dialog(&self, _browser: Option<&mut Browser>, _mode: FileDialogMode, _title: Option<&CefString>, _path: Option<&CefString>, _filters: Option<&mut CefStringList>, _ext: Option<&mut CefStringList>, _desc: Option<&mut CefStringList>, callback: Option<&mut FileDialogCallback>) -> i32 {
            if let Some(callback) = callback { callback.cancel(); }
            1
        }
    }
}
wrap_drag_handler! {
    struct NoDrop;
    impl DragHandler {
        fn on_drag_enter(&self, _browser: Option<&mut Browser>, _data: Option<&mut DragData>, _mask: DragOperationsMask) -> i32 { 1 }
    }
}
wrap_context_menu_handler! {
    struct NoMenu;
    impl ContextMenuHandler {
        fn on_before_context_menu(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _params: Option<&mut ContextMenuParams>, model: Option<&mut MenuModel>) {
            if let Some(model) = model { model.clear(); }
        }
    }
}
wrap_jsdialog_handler! {
    struct NoPrompts;
    impl JsdialogHandler {
        fn on_jsdialog(&self, _browser: Option<&mut Browser>, _origin: Option<&CefString>, _kind: JsdialogType, _text: Option<&CefString>, _default: Option<&CefString>, _callback: Option<&mut JsdialogCallback>, suppress: Option<&mut i32>) -> i32 {
            if let Some(suppress) = suppress { *suppress = 1; }
            0
        }
        fn on_before_unload_dialog(&self, _browser: Option<&mut Browser>, _text: Option<&CefString>, _reload: i32, callback: Option<&mut JsdialogCallback>) -> i32 {
            if let Some(callback) = callback { callback.cont(1, None); }
            1
        }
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

wrap_download_handler! {
    struct NoDownloads;
    impl DownloadHandler {
        fn can_download(&self, _browser: Option<&mut Browser>, _url: Option<&CefString>, _method: Option<&CefString>) -> i32 { 0 }
        fn on_before_download(&self, _browser: Option<&mut Browser>, _download: Option<&mut DownloadItem>, _suggested_name: Option<&CefString>, _callback: Option<&mut BeforeDownloadCallback>) -> i32 { 1 }
    }
}

wrap_life_span_handler! {
    struct Lifetime { router: Option<Arc<BrowserSideRouter>>, browser_id: Arc<Mutex<Option<i32>>>, lifetime: fn(bool) }
    impl LifeSpanHandler {
        fn on_before_popup(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _id: i32, _url: Option<&CefString>, _name: Option<&CefString>, _disposition: WindowOpenDisposition, _gesture: i32, _features: Option<&PopupFeatures>, _info: Option<&mut WindowInfo>, _client: Option<&mut Option<Client>>, _settings: Option<&mut BrowserSettings>, _extra: Option<&mut Option<DictionaryValue>>, _no_js: Option<&mut i32>) -> i32 { 1 }

        fn on_after_created(&self, browser: Option<&mut Browser>) {
            (self.lifetime)(true);
            if let Some(browser) = browser && let Ok(mut id) = self.browser_id.lock() {
                *id = Some(browser.identifier());
            }
        }

        fn on_before_close(&self, browser: Option<&mut Browser>) {
            (self.lifetime)(false);
            if let Some(router) = &self.router { router.on_before_close(browser.cloned()); }
            if let Ok(mut id) = self.browser_id.lock() { *id = None; }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isolated_panel_routes_only_its_document() {
        let panel = Page::new(b"<script>document.title = 'clock'</script>", None).unwrap();
        let second = Page::new(b"<p>other plugin</p>", None).unwrap();
        assert_ne!(panel.origin, second.origin);
        assert_eq!(
            panel.asset("GET", &panel.entry).unwrap().0.as_ref(),
            panel.html.as_ref()
        );
        for url in [
            &second.entry,
            "ownbrowse://shell/index.html",
            "https://example.test/",
            "file:///test",
            "data:text/html,x",
            &format!("{}bridge.js", panel.origin),
        ] {
            assert!(panel.asset("GET", url).is_none(), "{url}");
        }
        assert!(panel.asset("POST", &panel.entry).is_none());
        assert!(PANEL_CSP.contains("default-src 'none'"));
        assert!(PANEL_CSP.ends_with("sandbox allow-scripts"));
    }
}
