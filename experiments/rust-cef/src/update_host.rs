use std::{
    io,
    path::PathBuf,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
};

pub(crate) struct Update {
    pending: Option<mpsc::Receiver<Result<serde_json::Value, ()>>>,
    approved: Option<(String, String)>,
}

pub(crate) fn tools_directory() -> io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let dir = exe.parent().ok_or(io::ErrorKind::NotFound)?;
    #[cfg(target_os = "macos")]
    let dir = dir.join("../Resources");
    Ok(dir.to_path_buf())
}

pub(crate) fn node_command(bundle: &std::path::Path, override_key: &str) -> io::Result<PathBuf> {
    if let Some(path) = std::env::var_os(override_key) {
        let path = PathBuf::from(path);
        if !path.is_absolute() || !path.is_file() { return Err(io::ErrorKind::InvalidInput.into()); }
        return path.canonicalize();
    }
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let packaged = bundle.join("toolchain").join(name);
    if packaged.is_file() { return Ok(packaged); }
    std::env::var_os("PATH").into_iter()
        .flat_map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .filter(|directory| directory.is_absolute())
        .map(|dir| dir.join(name)).find(|path| path.is_file()).ok_or(io::ErrorKind::NotFound.into())
}

impl Update {
    pub(crate) const fn new() -> Self {
        Self {
            pending: None,
            approved: None,
        }
    }

    pub(crate) fn start(&mut self, directory: Option<PathBuf>) -> io::Result<()> {
        if self.pending.is_some() {
            return Err(io::ErrorKind::WouldBlock.into());
        }
        let bundle = tools_directory()?;
        let node = node_command(&bundle, "OWNBROWSE_CEF_UPDATE_NODE")?;
        let script = bundle
            .join("toolchain/experiments/rust-cef/updates/cli.cjs")
            .canonicalize()?;
        let mut command = Command::new(node);
        match directory {
            Some(directory) => {
                let (version, sha256) = self
                    .approved
                    .take()
                    .ok_or(io::ErrorKind::PermissionDenied)?;
                command
                    .args([
                        script.as_os_str(),
                        "download".as_ref(),
                        env!("CARGO_PKG_VERSION").as_ref(),
                    ])
                    .arg(directory)
                    .arg(version)
                    .arg(sha256);
            }
            None => {
                self.approved = None;
                command
                    .arg(script)
                    .args(["check", env!("CARGO_PKG_VERSION")]);
            }
        }
        let checking = command.get_args().any(|arg| arg == "check");
        for (key, _) in std::env::vars_os() {
            if key
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("NODE_")
            {
                command.env_remove(key);
            }
        }
        let (tx, rx) = mpsc::channel();
        thread::Builder::new().name("cef-update".into()).spawn(move || {
            let result = command.stdin(Stdio::null()).stderr(Stdio::null()).output().map_err(|_| ())
                .and_then(|output| {
                    if !output.status.success() || output.stdout.len() > 4096 { return Err(()); }
                    serde_json::from_slice(&output.stdout).map_err(|_| ())
                });
            let _ = tx.send(result.map(|value: serde_json::Value| serde_json::json!({"checking":checking,"value": value})));
        })?;
        self.pending = Some(rx);
        Ok(())
    }

    pub(crate) fn reveal(directory: &std::path::Path) -> io::Result<()> {
        if !directory.is_absolute() || !std::fs::symlink_metadata(directory)?.is_dir() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        #[cfg(target_os = "macos")]
        let mut command = Command::new("/usr/bin/open");
        #[cfg(target_os = "linux")]
        let mut command = Command::new("/usr/bin/xdg-open");
        #[cfg(target_os = "windows")]
        let mut command = Command::new(
            PathBuf::from(std::env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?)
                .join("explorer.exe"),
        );
        let mut child = command.arg(directory).stdin(Stdio::null()).stdout(Stdio::null())
            .stderr(Stdio::null()).spawn()?;
        thread::spawn(move || { let _ = child.wait(); });
        Ok(())
    }

    pub(crate) fn poll(&mut self) -> serde_json::Value {
        let Some(rx) = &self.pending else {
            return serde_json::Value::Null;
        };
        let result = match rx.try_recv() {
            Err(mpsc::TryRecvError::Empty) => return serde_json::json!({"pending":true}),
            Ok(Ok(result)) => result,
            _ => {
                self.pending = None;
                return serde_json::json!({"error":true});
            }
        };
        self.pending = None;
        let value = &result["value"];
        if result["checking"] == true {
            let version = value["version"].as_str();
            self.approved = version
                .zip(value["sha256"].as_str())
                .map(|(v, sha)| (v.into(), sha.into()));
            return serde_json::json!({"version":version});
        }
        serde_json::json!({"file":value["file"]})
    }
}
