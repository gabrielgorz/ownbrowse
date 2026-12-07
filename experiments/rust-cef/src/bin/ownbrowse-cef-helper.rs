#[cfg(target_os = "macos")]
fn main() -> std::process::ExitCode {
    ownbrowse_cef::helper_entry()
}

#[cfg(not(target_os = "macos"))]
fn main() {}
