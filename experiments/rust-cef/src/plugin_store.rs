use crate::declarative_plugins::{ApprovedPlugin, BYTE_LIMIT};
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};

const MAX_INSTALLED: usize = 32;
const MAX_RECORD: usize = BYTE_LIMIT * 2 + 128 * 1024;
const INVALID: &str = "Invalid plugin record";

pub(crate) struct Store {
    folder: PathBuf,
    key: hmac::Key,
    pub installed: BTreeMap<String, Arc<ApprovedPlugin>>,
}

fn record(path: &Path, limit: usize) -> io::Result<Vec<u8>> {
    let info = fs::symlink_metadata(path)?;
    if !info.is_file() || info.len() > limit as u64 {
        return Err(io::Error::other(INVALID));
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::other(INVALID));
    }
    Ok(bytes)
}

impl Store {
    pub fn open(root: &Path) -> io::Result<Self> {
        let folder = root.join("approved-plugins");
        crate::private_dir(&folder)?;
        let key_path = root.join("plugin-seal-key");
        let key = match record(&key_path, 32) {
            Ok(bytes) => <[u8; 32]>::try_from(bytes).map_err(|_| io::Error::other(INVALID))?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                if fs::read_dir(&folder)?.next().is_some() {
                    return Err(io::Error::other(INVALID));
                }
                let mut bytes = [0; 32];
                SystemRandom::new()
                    .fill(&mut bytes)
                    .map_err(|_| io::Error::other(INVALID))?;
                let mut tmp = tempfile::NamedTempFile::new_in(root)?;
                tmp.write_all(&bytes)?;
                tmp.as_file().sync_all()?;
                tmp.persist_noclobber(key_path)?;
                bytes
            }
            Err(e) => return Err(e),
        };
        let mut result = Self {
            folder,
            key: hmac::Key::new(hmac::HMAC_SHA256, &key),
            installed: BTreeMap::new(),
        };
        for item in fs::read_dir(&result.folder)? {
            let path = item?.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("plugin") {
                continue;
            }
            let plugin = (|| {
                let bytes = record(&path, MAX_RECORD + 96).ok()?;
                let (tag, rest) = bytes.split_at_checked(32)?;
                let (hash, data) = rest.split_at_checked(64)?;
                hmac::verify(&result.key, hash, tag).ok()?;
                let plugin =
                    ApprovedPlugin::from_bundle(data, std::str::from_utf8(hash).ok()?).ok()?;
                (path.file_stem()?.to_str()?.strip_prefix("plugin-")? == plugin.id())
                    .then_some(plugin)
            })();
            if let Some(plugin) = plugin {
                if result.installed.len() >= MAX_INSTALLED {
                    return Err(io::Error::other("Too many plugins"));
                }
                result
                    .installed
                    .insert(plugin.id().to_owned(), Arc::new(plugin));
            }
        }
        Ok(result)
    }

    pub fn approve(&mut self, plugin: Arc<ApprovedPlugin>) -> io::Result<()> {
        if self.installed.len() >= MAX_INSTALLED && !self.installed.contains_key(plugin.id()) {
            return Err(io::Error::other("Too many plugins"));
        }
        let hash = plugin.fingerprint();
        let mut tmp = tempfile::NamedTempFile::new_in(&self.folder)?;
        tmp.write_all(hmac::sign(&self.key, hash.as_bytes()).as_ref())?;
        tmp.write_all(hash.as_bytes())?;
        tmp.write_all(&plugin.bundle())?;
        tmp.as_file().sync_all()?;
        tmp.persist(self.folder.join(format!("plugin-{}.plugin", plugin.id())))?;
        self.installed.insert(plugin.id().to_owned(), plugin);
        Ok(())
    }

    pub fn revoke(&mut self, id: &str) -> io::Result<()> {
        if !self.installed.contains_key(id) {
            return Err(io::ErrorKind::NotFound.into());
        }
        fs::remove_file(self.folder.join(format!("plugin-{id}.plugin")))?;
        self.installed.remove(id);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_review_survives_restart_and_source_changes_but_not_tampering_or_revocation() {
        let profile = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        let folder = source.path().canonicalize().unwrap();
        fs::write(folder.join("plugin.json"), br#"{"api":0,"id":"theme","name":"Theme","version":"1.0.0","permissions":["interface.style"],"style":"a.css"}"#).unwrap();
        fs::write(folder.join("a.css"), b"original").unwrap();
        let plugin = Arc::new(crate::plugin_folder::read(&folder).unwrap());
        fs::write(folder.join("a.css"), b"changed").unwrap();
        let mut store = Store::open(profile.path()).unwrap();
        store.approve(plugin.clone()).unwrap();
        let mut store = Store::open(profile.path()).unwrap();
        assert_eq!(
            store.installed["theme"].theme_css(),
            Some(b"original".as_slice())
        );
        let path = store.folder.join("plugin-theme.plugin");
        let mut bytes = fs::read(&path).unwrap();
        bytes[0] ^= 1;
        fs::write(path, bytes).unwrap();
        assert!(Store::open(profile.path()).unwrap().installed.is_empty());
        store.approve(plugin).unwrap();
        store.revoke("theme").unwrap();
        assert!(Store::open(profile.path()).unwrap().installed.is_empty());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(profile.path(), folder.join("link")).unwrap();
            assert!(crate::plugin_folder::read(&folder).is_err());
        }
    }
}
