//! Native-only backend for an app-owned data directory with a single writer.
use crate::vault::{BackendError, SealOpen};
#[cfg(target_os = "macos")]
use keyring::macos as platform;
#[cfg(target_os = "linux")]
use keyring::secret_service as platform;
#[cfg(target_os = "windows")]
use keyring::windows as platform;
use ring::{
    aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey},
    digest,
    rand::{SecureRandom, SystemRandom},
};
use std::{
    cell::OnceCell,
    fs, io,
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

const VAULT_FILE: &str = "cef-vault.json";
const SERVICE: &str = "ownbrowse-cef-vault-key-v1";
const VERSION: u8 = 1;
const HEADER_LEN: usize = 1 + NONCE_LEN;

pub(crate) trait KeyProvider {
    fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, BackendError>;
    fn store(&self, key: &[u8]) -> Result<(), BackendError>;
}

impl KeyProvider for Box<keyring::Credential> {
    fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, BackendError> {
        match self.get_secret() {
            Ok(key) => Ok(Some(Zeroizing::new(key))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(BackendError::Unavailable),
        }
    }

    fn store(&self, key: &[u8]) -> Result<(), BackendError> {
        self.set_secret(key).map_err(|_| BackendError::Unavailable)
    }
}

pub(crate) struct NativeVault<P = Box<keyring::Credential>> {
    path: PathBuf,
    provider: P,
    key: OnceCell<LessSafeKey>,
}

impl NativeVault {
    /// Use the same data directory as Vault. Keep this backend in the trusted host.
    pub(crate) fn new(data_dir: &Path) -> Result<Self, BackendError> {
        let dir = data_dir
            .canonicalize()
            .map_err(|_| BackendError::Unavailable)?;
        if !dir.is_dir() {
            return Err(BackendError::Unavailable);
        }
        #[cfg(unix)]
        let hash = {
            use std::os::unix::ffi::OsStrExt;
            digest::digest(&digest::SHA256, dir.as_os_str().as_bytes())
        };
        #[cfg(windows)]
        let hash = {
            use std::os::windows::ffi::OsStrExt;
            let bytes: Vec<_> = dir
                .as_os_str()
                .encode_wide()
                .flat_map(u16::to_le_bytes)
                .collect();
            digest::digest(&digest::SHA256, &bytes)
        };
        let account: String = hash
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let credential = platform::default_credential_builder()
            .build(None, SERVICE, &account)
            .map_err(|_| BackendError::Unavailable)?;
        // Entry's debug tracing includes credential metadata.
        Self::with_provider(dir.join(VAULT_FILE), credential)
    }
}

impl<P: KeyProvider> NativeVault<P> {
    fn with_provider(path: PathBuf, provider: P) -> Result<Self, BackendError> {
        let key = match provider.load()? {
            Some(bytes) => OnceCell::from(aead_key(&bytes)?),
            None if vault_absent(&path) => OnceCell::new(),
            None => return Err(BackendError::Unavailable),
        };
        Ok(Self {
            path,
            provider,
            key,
        })
    }

    fn sealing_key(&self) -> Result<&LessSafeKey, BackendError> {
        if self.key.get().is_none() {
            if !vault_absent(&self.path) {
                return Err(BackendError::Unavailable);
            }
            let key = match self.provider.load()? {
                Some(bytes) => aead_key(&bytes)?,
                None => {
                    let mut bytes = Zeroizing::new([0; 32]);
                    SystemRandom::new()
                        .fill(&mut bytes[..])
                        .map_err(|_| BackendError::Unavailable)?;
                    let key = aead_key(&bytes[..])?;
                    self.provider.store(&bytes[..])?;
                    key
                }
            };
            self.key.set(key).map_err(|_| BackendError::Unavailable)?;
        }
        self.key.get().ok_or(BackendError::Unavailable)
    }
}

fn vault_absent(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(error) if error.kind() == io::ErrorKind::NotFound)
}

fn aead_key(bytes: &[u8]) -> Result<LessSafeKey, BackendError> {
    UnboundKey::new(&AES_256_GCM, bytes)
        .map(LessSafeKey::new)
        .map_err(|_| BackendError::Unavailable)
}

impl<P: KeyProvider> SealOpen for NativeVault<P> {
    fn available(&self) -> bool {
        self.key.get().is_some() || vault_absent(&self.path)
    }

    fn seal(&self, plaintext: &[u8]) -> Result<Vec<u8>, BackendError> {
        let key = self.sealing_key()?;
        let mut nonce = [0; NONCE_LEN];
        SystemRandom::new()
            .fill(&mut nonce)
            .map_err(|_| BackendError::Unavailable)?;
        let mut blob = Zeroizing::new(Vec::with_capacity(
            HEADER_LEN + plaintext.len() + AES_256_GCM.tag_len(),
        ));
        blob.push(VERSION);
        blob.extend_from_slice(&nonce);
        blob.extend_from_slice(plaintext);
        let tag = key
            .seal_in_place_separate_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(SERVICE),
                &mut blob[HEADER_LEN..],
            )
            .map_err(|_| BackendError::Rejected)?;
        blob.extend_from_slice(tag.as_ref());
        Ok(std::mem::take(&mut *blob))
    }

    fn open(&self, blob: &[u8]) -> Result<Vec<u8>, BackendError> {
        if blob.len() < HEADER_LEN + AES_256_GCM.tag_len() || blob[0] != VERSION {
            return Err(BackendError::Rejected);
        }
        let key = self.key.get().ok_or(BackendError::Unavailable)?;
        let nonce = Nonce::try_assume_unique_for_key(&blob[1..HEADER_LEN])
            .map_err(|_| BackendError::Rejected)?;
        let mut plaintext = Zeroizing::new(blob[HEADER_LEN..].to_vec());
        let len = key
            .open_in_place(nonce, Aad::from(SERVICE), &mut plaintext)
            .map_err(|_| BackendError::Rejected)?
            .len();
        plaintext.truncate(len);
        Ok(std::mem::take(&mut *plaintext))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::{Login, Vault};
    use std::cell::RefCell;

    #[test]
    #[ignore = "requires a disposable account with an unlocked OS credential store"]
    fn platform_vault_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let backend = NativeVault::new(dir.path()).unwrap();
        assert!(backend.provider.load().unwrap().is_none());
        let blob = backend.seal(b"ownbrowse synthetic credential fixture").unwrap();
        drop(backend);
        let reopened = NativeVault::new(dir.path()).unwrap();
        let recovered = reopened.open(&blob);
        reopened.provider.delete_credential().unwrap();
        assert_eq!(recovered.unwrap(), b"ownbrowse synthetic credential fixture");
        assert!(reopened.provider.load().unwrap().is_none());
    }

    #[derive(Default)]
    struct FakeKey(RefCell<Option<Vec<u8>>>);

    impl KeyProvider for &FakeKey {
        fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, BackendError> {
            Ok(self.0.borrow().clone().map(Zeroizing::new))
        }

        fn store(&self, key: &[u8]) -> Result<(), BackendError> {
            assert!(self.0.borrow_mut().replace(key.to_vec()).is_none());
            Ok(())
        }
    }

    #[test]
    fn provisions_only_on_first_seal_and_reopens_with_persisted_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(VAULT_FILE);
        let provider = FakeKey::default();
        let backend = NativeVault::with_provider(path.clone(), &provider).unwrap();
        assert!(backend.available());
        assert!(matches!(
            backend.open(&[1; 29]),
            Err(BackendError::Unavailable)
        ));
        assert!(provider.0.borrow().is_none());

        let first = backend.seal(b"synthetic login").unwrap();
        let second = backend.seal(b"synthetic login").unwrap();
        assert_ne!(&first[1..13], &second[1..13]);
        assert_eq!(provider.0.borrow().as_ref().unwrap().len(), 32);

        let origin = "https://example.test";
        let login = Login {
            username: "fixture".into(),
            password: "synthetic-only-secret".into(),
            note: String::new(),
        };
        Vault::new(dir.path(), &backend)
            .put("fixture", origin, &login)
            .unwrap();
        let reopened = NativeVault::with_provider(path.clone(), &provider).unwrap();
        let saved = Vault::new(dir.path(), &reopened)
            .get("fixture", origin)
            .unwrap()
            .unwrap();
        assert_eq!(saved.password, login.password);
        assert!(!fs::read_to_string(&path).unwrap().contains(&login.password));
        assert_eq!(reopened.open(&first).unwrap(), b"synthetic login");
        for index in [0, 1, 13, first.len() - 1] {
            let mut damaged = first.clone();
            damaged[index] ^= 1;
            assert!(matches!(
                reopened.open(&damaged),
                Err(BackendError::Rejected)
            ));
        }
        assert!(matches!(
            reopened.open(&first[..28]),
            Err(BackendError::Rejected)
        ));

        let wrong = FakeKey(RefCell::new(Some(vec![0; 32])));
        let wrong_backend = NativeVault::with_provider(path, &wrong).unwrap();
        assert!(matches!(
            wrong_backend.open(&first),
            Err(BackendError::Rejected)
        ));
    }

    #[test]
    fn existing_vault_never_regenerates_a_missing_or_malformed_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(VAULT_FILE);
        let provider = FakeKey::default();
        let backend = NativeVault::with_provider(path.clone(), &provider).unwrap();
        std::fs::write(&path, b"{\"version\":1,\"records\":[]}").unwrap();
        assert!(!backend.available());
        assert!(matches!(
            backend.seal(b"fixture"),
            Err(BackendError::Unavailable)
        ));
        assert!(matches!(
            NativeVault::with_provider(path.clone(), &provider),
            Err(BackendError::Unavailable)
        ));
        assert!(provider.0.borrow().is_none());

        *provider.0.borrow_mut() = Some(vec![0; 31]);
        assert!(matches!(
            NativeVault::with_provider(path, &provider),
            Err(BackendError::Unavailable)
        ));
    }
}
