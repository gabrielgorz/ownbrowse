use cef::{wrapper::stream_resource_handler::StreamResourceHandler, *};
use std::path::{Path, PathBuf};

pub const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; frame-src ownbrowse://interface ownbrowse://terminal; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

fn asset(url: &str) -> Option<(&str, &'static str)> {
    let name = url.strip_prefix("ownbrowse://shell/")?;
    let mime = match name {
        "index.html" => "text/html",
        "shell.js" | "customization.js" | "fixture.js" => "text/javascript",
        "style.css" => "text/css",
        _ => return None,
    };
    Some((name, mime))
}

pub const TERMINAL_URL: &str = "ownbrowse://terminal/terminal.html";
const TERMINAL_CSP: &str = "default-src 'none'; script-src ownbrowse://terminal; style-src ownbrowse://terminal 'unsafe-inline'; frame-ancestors ownbrowse://shell; base-uri 'none'; form-action 'none'";

fn terminal_asset(url: &str) -> Option<(&str, &'static str)> {
    let name = url.strip_prefix("ownbrowse://terminal/")?;
    let mime = match name {
        "terminal.html" => "text/html",
        "xterm.js" | "addon-fit.js" | "terminal.js" | "screen-bridge.js" => "text/javascript",
        "xterm.css" => "text/css",
        _ => return None,
    };
    Some((name,mime))
}

pub fn asset_path(root: &Path, url: &str) -> Option<(PathBuf, &'static str)> {
    let (name, mime) = asset(url).or_else(|| terminal_asset(url))?;
    let path = root.join(name);
    // Do not serve symlinked files, even when they point back inside the shell.
    let info = path.symlink_metadata().ok()?;
    (info.is_file() && info.len() <= 1024 * 1024).then_some((path, mime))
}

wrap_scheme_handler_factory! {
    pub struct ShellAssets { root: PathBuf, updated: Option<crate::ui_update::Resources> }
    impl SchemeHandlerFactory {
        fn create(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _scheme: Option<&CefString>, request: Option<&mut Request>) -> Option<ResourceHandler> {
            let request = request?;
            if CefString::from(&request.method()).to_string() != "GET" { return None; }
            let url = CefString::from(&request.url()).to_string();
            let (path, mime) = asset_path(&self.root, &url)?;
            let csp = if terminal_asset(&url).is_some() { TERMINAL_CSP } else { CSP };
            let stream = if let Some(text) = asset(&url).and_then(|(name,_)| self.updated.as_ref()?.get(name)) {
                let mut reader = crate::plugin_cef::Bytes::new(text.as_bytes().to_vec().into(), Default::default());
                stream_reader_create_for_handler(Some(&mut reader))?
            } else { stream_reader_create_for_file(Some(&path.to_str()?.into()))? };
            let mut headers = string_multimap_alloc();
            for (name, value) in [("Content-Security-Policy", csp), ("X-Content-Type-Options", "nosniff"), ("Cache-Control", "no-store")] {
                string_multimap_append(headers.as_mut(), Some(&name.into()), Some(&value.into()));
            }
            Some(StreamResourceHandler::new(200, "OK".into(), mime.into(), headers, Some(stream)))
        }
    }
}

wrap_scheme_handler_factory! {
    pub struct CloneAssets { root: PathBuf }
    impl SchemeHandlerFactory {
        fn create(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _scheme: Option<&CefString>, request: Option<&mut Request>) -> Option<ResourceHandler> {
            let request = request?;
            if CefString::from(&request.method()).to_string() != "GET" { return None; }
            let (name, mime) = crate::customize::asset(&CefString::from(&request.url()).to_string())?;
            let bytes = crate::customize::clone_bytes(&self.root, name)?;
            let mut reader = crate::plugin_cef::Bytes::new(bytes.into(), Default::default());
            let stream = stream_reader_create_for_handler(Some(&mut reader))?;
            let mut headers = string_multimap_alloc();
            for (name, value) in [
                ("Content-Security-Policy", "default-src 'none'; script-src ownbrowse://interface 'unsafe-inline'; style-src ownbrowse://interface 'unsafe-inline'; frame-ancestors ownbrowse://shell; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-same-origin"),
                ("Connection-Allowlist", "(response-origin)"), ("X-DNS-Prefetch-Control", "off"),
                ("Permissions-Policy", "camera=(), microphone=(), geolocation=(), display-capture=()"),
                ("X-Content-Type-Options","nosniff"), ("Cache-Control","no-store")
            ] { string_multimap_append(headers.as_mut(), Some(&name.into()), Some(&value.into())); }
            Some(StreamResourceHandler::new(200,"OK".into(),mime.into(),headers,Some(stream)))
        }
    }
}

wrap_resource_request_handler! {
    pub struct OfflineShell;
    impl ResourceRequestHandler {
        fn on_before_resource_load(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, request: Option<&mut Request>, _callback: Option<&mut Callback>) -> ReturnValue {
            let Some(frame) = frame else { return ReturnValue::CANCEL };
            if request.is_some_and(|request| {
                let url = CefString::from(&request.url()).to_string();
                if frame.is_main() != 0 { asset(&url).is_some() } else { crate::customize::asset(&url).is_some() || terminal_asset(&url).is_some() }
            }) {
                ReturnValue::CONTINUE
            } else {
                ReturnValue::CANCEL
            }
        }
    }
}
