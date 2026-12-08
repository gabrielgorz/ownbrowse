use ring::{
    digest, hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    collections::BTreeMap,
    fs::File,
    io::{self, Read, Write},
    path::Path,
    sync::Arc,
};

const LIMIT: usize = 4 * 1024 * 1024;
const NAMES: [&str; 4] = ["index.html", "shell.js", "style.css", "customization.js"];
const BUNDLE: &str = env!("CARGO_PKG_VERSION");
pub type Resources = Arc<BTreeMap<String, String>>;

thread_local! {
    static BOOT: RefCell<Option<(String, Resources)>> = const { RefCell::new(None) };
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: u32,
    runtime: String,
    channel: String,
    version: String,
    file: String,
    sha256: String,
    size: usize,
    hosts: BTreeMap<String, String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Pack {
    manifest: Manifest,
    bytes: String,
}

#[derive(Default, Deserialize, Serialize)]
struct State {
    current: Option<Pack>,
    pending: Option<Pack>,
    attempts: u8,
    rejected: Option<String>,
}

fn invalid() -> io::Error {
    io::Error::other("Invalid CEF UI update")
}

fn version(s: &str) -> Option<[u32; 3]> {
    s.split('.')
        .map(|p| {
            if p.is_empty()
                || p.len() > 9
                || !p.bytes().all(|b| b.is_ascii_digit())
                || (p.len() > 1 && p.starts_with('0'))
            {
                return None;
            }
            p.parse().ok()
        })
        .collect::<Option<Vec<_>>>()?
        .try_into()
        .ok()
}

fn sha(bytes: &[u8]) -> String {
    digest::digest(&digest::SHA256, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn target() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "darwin-arm64",
        ("windows", "x86_64") => "win32-x64",
        ("linux", "x86_64") => "linux-x64",
        _ => "",
    }
}

pub(crate) fn identity() -> Option<String> {
    static HOST: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    HOST.get_or_init(|| {
        if std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_some() || target().is_empty() {
            return None;
        }
        let tools = crate::update_host::tools_directory().ok()?;
        let channel = tools.join("toolchain/experiments/rust-cef/updates/channel.json");
        if read(&channel, 32).ok()?.as_slice().trim_ascii() != b"\"stable\"" {
            return None;
        }
        let exe = std::env::current_exe().ok()?;
        let runtime = match std::env::consts::OS {
            "macos" => tools.join(
                "../Frameworks/Chromium Embedded Framework.framework/Chromium Embedded Framework",
            ),
            "linux" => tools.join("libcef.so"),
            "windows" => tools.join("libcef.dll"),
            _ => return None,
        };
        let native = if cfg!(windows) {
            exe.with_extension("dll")
        } else {
            exe
        };
        Some(sha(format!(
            "{}{}",
            digest_file(&native)?,
            digest_file(&runtime)?
        )
        .as_bytes()))
    })
    .clone()
}

fn digest_file(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut ctx = digest::Context::new(&digest::SHA256);
    let mut buffer = [0; 65536];
    loop {
        let n = file.read(&mut buffer).ok()?;
        if n == 0 {
            break;
        }
        ctx.update(&buffer[..n]);
    }
    Some(
        ctx.finish()
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect(),
    )
}

impl Pack {
    fn validate(&self, host: &str) -> Option<Resources> {
        let m = &self.manifest;
        if m.schema != 1
            || m.runtime != "ownbrowse-cef"
            || m.channel != "stable"
            || version(&m.version)? <= version(BUNDLE)?
            || m.file != format!("cef-ui-{}.json", m.version)
            || m.hosts.get(target()).map(String::as_str) != Some(host)
            || m.size > LIMIT
            || m.size != self.bytes.len()
            || sha(self.bytes.as_bytes()) != m.sha256
        {
            return None;
        }
        let resources: BTreeMap<String, String> = serde_json::from_str(&self.bytes).ok()?;
        (resources.len() == NAMES.len()
            && NAMES.iter().all(|n| {
                resources
                    .get(*n)
                    .is_some_and(|s| !s.is_empty() && s.len() <= 1024 * 1024 && !s.contains('\0'))
            }))
        .then(|| Arc::new(resources))
    }
}

fn read(path: &Path, cap: usize) -> io::Result<Vec<u8>> {
    if !path.symlink_metadata()?.is_file() {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(cap as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > cap {
        return Err(invalid());
    }
    Ok(bytes)
}

fn key(root: &Path, create: bool) -> io::Result<hmac::Key> {
    let path = root.join("cef-ui-seal-key");
    let bytes = match read(&path, 32) {
        Ok(bytes) => <[u8; 32]>::try_from(bytes).map_err(|_| invalid())?,
        Err(e) if create && e.kind() == io::ErrorKind::NotFound => {
            let mut bytes = [0; 32];
            SystemRandom::new()
                .fill(&mut bytes)
                .map_err(|_| invalid())?;
            let mut tmp = tempfile::NamedTempFile::new_in(root)?;
            tmp.write_all(&bytes)?;
            tmp.as_file().sync_all()?;
            tmp.persist_noclobber(path)?;
            bytes
        }
        Err(e) => return Err(e),
    };
    Ok(hmac::Key::new(hmac::HMAC_SHA256, &bytes))
}

impl State {
    fn load(root: &Path, key: &hmac::Key) -> io::Result<Self> {
        let data = match read(&root.join("cef-ui-state-v1"), LIMIT * 6) {
            Ok(data) => data,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(e),
        };
        let (tag, bytes) = data.split_at_checked(32).ok_or_else(invalid)?;
        hmac::verify(key, bytes, tag).map_err(|_| invalid())?;
        Ok(serde_json::from_slice(bytes)?)
    }
    fn save(&self, root: &Path, key: &hmac::Key) -> io::Result<()> {
        let bytes = serde_json::to_vec(self)?;
        if bytes.len() + 32 > LIMIT * 6 {
            return Err(invalid());
        }
        let mut tmp = tempfile::NamedTempFile::new_in(root)?;
        tmp.write_all(hmac::sign(key, &bytes).as_ref())?;
        tmp.write_all(&bytes)?;
        tmp.as_file().sync_all()?;
        tmp.persist(root.join("cef-ui-state-v1"))?;
        Ok(())
    }
}

pub(crate) fn stage(root: &Path, approved: &str, reply: serde_json::Value) -> io::Result<()> {
    let host = identity().ok_or_else(invalid)?;
    let pack: Pack = serde_json::from_value(reply)?;
    if serde_json::from_str::<Manifest>(approved)? != pack.manifest
        || pack.validate(&host).is_none()
    {
        return Err(invalid());
    }
    let key = key(root, true)?;
    let mut state = State::load(root, &key)?;
    if state.rejected.as_ref() == Some(&pack.manifest.version)
        || state
            .current
            .as_ref()
            .is_some_and(|p| version(&p.manifest.version) >= version(&pack.manifest.version))
    {
        return Err(invalid());
    }
    if state
        .pending
        .as_ref()
        .is_some_and(|p| version(&p.manifest.version) >= version(&pack.manifest.version))
    {
        return Err(invalid());
    }
    state.pending = Some(pack);
    state.attempts = 0;
    state.save(root, &key)
}

pub(crate) fn boot(root: &Path) -> Option<()> {
    if !root.join("cef-ui-state-v1").exists() { return None; }
    let host = identity()?;
    select(root, &host)
}

fn select(root: &Path, host: &str) -> Option<()> {
    let key = key(root, false).ok()?;
    let mut state = State::load(root, &key).ok()?;
    let current = state
        .current
        .as_ref()
        .and_then(|p| Some((p.manifest.version.clone(), p.validate(host)?)));
    let mut selected = current;
    if let Some(p) = state.pending.as_ref() {
        if let Some(resources) = p.validate(host) {
            if state.attempts < 2 {
                let next = (p.manifest.version.clone(), resources);
                state.attempts += 1;
                if state.save(root, &key).is_ok() {
                    selected = Some(next);
                }
            } else {
                state.rejected = Some(p.manifest.version.clone());
                state.pending = None;
                let _ = state.save(root, &key);
            }
        }
    }
    BOOT.with_borrow_mut(|slot| *slot = selected);
    Some(())
}

pub(crate) fn resources() -> Option<Resources> {
    BOOT.with_borrow(|slot| slot.as_ref().map(|(_, assets)| assets.clone()))
}

pub(crate) fn running_version() -> String {
    BOOT.with_borrow(|slot| {
        slot.as_ref()
            .map_or_else(|| BUNDLE.into(), |(v, _)| v.clone())
    })
}

pub(crate) fn ready(root: &Path) -> io::Result<()> {
    if resources().is_none() {
        return Ok(());
    }
    let key = key(root, false)?;
    let mut state = State::load(root, &key)?;
    if state.attempts > 0
        && state
            .pending
            .as_ref()
            .is_some_and(|p| p.manifest.version == running_version())
    {
        state.current = state.pending.take();
        state.attempts = 0;
        state.save(root, &key)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack(version: &str, host: &str, extra: bool) -> Pack {
        let mut files: BTreeMap<_, _> = NAMES.into_iter().map(|n| (n, version)).collect();
        if extra {
            files.insert("fixture.js", "unexpected");
        }
        let bytes = serde_json::to_string(&files).unwrap();
        Pack {
            manifest: Manifest {
                schema: 1,
                runtime: "ownbrowse-cef".into(),
                channel: "stable".into(),
                version: version.into(),
                file: format!("cef-ui-{version}.json"),
                sha256: sha(bytes.as_bytes()),
                size: bytes.len(),
                hosts: BTreeMap::from([(target().into(), host.into())]),
            },
            bytes,
        }
    }

    #[test]
    fn verifies_exact_host_and_resource_set_and_rolls_back_failed_boots() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let key = key(root, true).unwrap();
        let prior = pack("90.0.0", "host", false);
        let mut pending = pack("91.0.0", "host", false);
        assert!(pending.validate("other").is_none());
        assert!(pack("91.0.0", "host", true).validate("host").is_none());
        assert!(pack(BUNDLE, "host", false).validate("host").is_none());
        pending.bytes.push(' ');
        assert!(pending.validate("host").is_none());
        State {
            current: Some(prior),
            pending: Some(pack("91.0.0", "host", false)),
            ..State::default()
        }
        .save(root, &key)
        .unwrap();
        for _ in 0..2 {
            select(root, "host").unwrap();
            assert_eq!(running_version(), "91.0.0");
        }
        select(root, "host").unwrap();
        assert_eq!(running_version(), "90.0.0");
        let mut state = State::load(root, &key).unwrap();
        assert_eq!(state.rejected.as_deref(), Some("91.0.0"));
        state.pending = Some(pack("92.0.0", "host", false));
        state.attempts = 0;
        state.save(root, &key).unwrap();
        select(root, "host").unwrap();
        ready(root).unwrap();
        let state = State::load(root, &key).unwrap();
        assert_eq!(state.current.unwrap().manifest.version, "92.0.0");
        assert!(state.pending.is_none());
        std::fs::write(root.join("cef-ui-state-v1"), b"forged").unwrap();
        assert!(select(root, "host").is_none());
    }
}
