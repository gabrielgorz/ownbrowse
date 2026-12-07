use cef::{Browser, BrowserHost, CefString, ImplBrowser, ImplBrowserHost, ThreadId, ZoomCommand};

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

fn zoom_command(step: i32) -> Result<ZoomCommand, &'static str> {
    match step {
        -1 => Ok(ZoomCommand::OUT),
        0 => Ok(ZoomCommand::RESET),
        1 => Ok(ZoomCommand::IN),
        _ => Err("Invalid page zoom step"),
    }
}

/// Apply Chromium's zoom steps on the CEF UI thread and return the factor (1.0 = 100%).
pub fn zoom(browser: &Browser, step: i32) -> Result<f64, &'static str> {
    let command = zoom_command(step)?;
    let host = page_host(browser)?;
    if host.can_zoom(command) != 0 {
        host.zoom(command);
    }
    Ok(1.2_f64.powf(host.zoom_level()))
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

    #[test]
    fn only_single_steps_and_reset_map_to_zoom_commands() {
        assert_eq!(zoom_command(-1), Ok(ZoomCommand::OUT));
        assert_eq!(zoom_command(0), Ok(ZoomCommand::RESET));
        assert_eq!(zoom_command(1), Ok(ZoomCommand::IN));
        assert!(zoom_command(-2).is_err());
        assert!(zoom_command(2).is_err());
    }
}
