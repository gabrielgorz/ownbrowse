pub(crate) fn problem_report() -> String {
    let version = system_version().unwrap_or_default();
    format!(
        "Ownbrowse version: {}\nOS: {} {}\nArchitecture: {}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        version.trim(),
        std::env::consts::ARCH
    )
}

#[cfg(target_os = "macos")]
fn system_version() -> Option<String> {
    let output = std::process::Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .env_clear()
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8(output.stdout).ok())
        .flatten()
}

#[cfg(target_os = "linux")]
fn system_version() -> Option<String> {
    let release = std::fs::read_to_string("/proc/sys/kernel/osrelease").ok()?;
    Some(
        release
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect(),
    )
}

#[cfg(target_os = "windows")]
fn system_version() -> Option<String> {
    #[repr(C)]
    struct Version {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn RtlGetVersion(version: *mut Version) -> i32;
    }
    let mut version = Version {
        size: std::mem::size_of::<Version>() as u32,
        major: 0,
        minor: 0,
        build: 0,
        platform: 0,
        service_pack: [0; 128],
    };
    (unsafe { RtlGetVersion(&mut version) } == 0)
        .then(|| format!("{}.{}.{}", version.major, version.minor, version.build))
}

thread_local! { static REVIEW: std::cell::RefCell<Option<String>> = const {std::cell::RefCell::new(None)}; }

pub(crate) fn preview(improvement: bool, portuguese: bool) -> String {
    let body = match (improvement,portuguese) {
        (false,_) => problem_report(),
        (true,true) => "Request type: Improvement\n\nO que você quer alcançar?\n\nQual é sua solução alternativa atual?\n\nQual resultado você gostaria de obter?".into(),
        (true,false) => "Request type: Improvement\n\nWhat are you trying to achieve?\n\nWhat is your current workaround?\n\nWhat outcome would you like?".into(),
    };
    let response = serde_json::Value::String(body.clone()).to_string();
    REVIEW.with(|slot| slot.replace(Some(body)));
    response
}
pub(crate) fn discard() {
    REVIEW.with(|slot| slot.take());
}
pub(crate) fn consume(visible: &str) -> Option<url::Url> {
    let body = REVIEW.with(|slot| slot.take())?;
    if body != visible {
        return None;
    }
    let mut url = url::Url::parse("https://github.com/gabrielgorz/ownbrowse/issues/new").ok()?;
    url.query_pairs_mut().append_pair("body", &body);
    Some(url)
}

#[cfg(unix)]
pub(crate) fn open(url: &url::Url) -> std::io::Result<()> {
    // A returned OS URL is routed to the normal incoming-URL handler, which opens a local tab.
    let program = if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "/usr/bin/xdg-open"
    };
    let mut child = std::process::Command::new(program)
        .arg(url.as_str())
        .spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}
#[cfg(windows)]
pub(crate) fn open(url: &url::Url) -> std::io::Result<()> {
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            window: isize,
            op: *const u16,
            file: *const u16,
            params: *const u16,
            dir: *const u16,
            show: i32,
        ) -> isize;
    }
    let target: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
    let null = std::ptr::null();
    if unsafe { ShellExecuteW(0, null, target.as_ptr(), null, null, 1) } <= 32 {
        return Err(std::io::Error::other("System browser unavailable"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_reviewed_body_can_be_handed_off_once() {
        for (improvement, pt) in [(true, true), (true, false), (false, false)] {
            let body: String = serde_json::from_str(&preview(improvement, pt)).unwrap();
            let url = consume(&body).unwrap();
            assert_eq!(
                (url.host_str(), url.path()),
                (Some("github.com"), "/gabrielgorz/ownbrowse/issues/new")
            );
            assert_eq!(
                url.query_pairs().collect::<Vec<_>>(),
                [("body".into(), body.as_str().into())]
            );
            assert_eq!(body.contains("Architecture:"), !improvement);
            assert!(consume(&body).is_none());
            preview(improvement, pt);
            assert!(consume("extra data").is_none());
            preview(improvement, pt);
            discard();
            assert!(consume(&body).is_none());
        }
    }
}
