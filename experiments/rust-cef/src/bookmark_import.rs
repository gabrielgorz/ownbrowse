use cef::*;
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
mod arc_sidebar;
mod arc_data;
mod places;
mod legacy;
pub(crate) use legacy::merge_prefs;
mod profiles;
pub(crate) use profiles::Sources;
mod exports;
mod ordered;
pub(crate) use ordered::Preview;

#[cfg(test)]
mod export_tests;

const HEADER: &str = "<!DOCTYPE NETSCAPE-Bookmark-file-1>";
const MAX_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ENTRIES: usize = 5000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ImportError {
    File,
    TooLarge,
    Format,
}

fn selected(mut paths: impl Iterator<Item = String>) -> Result<Option<PathBuf>, ImportError> {
    let Some(path) = paths.next() else {
        return Ok(None);
    };
    let selected = PathBuf::from(&path);
    if !selected.is_absolute()
        || selected.file_name().is_none()
        || path.contains('\0')
        || paths.next().is_some()
    {
        return Err(ImportError::File);
    }
    Ok(Some(selected))
}

fn read_bytes(path: &Path, limit:u64) -> Result<Vec<u8>, ImportError> {
    let file_error = |_| ImportError::File;
    let selected = path.symlink_metadata().map_err(file_error)?;
    if !selected.is_file() {
        return Err(ImportError::File);
    }
    let file = File::open(path).map_err(file_error)?;
    let info = file.metadata().map_err(file_error)?;
    if !info.is_file() {
        return Err(ImportError::File);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (selected.dev(), selected.ino()) != (info.dev(), info.ino()) {
            return Err(ImportError::File);
        }
    }
    if info.len() > limit {
        return Err(ImportError::TooLarge);
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(file_error)?;
    if bytes.len() as u64 > limit {
        return Err(ImportError::TooLarge);
    }
    Ok(bytes)
}

fn read(path: &Path) -> Result<Preview, ImportError> {
    let bytes = read_bytes(path,MAX_BYTES)?;
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| ImportError::Format)?
        .trim_start_matches('\u{feff}')
        .trim_start();
    if path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("md") || s.eq_ignore_ascii_case("markdown"))
    {
        exports::markdown(text)
    } else if text.starts_with('{') {
        exports::json(text)
    } else {
        parse(text)
    }
}

fn decode(mut text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    while let Some((plain, rest)) = text.split_once('&') {
        out.push_str(plain);
        text = rest;
        if let Some(end) = rest.bytes().take(16).position(|c| c == b';') {
            let name = &rest[..end];
            let decoded = match name {
                "amp" | "AMP" => Some('&'),
                "lt" | "LT" => Some('<'),
                "gt" | "GT" => Some('>'),
                "quot" | "QUOT" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some('\u{a0}'),
                _ => name.strip_prefix('#').and_then(|number| {
                    let value = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16),
                        None => number.parse(),
                    };
                    value.ok().and_then(char::from_u32)
                }),
            };
            if let Some(ch) = decoded {
                out.push(ch);
                text = &rest[end + 1..];
                continue;
            }
        }
        out.push('&');
    }
    out.push_str(text);
    out
}

fn anchor(mut attrs: &str) -> Option<(&str, &str)> {
    let mut href = None;
    loop {
        attrs = attrs.trim_start();
        if let Some(title) = attrs.strip_prefix('>') {
            let (title, closing) = title.split_once('<')?;
            return closing
                .get(..3)?
                .eq_ignore_ascii_case("/a>")
                .then_some((href?, title));
        }
        let end = attrs.find(|c: char| c.is_ascii_whitespace() || matches!(c, '=' | '>'))?;
        let name = &attrs[..end];
        if name.is_empty() {
            return None;
        }
        attrs = attrs[end..].trim_start();
        if let Some(value) = attrs.strip_prefix('=') {
            let value = value.trim_start();
            let quote = value.chars().next().filter(|ch| matches!(ch, '\'' | '"'))?;
            let (value, rest) = value[1..].split_once(quote)?;
            if name.eq_ignore_ascii_case("href") && href.replace(value).is_some() {
                return None;
            }
            attrs = rest;
        }
    }
}

fn parse(text: &str) -> Result<Preview, ImportError> {
    let mut lines = text.trim_start_matches('\u{feff}').trim_start().lines();
    if !lines
        .next()
        .is_some_and(|line| line.trim_end().eq_ignore_ascii_case(HEADER))
    {
        return Err(ImportError::Format);
    }

    let mut preview = Preview::default();
    let mut comment = false;
    let mut lists = Vec::new();
    let mut heading = None;
    // shortcut: supports standard line-oriented Netscape exports, not arbitrary HTML.
    for mut line in lines {
        if comment {
            let Some((_, rest)) = line.split_once("-->") else {
                continue;
            };
            line = rest;
            comment = false;
        }
        if let Some((before, after)) = line.split_once("<!--") {
            line = before;
            comment = !after.contains("-->");
        }
        let line = line.trim_start();
        if line.is_empty()
            || line
                .get(..4)
                .is_some_and(|tag| tag.eq_ignore_ascii_case("<DD>"))
        {
            continue;
        }
        if let Some(title) = line.get(8..).filter(|_| {
            line.get(..8).is_some_and(|tag| {
                tag.eq_ignore_ascii_case("<DT><H3 ") || tag.eq_ignore_ascii_case("<DT><H3>")
            })
        }) {
            heading = if line.as_bytes()[7] == b'>' {
                Some(title)
            } else {
                title.split_once('>').map(|(_, text)| text)
            }
            .and_then(|text| text.get(..text.to_ascii_lowercase().find("</h3>")?))
            .map(|text| {
                decode(text)
                    .chars()
                    .filter(|ch| !ch.is_control())
                    .take(100)
                    .collect::<String>()
            })
            .filter(|name| !name.trim().is_empty());
            continue;
        }
        if line
            .get(..4)
            .is_some_and(|tag| tag.eq_ignore_ascii_case("<DL>"))
        {
            if lists.len() >= 32 {
                return Err(ImportError::Format);
            }
            let parent = lists.last().copied().unwrap_or(0);
            lists.push(match heading.take() {
                Some(name) => preview.folder(parent, &name)?,
                None => parent,
            });
            continue;
        }
        if line
            .get(..5)
            .is_some_and(|tag| tag.eq_ignore_ascii_case("</DL>"))
        {
            lists.pop();
            heading = None;
            continue;
        }
        heading = None;
        let Some(tag) = line.get(..7) else { continue };
        if !tag.eq_ignore_ascii_case("<dt><a ") {
            continue;
        }
        let Some((href, title)) = anchor(&line[7..]) else {
            continue;
        };
        preview.link(
            lists.last().copied().unwrap_or(0),
            &decode(href),
            &decode(title),
        )?;
    }
    Ok(preview)
}

type Done = Box<dyn FnOnce(Result<Option<Preview>, ImportError>) + Send>;

/// Call on the CEF UI thread. Completion may run on a worker and must not use UI objects.
pub(crate) fn pick(
    host: &BrowserHost,
    done: impl FnOnce(Result<Option<Preview>, ImportError>) + Send + 'static,
) {
    // CEF needs a non-null list. Empty also allows extensionless Chromium Bookmarks.
    let mut filters = CefStringList::new();
    let mut callback = PickBookmarks::new(Arc::new(Mutex::new(Some(Box::new(done)))));
    host.run_file_dialog(
        FileDialogMode::OPEN,
        None,
        None,
        Some(&mut filters),
        Some(&mut callback),
    );
}

wrap_run_file_dialog_callback! {
    struct PickBookmarks { done: Arc<Mutex<Option<Done>>> }
    impl RunFileDialogCallback {
        fn on_file_dialog_dismissed(&self, paths: Option<&mut CefStringList>) {
            let Some(done) = self.done.lock().unwrap().take() else { return };
            let file = match paths {
                Some(paths) => selected(CefStringList::from(<*mut cef::sys::_cef_string_list_t>::from(paths)).into_iter()),
                None => Ok(None),
            };
            match file {
                Ok(Some(path)) => { std::thread::spawn(move || done(read(&path).map(Some))); }
                Ok(None) => done(Ok(None)),
                Err(error) => done(Err(error)),
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    const HTML: &str = r#"<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file. -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3>Toolbar</H3>
    <DL><p>
        <DT><A ADD_DATE="123" HREF="https://example.test/?a=1&amp;b=2">Tea &amp; &#x2615;</A>
        <dt><a href='http://docs.example.test/'>Docs</a>
        <DT><A HREF="https://example.test/?a=1&amp;b=2">Duplicate</A>
        <DT><A HREF="javascript&#58;alert(1)">Unsafe</A>
        <DT><A HREF="https://secret@example.test/">Credentials</A>
        <DT><A HREF="data:text/plain,hello">Data</A>
        <DT><A HREF="file:///tmp/foo">Local</A>
        <DT><A HREF="https://example.test/&#10;bad">Control</A>
    </DL><p>
</DL><p>
"#;

    #[test]
    fn presents_only_clean_entries_and_consumes_the_same_preview() {
        let preview = parse(HTML).unwrap();
        assert_eq!(preview.count(), 2);
        assert_eq!(
            preview.sample(),
            [
                ("Tea & ☕".into(), "example.test".into()),
                ("Docs".into(), "docs.example.test".into())
            ],
        );
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            preview.confirm(dir.path()).unwrap()["items"][0]["url"],
            "https://example.test/?a=1&b=2"
        );
    }

    #[test]
    fn keeps_nested_folders_and_returns_to_root() {
        let html = format!(
            r#"{HEADER}
<DL><p>
  <DT><H3 ADD_DATE="0">Work &amp; Study</H3>
  <DD>Folder description

  <DL><p>
    <DT><H3>Docs</H3>
    <DL><p>
      <DT><A HREF="https://nested.test/">Nested</A>
    </DL><p>
  </DL><p>
  <DT><A HREF="https://root.test/">Root</A>
</DL><p>"#
        );
        let dir = tempfile::tempdir().unwrap();
        let snapshot = parse(&html).unwrap().confirm(dir.path()).unwrap();
        assert_eq!(snapshot["folders"][0]["name"], "Work & Study");
        assert_eq!(snapshot["folders"][1]["name"], "Docs");
        assert_eq!(
            snapshot["folders"][1]["parent"],
            snapshot["folders"][0]["id"]
        );
        assert_eq!(snapshot["items"][0]["folder"], snapshot["folders"][1]["id"]);
        assert!(snapshot["items"][1].get("folder").is_none());
    }

    #[test]
    fn limits_preview_and_titles() {
        let mut html = String::from(HEADER);
        for i in 0..6 {
            html.push_str(&format!(
                "\n<DT><A HREF=\"https://example.test/{i}\">{}</A>",
                "é".repeat(201)
            ));
        }
        let preview = parse(&html).unwrap();
        assert_eq!(preview.count(), 6);
        assert_eq!(preview.sample().len(), 4);
        assert_eq!(preview.sample()[0].0.chars().count(), 200);
    }

    #[test]
    fn rejects_invalid_or_large_files_and_distinguishes_cancel() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("bookmarks.html");
        assert_eq!(selected(Vec::<String>::new().into_iter()).unwrap(), None);
        assert_eq!(
            selected(["relative.html".into()].into_iter()),
            Err(ImportError::File)
        );
        assert_eq!(
            selected(["/first.html".into(), "/second.html".into()].into_iter()),
            Err(ImportError::File)
        );
        assert_eq!(read(tmp.path()).unwrap_err(), ImportError::File);
        std::fs::write(&path, "<html>Not a bookmark export</html>").unwrap();
        assert_eq!(read(&path).unwrap_err(), ImportError::Format);
        std::fs::write(&path, [0xff]).unwrap();
        assert_eq!(read(&path).unwrap_err(), ImportError::Format);
        std::fs::File::create(&path)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        assert_eq!(read(&path).unwrap_err(), ImportError::TooLarge);
        std::fs::write(&path, HTML).unwrap();
        assert_eq!(read(&path).unwrap().count(), 2);
    }
}
