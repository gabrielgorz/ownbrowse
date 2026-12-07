use cef::*;
use std::{path::PathBuf, process::ExitCode};
#[cfg(not(target_os = "windows"))]
use std::ptr;

mod assets;
mod archive;
#[cfg_attr(windows, path = "agent_bridge_windows.rs")]
mod agent_bridge;
mod downloads;
mod favorites;
mod history;
mod host;
mod notes;
mod page_tools;
mod permissions;
mod preferences;
mod policy;
mod session;
mod spaces;
#[cfg(test)]
mod vault;
#[cfg(all(test, feature = "native-vault"))]
mod vault_native;
#[cfg(all(test, feature = "native-vault"))]
mod vault_worker;
#[cfg_attr(windows, path = "terminal_windows.rs")]
mod terminal;
#[cfg(target_os = "macos")]
mod mac;

wrap_app! {
    struct OwnbrowseApp { renderer: std::sync::Arc<cef::wrapper::message_router::RendererSideRouter> }
    impl App {
        fn on_register_custom_schemes(&self, registrar: Option<&mut SchemeRegistrar>) {
            if let Some(registrar) = registrar {
                let options = SchemeOptions::STANDARD.as_ref().clone() as i32
                    | SchemeOptions::SECURE.as_ref().clone() as i32
                    | SchemeOptions::DISPLAY_ISOLATED.as_ref().clone() as i32;
                registrar.add_custom_scheme(Some(&"ownbrowse".into()), options);
            }
        }
        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(host::Startup::new())
        }
        fn render_process_handler(&self) -> Option<RenderProcessHandler> {
            Some(host::Renderer::new(self.renderer.clone()))
        }
        fn on_before_command_line_processing(&self, kind: Option<&CefString>, command: Option<&mut CommandLine>) {
            if kind.is_some_and(|kind| !kind.to_string().is_empty()) { return; }
            if let Some(command) = command {
                for switch in ["disable-background-networking", "disable-extensions", "disable-sync", "site-per-process"] {
                    command.append_switch(Some(&switch.into()));
                }
                #[cfg(target_os = "linux")]
                command.append_switch_with_value(Some(&"password-store".into()), Some(&"basic".into()));
                #[cfg(target_os = "macos")]
                command.append_switch(Some(&"use-mock-keychain".into()));
            }
        }
    }
}

fn ui_dir() -> std::io::Result<PathBuf> {
    if let Some(path) = std::env::var_os("OWNBROWSE_CEF_UI_DIR") {
        return PathBuf::from(path).canonicalize();
    }
    let exe = std::env::current_exe()?;
    let dir = exe.parent().expect("executable directory");
    #[cfg(target_os = "macos")]
    let dir = dir.join("../Resources");
    dir.join("ui").canonicalize()
}

fn sandbox_requested() -> bool {
    !std::env::args_os().any(|arg| {
        let arg = arg.to_string_lossy();
        arg.trim_start_matches(['-', '/']).split('=').next()
            .is_some_and(|name| name.eq_ignore_ascii_case("no-sandbox"))
    })
}

fn profile_data_dir(path: PathBuf) -> std::io::Result<PathBuf> {
    use std::{fs, io};
    const MARKER: &str = ".ownbrowse-cef-data-v1";
    const CONTENT: &[u8] = b"ownbrowse-cef-data-v1\n";
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "Expected a dedicated CEF data directory");
    if !path.is_absolute() || !fs::symlink_metadata(&path)?.is_dir() {
        return Err(invalid());
    }
    let path = path.canonicalize()?;
    let marker = path.join(MARKER);
    match fs::symlink_metadata(&marker) {
        Ok(metadata) if metadata.is_file() && metadata.len() == CONTENT.len() as u64
            && fs::read(&marker)? == CONTENT => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound && fs::read_dir(&path)?.next().is_none() => {
            use std::io::Write;
            let mut file = tempfile::NamedTempFile::new_in(&path)?;
            file.write_all(CONTENT)?;
            file.persist_noclobber(marker)?;
        }
        _ => return Err(invalid()),
    }
    Ok(path)
}

fn run(args: &MainArgs, sandbox_info: *mut u8) -> i32 {
    if !sandbox_requested() {
        eprintln!("Ownbrowse CEF requires the Chromium sandbox");
        return 1;
    }
    let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
    let mut app = OwnbrowseApp::new(host::renderer_router());
    let result = execute_process(Some(args), Some(&mut app), sandbox_info);
    if result >= 0 {
        return result;
    }

    let Ok(ui) = ui_dir() else {
        eprintln!("Ownbrowse CEF UI directory not found");
        return 1;
    };
    let data_dir = match std::env::var_os("OWNBROWSE_CEF_DATA_DIR").map(|path| profile_data_dir(PathBuf::from(path))).transpose() {
        Ok(path) => path,
        Err(_) => {
            eprintln!("Select an empty directory or a dedicated Ownbrowse CEF data directory");
            return 1;
        }
    };
    if let Some(dir) = data_dir {
        let Ok(preferences) = preferences::read(&dir) else {
            eprintln!("Cannot read Ownbrowse CEF preferences");
            return 1;
        };
        host::PREFERENCES.with(|slot| slot.replace(preferences));
        let (Ok(notes), Ok(archive)) = (notes::Notes::open(&dir), archive::Archive::open(&dir)) else {
            eprintln!("Cannot read Ownbrowse CEF notes or archive");
            return 1;
        };
        host::NOTES.with(|slot| slot.replace(notes));
        host::ARCHIVE.with(|slot| slot.replace(archive));
        match spaces::load(&dir) {
            Ok(saved) => { host::SESSION.with(|slot| slot.replace(Some(spaces::snapshot(&saved)))); }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                eprintln!("Cannot read Ownbrowse CEF session");
                return 1;
            }
        }
        host::DATA_DIR.with(|slot| slot.replace(Some(dir)));
    }
    let history_path = std::env::var_os("OWNBROWSE_CEF_HISTORY").map(PathBuf::from);
    let Ok(history) = history::History::open(history_path) else {
        eprintln!("Cannot open the selected Ownbrowse history file");
        return 1;
    };
    host::HISTORY.with(|slot| slot.replace(Some(history)));
    if assets::asset_path(&ui, policy::SHELL_URL).is_none() {
        eprintln!("Ownbrowse CEF UI index.html not found");
        return 1;
    }
    if let Some(path) = std::env::var_os("OWNBROWSE_CEF_FAVORITES") {
        let source = PathBuf::from(path);
        let Ok(mut snapshot) = favorites::load(&source) else {
            eprintln!("Cannot load the selected Ownbrowse favorites snapshot");
            return 1;
        };
        if let Some(dir) = std::env::var_os("OWNBROWSE_CEF_FAVORITES_COPY_DIR") {
            let dir = PathBuf::from(dir);
            match favorites::load_copy(&source, &dir) {
                Ok(Some(edited)) => snapshot = edited,
                Ok(None) => {}
                Err(_) => {
                    eprintln!("Cannot load the selected Ownbrowse favorites editing copy");
                    return 1;
                }
            }
            host::FAVORITES_COPY.with(|slot| slot.replace(Some((source, dir))));
        }
        host::FAVORITES.with(|slot| slot.replace(Some(snapshot)));
    }
    if let Some(path) = std::env::var_os("OWNBROWSE_CEF_SESSION") {
        let Ok(snapshot) = session::load(std::path::Path::new(&path)) else {
            eprintln!("Cannot load the selected Ownbrowse session snapshot");
            return 1;
        };
        host::SESSION.with(|slot| slot.replace(Some(snapshot)));
    }
    let Ok(profile) = tempfile::Builder::new().prefix("ownbrowse-cef-").tempdir() else {
        eprintln!("Cannot create isolated Ownbrowse CEF profile");
        return 1;
    };
    let Ok(path) = profile.path().canonicalize() else { return 1 };
    let Some(path) = path.to_str() else { return 1 };

    #[cfg(target_os = "macos")]
    mac::setup();

    host::UI_DIR.with(|dir| dir.replace(Some(ui)));
    let settings = Settings {
        command_line_args_disabled: 1,
        root_cache_path: path.into(),
        #[cfg(target_os = "linux")]
        log_file: format!("{path}/cef.log").as_str().into(),
        no_sandbox: 0,
        ..Default::default()
    };
    if initialize(Some(args), Some(&settings), Some(&mut app), sandbox_info) != 1 {
        return get_exit_code();
    }
    run_message_loop();
    shutdown();
    host::exit_status()
}

pub fn main_entry() -> ExitCode {
    #[cfg(target_os = "windows")]
    {
        eprintln!("Launch the sandboxed CEF bootstrap executable on Windows");
        ExitCode::FAILURE
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let _loader = {
            let loader = library_loader::LibraryLoader::new(
                &std::env::current_exe().expect("executable path"), false,
            );
            assert!(loader.load(), "Cannot load bundled CEF");
            loader
        };
        ExitCode::from(run(args::Args::new().as_main_args(), ptr::null_mut()) as u8)
    }
}

#[cfg(target_os = "windows")]
#[unsafe(no_mangle)]
unsafe extern "C" fn RunWinMain(
    instance: sys::HINSTANCE, _: *const u8, _: i32, sandbox_info: *mut u8,
) -> i32 {
    if sandbox_info.is_null() { return 1; }
    run(&MainArgs { instance }, sandbox_info)
}

#[cfg(target_os = "macos")]
pub fn helper_entry() -> ExitCode {
    if !sandbox_requested() { return ExitCode::FAILURE; }
    let args = args::Args::new();
    let mut sandbox = cef::sandbox::Sandbox::new();
    // cef-rs aborts on a null sandbox context before the framework can load.
    sandbox.initialize(args.as_main_args());
    let loader = library_loader::LibraryLoader::new(
        &std::env::current_exe().expect("helper path"), true,
    );
    assert!(loader.load(), "Cannot load bundled CEF");
    let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
    ExitCode::from(execute_process(Some(args.as_main_args()), Some(&mut OwnbrowseApp::new(host::renderer_router())), ptr::null_mut()) as u8)
}
