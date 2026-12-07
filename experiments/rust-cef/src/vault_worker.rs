//! Trusted browser-host only. Never expose operations or outcomes over IPC.
#![cfg(feature = "native-vault")]

use crate::{
    vault::{Error as VaultError, Login, SealOpen, Vault},
    vault_native::NativeVault,
};
use ring::digest::{SHA256, digest};
use std::{
    io,
    path::PathBuf,
    sync::mpsc::{Receiver, SyncSender, TryRecvError, TrySendError, sync_channel},
    thread,
};

pub(crate) enum Operation {
    Save(String, Login),
    Fetch(String),
    Delete(String),
}

pub(crate) enum Outcome {
    Saved,
    Fetched(Option<Login>),
    Deleted(bool),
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
        initialize: impl FnOnce() -> Result<(PathBuf, B), VaultError> + Send + 'static,
    ) -> io::Result<Self> {
        let (requests, incoming) = sync_channel(1);
        let (outgoing, results) = sync_channel(1);
        thread::Builder::new()
            .name("vault-worker".into())
            .spawn(move || {
                let Ok(first) = incoming.recv() else { return };
                let backend = initialize();
                for operation in std::iter::once(first).chain(incoming) {
                    let result = match &backend {
                        Ok((dir, backend)) => execute(&Vault::new(dir, backend), operation),
                        Err(_) => Err(VaultError::Unavailable),
                    };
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
    let origin = match &operation {
        Operation::Save(origin, _) | Operation::Fetch(origin) | Operation::Delete(origin) => origin,
    };
    let id: String = digest(&SHA256, origin.as_bytes())
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    match operation {
        Operation::Save(origin, login) => vault.put(&id, &origin, &login).map(|()| Outcome::Saved),
        Operation::Fetch(origin) => vault.get(&id, &origin).map(Outcome::Fetched),
        Operation::Delete(origin) => vault.delete(&id, &origin).map(Outcome::Deleted),
    }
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
        let mut worker = VaultWorker::spawn(move || Ok((path, Fake))).unwrap();
        let origin = "https://fixture.test";
        let other = "https://fixture.test:444";
        for suffix in ["first", "second"] {
            worker
                .submit(Operation::Save(
                    origin.into(),
                    Login {
                        username: "fixture".into(),
                        password: suffix.into(),
                        note: String::new(),
                    },
                ))
                .unwrap();
            assert_eq!(
                worker.submit(Operation::Fetch(origin.into())),
                Err(SubmitError::Busy)
            );
            assert!(matches!(take(&mut worker), Ok(Outcome::Saved)));
        }
        let id = "0fbd645afc1a926af4ae6945cbf6afdea471f928a53bf583ed59e4e3d9c9069c";
        assert!(matches!(
            Vault::new(dir.path(), &Fake).get(id, origin),
            Ok(Some(login)) if login.password == "second"
        ));
        worker.submit(Operation::Fetch(other.into())).unwrap();
        assert!(matches!(take(&mut worker), Ok(Outcome::Fetched(None))));
        worker.submit(Operation::Fetch(origin.into())).unwrap();
        assert!(
            matches!(take(&mut worker), Ok(Outcome::Fetched(Some(login))) if login.password == "second")
        );
        assert!(worker.take().is_none());
        for expected in [true, false] {
            worker.submit(Operation::Delete(origin.into())).unwrap();
            assert!(matches!(take(&mut worker), Ok(Outcome::Deleted(value)) if value == expected));
        }
    }

    #[test]
    fn unavailable_backend_fails_closed() {
        let mut worker = VaultWorker::spawn::<Fake>(|| Err(VaultError::Unavailable)).unwrap();
        worker
            .submit(Operation::Fetch("https://fixture.test".into()))
            .unwrap();
        assert!(matches!(take(&mut worker), Err(VaultError::Unavailable)));
    }
}
