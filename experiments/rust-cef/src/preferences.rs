use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};
use url::Url;

const FILE: &str = "preferences.json";

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    Dark,
    Light,
    System,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TabLayout {
    #[default]
    Arc,
    Top,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    Auto,
    En,
    #[serde(rename = "pt-BR")]
    PtBr,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Preferences {
    pub theme: Theme,
    pub tab_layout: TabLayout,
    pub sidebar_collapsed: bool,
    pub language: Language,
    pub search: String,
    pub spellcheck: bool,
    pub agent_provider: String,
    pub password_manager: bool,
    pub history: bool,
    pub check_updates: bool,
    pub session_per_space: bool,
    pub restore_tabs: bool,
    pub sleep_after_min: f64,
    pub archive_after_hours: f64,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            theme: Theme::default(),
            tab_layout: TabLayout::default(),
            sidebar_collapsed: false,
            language: Language::default(),
            search: "https://www.google.com/search?q=%s".into(),
            spellcheck: true,
            agent_provider: "auto".into(),
            password_manager: true,
            history: true,
            check_updates: true,
            session_per_space: true,
            restore_tabs: true,
            sleep_after_min: 30.0,
            archive_after_hours: 0.0,
        }
    }
}

impl Preferences {
    pub fn accepts(&self) -> bool {
        (0.0..=10080.0).contains(&self.sleep_after_min)
            && (0.0..=8760.0).contains(&self.archive_after_hours)
            && self.search.len() <= 2048 && valid_search(&self.search)
            && matches!(self.agent_provider.as_str(), "auto" | "codex" | "claude" | "copilot" | "gemini" | "off")
    }

    pub fn search_url(&self, query: &str) -> Option<String> {
        let query = query.trim();
        if query.is_empty() || query.len() > 1024 || !self.accepts() {
            return None;
        }
        let encoded: String = url::form_urlencoded::byte_serialize(query.as_bytes()).collect();
        crate::policy::web_url(&self.search.replacen("%s", &encoded, 1))
    }
}

fn valid_search(search: &str) -> bool {
    if search.contains(|c: char| c.is_ascii_control() || c == '\\' || c == ' ') {
        return false;
    }
    let Some((_, rest)) = search.split_once("://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    !authority.is_empty()
        && !authority.contains(['@', '%'])
        && search.contains("%s")
        && Url::parse(&search.replacen("%s", "query", 1)).is_ok_and(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.has_host()
                && url.username().is_empty()
                && url.password().is_none()
        })
}

// The host owns the root selection. No Electron or environment paths are discovered here.
fn preferences_path(cef_data_dir: &Path) -> io::Result<std::path::PathBuf> {
    if !fs::symlink_metadata(cef_data_dir)?.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected a CEF data directory",
        ));
    }
    let path = cef_data_dir.join(FILE);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => Ok(path),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Expected a regular preferences file",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(path),
        Err(error) => Err(error),
    }
}

/// Reads from an existing, trusted CEF-only root. A missing file uses v0.2.22 defaults.
pub fn read(cef_data_dir: &Path) -> io::Result<Preferences> {
    let path = preferences_path(cef_data_dir)?;
    let data = match fs::read(path) {
        Ok(data) => data,
        Err(error) if error.kind() == io::ErrorKind::NotFound => b"{}".to_vec(),
        Err(error) => return Err(error),
    };
    let preferences: Preferences = serde_json::from_slice(&data)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    #[cfg(feature = "native-vault")]
    let preferences = {
        #[derive(Deserialize)]
        struct VaultField { password_manager: Option<bool> }
        let mut preferences = preferences;
        if serde_json::from_slice::<VaultField>(&data)?.password_manager.is_none() {
            preferences.password_manager = crate::vault_settings::Policy::load(cef_data_dir)
                .is_ok_and(|p| p.settings.password_manager);
        }
        preferences
    };
    if !preferences.accepts() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid search URL template",
        ));
    }
    Ok(preferences)
}

/// Atomically replaces the complete set of preferences in an existing, trusted CEF-only root.
pub fn update(cef_data_dir: &Path, preferences: &Preferences) -> io::Result<()> {
    if !preferences.accepts() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid search URL template",
        ));
    }
    let path = preferences_path(cef_data_dir)?;
    let mut temporary = tempfile::NamedTempFile::new_in(cef_data_dir)?;
    serde_json::to_writer(&mut temporary, preferences).map_err(io::Error::other)?;
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_and_atomic_replacement_stay_in_cef_root() {
        let fixture = tempfile::tempdir().unwrap();
        let electron = fixture.path().join("electron");
        let cef = fixture.path().join("cef");
        fs::create_dir(&electron).unwrap();
        fs::create_dir(&cef).unwrap();
        let legacy = r#"{"theme":"light","tab_layout":"top"}"#;
        fs::write(electron.join("settings.json"), legacy).unwrap();
        assert_eq!(read(&cef).unwrap(), Preferences::default());
        let mut prefs = Preferences {
            theme: Theme::Light,
            tab_layout: TabLayout::Top,
            language: Language::PtBr,
            search: "https://example.test/?q=%s".into(),
            ..Preferences::default()
        };
        update(&cef, &prefs).unwrap();
        assert_eq!(read(&cef).unwrap(), prefs);
        prefs.theme = Theme::System;
        update(&cef, &prefs).unwrap();
        let path = cef.join(FILE);
        let saved = fs::read(&path).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&saved).unwrap(),
            serde_json::to_value(&prefs).unwrap()
        );

        for invalid in [
            "javascript:%s",
            "file://example.test/%s",
            "https://user:pass@example.test/?q=%s",
            "https://@example.test/?q=%s",
            "https://%s.example.test/",
            "https://example.test/",
        ] {
            prefs.search = invalid.into();
            assert_eq!(
                update(&cef, &prefs).unwrap_err().kind(),
                io::ErrorKind::InvalidInput
            );
            assert_eq!(fs::read(&path).unwrap(), saved);
        }
        assert_eq!(
            fs::read_to_string(electron.join("settings.json")).unwrap(),
            legacy
        );
        assert_eq!(fs::read_dir(cef).unwrap().count(), 1);
    }

    #[test]
    fn rejects_invalid_files() {
        let cef = tempfile::tempdir().unwrap();
        for fixture in [
            "{",
            r#"{"theme":"invalid"}"#,
            r#"{"search":"data:text/plain,%s"}"#,
            r#"{"css":"body {}"}"#,
        ] {
            fs::write(cef.path().join(FILE), fixture).unwrap();
            assert_eq!(
                read(cef.path()).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_symlink_to_the_electron_fixture() {
        let cef = tempfile::tempdir().unwrap();
        let electron = tempfile::tempdir().unwrap();
        let target = electron.path().join("settings.json");
        fs::write(&target, "{}").unwrap();
        std::os::unix::fs::symlink(&target, cef.path().join(FILE)).unwrap();
        assert!(read(cef.path()).is_err());
        assert!(update(cef.path(), &Preferences::default()).is_err());
        assert_eq!(fs::read_to_string(target).unwrap(), "{}");
    }
}
