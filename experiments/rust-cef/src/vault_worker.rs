//! Trusted browser-host only. Never expose operations or outcomes over IPC.
#![cfg(feature = "native-vault")]

use crate::{vault::Entry, vault_csv};
use crate::{
    vault::{Error as VaultError, Login, SealOpen, Vault},
    vault_native::NativeVault,
};
use serde::Serialize;
use std::{
    io,
    path::PathBuf,
    sync::mpsc::{Receiver, SyncSender, TryRecvError, TrySendError, sync_channel},
    thread,
};

#[derive(Clone, Serialize)]
pub(crate) struct Summary {
    pub id: String,
    pub origin: String,
    pub username: String,
}

pub(crate) enum Operation {
    List,
    Inspect(String, Login),
    Save(String, Login),
    Fetch(String, String),
    Delete(String, String),
    Edit(String, String, String, String, Option<String>),
    Preview(PathBuf),
    Import(Vec<(String, Login)>),
    Export(PathBuf),
}

pub(crate) enum Outcome {
    Listed(Vec<Summary>),
    Offer(Option<(Login, bool)>),
    Done,
    Fetched(Option<Login>),
    Preview(vault_csv::Preview),
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SubmitError {
    Busy,
    Unavailable,
}

/// Use a single worker per app-owned data directory. The host must derive the
/// origin from the trusted browser URL and keep the outcome in that context.
pub(crate) struct VaultWorker {
    requests: SyncSender<Operation>,
    results: Receiver<Result<Outcome, VaultError>>,
    pending: bool,
}

impl VaultWorker {
    pub(crate) fn new(data_dir: PathBuf) -> io::Result<Self> {
        Self::spawn(move || {
            let dir = data_dir
                .canonicalize()
                .map_err(|_| VaultError::Unavailable)?;
            let backend = NativeVault::new(&dir).map_err(|_| VaultError::Unavailable)?;
            Ok((dir, backend))
        })
    }

    fn spawn<B: SealOpen>(
        mut initialize: impl FnMut() -> Result<(PathBuf, B), VaultError> + Send + 'static,
    ) -> io::Result<Self> {
        let (requests, incoming) = sync_channel(1);
        let (outgoing, results) = sync_channel(1);
        thread::Builder::new()
            .name("vault-worker".into())
            .spawn(move || {
                let mut backend = None;
                for operation in incoming {
                    if backend.is_none() {
                        backend = initialize().ok();
                    }
                    let result = match &backend {
                        Some((dir, backend)) => execute(&Vault::new(dir, backend), operation),
                        None => Err(VaultError::Unavailable),
                    };
                    if matches!(result, Err(VaultError::Unavailable)) {
                        backend = None;
                    }
                    if outgoing.send(result).is_err() {
                        break;
                    }
                }
            })?;
        Ok(Self {
            requests,
            results,
            pending: false,
        })
    }

    /// Nonblocking. The slot stays occupied until the host consumes the result.
    pub(crate) fn submit(&mut self, operation: Operation) -> Result<(), SubmitError> {
        if self.pending {
            return Err(SubmitError::Busy);
        }
        self.requests
            .try_send(operation)
            .map_err(|error| match error {
                TrySendError::Full(_) => SubmitError::Busy,
                TrySendError::Disconnected(_) => SubmitError::Unavailable,
            })?;
        self.pending = true;
        Ok(())
    }

    /// Nonblocking and consumptive. A fetched login must stay in the host.
    pub(crate) fn take(&mut self) -> Option<Result<Outcome, VaultError>> {
        if !self.pending {
            return None;
        }
        let result = match self.results.try_recv() {
            Ok(result) => result,
            Err(TryRecvError::Empty) => return None,
            Err(TryRecvError::Disconnected) => Err(VaultError::Unavailable),
        };
        self.pending = false;
        Some(result)
    }
}

fn execute(vault: &Vault<'_>, operation: Operation) -> Result<Outcome, VaultError> {
    match operation {
        Operation::List => Ok(Outcome::Listed(
            vault
                .entries()?
                .into_iter()
                .map(|e| Summary {
                    id: e.id,
                    origin: e.origin,
                    username: e.login.username.clone(),
                })
                .collect(),
        )),
        Operation::Inspect(origin, login) => {
            let saved = account(vault, &origin, &login.username)?;
            if saved
                .as_ref()
                .is_some_and(|e| e.login.password == login.password)
            {
                return Ok(Outcome::Offer(None));
            }
            Ok(Outcome::Offer(Some((login, saved.is_some()))))
        }
        Operation::Save(origin, mut login) => {
            if let Some(old) = account(vault, &origin, &login.username)? {
                login.note = old.login.note.clone();
                vault.put(&old.id, &origin, &login)?;
            } else {
                vault.import(vec![(origin, login)])?;
            }
            Ok(Outcome::Done)
        }
        Operation::Fetch(id, origin) => vault.get(&id, &origin).map(Outcome::Fetched),
        Operation::Delete(id, origin) => {
            if !vault.delete(&id, &origin)? {
                return Err(VaultError::InvalidInput);
            }
            Ok(Outcome::Done)
        }
        Operation::Edit(id, origin, username, password, note) => {
            if account(vault, &origin, &username)?.is_some_and(|e| e.id != id) {
                return Err(VaultError::InvalidInput);
            }
            let mut login = vault.get(&id, &origin)?.ok_or(VaultError::InvalidInput)?;
            login.username = username;
            if !password.is_empty() {
                login.password = password;
            }
            if let Some(note) = note {
                login.note = note;
            }
            vault.put(&id, &origin, &login)?;
            Ok(Outcome::Done)
        }
        Operation::Preview(path) => vault_csv::read(&path, &vault.entries()?).map(Outcome::Preview),
        Operation::Import(rows) => vault.import(rows).map(|_| Outcome::Done),
        Operation::Export(path) => {
            vault_csv::export(&path, &vault.entries()?).map(|_| Outcome::Done)
        }
    }
}

fn account(vault: &Vault<'_>, origin: &str, username: &str) -> Result<Option<Entry>, VaultError> {
    Ok(vault
        .entries()?
        .into_iter()
        .find(|e| e.origin == origin && e.login.username == username))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::BackendError;
    use std::{
        thread,
        time::{Duration, Instant},
    };

    struct Fake;

    impl SealOpen for Fake {
        fn available(&self) -> bool {
            true
        }
        fn seal(&self, bytes: &[u8]) -> Result<Vec<u8>, BackendError> {
            Ok(bytes.to_vec())
        }
        fn open(&self, bytes: &[u8]) -> Result<Vec<u8>, BackendError> {
            Ok(bytes.to_vec())
        }
    }

    fn take(worker: &mut VaultWorker) -> Result<Outcome, VaultError> {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(result) = worker.take() {
                return result;
            }
            assert!(Instant::now() < deadline, "worker did not respond");
            thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn single_slot_and_exact_origin_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_path_buf();
        let mut worker = VaultWorker::spawn(move || Ok((path.clone(), Fake))).unwrap();
        let origin = "https://fixture.test";
        let other = "https://fixture.test:444";
        let save = |user: &str, pass: &str| {
            Operation::Save(
                origin.into(),
                Login {
                    username: user.into(),
                    password: pass.into(),
                    note: String::new(),
                },
            )
        };
        for (user, pass) in [
            ("fixture", "first"),
            ("second", "different"),
            ("fixture", "updated"),
        ] {
            worker.submit(save(user, pass)).unwrap();
            assert_eq!(worker.submit(Operation::List), Err(SubmitError::Busy));
            assert!(matches!(take(&mut worker), Ok(Outcome::Done)));
        }
        worker.submit(Operation::List).unwrap();
        let Outcome::Listed(list) = take(&mut worker).unwrap() else {
            panic!()
        };
        assert_eq!(list.len(), 2);
        let id = &list
            .iter()
            .find(|row| row.username == "fixture")
            .unwrap()
            .id;
        worker
            .submit(Operation::Fetch(id.clone(), other.into()))
            .unwrap();
        assert!(matches!(take(&mut worker), Ok(Outcome::Fetched(None))));
        worker
            .submit(Operation::Fetch(id.clone(), origin.into()))
            .unwrap();
        assert!(
            matches!(take(&mut worker), Ok(Outcome::Fetched(Some(login))) if login.password == "updated")
        );
        worker
            .submit(Operation::Delete(id.clone(), origin.into()))
            .unwrap();
        assert!(matches!(take(&mut worker), Ok(Outcome::Done)));
    }

    #[test]
    fn existing_origin_id_is_updated_in_place_and_other_accounts_survive() {
        use ring::digest::{SHA256, digest};
        let tmp = tempfile::tempdir().unwrap();
        let vault = Vault::new(tmp.path(), &Fake);
        let origin = "https://fixture.test";
        let legacy_id: String = digest(&SHA256, origin.as_bytes())
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let login = |u: &str, p: &str| Login {
            username: u.into(),
            password: p.into(),
            note: "synthetic note".into(),
        };
        vault
            .put(&legacy_id, origin, &login("first", "old"))
            .unwrap();
        let legacy = tmp.path().join("passwords.json");
        std::fs::write(&legacy, b"opaque Electron fixture").unwrap();
        let inspect =
            |u, p| execute(&vault, Operation::Inspect(origin.into(), login(u, p))).unwrap();
        assert!(matches!(inspect("first", "old"), Outcome::Offer(None)));
        assert!(matches!(
            inspect("first", "changed"),
            Outcome::Offer(Some((_, true)))
        ));
        assert!(matches!(
            inspect("second", "new"),
            Outcome::Offer(Some((_, false)))
        ));
        for (u, p) in [("second", "new"), ("first", "changed")] {
            execute(&vault, Operation::Save(origin.into(), login(u, p))).unwrap();
        }
        assert_eq!(vault.entries().unwrap().len(), 2);
        let saved = vault.get(&legacy_id, origin).unwrap().unwrap();
        assert_eq!(
            (saved.password.as_str(), saved.note.as_str()),
            ("changed", "synthetic note")
        );
        let edit = |name: &str| {
            Operation::Edit(
                legacy_id.clone(),
                origin.into(),
                name.into(),
                String::new(),
                None,
            )
        };
        assert!(execute(&vault, edit("second")).is_err());
        execute(&vault, edit("renamed")).unwrap();
        assert_eq!(
            vault.get(&legacy_id, origin).unwrap().unwrap().password,
            "changed"
        );
        assert_eq!(std::fs::read(legacy).unwrap(), b"opaque Electron fixture");
    }
    #[test]
    fn unavailable_backend_fails_closed() {
        let mut worker = VaultWorker::spawn::<Fake>(|| Err(VaultError::Unavailable)).unwrap();
        worker.submit(Operation::List).unwrap();
        assert!(matches!(take(&mut worker), Err(VaultError::Unavailable)));
    }
}
