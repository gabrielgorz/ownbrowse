use super::{ImportError, Preview};
use serde_json::Value;
use std::collections::HashMap;

type Result<T> = std::result::Result<T, ImportError>;

fn field<'a>(node: &'a Value, key: &str) -> &'a str {
    node[key].as_str().unwrap_or("")
}

pub(super) fn json(text: &str) -> Result<Preview> {
    // A small file of tiny JSON values can allocate hundreds of MB before record limits apply.
    let mut quoted = false;
    let mut tokens = 0;
    let mut bytes = text.bytes();
    while let Some(byte) = bytes.next() {
        match byte {
            b'\\' if quoted => {
                bytes.next();
            }
            b'"' => quoted = !quoted,
            b',' | b'{' | b'[' if !quoted => {
                tokens += 1;
                if tokens > 250_000 {
                    return Err(ImportError::TooLarge);
                }
            }
            _ => {}
        }
    }
    let root: Value = serde_json::from_str(text).map_err(|_| ImportError::Format)?;
    let mut preview = Preview::default();
    if let Some(roots) = root["roots"].as_object() {
        let mut recognized = false;
        // Same root whitelist and order as src/main/importer.js.
        for (key, label) in [
            ("bookmark_bar", "Bookmarks bar"),
            ("other", "Other bookmarks"),
            ("synced", "Mobile favorites"),
        ] {
            if let Some(node) = roots.get(key) {
                if node["type"] != "folder" {
                    return Err(ImportError::Format);
                }
                chromium(&mut preview, 0, node, Some(label))?;
                recognized = true;
            }
        }
        if !recognized {
            return Err(ImportError::Format);
        }
    } else if root["root"] == "placesRoot" || root["guid"] == "root________" {
        for child in root["children"].as_array().ok_or(ImportError::Format)? {
            firefox(&mut preview, 0, child)?;
        }
    } else if root["format"] == "ownbrowse-arc-v1" {
        // The favorites picker imports only the bookmarks section of the interchange format.
        if !root["spaces"].is_array() {
            return Err(ImportError::Format);
        }
        let mut paths = HashMap::new();
        if let Some(favorites) = root.get("favorites") {
            for node in favorites.as_array().ok_or(ImportError::Format)? {
                let url = field(node, "url");
                if url.len() > 2000 || crate::policy::web_url(url).is_none() {
                    continue;
                }
                let mut parent = 0;
                for name in field(node, "folder")
                    .split(" / ")
                    .filter(|s| !s.trim().is_empty())
                {
                    parent = match paths.entry((parent, name)) {
                        std::collections::hash_map::Entry::Occupied(entry) => *entry.get(),
                        std::collections::hash_map::Entry::Vacant(entry) => {
                            *entry.insert(preview.folder(parent, name)?)
                        }
                    };
                }
                preview.link(parent, url, field(node, "title"))?;
            }
        }
    } else if let Some(containers) = root["sidebar"]["containers"].as_array() {
        super::arc_sidebar::convert(containers, &mut preview)?;
    } else {
        return Err(ImportError::Format);
    }
    Ok(preview)
}

fn chromium(
    out: &mut Preview,
    parent: usize,
    node: &Value,
    root_label: Option<&str>,
) -> Result<()> {
    match field(node, "type") {
        "folder" => {
            let id = out.folder(parent, root_label.unwrap_or_else(|| field(node, "name")))?;
            for child in node["children"].as_array().ok_or(ImportError::Format)? {
                chromium(out, id, child, None)?;
            }
        }
        "url" => out.link(parent, field(node, "url"), field(node, "name"))?,
        _ => {}
    }
    Ok(())
}

fn firefox(out: &mut Preview, parent: usize, node: &Value) -> Result<()> {
    if node["root"] == "tagsFolder" || node["guid"] == "tags________" {
        return Ok(());
    }
    match (field(node, "type"), node["typeCode"].as_u64()) {
        ("text/x-moz-place-container", _) | ("", Some(2)) => {
            let name = match (field(node, "root"), field(node, "guid")) {
                ("bookmarksMenuFolder", _) | (_, "menu________") => "Bookmarks menu",
                ("toolbarFolder", _) | (_, "toolbar_____") => "Bookmarks bar",
                ("unfiledBookmarksFolder", _) | (_, "unfiled_____") => "Other bookmarks",
                ("mobileFolder", _) | (_, "mobile______") => "Mobile favorites",
                _ => field(node, "title"),
            };
            let id = out.folder(parent, name)?;
            if let Some(children) = node.get("children") {
                for child in children.as_array().ok_or(ImportError::Format)? {
                    firefox(out, id, child)?;
                }
            }
        }
        ("text/x-moz-place", _) | ("", Some(1)) => {
            out.link(parent, field(node, "uri"), field(node, "title"))?
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn markdown(text: &str) -> Result<Preview> {
    let mut out = Preview::default();
    let mut headings: Vec<(usize, usize)> = Vec::new();
    let mut folders: Vec<(usize, usize)> = Vec::new();
    for line in text.lines() {
        let body = line.trim_start();
        if body.is_empty() {
            continue;
        }
        let level = body.bytes().take_while(|c| *c == b'#').count();
        if (1..=6).contains(&level) && body[level..].starts_with(char::is_whitespace) {
            headings.retain(|(depth, _)| *depth < level);
            folders.clear();
            let parent = headings.last().map_or(0, |h| h.1);
            let title = body[level..].trim().trim_end_matches('#').trim();
            headings.push((level, out.folder(parent, title.trim_matches(['*', '`']))?));
            continue;
        }
        let indent = line.len() - body.len();
        folders.retain(|(space, _)| *space < indent);
        let parent = folders.last().or(headings.last()).map_or(0, |f| f.1);
        let bullet = ["- ", "* ", "+ "]
            .iter()
            .find_map(|prefix| body.strip_prefix(prefix));
        let mut rest = bullet.unwrap_or(body).trim();
        if rest.contains("](") {
            while let Some((before, after)) = rest.split_once("](") {
                rest = after;
                let Some((_, title)) = before.rsplit_once('[') else {
                    continue;
                };
                // Bound each candidate at the next link so malformed lines still scan linearly.
                let mut depth = 0;
                let candidate = after.split_once("](").map_or(after, |(first, _)| first);
                let end = candidate
                    .char_indices()
                    .take_while(|(i, c)| *i <= 2000 && !c.is_whitespace())
                    .find_map(|(i, c)| match c {
                        '(' => {
                            depth += 1;
                            None
                        }
                        ')' if depth == 0 => Some(i),
                        ')' => {
                            depth -= 1;
                            None
                        }
                        _ => None,
                    });
                if let Some(end) = end {
                    out.link(parent, &after[..end], title)?;
                    rest = &after[end + 1..];
                }
            }
        } else {
            let mut found = false;
            for word in rest.split_whitespace() {
                let word = word
                    .trim_start_matches('<')
                    .trim_end_matches(['>', ',', ';', '.']);
                let url = if word.ends_with(')') && !word.contains('(') {
                    word.trim_end_matches(')')
                } else {
                    word
                };
                if url
                    .get(..7)
                    .is_some_and(|s| s.eq_ignore_ascii_case("http://"))
                    || url
                        .get(..8)
                        .is_some_and(|s| s.eq_ignore_ascii_case("https://"))
                {
                    found = true;
                    out.link(parent, url, "")?;
                }
            }
            if !found && bullet.is_some() && !rest.contains("://") {
                folders.push((indent, out.folder(parent, rest.trim_matches(['*', '`']))?));
            }
        }
    }
    Ok(out)
}
