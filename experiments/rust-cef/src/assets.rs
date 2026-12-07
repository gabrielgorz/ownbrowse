use cef::{wrapper::stream_resource_handler::StreamResourceHandler, *};
use std::path::{Path, PathBuf};

pub const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

fn asset(url: &str) -> Option<(&str, &'static str)> {
    let name = url.strip_prefix("ownbrowse://shell/")?;
    let mime = match name {
        "index.html" => "text/html",
        "shell.js" | "fixture.js" => "text/javascript",
        "style.css" => "text/css",
        _ => return None,
    };
    Some((name, mime))
}

pub fn asset_path(root: &Path, url: &str) -> Option<(PathBuf, &'static str)> {
    let (name, mime) = asset(url)?;
    let path = root.join(name);
    // Do not serve symlinked files, even when they point back inside the shell.
    let info = path.symlink_metadata().ok()?;
    (info.is_file() && info.len() <= 1024 * 1024).then_some((path, mime))
}

wrap_scheme_handler_factory! {
    pub struct ShellAssets { root: PathBuf }
    impl SchemeHandlerFactory {
        fn create(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _scheme: Option<&CefString>, request: Option<&mut Request>) -> Option<ResourceHandler> {
            let request = request?;
            if CefString::from(&request.method()).to_string() != "GET" { return None; }
            let (path, mime) = asset_path(&self.root, &CefString::from(&request.url()).to_string())?;
            let stream = stream_reader_create_for_file(Some(&path.to_str()?.into()))?;
            let mut headers = string_multimap_alloc();
            for (name, value) in [("Content-Security-Policy", CSP), ("X-Content-Type-Options", "nosniff"), ("Cache-Control", "no-store")] {
                string_multimap_append(headers.as_mut(), Some(&name.into()), Some(&value.into()));
            }
            Some(StreamResourceHandler::new(200, "OK".into(), mime.into(), headers, Some(stream)))
        }
    }
}

wrap_resource_request_handler! {
    pub struct OfflineShell;
    impl ResourceRequestHandler {
        fn on_before_resource_load(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, request: Option<&mut Request>, _callback: Option<&mut Callback>) -> ReturnValue {
            if request.is_some_and(|request| asset(&CefString::from(&request.url()).to_string()).is_some()) {
                ReturnValue::CONTINUE
            } else {
                ReturnValue::CANCEL
            }
        }
    }
}
