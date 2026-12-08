//! CEF-only credential storage. Use one writer and an app-owned data directory.
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

const FILE: &str = "cef-vault.json";
const VERSION: u32 = 1;
const PURPOSE: &str = "ownbrowse-cef-login-v1";
pub(crate) const MAX_RECORDS: usize = 5000;
const MAX_FIELD: usize = 1024;
const MAX_FILE: u64 = 32 * 1024 * 1024;
const MAX_BLOB: usize = 32 * 1024;
const MAX_ENVELOPE: usize = 24 * 1024;

#[derive(Debug)]
pub(crate) enum Error {
    Unavailable,
    Corrupt,
    InvalidInput,
    Limit,
    SealFailed,
    Io(io::Error),
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

#[derive(Debug)]
pub(crate) enum BackendError {
    Unavailable,
    Rejected,
}

/// Only a trusted native backend providing authenticated encryption may implement
/// this in production. A missing, locked or insecure keystore must not fall back.
pub(crate) trait SealOpen {
    fn available(&self) -> bool;
    fn seal(&self, plaintext: &[u8]) -> Result<Vec<u8>, BackendError>;
    fn open(&self, blob: &[u8]) -> Result<Vec<u8>, BackendError>;
}

pub(crate) struct Unavailable;

impl SealOpen for Unavailable {
    fn available(&self) -> bool {
        false
    }

    fn seal(&self, _: &[u8]) -> Result<Vec<u8>, BackendError> {
        Err(BackendError::Unavailable)
    }

    fn open(&self, _: &[u8]) -> Result<Vec<u8>, BackendError> {
        Err(BackendError::Unavailable)
    }
}

// Intentionally not Debug. This type is only serialized inside the sealed envelope.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Login {
    pub(crate) username: String,
    pub(crate) password: String,
    pub(crate) note: String,
}

#[cfg(feature = "native-vault")]
impl Drop for Login {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.username.zeroize();
        self.password.zeroize();
        self.note.zeroize();
    }
}

impl Login {
    pub(crate) fn valid(&self) -> bool {
        !self.password.is_empty()
            && [&self.username, &self.password, &self.note]
                .into_iter()
                .all(|field| {
                    field.encode_utf16().count() <= MAX_FIELD
                        && !field.bytes().any(|byte| byte.is_ascii_control())
                })
    }
}

/// Derive this from the browser's trusted URL, never from page-supplied metadata.
pub(crate) fn origin_of(input: &str) -> Option<String> {
    let url = url::Url::parse(input).ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    match (url.scheme(), url.host_str()?) {
        ("https", _) | ("http", "localhost" | "127.0.0.1") => {
            Some(url.origin().ascii_serialization())
        }
        _ => None,
    }
}

fn valid_key(id: &str, origin: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && origin.len() <= 2048
        && origin_of(origin).as_deref() == Some(origin)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    id: String,
    origin: String,
    blob: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Disk {
    version: u32,
    records: Vec<Record>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope<'a, T> {
    purpose: &'a str,
    id: &'a str,
    origin: &'a str,
    login: T,
}

pub(crate) struct Entry {
    pub id: String,
    pub origin: String,
    pub login: Login,
}

pub(crate) fn new_id() -> Result<String, Error> {
    use ring::rand::{SecureRandom, SystemRandom};
    let mut bytes = [0; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| Error::Unavailable)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(crate) struct Vault<'a> {
    path: PathBuf,
    backend: &'a dyn SealOpen,
}

impl<'a> Vault<'a> {
    pub(crate) fn new(data_dir: &Path, backend: &'a dyn SealOpen) -> Self {
        Self {
            path: data_dir.join(FILE),
            backend,
        }
    }

    pub(crate) fn get(&self, id: &str, origin: &str) -> Result<Option<Login>, Error> {
        if !valid_key(id, origin) {
            return Err(Error::InvalidInput);
        }
        Ok(self
            .entries()?
            .into_iter()
            .find(|e| e.id == id && e.origin == origin)
            .map(|e| e.login))
    }

    pub(crate) fn entries(&self) -> Result<Vec<Entry>, Error> {
        self.load().map(|(_, entries)| entries)
    }

    pub(crate) fn put(&self, id: &str, origin: &str, login: &Login) -> Result<(), Error> {
        if !valid_key(id, origin) || !login.valid() {
            return Err(Error::InvalidInput);
        }
        let (mut disk, _) = self.load()?;
        if let Some(existing) = disk.records.iter_mut().find(|r| r.id == id) {
            if existing.origin != origin {
                return Err(Error::InvalidInput);
            }
            *existing = self.seal_record(id, origin, login)?;
        } else {
            if disk.records.len() == MAX_RECORDS {
                return Err(Error::Limit);
            }
            disk.records.push(self.seal_record(id, origin, login)?);
        }
        self.save(&disk)
    }

    // Import is one atomic write. An exhausted keyring or record limit leaves the vault intact.
    pub(crate) fn import(&self, rows: Vec<(String, Login)>) -> Result<usize, Error> {
        let (mut disk, entries) = self.load()?;
        let mut keys: HashSet<_> = entries
            .into_iter()
            .map(|e| (e.origin, e.login.username.clone()))
            .collect();
        let mut ids: HashSet<_> = disk.records.iter().map(|r| r.id.clone()).collect();
        let old = disk.records.len();
        for (origin, login) in rows {
            if !keys.insert((origin.clone(), login.username.clone())) {
                continue;
            }
            let id = new_id()?;
            if !valid_key(&id, &origin) || !login.valid() || !ids.insert(id.clone()) {
                return Err(Error::InvalidInput);
            }
            if disk.records.len() == MAX_RECORDS {
                return Err(Error::Limit);
            }
            disk.records.push(self.seal_record(&id, &origin, &login)?);
        }
        let count = disk.records.len() - old;
        if count > 0 {
            self.save(&disk)?;
        }
        Ok(count)
    }

    pub(crate) fn delete(&self, id: &str, origin: &str) -> Result<bool, Error> {
        if !valid_key(id, origin) {
            return Err(Error::InvalidInput);
        }
        let (mut disk, _) = self.load()?;
        let old = disk.records.len();
        disk.records.retain(|r| r.id != id || r.origin != origin);
        if old == disk.records.len() {
            return Ok(false);
        }
        self.save(&disk)?;
        Ok(true)
    }

    fn open_record(&self, record: &Record) -> Result<Login, Error> {
        if record.blob.is_empty() || record.blob.len() > MAX_BLOB {
            return Err(Error::Corrupt);
        }
        let bytes = self
            .backend
            .open(&record.blob)
            .map_err(|error| match error {
                BackendError::Unavailable => Error::Unavailable,
                BackendError::Rejected => Error::Corrupt,
            })?;
        #[cfg(feature = "native-vault")]
        let bytes = zeroize::Zeroizing::new(bytes);
        if bytes.len() > MAX_ENVELOPE {
            return Err(Error::Corrupt);
        }
        let envelope: Envelope<'_, Login> =
            serde_json::from_slice(&bytes).map_err(|_| Error::Corrupt)?;
        if envelope.purpose != PURPOSE
            || envelope.id != record.id
            || envelope.origin != record.origin
            || !envelope.login.valid()
        {
            return Err(Error::Corrupt);
        }
        Ok(envelope.login)
    }

    fn seal_record(&self, id: &str, origin: &str, login: &Login) -> Result<Record, Error> {
        let bytes = serde_json::to_vec(&Envelope {
            purpose: PURPOSE,
            id,
            origin,
            login,
        })
        .map_err(|_| Error::SealFailed)?;
        #[cfg(feature = "native-vault")]
        let bytes = zeroize::Zeroizing::new(bytes);
        let blob = self.backend.seal(&bytes).map_err(|error| match error {
            BackendError::Unavailable => Error::Unavailable,
            BackendError::Rejected => Error::SealFailed,
        })?;
        if blob.is_empty() || blob.len() > MAX_BLOB {
            return Err(Error::SealFailed);
        }
        Ok(Record {
            id: id.into(),
            origin: origin.into(),
            blob,
        })
    }

    fn load(&self) -> Result<(Disk, Vec<Entry>), Error> {
        if !self.backend.available() {
            return Err(Error::Unavailable);
        }
        match fs::symlink_metadata(&self.path) {
            Ok(meta) if !meta.is_file() || meta.len() > MAX_FILE => return Err(Error::Corrupt),
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok((
                    Disk {
                        version: VERSION,
                        records: Vec::new(),
                    },
                    Vec::new(),
                ));
            }
            Err(error) => return Err(error.into()),
        }
        let mut bytes = Vec::new();
        File::open(&self.path)?
            .take(MAX_FILE + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_FILE {
            return Err(Error::Corrupt);
        }
        let disk: Disk = serde_json::from_slice(&bytes).map_err(|_| Error::Corrupt)?;
        if disk.version != VERSION || disk.records.len() > MAX_RECORDS {
            return Err(Error::Corrupt);
        }
        let mut ids = HashSet::new();
        let mut entries = Vec::with_capacity(disk.records.len());
        // Never filter out a broken record and then overwrite the original file.
        for record in &disk.records {
            if !valid_key(&record.id, &record.origin) || !ids.insert(&record.id) {
                return Err(Error::Corrupt);
            }
            let login = self.open_record(record)?;
            entries.push(Entry {
                id: record.id.clone(),
                origin: record.origin.clone(),
                login,
            });
        }
        Ok((disk, entries))
    }

    fn save(&self, disk: &Disk) -> Result<(), Error> {
        let mut temp = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())?;
        serde_json::to_writer(&mut temp, disk).map_err(io::Error::other)?;
        if temp.as_file().metadata()?.len() > MAX_FILE {
            return Err(Error::Limit);
        }
        temp.as_file().sync_all()?;
        temp.persist(&self.path).map_err(|error| error.error)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    // Opaque handles to synthetic envelopes, not an encryption implementation.
    #[derive(Default)]
    struct Fake(RefCell<Vec<Vec<u8>>>);

    impl SealOpen for Fake {
        fn available(&self) -> bool {
            true
        }

        fn seal(&self, plaintext: &[u8]) -> Result<Vec<u8>, BackendError> {
            let mut envelopes = self.0.borrow_mut();
            envelopes.push(plaintext.to_vec());
            Ok(envelopes.len().to_le_bytes().to_vec())
        }

        fn open(&self, blob: &[u8]) -> Result<Vec<u8>, BackendError> {
            let handle = usize::from_le_bytes(blob.try_into().map_err(|_| BackendError::Rejected)?);
            handle
                .checked_sub(1)
                .and_then(|index| self.0.borrow().get(index).cloned())
                .ok_or(BackendError::Rejected)
        }
    }

    const SITE: &str = "https://example.test";
    const OTHER: &str = "https://example.test:444";

    fn login() -> Login {
        Login {
            username: "synthetic-user".into(),
            password: "synthetic-password".into(),
            note: "synthetic-note".into(),
        }
    }

    #[test]
    fn exact_origin_roundtrip_and_no_plaintext() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::default();
        let vault = Vault::new(dir.path(), &fake);
        vault.put("id-1", SITE, &login()).unwrap();
        let path = dir.path().join(FILE);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let on_disk = fs::read_to_string(path).unwrap();
        assert!(!on_disk.contains("synthetic-"));
        let reopened = Vault::new(dir.path(), &fake);
        assert_eq!(
            reopened.get("id-1", SITE).unwrap().unwrap().password,
            login().password
        );
        assert!(reopened.get("id-1", OTHER).unwrap().is_none());
        assert!(
            reopened
                .get("id-1", "https://example.test.evil.test")
                .unwrap()
                .is_none()
        );
        assert!(matches!(
            reopened.put("id-1", OTHER, &login()),
            Err(Error::InvalidInput)
        ));
        assert!(!reopened.delete("id-1", OTHER).unwrap());
        let mut edited = login();
        edited.password = "synthetic-update".into();
        reopened.put("id-1", SITE, &edited).unwrap();
        assert_eq!(
            reopened.get("id-1", SITE).unwrap().unwrap().password,
            edited.password
        );
        assert!(reopened.delete("id-1", SITE).unwrap());
        assert!(reopened.get("id-1", SITE).unwrap().is_none());
    }

    #[test]
    fn tampering_blocks_unrelated_writes_without_changing_file() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::default();
        let vault = Vault::new(dir.path(), &fake);
        vault.put("id-1", SITE, &login()).unwrap();
        vault.put("id-2", OTHER, &login()).unwrap();
        let path = dir.path().join(FILE);
        let original: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        for (field, value) in [
            ("origin", serde_json::json!(OTHER)),
            ("id", serde_json::json!("different")),
            ("blob", original["records"][1]["blob"].clone()),
            ("blob", serde_json::json!([255])),
        ] {
            let mut tampered = original.clone();
            tampered["records"][0][field] = value;
            let bytes = serde_json::to_vec(&tampered).unwrap();
            fs::write(&path, &bytes).unwrap();
            assert!(matches!(vault.get("id-2", OTHER), Err(Error::Corrupt)));
            assert!(matches!(
                vault.put("id-3", SITE, &login()),
                Err(Error::Corrupt)
            ));
            assert!(matches!(vault.delete("id-2", OTHER), Err(Error::Corrupt)));
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
    }

    #[test]
    fn rejects_unavailable_keychain_and_bad_input() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        let unavailable = Vault::new(dir.path(), &Unavailable);
        assert!(matches!(
            unavailable.put("id-1", SITE, &login()),
            Err(Error::Unavailable)
        ));
        assert!(matches!(
            unavailable.get("id-1", SITE),
            Err(Error::Unavailable)
        ));
        assert!(!path.exists());
        let fake = Fake::default();
        let vault = Vault::new(dir.path(), &fake);
        for origin in [
            "http://example.test",
            "https://a:b@example.test",
            "file:///tmp",
            "https://example.test/path",
        ] {
            assert!(matches!(
                vault.put("id-1", origin, &login()),
                Err(Error::InvalidInput)
            ));
        }
        let mut bad = login();
        bad.password = "x".repeat(1025);
        assert!(matches!(
            vault.put("id-1", SITE, &bad),
            Err(Error::InvalidInput)
        ));
        assert!(!path.exists());
        assert!(vault.put("id-1", "http://localhost:8080", &login()).is_ok());
    }

    #[test]
    fn cap_allows_updates_but_not_new_records() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::default();
        let vault = Vault::new(dir.path(), &fake);
        let records = (0..MAX_RECORDS)
            .map(|i| vault.seal_record(&i.to_string(), SITE, &login()).unwrap())
            .collect();
        vault
            .save(&Disk {
                version: VERSION,
                records,
            })
            .unwrap();
        vault.put("0", SITE, &login()).unwrap();
        let path = dir.path().join(FILE);
        let full = fs::read(&path).unwrap();
        assert!(matches!(
            vault.put("new", SITE, &login()),
            Err(Error::Limit)
        ));
        assert_eq!(fs::read(&path).unwrap(), full);
    }

    #[test]
    fn rejects_malformed_future_and_oversized_record_lists() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::default();
        let vault = Vault::new(dir.path(), &fake);
        let record = serde_json::json!({"id":"id-1", "origin":SITE, "blob":[1]});
        for bytes in [
            b"{".to_vec(),
            br#"{"version":2,"records":[]}"#.to_vec(),
            serde_json::to_vec(&serde_json::json!({
                "version": VERSION, "records": vec![record; MAX_RECORDS + 1]
            }))
            .unwrap(),
        ] {
            let path = dir.path().join(FILE);
            fs::write(&path, &bytes).unwrap();
            assert!(matches!(
                vault.put("id-1", SITE, &login()),
                Err(Error::Corrupt)
            ));
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
    }
}
