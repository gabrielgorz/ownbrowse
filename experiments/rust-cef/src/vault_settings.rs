use crate::vault::{MAX_RECORDS, origin_of};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs, io,
    path::{Path, PathBuf},
};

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
            Err(e) if e.kind() == io::ErrorKind::NotFound => Settings {
                password_manager: true,
                never: BTreeSet::new(),
            },
            Ok(m) if m.is_file() && m.len() <= 16 * 1024 * 1024 => {
                serde_json::from_slice(&fs::read(&path)?)?
            }
            Err(e) => return Err(e),
            _ => return Err(io::ErrorKind::InvalidData.into()),
        };
        if settings.never.len() > MAX_RECORDS
            || settings
                .never
                .iter()
                .any(|s| s.len() > 2048 || origin_of(s).as_ref() != Some(s))
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(Self { path, settings })
    }

    pub fn update(&mut self, apply: impl FnOnce(&mut Settings)) -> io::Result<()> {
        let mut next = self.settings.clone();
        apply(&mut next);
        if next.never.len() > MAX_RECORDS {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut temp = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())?;
        serde_json::to_writer(&temp, &next)?;
        temp.as_file_mut().sync_all()?;
        temp.persist(&self.path).map_err(|e| e.error)?;
        self.settings = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_setting_overrides_legacy_off_without_rewriting_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault-settings.json");
        let old = br#"{"password_manager":false,"never":["https://fixture.test"]}"#;
        fs::write(&path, old).unwrap();
        let mut pref = crate::preferences::read(dir.path()).unwrap();
        assert!(!pref.password_manager);
        pref.password_manager = true;
        crate::preferences::update(dir.path(), &pref).unwrap();
        assert!(
            crate::preferences::read(dir.path())
                .unwrap()
                .password_manager
        );
        assert!(
            Policy::load(dir.path())
                .unwrap()
                .settings
                .never
                .contains("https://fixture.test")
        );
        assert_eq!(fs::read(path).unwrap(), old);
    }
    #[test]
    fn disabled_preference_and_exact_exception_survive_reopen() {
        let tmp = tempfile::tempdir().unwrap();
        let mut p = Policy::load(tmp.path()).unwrap();
        assert!(p.settings.password_manager);
        p.update(|s| {
            s.password_manager = false;
            s.never.insert("https://fixture.test:444".into());
        })
        .unwrap();
        let mut p = Policy::load(tmp.path()).unwrap();
        assert!(!p.settings.password_manager && !p.settings.never.contains("https://fixture.test"));
        p.update(|s| {
            s.never.remove("https://fixture.test:444");
        })
        .unwrap();
        assert!(Policy::load(tmp.path()).unwrap().settings.never.is_empty());
        fs::write(tmp.path().join("vault-settings.json"), b"{").unwrap();
        assert!(Policy::load(tmp.path()).is_err());
    }
}
