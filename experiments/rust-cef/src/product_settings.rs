use crate::{policy, preferences::Theme};
use cef::*;
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::atomic::{AtomicBool, Ordering::Relaxed}};

pub(crate) const DEFAULT_HOME: &str = "https://www.google.com";
#[cfg(not(target_os = "macos"))]
pub(crate) const TITLE_HEIGHT: i32 = 30;

#[derive(Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FavoritesView {
    #[default]
    Icons,
    List,
}

#[derive(Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TitleBar {
    #[default]
    Native,
    Custom,
}

#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct QuickLink {
    pub title: String,
    pub url: String,
}

pub(crate) fn configured_url(url: &str) -> Option<String> {
    policy::web_url(url).filter(|normalized| url.len() <= 2048 && normalized.len() <= 2048)
}

pub(crate) fn valid_quick_links(links: &[QuickLink]) -> bool {
    links.len() <= 8 && links.iter().all(|link|
        !link.title.trim().is_empty() && link.title.encode_utf16().count() <= 40
            && !link.title.chars().any(char::is_control)
            && configured_url(&link.url).is_some())
}

pub(crate) fn valid_user_agent(ua: &str) -> bool {
    ua.is_empty() || (20..=300).contains(&ua.len()) && ua.bytes().all(|b| (b' '..=b'~').contains(&b))
}

pub(crate) fn logo(root: Option<&Path>) -> String {
    const DEFAULT: &[u8] = include_bytes!("../../../assets/logo.svg");
    let mut image = (DEFAULT.to_vec(), "image/svg+xml");
    if let Some(root) = root.filter(|root| !root.join("factory-interface").is_file()) {
        for (name, mime) in [("logo.svg", "image/svg+xml"), ("logo.png", "image/png")] {
            if let Ok(bytes) = crate::customize::files::read_bytes(root, &["agent", "cef-config", name], 512 * 1024) {
                let valid = if name == "logo.svg" {
                    std::str::from_utf8(&bytes).is_ok_and(|s| {
                        let text = s.trim_start_matches('\u{feff}').trim_start();
                        let text = if text.starts_with("<?xml") {
                            text.split_once("?>").map_or("", |(_, rest)| rest.trim_start())
                        } else {
                            text
                        };
                        let text = text.to_ascii_lowercase();
                        text.strip_prefix("<svg").is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_whitespace() || c == '>'))
                            && !["<!doctype", "<!entity", "<script", "<foreignobject"].iter().any(|tag| text.contains(tag))
                    })
                } else {
                    bytes.len() > 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                };
                if valid {
                    image = (bytes, mime);
                    break;
                }
            }
        }
    }
    format!("data:{};base64,{}", image.1, CefString::from(&base64_encode(Some(&image.0))))
}

static DARK: AtomicBool = AtomicBool::new(true);
pub(crate) fn background() -> u32 {
    if DARK.load(Relaxed) { 0xff14141a } else { 0xffffffff }
}

pub(crate) fn update_dark(theme: &Theme, window: Option<&Window>) {
    let dark = match theme {
        Theme::Dark => true,
        Theme::Light => false,
        Theme::System => {
            let Some(window) = window else { return };
            let rgb = window.theme_color(*ColorId::COLOR_PRIMARY_BACKGROUND.as_ref() as i32);
            let red = (rgb >> 16) & 255;
            let green = (rgb >> 8) & 255;
            let blue = rgb & 255;
            red * 299 + green * 587 + blue * 114 < 128_000
        }
    };
    DARK.store(dark, Relaxed);
}

pub(crate) fn apply_theme(context: &RequestContext, theme: &Theme) {
    context.set_chrome_color_scheme(match theme {
        Theme::Dark => ColorVariant::DARK,
        Theme::Light => ColorVariant::LIGHT,
        Theme::System => ColorVariant::SYSTEM,
    }, 0);
}

wrap_task! {
    struct LoadSite { browser: Browser, url: String }
    impl Task {
        fn execute(&self) {
            if let Some(frame) = self.browser.main_frame() { frame.load_url(Some(&self.url.as_str().into())); }
        }
    }
}

pub(crate) fn set_identity(browser: &Browser, ua: &str, url: &str) {
    let (Some(host), Some(params)) = (browser.host(), dictionary_value_create()) else { return };
    // No metadata: Chromium suppresses the client hints instead of contradicting the override.
    if params.set_string(Some(&"userAgent".into()), Some(&ua.into())) == 0 { return; }
    let mut params = params;
    if host.execute_dev_tools_method(0, Some(&"Emulation.setUserAgentOverride".into()), Some(&mut params)) == 0 {
        eprintln!("Could not set the site user agent");
        return;
    }
    if !url.is_empty() {
        // Let CEF finish creating the blank browser before sending its first site navigation.
        post_task(ThreadId::UI, Some(&mut LoadSite::new(browser.clone(), url.to_owned())));
    }
}

wrap_resource_request_handler! {
    pub(crate) struct SiteTheme;
    impl ResourceRequestHandler {
        fn on_before_resource_load(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, request: Option<&mut Request>, _callback: Option<&mut Callback>) -> ReturnValue {
            if let Some(request) = request {
                let raw = CefString::from(&request.url()).to_string();
                if let Ok(url) = url::Url::parse(&raw)
                    && (url.scheme() == "https" || url.scheme() == "http"
                        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
                {
                    let value = if DARK.load(Relaxed) { "dark" } else { "light" };
                    request.set_header_by_name(Some(&"Sec-CH-Prefers-Color-Scheme".into()), Some(&value.into()), 1);
                }
            }
            ReturnValue::CONTINUE
        }
    }
}
