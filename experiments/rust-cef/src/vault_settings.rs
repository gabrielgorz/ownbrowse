use crate::vault::{MAX_RECORDS, origin_of};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, fs, io, path::{Path, PathBuf}};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Settings {
    pub password_manager: bool,
    pub never: BTreeSet<String>,
}

pub(crate) struct Policy {
    path: PathBuf,
    pub settings: Settings,
}

impl Policy {
    pub fn load(dir: &Path) -> io::Result<Self> {
        let path = dir.join("vault-settings.json");
        let settings: Settings = match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Settings { password_manager: true, never: BTreeSet::new() },
            Ok(m) if m.is_file() && m.len() <= 16 * 1024 * 1024 => serde_json::from_slice(&fs::read(&path)?)?,
            Err(e) => return Err(e),
            _ => return Err(io::ErrorKind::InvalidData.into()),
        };
        if settings.never.len() > MAX_RECORDS || settings.never.iter().any(|s| s.len() > 2048 || origin_of(s).as_ref() != Some(s)) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(Self { path, settings })
    }

    pub fn update(&mut self, apply: impl FnOnce(&mut Settings)) -> io::Result<()> {
        let mut next = self.settings.clone();
        apply(&mut next);
        if next.never.len() > MAX_RECORDS { return Err(io::ErrorKind::InvalidInput.into()); }
        let mut temp = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())?;
        serde_json::to_writer(&temp, &next)?;
        temp.as_file_mut().sync_all()?;
        temp.persist(&self.path).map_err(|e| e.error)?;
        self.settings = next;
        Ok(())
    }
}
