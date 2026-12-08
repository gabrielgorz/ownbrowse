#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_is_http_only_without_credentials() {
        assert_eq!(web_url("https://example.test").as_deref(), Some("https://example.test/"));
        let mut long = String::from("https://example.test/");
        long.push_str(&"a".repeat(MAX_WEB_URL - long.len()));
        assert_eq!(web_url(&long).as_deref(), Some(long.as_str()));
        long.push('a');
        assert!(web_url(&long).is_none());
        for url in ["file:///tmp/a", "javascript:alert(1)", "ownbrowse://shell/index.html", "https://user@example.test", "http://", "https://example.test/\n"] {
            assert!(web_url(url).is_none(), "{url}");
        }
    }

    #[test]
    fn bridge_requires_the_shell_browser_main_frame_and_document() {
        assert!(shell_sender(true, true, SHELL_URL));
        assert!(!shell_sender(false, true, SHELL_URL));
        assert!(!shell_sender(true, false, SHELL_URL));
        assert!(!shell_sender(true, true, "https://example.test/"));
        assert!(!shell_sender(true, true, "ownbrowse://shell/other.html"));
    }
}

pub const SHELL_URL: &str = "ownbrowse://shell/index.html";
pub const MAX_WEB_URL: usize = 8192;

pub fn shell_sender(shell_browser: bool, main_frame: bool, url: &str) -> bool {
    shell_browser && main_frame && url == SHELL_URL
}

pub fn web_url(input: &str) -> Option<String> {
    if input.len() > MAX_WEB_URL || input.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') {
        return None;
    }
    let (scheme, rest) = input.split_once("://")?;
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        || rest.split(['/', '?', '#']).next().is_none_or(|host| host.is_empty() || host.contains('@'))
    {
        return None;
    }
    let url = url::Url::parse(input).ok()?;
    (url.has_host() && url.username().is_empty() && url.password().is_none() && url.as_str().len() <= MAX_WEB_URL).then(|| url.into())
}
