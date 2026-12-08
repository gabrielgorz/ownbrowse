// Discovery lists file metadata only. Source paths stay in the browser process.
use super::{ImportError, Preview};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Debug)]
enum Kind {
    Chromium,
    Firefox,
    Arc,
    Ownbrowse,
}
#[derive(Clone, Debug)]
pub(crate) struct Source {
    label: String,
    kind: Kind,
    path: PathBuf,
    config: Option<PathBuf>,
}
#[derive(Default)]
pub(crate) struct Sources {
    generation: u64,
    list: Vec<Source>,
}

fn dir(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_dir())
}
fn file(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_file())
}
pub(super) fn safe_path(path: &Path) -> bool {
    // Validate every component below the selected base, including again just before opening.
    if !path.is_absolute() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return path
            .components()
            .all(|c| !matches!(c, std::path::Component::ParentDir))
            && path.ancestors().all(|p| {
                p.symlink_metadata()
                    .is_ok_and(|m| m.file_attributes() & 0x400 == 0)
            });
    }
    #[cfg(not(windows))]
    path.canonicalize().is_ok_and(|canonical| canonical == path)
}

impl Sources {
    pub(crate) fn discover(&mut self) -> Result<Value, ImportError> {
        self.list.clear();
        self.generation = self.generation.checked_add(1).ok_or(ImportError::File)?;
        if let Some(base) = std::env::var_os("OWNBROWSE_CEF_IMPORT_FIXTURES") {
            let base = PathBuf::from(base);
            if !base.is_absolute() || !dir(&base) {
                return Err(ImportError::File);
            }
            self.scan(
                &base.canonicalize().map_err(|_| ImportError::File)?,
                None,
                None,
            );
        } else if !cfg!(test) && std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_none() {
            let home = std::env::home_dir()
                .ok_or(ImportError::File)?
                .canonicalize()
                .map_err(|_| ImportError::File)?;
            self.scan(
                &home,
                std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
                std::env::var_os("APPDATA").map(PathBuf::from),
            );
        }
        Ok(self.list.iter().enumerate().map(|(i,s)| json!({"id": format!("{}-{i}", self.generation), "name": s.label,"ownbrowse":matches!(s.kind, Kind::Ownbrowse)})).collect())
    }

    fn scan(&mut self, home: &Path, local: Option<PathBuf>, roaming: Option<PathBuf>) {
        let data_base = if cfg!(target_os = "macos") {
            home.join("Library/Application Support")
        } else if cfg!(windows) {
            roaming
                .clone()
                .unwrap_or_else(|| home.join("AppData/Roaming"))
        } else {
            home.join(".config")
        };
        let config = home.join(".config/ownbrowse");
        let mut found = std::collections::HashSet::new();
        for name in ["Ownbrowse", "ownbrowse"] {
            let path = data_base.join(name);
            if safe_path(&path)
                && found.insert(path.canonicalize().unwrap_or_default())
                && ([
                    "state.json",
                    "state.json.bak",
                    "bookmarks.json",
                    "history.jsonl",
                ]
                .iter()
                .any(|n| file(&path.join(n)))
                    || dir(&path.join("notes")))
            {
                self.list.push(Source {
                    label: format!("Ownbrowse 0.2.22 ({name})"),
                    kind: Kind::Ownbrowse,
                    path,
                    config: Some(config.clone()),
                });
            }
        }
        let (base, chromium, firefox) = if cfg!(target_os = "macos") {
            let base = home.join("Library/Application Support");
            (
                base.clone(),
                [
                    "Google/Chrome",
                    "Chromium",
                    "Microsoft Edge",
                    "BraveSoftware/Brave-Browser",
                ],
                base.join("Firefox/Profiles"),
            )
        } else if cfg!(windows) {
            (
                local.unwrap_or_else(|| home.join("AppData/Local")),
                [
                    "Google/Chrome/User Data",
                    "Chromium/User Data",
                    "Microsoft/Edge/User Data",
                    "BraveSoftware/Brave-Browser/User Data",
                ],
                roaming
                    .unwrap_or_else(|| home.join("AppData/Roaming"))
                    .join("Mozilla/Firefox/Profiles"),
            )
        } else {
            (
                home.join(".config"),
                [
                    "google-chrome",
                    "chromium",
                    "microsoft-edge",
                    "BraveSoftware/Brave-Browser",
                ],
                home.join(".mozilla/firefox"),
            )
        };
        for (label, sub) in ["Chrome", "Chromium", "Edge", "Brave"]
            .into_iter()
            .zip(chromium)
        {
            self.profiles(&base.join(sub), label, Kind::Chromium);
        }
        self.profiles(&firefox, "Firefox", Kind::Firefox);
        let arc = base.join("Arc/StorableSidebar.json");
        if cfg!(target_os = "macos") && file(&arc) && safe_path(&arc) {
            self.list.push(Source {
                label: "Arc (StorableSidebar.json)".into(),
                kind: Kind::Arc,
                path: arc,
                config: None,
            });
        }
    }
    fn profiles(&mut self, base: &Path, label: &str, kind: Kind) {
        if !safe_path(base) {
            return;
        }
        let Ok(entries) = fs::read_dir(base) else {
            return;
        };
        let mut rows = Vec::new();
        for e in entries.take(2048).flatten() {
            if !e.file_type().is_ok_and(|m| m.is_dir()) {
                continue;
            }
            let path = e.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.chars().any(char::is_control) {
                continue;
            }
            let recognized = match kind {
                Kind::Chromium => {
                    (name == "Default"
                        || name.strip_prefix("Profile ").is_some_and(|v| {
                            !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit())
                        }))
                        && (file(&path.join("Bookmarks")) || file(&path.join("History")))
                }
                Kind::Firefox => file(&path.join("places.sqlite")),
                Kind::Arc | Kind::Ownbrowse => false,
            };
            if recognized {
                rows.push(Source {
                    label: format!("{label} ({name})"),
                    kind,
                    path,
                    config: None,
                });
                if rows.len() == 128 {
                    break;
                }
            }
        }
        rows.sort_by(|a, b| a.label.cmp(&b.label));
        self.list.extend(rows);
    }
    pub(crate) fn selected(&self, id: &str) -> Option<Source> {
        let (generation, i) = id.split_once('-')?;
        if generation.parse::<u64>().ok()? != self.generation {
            return None;
        }
        self.list.get(i.parse::<usize>().ok()?).cloned()
    }
}

impl Source {
    pub(crate) fn read(&self) -> Result<Preview, ImportError> {
        if !safe_path(&self.path) {
            return Err(ImportError::File);
        }
        match self.kind {
            Kind::Ownbrowse => {
                super::legacy::read(&self.path, self.config.as_deref().ok_or(ImportError::File)?)
            }
            Kind::Arc => super::read(&self.path),
            Kind::Firefox => super::places::read(
                &self.path.join("places.sqlite"),
                true,
                &mut Preview::default(),
            ),
            Kind::Chromium => {
                let bookmarks = self.path.join("Bookmarks");
                let history = self.path.join("History");
                let preview = if file(&bookmarks) {
                    super::read(&bookmarks)
                } else {
                    Ok(Preview::default())
                };
                if !file(&history) {
                    return preview;
                }
                let missing_bookmarks = preview.is_err();
                let mut result = preview.unwrap_or_default();
                match super::places::read(&history, false, &mut result) {
                    Ok(mut combined) => {
                        if missing_bookmarks {
                            combined.warnings.push("Could not read bookmarks.");
                        }
                        Ok(combined)
                    }
                    Err(_) if result.count() > 0 || result.folder_count() > 0 => {
                        result.warnings.push("Could not read history.");
                        Ok(result)
                    }
                    Err(e) => Err(e),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovery_reports_profiles_without_parsing_them_and_rejects_path_ids() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let path = if cfg!(target_os = "macos") {
            "Library/Application Support/Google/Chrome/Profile 1"
        } else if cfg!(windows) {
            "AppData/Local/Google/Chrome/User Data/Profile 1"
        } else {
            ".config/google-chrome/Profile 1"
        };
        let profile = root.join(path);
        fs::create_dir_all(&profile).unwrap();
        fs::write(profile.join("Bookmarks"), b"not json").unwrap();
        let mut sources = Sources::default();
        sources.scan(&root, None, None);
        assert_eq!(sources.list.len(), 1);
        assert!(sources.selected("../Profile 1").is_none());
        assert!(sources.selected("1-0").is_none());
        assert!(sources.selected("0-0").unwrap().read().is_err());
        fs::write(profile.join("Bookmarks"),br#"{"roots":{"other":{"type":"folder","children":[{"type":"url","name":"Fixture","url":"https://fixture.test/"}]}}}"#).unwrap();
        assert_eq!(sources.selected("0-0").unwrap().read().unwrap().count(), 1);
    }
}
