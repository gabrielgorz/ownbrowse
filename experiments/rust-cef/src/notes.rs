use crate::archive::{Store, canonical_url, invalid};
use serde::{Deserialize, Serialize};
use std::{io, path::Path};

const FILE: &str = "cef-page-notes-v1.json";
const MAX_TEXT: usize = 20_000;
const MAX_NOTES: usize = 1000;
const MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Note {
    pub url: String,
    pub text: String,
}

/// One plain-text note per canonical page URL. The caller must exclude private pages
/// before reading or writing notes, including when operating entirely in memory.
#[derive(Default)]
pub struct Notes(Store<Note>);

impl Notes {
    /// Opt in to disk with an existing, trusted, absolute CEF-only data root and one writer.
    /// Never pass an Electron profile or the editable configuration directory.
    pub fn open(cef_root: &Path) -> io::Result<Self> {
        let store: Store<Note> = Store::open(cef_root, FILE, MAX_BYTES)?;
        let mut seen = std::collections::HashSet::new();
        if store.items.len() > MAX_NOTES
            || store.items.iter().any(|note| {
                canonical_url(&note.url).as_deref() != Some(&note.url)
                    || note.text.is_empty()
                    || clean_text(&note.text) != note.text
                    || !seen.insert(&note.url)
            })
        {
            return Err(invalid());
        }
        Ok(Self(store))
    }

    /// Newest edits first. Render the text as text, never as markup.
    pub fn list(&self) -> &[Note] {
        &self.0.items
    }

    pub fn get(&self, url: &str) -> Option<&str> {
        let url = canonical_url(url)?;
        self.list()
            .iter()
            .find(|note| note.url == url)
            .map(|note| note.text.as_str())
    }

    pub fn set(&mut self, url: &str, text: &str) -> io::Result<()> {
        let url = canonical_url(url).ok_or_else(|| input("Invalid note URL"))?;
        let text = clean_text(text);
        if text.is_empty() {
            return Err(input("Empty note"));
        }
        let existing = self.list().iter().position(|note| note.url == url);
        if existing.is_none() && self.list().len() == MAX_NOTES {
            return Err(input("Page note limit reached"));
        }
        self.0.update(|items| {
            if let Some(index) = existing {
                items.remove(index);
            }
            items.insert(0, Note { url, text });
        })
    }
}

fn input(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn clean_text(text: &str) -> String {
    let mut chars = text.chars().peekable();
    let mut units = 0;
    let mut clean = String::new();
    while let Some(mut ch) = chars.next() {
        if ch == '\r' {
            chars.next_if_eq(&'\n');
            ch = '\n';
        }
        if ch.is_ascii_control() && ch != '\n' && ch != '\t' {
            continue;
        }
        units += ch.len_utf16();
        if units > MAX_TEXT {
            break;
        }
        clean.push(ch);
    }
    clean.trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::{Archive, ClosedTab};

    #[test]
    fn plain_text_is_keyed_by_canonical_page() {
        let mut notes = Notes::default();
        assert!(notes.set("about:blank", "no").is_err());
        assert!(notes.set("https://example.test", "\x00 \r").is_err());
        notes
            .set("HTTPS://EXAMPLE.test", " <b>plain</b>\r\nnext\x00 ")
            .unwrap();
        assert_eq!(
            notes.get("https://example.test/"),
            Some("<b>plain</b>\nnext")
        );
        notes
            .set("https://example.test/", &"😀".repeat(MAX_TEXT))
            .unwrap();
        assert_eq!(
            notes
                .get("https://example.test/")
                .unwrap()
                .encode_utf16()
                .count(),
            MAX_TEXT
        );
    }

    #[test]
    fn full_collection_rejects_new_pages_without_losing_notes() {
        let mut notes = Notes::default();
        for i in 0..MAX_NOTES {
            notes
                .set(&format!("https://example.test/{i}"), "original")
                .unwrap();
        }
        assert!(notes.set("https://example.test/new", "extra").is_err());
        assert_eq!(notes.list().len(), MAX_NOTES);
        notes.set("https://example.test/0", "updated").unwrap();
        assert_eq!(notes.list()[0].text, "updated");
    }

    #[test]
    fn disk_files_are_separate_and_failed_writes_keep_memory() {
        let dir = tempfile::tempdir().unwrap();
        let mut notes = Notes::open(dir.path()).unwrap();
        let mut archive = Archive::open(dir.path()).unwrap();
        let url = "https://example.test/";
        notes.set(url, "first").unwrap();
        notes.set(url, "second").unwrap();
        archive
            .record(url, "page", crate::spaces::NormalSpaceId(7), false)
            .unwrap();
        assert_eq!(Notes::open(dir.path()).unwrap().get(url), Some("second"));
        assert_eq!(
            Archive::open(dir.path()).unwrap().reopen().unwrap(),
            Some(ClosedTab {
                url: url.into(),
                title: "page".into(),
                space: crate::spaces::NormalSpaceId(7),
            })
        );
        assert!(
            Archive::open(dir.path())
                .unwrap()
                .reopen()
                .unwrap()
                .is_none()
        );

        let note_path = dir.path().join(FILE);
        let archive_path = dir.path().join(crate::archive::FILE);
        std::fs::copy(archive_path, &note_path).unwrap();
        assert!(Notes::open(dir.path()).is_err());
        std::fs::remove_file(&note_path).unwrap();
        std::fs::create_dir(note_path).unwrap();
        assert!(notes.set(url, "third").is_err());
        assert_eq!(notes.get(url), Some("second"));
    }
}
