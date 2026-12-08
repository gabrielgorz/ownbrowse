use crate::customize::files::read_bytes;
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use std::{fs, io::{self, Write}, path::Path};

const FILE: &str = "security.json";
const KEY: &str = "security-key";
const POLICY: [&[u8]; 2] = [
    br#"{"version":1,"requireApproval":false}"#,
    br#"{"version":1,"requireApproval":true}"#,
];

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Sealed {
    version: u8,
    require_approval: bool,
    tag: Vec<u8>,
}

fn key(root: &Path, create: bool) -> io::Result<hmac::Key> {
    let bytes: [u8; 32] = match read_bytes(root, &[KEY], 32) {
        Ok(bytes) => bytes.try_into().map_err(|_| io::ErrorKind::InvalidData)?,
        Err(error) if create && error.kind() == io::ErrorKind::NotFound => {
            let mut bytes = [0; 32];
            SystemRandom::new().fill(&mut bytes).map_err(|_| io::Error::other("Cannot generate security key"))?;
            let mut file = tempfile::NamedTempFile::new_in(root)?;
            file.write_all(&bytes)?;
            file.as_file().sync_all()?;
            file.persist_noclobber(root.join(KEY))?;
            bytes
        }
        Err(error) => return Err(error),
    };
    Ok(hmac::Key::new(hmac::HMAC_SHA256, &bytes))
}

pub(crate) fn require_approval(root: &Path) -> bool {
    match read_bytes(root, &[FILE], 1024) {
        Ok(bytes) => {
            let Ok(sealed) = serde_json::from_slice::<Sealed>(&bytes) else { return true };
            sealed.version != 1 || sealed.require_approval || !key(root, false).is_ok_and(|key| {
                hmac::verify(&key, POLICY[0], &sealed.tag).is_ok()
            })
        }
        Err(error) => {
            // A fresh profile has neither file. A missing record with a key is not a fresh profile.
            error.kind() != io::ErrorKind::NotFound
                || !matches!(fs::symlink_metadata(root.join(KEY)), Err(e) if e.kind() == io::ErrorKind::NotFound)
        }
    }
}

pub(crate) fn set(root: &Path, require_approval: bool) -> io::Result<()> {
    let tag = hmac::sign(&key(root, true)?, POLICY[usize::from(require_approval)]);
    let mut file = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(&mut file, &Sealed { version: 1, require_approval, tag: tag.as_ref().to_vec() })?;
    file.as_file().sync_all()?;
    file.persist(root.join(FILE))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn default_and_sealed_modes_ignore_agent_files_and_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(!require_approval(root));
        set(root, true).unwrap();
        fs::create_dir(root.join("agent")).unwrap();
        fs::write(root.join("agent/security.json"), r#"{"requireApproval":false}"#).unwrap();
        assert!(require_approval(root));
        set(root, false).unwrap();
        assert!(!require_approval(root));
        let path = root.join("security.json");
        let valid = fs::read(&path).unwrap();
        fs::write(&path, b"{}").unwrap();
        assert!(require_approval(root));
        fs::write(&path, valid).unwrap();
        fs::write(root.join("security-key"), [0; 32]).unwrap();
        assert!(require_approval(root));
        fs::remove_file(&path).unwrap();
        assert!(require_approval(root));
    }
}
