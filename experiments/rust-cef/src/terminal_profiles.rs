//! The renderer selects an ID. Only the host resolves the installed executable and working directory.
use crate::customize::files::read_bytes;
use ring::{
    digest, hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    io::{self, Write},
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Profile {
    pub(crate) command: PathBuf,
    pub(super) cwd: PathBuf,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) args: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) name: String,
}

impl Profile {
    fn id(&self) -> String {
        // Empty optional fields preserve approvals written by the original shell-only host.
        let bytes = serde_json::to_vec(&(1, self)).expect("validated UTF-8 paths");
        digest::digest(&digest::SHA256, &bytes)
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }
}

fn usable(path: &Path) -> bool {
    path.is_absolute()
        && path
            .to_str()
            .is_some_and(|s| s.len() <= 4096 && !s.chars().any(char::is_control))
}

fn candidates(get: impl Fn(&str) -> Option<OsString>) -> Vec<Profile> {
    let get = |name| get(name).map(PathBuf::from);
    #[cfg(unix)]
    let home = get("HOME");
    #[cfg(windows)]
    let home = get("USERPROFILE").or_else(|| get("HOME"));
    let Some(cwd) = home
        .filter(|p| usable(p))
        .and_then(|p| p.canonicalize().ok())
        .filter(|p| usable(p) && p.is_dir())
    else {
        return Vec::new();
    };
    let mut paths = Vec::new();
    if let Some(only) = get("OWNBROWSE_CEF_TERMINAL_SHELL") {
        paths.push(only);
    } else {
        #[cfg(unix)]
        {
            paths.extend(get("SHELL"));
            if cfg!(target_os = "macos") {
                paths.push("/bin/zsh".into());
            }
            paths.extend(["/bin/bash", "/bin/zsh", "/bin/sh"].map(PathBuf::from));
        }
        #[cfg(windows)]
        {
            paths.extend(get("ComSpec"));
            if let Some(root) = get("SystemRoot").filter(|p| p.is_absolute()) {
                paths.push(root.join(r"System32\cmd.exe"));
                paths.push(root.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
            }
        }
    }
    let mut profiles = Vec::new();
    for path in paths {
        if let Ok(command) = super::executable(&path)
            && usable(&command)
            && !profiles.iter().any(|p: &Profile| p.command == command)
        {
            profiles.push(Profile {
                command,
                cwd: cwd.clone(),
                args: vec![],
                name: String::new(),
            });
        }
    }
    profiles
}

fn catalog(root: &Path, home: &Path) -> io::Result<Vec<Profile>> {
    use std::process::{Command, Stdio};
    let fixture = std::env::var_os("OWNBROWSE_CEF_TERMINAL_SHELL").is_some();
    let mut document = None;
    for name in ["terminais.json", "terminals.json"] {
        match crate::customize::read_config(root, name, MAX_BYTES) {
            Ok(text) => {
                document = Some(text);
                break;
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    if fixture && document.is_none() {
        return Ok(Vec::new());
    }
    let dir = crate::update_host::tools_directory()?;
    let node = crate::update_host::node_command(&dir, "OWNBROWSE_CEF_TERMINAL_NODE")?;
    let tools = dir.join("toolchain");
    let mut cmd = Command::new(node);
    cmd.arg(tools.join("experiments/rust-cef/terminal/catalog.cjs"))
        .arg(home)
        .arg(if fixture { "fixture" } else { "installed" })
        .env_clear()
        .current_dir(tools)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for key in ["PATH", "SystemRoot"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    let mut child = cmd.spawn()?;
    let write = child
        .stdin
        .take()
        .unwrap()
        .write_all(document.as_deref().unwrap_or("null").as_bytes());
    let result = child.wait_with_output()?;
    write?;
    if !result.status.success() {
        return Err(invalid());
    }
    let proposed: Vec<Profile> = serde_json::from_slice(&result.stdout)?;
    Ok(proposed
        .into_iter()
        .filter_map(|mut p| {
            if !usable(&p.cwd) || !usable(&p.command) {
                return None;
            }
            p.cwd = p.cwd.canonicalize().ok()?;
            p.command = super::executable(&p.command).ok()?;
            (usable(&p.cwd) && p.cwd.is_dir() && usable(&p.command)).then_some(p)
        })
        .collect())
}

const LEDGER: &str = "terminals-approved.v1";
const KEY: &str = "terminals-seal-key";
const MAX_APPROVED: usize = 20;
const MAX_BYTES: usize = 256 * 1024;

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn key(root: &Path, create: bool) -> io::Result<hmac::Key> {
    let path = root.join(KEY);
    let bytes: [u8; 32] = match read_bytes(root, &[KEY], 32) {
        Ok(bytes) => bytes.try_into().map_err(|_| invalid())?,
        Err(e) if create && e.kind() == io::ErrorKind::NotFound => {
            let mut bytes = [0; 32];
            SystemRandom::new()
                .fill(&mut bytes)
                .map_err(|_| invalid())?;
            let mut file = tempfile::NamedTempFile::new_in(root)?;
            file.write_all(&bytes)?;
            file.as_file().sync_all()?;
            file.persist_noclobber(&path).map_err(|e| e.error)?;
            bytes
        }
        Err(e) => return Err(e),
    };
    Ok(hmac::Key::new(hmac::HMAC_SHA256, &bytes))
}

pub(crate) struct Profiles {
    installed: Vec<Profile>,
    approved: Vec<Profile>,
}

impl Profiles {
    pub(crate) fn load(root: &Path) -> io::Result<Self> {
        let mut installed = candidates(|key| std::env::var_os(key));
        if let Some(first) = installed.first() {
            let more = catalog(root, &first.cwd)?;
            for profile in more {
                if !installed.contains(&profile) {
                    installed.push(profile);
                }
            }
        }
        Self::read(root, installed)
    }

    fn read(root: &Path, installed: Vec<Profile>) -> io::Result<Self> {
        let approved: Vec<Profile> = match read_bytes(root, &[LEDGER], MAX_BYTES) {
            Ok(bytes) => {
                let (tag, payload) = bytes.split_at_checked(32).ok_or_else(invalid)?;
                hmac::verify(&key(root, false)?, payload, tag).map_err(|_| invalid())?;
                let profiles: Vec<Profile> = serde_json::from_slice(payload)?;
                if profiles.len() > MAX_APPROVED
                    || profiles
                        .iter()
                        .any(|p| !usable(&p.command) || !usable(&p.cwd))
                {
                    return Err(invalid());
                }
                profiles
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e),
        };
        Ok(Self {
            installed,
            approved,
        })
    }

    pub(crate) fn list(&self, automatic: bool) -> Value {
        let system = self.installed.first();
        let missing = self.approved.iter().filter(|p| !self.installed.contains(p));
        self.installed
            .iter()
            .chain(missing)
            .map(|p| {
                json!({
                    "id": p.id(), "command": p.command, "cwd": p.cwd, "args": p.args, "name": if Some(p) == system { "System shell" } else { &p.name },
                    "installed": self.installed.contains(p), "approved": self.approved.contains(p), "automatic": automatic,
                })
            })
            .collect()
    }

    pub(crate) fn authorized(&self, id: &str) -> io::Result<&Profile> {
        self.installed
            .iter()
            .find(|p| p.id() == id && self.approved.contains(p))
            .ok_or_else(|| io::ErrorKind::PermissionDenied.into())
    }

    pub(crate) fn for_open(
        &mut self,
        root: &Path,
        id: &str,
        automatic: bool,
    ) -> io::Result<&Profile> {
        if automatic && self.authorized(id).is_err() {
            self.update(root, id, true)?;
        }
        self.authorized(id)
    }

    pub(crate) fn update(&mut self, root: &Path, id: &str, approve: bool) -> io::Result<()> {
        let mut next = self.approved.clone();
        if approve {
            let p = self
                .installed
                .iter()
                .find(|p| p.id() == id)
                .ok_or_else(invalid)?;
            if next.contains(p) {
                return Ok(());
            }
            if next.len() >= MAX_APPROVED {
                return Err(invalid());
            }
            next.push(p.clone());
        } else {
            let i = next.iter().position(|p| p.id() == id).ok_or_else(invalid)?;
            next.remove(i);
        }
        let payload = serde_json::to_vec(&next)?;
        if payload.len() + 32 > MAX_BYTES {
            return Err(invalid());
        }
        let tag = hmac::sign(&key(root, true)?, &payload);
        let mut file = tempfile::NamedTempFile::new_in(root)?;
        file.write_all(tag.as_ref())?;
        file.write_all(&payload)?;
        file.as_file().sync_all()?;
        file.persist(root.join(LEDGER)).map_err(|e| e.error)?;
        self.approved = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn approvals_survive_restart_and_bind_the_command_and_directory() {
        let temp = tempfile::tempdir().unwrap();
        let profile = Profile {
            command: std::env::current_exe().unwrap(),
            cwd: temp.path().into(),
            name: String::new(),
            args: vec![],
        };
        let id = profile.id();
        let installed = vec![profile.clone()];
        let mut profiles = Profiles::read(temp.path(), installed.clone()).unwrap();
        assert_eq!(profiles.list(false)[0]["approved"], false);
        assert!(profiles.authorized(&id).is_err());
        assert!(
            profiles
                .update(temp.path(), profile.command.to_str().unwrap(), true)
                .is_err()
        );
        assert!(!temp.path().join(LEDGER).exists());
        profiles.update(temp.path(), &id, true).unwrap();
        let profiles = Profiles::read(temp.path(), installed.clone()).unwrap();
        assert_eq!(profiles.authorized(&id).unwrap(), &profile);
        let changed_args = Profile {
            args: vec!["-i".into()],
            ..profile.clone()
        };
        assert!(
            Profiles::read(temp.path(), vec![changed_args.clone()])
                .unwrap()
                .authorized(&changed_args.id())
                .is_err()
        );
        let other = Profile {
            cwd: temp.path().join("changed"),
            ..profile
        };
        let mut profiles = Profiles::read(temp.path(), vec![other.clone()]).unwrap();
        assert!(profiles.authorized(&id).is_err());
        assert!(profiles.authorized(&other.id()).is_err());
        let rows = profiles.list(false);
        assert_eq!(
            (&rows[1]["id"], &rows[1]["installed"]),
            (&json!(id), &json!(false))
        );
        profiles.update(temp.path(), &id, false).unwrap();
        assert!(
            Profiles::read(temp.path(), installed)
                .unwrap()
                .authorized(&id)
                .is_err()
        );
    }

    #[test]
    fn automatic_open_seals_only_the_selected_installed_id() {
        let root = tempfile::tempdir().unwrap();
        let p = Profile {
            command: std::env::current_exe().unwrap(),
            cwd: root.path().into(),
            name: "Fixture".into(),
            args: vec!["two words".into()],
        };
        let mut store = Profiles::read(root.path(), vec![p.clone()]).unwrap();
        assert_eq!(store.list(true)[0]["approved"], false);
        assert!(store.for_open(root.path(), &p.id(), false).is_err());
        assert!(store.for_open(root.path(), "unknown", true).is_err());
        assert!(!root.path().join(LEDGER).exists());
        assert_eq!(store.for_open(root.path(), &p.id(), true).unwrap(), &p);
        let checked = Profiles::read(root.path(), vec![p.clone()]).unwrap();
        assert_eq!(checked.authorized(&p.id()).unwrap(), &p);
    }

    #[test]
    fn edited_or_unverifiable_approval_never_authorizes_a_program() {
        let root = tempfile::tempdir().unwrap();
        let profile = Profile {
            command: std::env::current_exe().unwrap(),
            cwd: root.path().into(),
            name: String::new(),
            args: vec![],
        };
        let installed = vec![profile.clone()];
        let mut profiles = Profiles::read(root.path(), installed.clone()).unwrap();
        profiles.update(root.path(), &profile.id(), true).unwrap();
        let ledger = root.path().join(LEDGER);
        let bytes = fs::read(&ledger).unwrap();
        let mut changed = bytes.clone();
        changed[0] ^= 1;
        fs::write(&ledger, changed).unwrap();
        assert!(Profiles::read(root.path(), installed.clone()).is_err());
        fs::write(&ledger, bytes).unwrap();
        fs::remove_file(root.path().join(KEY)).unwrap();
        assert!(Profiles::read(root.path(), installed).is_err());
        assert!(!root.path().join(KEY).exists());
    }

    #[cfg(unix)]
    #[test]
    fn defaults_to_installed_shells_and_keeps_fixture_override_exclusive() {
        let home = tempfile::tempdir().unwrap();
        let lookup = |only: Option<&str>, shell: Option<&str>| {
            candidates(|key| match key {
                "HOME" => Some(home.path().as_os_str().into()),
                "SHELL" => shell.map(Into::into),
                "OWNBROWSE_CEF_TERMINAL_SHELL" => only.map(Into::into),
                _ => None,
            })
        };
        let sh = Path::new("/bin/sh").canonicalize().unwrap();
        let list = lookup(None, Some("/bin/sh"));
        assert_eq!(list[0].command, sh);
        assert_eq!(list[0].cwd, home.path().canonicalize().unwrap());
        assert_eq!(list.iter().filter(|p| p.command == sh).count(), 1);
        assert!(!lookup(None, None).is_empty());
        assert_eq!(lookup(Some("/bin/sh"), Some("/bin/bash")).len(), 1);
        assert!(lookup(Some("relative"), Some("/bin/sh")).is_empty());
    }
}
