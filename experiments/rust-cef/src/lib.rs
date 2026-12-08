use cef::*;
use std::{fs, io, path::{Path, PathBuf}, process::ExitCode};
#[cfg(not(target_os = "windows"))]
use std::ptr;

mod assets;
mod customize;
mod bookmark_import;
pub mod boosts;
mod archive;
#[cfg_attr(windows, path = "agent_bridge_windows.rs")]
mod agent_bridge;
mod declarative_plugins;
mod plugin_cef;
mod plugin_folder;
mod plugin_source;

mod plugin_store;
mod downloads;
mod favorites;
mod favicons;
mod history;
mod help;
mod host;
mod notes;
mod page_tools;
mod permissions;
mod preferences;
mod product_settings;
mod security;
mod policy;
mod session;
mod spaces;
mod update_host;
mod ui_update;
#[cfg(any(test, feature = "native-vault"))]
mod vault;
#[cfg(feature = "native-vault")]
mod vault_native;
#[cfg(feature = "native-vault")]
mod vault_worker;
#[cfg(feature = "native-vault")]
mod vault_integration;
#[cfg(feature = "native-vault")]
mod vault_csv;
#[cfg(feature = "native-vault")]
mod vault_settings;
#[cfg(feature = "native-vault")]
mod vault_dialog;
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
                // Positional URLs can open a second Chromium window. Relay validated URLs as private switches.
                for (i, url) in std::env::args_os().skip(1).take(32)
                    .filter_map(|arg| arg.to_str().and_then(crate::policy::web_url)).enumerate() {
                    command.append_switch_with_value(Some(&format!("ownbrowse-open-{i}").as_str().into()), Some(&url.as_str().into()));
                }
                for switch in ["disable-background-networking", "disable-sync", "site-per-process"] {
                    command.append_switch(Some(&switch.into()));
                }
                #[cfg(target_os = "linux")]
                if std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_some() {
                    command.append_switch_with_value(Some(&"password-store".into()), Some(&"basic".into()));
                }
                #[cfg(target_os = "macos")]
                if std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_some() {
                    command.append_switch(Some(&"use-mock-keychain".into()));
                }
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

fn private_dir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(path)?;
    if !fs::symlink_metadata(path)?.is_dir() {
        return Err(io::Error::other("Expected a dedicated directory"));
    }
    Ok(())
}

fn select_data_dir(get: impl Fn(&str) -> Option<std::ffi::OsString>) -> io::Result<Option<PathBuf>> {
    if let Some(path) = get("OWNBROWSE_CEF_DATA_DIR") {
        return profile_data_dir(path.into()).map(Some);
    }
    if get("OWNBROWSE_CEF_UI_DIR").is_some() { return Ok(None); }

    let absolute = |key| get(key).map(PathBuf::from).filter(|path| path.is_absolute());
    #[cfg(target_os = "macos")]
    let base = absolute("HOME").map(|home| home.join("Library/Application Support"));
    #[cfg(target_os = "windows")]
    let base = absolute("LOCALAPPDATA");
    #[cfg(target_os = "linux")]
    let base = absolute("XDG_DATA_HOME").or_else(|| absolute("HOME").map(|home| home.join(".local/share")));
    let path = base.ok_or_else(|| io::Error::other("Missing application data directory"))?.join("ownbrowse-cef");
    private_dir(&path)?;
    profile_data_dir(path).map(Some)
}

fn profile_data_dir(path: PathBuf) -> io::Result<PathBuf> {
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
    let data_dir = match select_data_dir(|key| std::env::var_os(key)) {
        Ok(path) => path,
        Err(_) => {
            eprintln!("Select an empty directory or a dedicated Ownbrowse CEF data directory");
            return 1;
        }
    };
    if let Some(ref dir) = data_dir {
        let _ = ui_update::boot(dir);
        let Ok(preferences) = preferences::read(dir) else {
            eprintln!("Cannot read Ownbrowse CEF preferences");
            return 1;
        };
        let preferences = customize::effective_preferences(dir).unwrap_or(preferences);
        host::PREFERENCES.with(|slot| slot.replace(preferences));
        let (Ok(notes), Ok(archive)) = (notes::Notes::open(dir), archive::Archive::open(dir)) else {
            eprintln!("Cannot read Ownbrowse CEF notes or archive");
            return 1;
        };
        host::NOTES.with(|slot| slot.replace(notes));
        host::ARCHIVE.with(|slot| slot.replace(archive));
        let Ok(idle) = archive::IdleArchive::open(dir) else {
            eprintln!("Cannot read archived idle tabs");
            return 1;
        };
        host::IDLE_ARCHIVE.with(|slot| slot.replace(idle));
        match spaces::load(dir) {
            Ok(saved) => { host::SESSION.with(|slot| slot.replace(Some(spaces::snapshot(&saved)))); }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                eprintln!("Cannot read Ownbrowse CEF session");
                return 1;
            }
        }
        let favorites = match favorites::load(&dir.join("favorites-imported.json")) {
            Ok(snapshot) => snapshot,
            Err(error) if error.kind() == io::ErrorKind::NotFound =>
                serde_json::json!({"format":"ownbrowse-cef-favorites-v1","folders":[],"items":[]}),
            Err(_) => { eprintln!("Cannot read imported Ownbrowse favorites"); return 1; }
        };
        host::FAVORITES.with(|slot| slot.replace(Some(favorites)));
        host::DATA_DIR.with(|slot| slot.replace(Some(dir.clone())));
    }
    let history_path = std::env::var_os("OWNBROWSE_CEF_HISTORY").map(PathBuf::from)
        .or_else(|| data_dir.as_ref().map(|dir| dir.join("history.json")));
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
    let fixture;
    let cache = if let Some(dir) = data_dir {
        let cache = dir.join("chromium");
        if private_dir(&cache).is_err() {
            eprintln!("Cannot open Ownbrowse CEF cache directory");
            return 1;
        }
        cache
    } else {
        let Ok(temp) = tempfile::Builder::new().prefix("ownbrowse-cef-").tempdir() else {
            eprintln!("Cannot create isolated Ownbrowse CEF profile");
            return 1;
        };
        fixture = temp;
        let Ok(path) = fixture.path().canonicalize() else { return 1 };
        path
    };
    let Some(path) = cache.to_str() else { return 1 };

    #[cfg(target_os = "macos")]
    mac::setup();

    host::UI_DIR.with(|dir| dir.replace(Some(ui)));
    host::PREFERENCES.with_borrow(|prefs| product_settings::update_dark(&prefs.theme, None));
    let settings = Settings {
        command_line_args_disabled: 1,
        root_cache_path: path.into(),
        background_color: product_settings::background(),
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

#[cfg(test)]
mod profile_tests {
    use super::*;

    #[test]
    fn default_profile_uses_only_the_platform_data_directory() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let get = |key: &str| match key {
            "HOME" | "LOCALAPPDATA" | "XDG_DATA_HOME" => Some(root.clone().into_os_string()),
            _ => None,
        };
        let dir = select_data_dir(get).unwrap().unwrap();
        #[cfg(target_os = "macos")]
        assert_eq!(dir, root.join("Library/Application Support/ownbrowse-cef"));
        #[cfg(not(target_os = "macos"))]
        assert_eq!(dir, root.join("ownbrowse-cef"));
        assert_eq!(select_data_dir(get).unwrap().unwrap(), dir);
        #[cfg(target_os = "linux")]
        assert_eq!(select_data_dir(|key| match key {
            "XDG_DATA_HOME" => Some("relative".into()),
            "HOME" => Some(root.clone().into_os_string()),
            _ => None,
        }).unwrap().unwrap(), root.join(".local/share/ownbrowse-cef"));
    }

    #[test]
    fn fixtures_use_only_an_explicit_empty_or_marked_directory() {
        let root = tempfile::tempdir().unwrap();
        assert!(select_data_dir(|key| (key == "OWNBROWSE_CEF_UI_DIR").then(|| "fixture".into())).unwrap().is_none());
        let get = |key: &str| match key {
            "OWNBROWSE_CEF_DATA_DIR" | "OWNBROWSE_CEF_UI_DIR" => Some(root.path().into()),
            _ => None,
        };
        fs::write(root.path().join("unrelated"), b"fixture").unwrap();
        assert!(select_data_dir(get).is_err());
        fs::remove_file(root.path().join("unrelated")).unwrap();
        assert_eq!(select_data_dir(get).unwrap().unwrap(), root.path().canonicalize().unwrap());
        assert!(select_data_dir(|_| None).is_err());
    }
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
