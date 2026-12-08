mod menu;
pub(crate) mod zoom;
use cef::{Browser, BrowserHost, CefString, ImplBrowser, ImplBrowserHost, ThreadId};
pub(crate) use menu::PageMenu;

fn page_host(browser: &Browser) -> Result<BrowserHost, &'static str> {
    if cef::currently_on(ThreadId::UI) == 0 {
        return Err("Page actions require the CEF UI thread");
    }
    if browser.is_valid() == 0 {
        return Err("Page browser is unavailable");
    }
    browser.host().ok_or("Page browser is unavailable")
}

fn valid_find_text(text: &str) -> bool {
    !text.contains('\0') && text.encode_utf16().take(201).count() <= 200
}

/// Search the supplied page on the CEF UI thread. Empty text clears the search.
pub fn find(browser: &Browser, text: &str, forward: bool, next: bool) -> Result<(), &'static str> {
    if !valid_find_text(text) {
        return Err("Invalid page search text");
    }
    let host = page_host(browser)?;
    if text.is_empty() {
        host.stop_finding(1);
    } else {
        host.find(
            Some(&CefString::from(text)),
            i32::from(forward),
            0,
            i32::from(next),
        );
    }
    Ok(())
}

/// Clear the search and selection on the CEF UI thread.
pub fn stop_find(browser: &Browser) {
    if let Ok(host) = page_host(browser) {
        host.stop_finding(1);
    }
}

const PDF_VIEWER: &str = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html";

pub(crate) fn pdf_viewer_frame(url: &str, frame: Option<&cef::Frame>) -> bool {
    use cef::ImplFrame;
    url == PDF_VIEWER
        && frame.is_some_and(|child| {
            child.is_main() == 0
                && child.parent().is_some_and(|parent| {
                    crate::policy::web_url(&CefString::from(&parent.url()).to_string()).is_some()
                })
        })
}

fn portuguese(context: Option<&cef::RequestContext>) -> bool {
    use cef::{ImplPreferenceManager, ImplValue};
    crate::host::PREFERENCES.with_borrow(|p| match p.language {
        crate::preferences::Language::PtBr => true,
        crate::preferences::Language::En => false,
        crate::preferences::Language::Auto => context
            .and_then(|ctx| ctx.preference(Some(&"intl.accept_languages".into())))
            .is_some_and(|value| {
                CefString::from(&value.string())
                    .to_string()
                    .starts_with("pt")
            }),
    })
}

pub(crate) fn apply_spellcheck(context: &cef::RequestContext) {
    use cef::{ImplListValue, ImplPreferenceManager, ImplValue, list_value_create, value_create};
    let Some(mut value) = value_create() else {
        return;
    };
    let enabled = crate::host::PREFERENCES.with_borrow(|p| p.spellcheck);
    value.set_bool(enabled.into());
    let mut error = CefString::from("");
    if context.set_preference(
        Some(&"browser.enable_spellchecking".into()),
        Some(&mut value),
        Some(&mut error),
    ) == 0
    {
        eprintln!("Could not set page spellchecker: {error}");
    }
    let dictionaries = CefString::from("spellcheck.dictionaries");
    if enabled
        && context.can_set_preference(Some(&dictionaries)) != 0
        && let Some(mut list) = list_value_create()
    {
        let languages: &[&str] = if portuguese(Some(context)) {
            &["pt-BR", "en-US"]
        } else {
            &["en-US"]
        };
        list.set_size(languages.len());
        for (index, language) in languages.iter().enumerate() {
            list.set_string(index, Some(&(*language).into()));
        }
        value.set_list(Some(&mut list));
        if context.set_preference(Some(&dictionaries), Some(&mut value), Some(&mut error)) == 0 {
            eprintln!("Could not set page spellchecker languages: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn find_text_is_bounded_in_utf16_units() {
        assert!(valid_find_text(&"é".repeat(200)));
        assert!(valid_find_text(&"😀".repeat(100)));
        assert!(!valid_find_text(&"😀".repeat(101)));
        assert!(!valid_find_text("a\0b"));
    }
}
