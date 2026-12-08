use std::{
    io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Schedule {
    checked: u64,
    dismissed: String,
}

impl Schedule {
    fn load(root: &Path) -> io::Result<Self> {
        let path = root.join("update-schedule.json");
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() && meta.len() <= 1024 => Ok(serde_json::from_slice(&std::fs::read(path)?)?),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            _ => Err(io::Error::other("Invalid update schedule")),
        }
    }

    fn save(&self, root: &Path) -> io::Result<()> {
        let mut tmp = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(&mut tmp, self)?;
        tmp.as_file().sync_all()?;
        tmp.persist(root.join("update-schedule.json"))?;
        Ok(())
    }

    fn due(&self, now: u64) -> bool {
        self.checked == 0 || self.checked > now || now - self.checked >= 86400
    }
}

pub(crate) struct Update {
    pending: Option<mpsc::Receiver<Result<Value, ()>>>,
    mode: &'static str,
    candidate: Option<Value>,
    saved: Option<Value>,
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
        Self { pending: None, mode: "", candidate: None, saved: None }
    }

    pub(crate) fn dismiss(&self, root: &Path) -> io::Result<()> {
        let version = self.candidate.as_ref().and_then(|c| c["version"].as_str()).ok_or(io::ErrorKind::NotFound)?;
        let mut schedule = Schedule::load(root)?;
        schedule.dismissed = version.to_owned();
        schedule.save(root)
    }

    pub(crate) fn start(&mut self, root: &Path, mode: &'static str, automatic: bool) -> io::Result<bool> {
        if self.pending.is_some() { return Err(io::ErrorKind::WouldBlock.into()); }
        let bundle = tools_directory()?;
        let directory = bundle.join("toolchain/experiments/rust-cef/updates");
        let stable = std::fs::read_to_string(directory.join("channel.json"))?.trim() == "\"stable\"";
        if automatic && !stable { return Ok(false); }
        let node = if stable {
            bundle.join("toolchain").join(if cfg!(windows) { "node.exe" } else { "node" })
        } else { node_command(&bundle, "OWNBROWSE_CEF_UPDATE_NODE")? };
        let mut command = Command::new(node);
        command.arg(directory.join("cli.cjs").canonicalize()?).args([mode, &crate::ui_update::running_version()]);
        match mode {
            "check" => {
                let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(io::Error::other)?.as_secs();
                let mut schedule = Schedule::load(root)?;
                if automatic && !schedule.due(now) { return Ok(false); }
                schedule.checked = now;
                schedule.save(root)?;
                self.candidate = None;
                command.args(["", ""]);
            }
            "download" | "download-ui" | "open" | "reveal" => {
                let candidate = (if matches!(mode,"download" | "download-ui") { &self.candidate } else { &self.saved })
                    .as_ref().ok_or(io::ErrorKind::PermissionDenied)?;
                let downloads = root.join("updates");
                crate::private_dir(&downloads)?;
                command.arg(downloads).arg(serde_json::to_string(candidate)?);
            }
            _ => return Err(io::ErrorKind::InvalidInput.into()),
        }
        command.arg(crate::ui_update::identity().unwrap_or_default());
        let limit = if mode == "download-ui" { 8 * 1024 * 1024 } else { 4096 };
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().to_ascii_uppercase().starts_with("NODE_") { command.env_remove(key); }
        }
        let (tx, rx) = mpsc::channel();
        thread::Builder::new().name("cef-update".into()).spawn(move || {
            let result = command.stdin(Stdio::null()).stderr(Stdio::null()).output().map_err(|_| ())
                .and_then(|output| {
                    if !output.status.success() || output.stdout.len() > limit { return Err(()); }
                    serde_json::from_slice(&output.stdout).map_err(|_| ())
                });
            let _ = tx.send(result);
        })?;
        self.mode = mode;
        self.pending = Some(rx);
        Ok(true)
    }

    pub(crate) fn reveal(directory: &std::path::Path) -> io::Result<()> {
        if !directory.is_absolute() || !std::fs::symlink_metadata(directory)?.is_dir() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Self::open_path(directory)
    }

    pub(crate) fn open_path(path: &std::path::Path) -> io::Result<()> {
        #[cfg(target_os = "macos")]
        let mut command = Command::new("/usr/bin/open");
        #[cfg(target_os = "linux")]
        let mut command = Command::new("/usr/bin/xdg-open");
        #[cfg(target_os = "windows")]
        let mut command = Command::new(
            PathBuf::from(std::env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?)
                .join("explorer.exe"),
        );
        let mut child = command.arg(path).stdin(Stdio::null()).stdout(Stdio::null())
            .stderr(Stdio::null()).spawn()?;
        thread::spawn(move || { let _ = child.wait(); });
        Ok(())
    }

    pub(crate) fn poll(&mut self, root: &Path) -> Value {
        let Some(rx) = &self.pending else { return Value::Null };
        let value = match rx.try_recv() {
            Err(mpsc::TryRecvError::Empty) => return json!({"pending":true}),
            Ok(Ok(value)) => value,
            _ => { self.pending = None; return json!({"error":true}); }
        };
        self.pending = None;
        match self.mode {
            "check" => {
                let show = value["version"].as_str().is_some_and(|v|
                    Schedule::load(root).is_ok_and(|s| s.dismissed != v));
                let reply = json!({"version":value["version"],"notes":value["notes"],"banner":show,"ui":value["ui"].is_string()});
                self.candidate = (!value.is_null()).then_some(value);
                reply
            }
            "download" if self.candidate.as_ref().is_some_and(|c| c["file"].is_string() && c["file"] == value["file"]) => {
                self.saved = self.candidate.clone();
                json!({"file":value["file"],"canOpen":!cfg!(target_os="linux")})
            }
            "download-ui" => {
                let staged = self.candidate.as_ref().and_then(|c| c["ui"].as_str())
                    .is_some_and(|approved| crate::ui_update::stage(root,approved,value).is_ok());
                if staged { json!({"restart":true}) } else { json!({"error":true}) }
            }
            "open" | "reveal" => value,
            _ => json!({"error":true}),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule_and_version_dismissal_survive_restart() {
        let root = tempfile::tempdir().unwrap();
        let mut schedule = Schedule::load(root.path()).unwrap();
        assert!(schedule.due(1));
        schedule.checked = 10;
        schedule.dismissed = "1.0.0".into();
        schedule.save(root.path()).unwrap();
        let schedule = Schedule::load(root.path()).unwrap();
        assert!(!schedule.due(86409));
        assert!(schedule.due(86410));
        assert!(schedule.due(9));
        assert_eq!(schedule.dismissed, "1.0.0");
    }
}
