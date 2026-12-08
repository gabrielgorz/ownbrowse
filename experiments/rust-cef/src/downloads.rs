use cef::*;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

const MAX_DOWNLOADS: usize = 100;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DownloadStatus {
    AwaitingConfirmation,
    InProgress,
    Complete,
    Canceled,
    Interrupted,
}

impl DownloadStatus {
    fn active(self) -> bool {
        matches!(self, Self::AwaitingConfirmation | Self::InProgress)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Download {
    pub id: u32,
    pub name: String,
    pub status: DownloadStatus,
    pub received_bytes: i64,
    pub total_bytes: Option<i64>,
    pub can_open: bool,
}

struct Entry {
    completed_file: Option<PathBuf>,
    download: Download,
    pending: Option<BeforeDownloadCallback>,
    control: Option<DownloadItemCallback>,
}

/// Register only on normal web clients. Call from the browser UI thread.
#[derive(Clone, Default)]
pub(crate) struct Downloads(Arc<Mutex<BTreeMap<u32, Entry>>>);

impl Downloads {
    pub(crate) fn handler(&self) -> DownloadHandler {
        WebDownloads::new(self.clone())
    }

    pub(crate) fn snapshot(&self) -> Vec<Download> {
        self.0
            .lock()
            .unwrap()
            .values()
            .rev()
            .map(|entry| entry.download.clone())
            .collect()
    }

    pub(crate) fn folder(&self, id: u32) -> Option<PathBuf> {
        let entries = self.0.lock().ok()?;
        let entry = entries.get(&id)?;
        if entry.download.status != DownloadStatus::Complete { return None; }
        entry.completed_file.as_ref()?.parent().map(Path::to_owned)
    }

    pub(crate) fn document(&self, id: u32) -> Option<PathBuf> {
        let entries = self.0.lock().ok()?;
        let entry = entries.get(&id)?;
        let path = entry.completed_file.as_ref()?;
        (entry.download.status == DownloadStatus::Complete && openable_document(path)).then(|| path.clone())
    }

    pub(crate) fn remove_finished(&self, id: Option<u32>) -> bool {
        let mut entries = self.0.lock().unwrap();
        if id.is_some_and(|id| entries.get(&id).is_none_or(|e| e.download.status.active())) { return false; }
        entries.retain(|key, e| e.download.status.active() || id.is_some_and(|id| *key != id));
        true
    }

    pub(crate) fn cancel(&self, id: u32) -> bool {
        let (pending, control) = {
            let mut entries = self.0.lock().unwrap();
            let Some(entry) = entries.get_mut(&id) else {
                return false;
            };
            if !entry.download.status.active()
                || (entry.pending.is_none() && entry.control.is_none())
            {
                return false;
            }
            entry.download.status = DownloadStatus::Canceled;
            (entry.pending.take(), entry.control.take())
        };
        drop(pending);
        if let Some(control) = control {
            control.cancel();
        }
        true
    }
}

fn safe_name(suggestion: &str) -> String {
    let basename = suggestion.rsplit(['/', '\\']).next().unwrap_or_default();
    let name: String = basename
        .chars()
        .take(180)
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let name = name.trim_matches(['.', ' ']);
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit());
    if name.is_empty() || reserved {
        "download".into()
    } else {
        name.into()
    }
}

fn approved_path(mut paths: impl Iterator<Item = String>) -> Option<String> {
    paths.next().filter(|path| {
        let value = Path::new(path);
        !path.contains('\0')
            && value.is_absolute()
            && value.file_name().is_some()
            && paths.next().is_none()
    })
}

fn openable_document(path: &Path) -> bool {
    if !path.is_absolute() || !std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) { return false; }
    let extension = path.extension().and_then(|s| s.to_str()).unwrap_or_default().to_ascii_lowercase();
    matches!(extension.as_str(), "pdf" | "txt" | "md" | "csv" | "json" | "rtf" |
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "heic" | "bmp" | "tiff" |
        "mp3" | "mp4" | "m4a" | "wav" | "webm" | "ogg" | "mov" |
        "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "epub" | "zip")
}

fn web_target(value: &str, document: Option<&str>) -> bool {
    if let Some(inner) = value.strip_prefix("blob:") {
        return document.and_then(|doc| url::Url::parse(doc).ok()).zip(url::Url::parse(inner).ok())
            .is_some_and(|(doc, source)| matches!(doc.scheme(), "http" | "https") && doc.origin() == source.origin());
    }
    crate::policy::web_url(value).is_some()
}

wrap_download_handler! {
    struct WebDownloads { downloads: Downloads }
    impl DownloadHandler {
        fn can_download(&self, browser: Option<&mut Browser>, url: Option<&CefString>, _method: Option<&CefString>) -> i32 {
            let document = browser.and_then(|b| b.main_frame()).map(|f| CefString::from(&f.url()).to_string());
            (document.is_some() && url.is_some_and(|url| web_target(&url.to_string(), document.as_deref()))).into()
        }

        fn on_before_download(&self, browser: Option<&mut Browser>, item: Option<&mut DownloadItem>, name: Option<&CefString>, callback: Option<&mut BeforeDownloadCallback>) -> i32 {
            let document = browser.as_deref().and_then(|b| b.main_frame()).map(|f| CefString::from(&f.url()).to_string());
            let (Some(host), Some(item), Some(callback)) = (browser.and_then(|browser| browser.host()), item, callback) else {
                return 1;
            };
            if item.is_valid() == 0 || !web_target(&CefString::from(&item.url()).to_string(), document.as_deref()) {
                return 1;
            }

            let id = item.id();
            let name = safe_name(&name.map(ToString::to_string).unwrap_or_default());
            {
                let mut entries = self.downloads.0.lock().unwrap();
                if entries.contains_key(&id) {
                    return 1;
                }
                if entries.len() >= MAX_DOWNLOADS {
                    let Some(oldest) = entries.values().find(|entry| !entry.download.status.active()) else {
                        return 1;
                    };
                    let oldest = oldest.download.id;
                    entries.remove(&oldest);
                }
                entries.insert(id, Entry {
                    download: Download { id, name: name.clone(), status: DownloadStatus::AwaitingConfirmation, received_bytes: 0, total_bytes: None, can_open: false },
                    completed_file: None,
                    pending: Some(callback.clone()),
                    control: None,
                });
            }

            // Continue(show_dialog=1) in CEF can use the suggested path if the browser disappears.
            let mut dialog = SaveDownload::new(self.downloads.clone(), id);
            host.run_file_dialog(FileDialogMode::SAVE, None, Some(&CefString::from(name.as_str())), Some(&mut CefStringList::new()), Some(&mut dialog));
            1
        }

        fn on_download_updated(&self, _browser: Option<&mut Browser>, item: Option<&mut DownloadItem>, callback: Option<&mut DownloadItemCallback>) {
            let Some(item) = item.filter(|item| item.is_valid() != 0) else { return };
            let pending = {
                let mut entries = self.downloads.0.lock().unwrap();
                let Some(entry) = entries.get_mut(&item.id()) else { return };
                if !entry.download.status.active() {
                    return;
                }

                if item.is_canceled() != 0 {
                    entry.download.status = DownloadStatus::Canceled;
                } else if item.is_interrupted() != 0 {
                    entry.download.status = DownloadStatus::Interrupted;
                } else if item.is_complete() != 0 {
                    let path = PathBuf::from(CefString::from(&item.full_path()).to_string());
                    entry.download.can_open = openable_document(&path);
                    entry.completed_file = path.is_absolute().then_some(path);
                    entry.download.status = DownloadStatus::Complete;
                }
                entry.download.received_bytes = item.received_bytes().max(0);
                let total = item.total_bytes();
                entry.download.total_bytes = (total >= 0).then_some(total);
                if entry.download.status.active() {
                    if let Some(callback) = callback {
                        entry.control = Some(callback.clone());
                    }
                    None
                } else {
                    entry.control = None;
                    entry.pending.take()
                }
            };
            drop(pending);
        }
    }
}

wrap_run_file_dialog_callback! {
    struct SaveDownload { downloads: Downloads, id: u32 }
    impl RunFileDialogCallback {
        fn on_file_dialog_dismissed(&self, paths: Option<&mut CefStringList>) {
            let accepted = paths.and_then(|paths| {
                approved_path(CefStringList::from(<*mut cef::sys::_cef_string_list_t>::from(paths)).into_iter())
            });

            let pending = {
                let mut entries = self.downloads.0.lock().unwrap();
                let Some(entry) = entries.get_mut(&self.id) else { return };
                let Some(pending) = entry.pending.take() else { return };
                entry.download.status = if accepted.is_some() {
                    DownloadStatus::InProgress
                } else {
                    entry.control = None;
                    DownloadStatus::Canceled
                };
                pending
            };

            if let Some(path) = accepted {
                pending.cont(Some(&CefString::from(path.as_str())), 0);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggested_name_is_a_safe_bounded_basename() {
        assert_eq!(safe_name("../../folder\\photo.png"), "photo.png");
        assert_eq!(safe_name(".."), "download");
        assert_eq!(safe_name("LPT1.txt"), "download");
        assert_eq!(safe_name("a\u{202e}:b\n.txt"), "a__b_.txt");
        assert!(safe_name(&"a".repeat(2000)).len() <= 180);
    }

    #[test]
    fn only_a_single_absolute_save_path_is_accepted() {
        assert_eq!(approved_path(std::iter::empty()), None);
        assert_eq!(approved_path(["download.txt".to_owned()].into_iter()), None);
        let path = std::env::temp_dir().join("synthetic-download.txt");
        let path = path.to_str().unwrap().to_owned();
        assert_eq!(
            approved_path([path.clone(), path.clone()].into_iter()),
            None
        );
        assert_eq!(approved_path([path.clone()].into_iter()), Some(path));
    }

    #[test]
    fn only_web_targets_are_eligible() {
        let doc = Some("https://example.test/page");
        assert!(web_target("https://example.test/fixture.zip", doc));
        assert!(web_target("blob:https://example.test/local-export", doc));
        assert!(!web_target("blob:https://other.test/local-export", doc));
        for target in [
            "file:///tmp/fixture.zip",
            "data:text/plain,fixture",
            "about:blank",
        ] {
            assert!(!web_target(target, doc));
        }
    }

    #[test]
    fn empty_registry_exposes_no_downloads_or_cancelable_ids() {
        let downloads = Downloads::default();
        let _handler = downloads.handler();
        assert!(downloads.snapshot().is_empty());
        assert!(!downloads.cancel(1));
    }
}
