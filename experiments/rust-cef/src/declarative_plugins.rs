use ring::digest::{Context, SHA256, digest};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use url::Url;

pub(crate) const BYTE_LIMIT: usize = 5 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
struct Bundle {
    files: Vec<File>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct File {
    rel: String,
    hex: String,
}

#[derive(Deserialize)]
struct Manifest {
    api: u32,
    id: String,
    name: String,
    version: String,
    permissions: Vec<Permission>,
    code: Option<String>,
    style: Option<String>,
    #[serde(default)]
    commands: Vec<Command>,
    #[serde(default)]
    panels: Vec<Panel>,
}

#[derive(Deserialize, Serialize)]
pub struct Command {
    pub id: String,
    pub title: String,
}

#[derive(Deserialize, Serialize)]
pub struct Panel {
    pub id: String,
    pub title: String,
    file: String,
}

#[derive(Deserialize, Serialize, PartialEq)]
enum Permission {
    #[serde(rename = "commands")]
    Commands,
    #[serde(rename = "tabs.read")]
    Read,
    #[serde(rename = "tabs.control")]
    Control,
    #[serde(rename = "panels")]
    Panels,
    #[serde(rename = "interface.style")]
    Style,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PluginOperation {
    Message(String),
    ActiveTab,
    OpenTab(Url),
    NavigateTab(Url),
}

#[derive(Deserialize)]
#[serde(tag = "op", deny_unknown_fields)]
enum Request {
    #[serde(rename = "message")]
    Message { text: String },
    #[serde(rename = "tabs.active")]
    ActiveTab {},
    #[serde(rename = "tabs.open")]
    OpenTab { url: String },
    #[serde(rename = "tabs.navigate")]
    NavigateTab { url: String },
}

pub struct ApprovedPlugin {
    manifest: Manifest,
    assets: BTreeMap<String, Vec<u8>>,
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut value = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        value.push(DIGITS[(byte >> 4) as usize] as char);
        value.push(DIGITS[(byte & 15) as usize] as char);
    }
    value
}

fn unhex(input: &str) -> Option<Vec<u8>> {
    fn digit(byte: u8) -> Option<u8> {
        match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            _ => None,
        }
    }
    if !input.len().is_multiple_of(2) {
        return None;
    }
    input
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| Some(digit(pair[0])? * 16 + digit(pair[1])?))
        .collect()
}

pub(crate) fn valid_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 100
        && path.split('/').all(|part| {
            !part.is_empty()
                && !matches!(part, "." | "..")
                && !part.starts_with(".git")
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
}

fn web_url(raw: &str) -> Option<Url> {
    if raw.len() > 4096 || raw.chars().any(char::is_control) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn fingerprint(assets: &BTreeMap<String, Vec<u8>>) -> String {
    let mut all = Context::new(&SHA256);
    for (path, data) in assets {
        all.update(path.as_bytes());
        all.update(b"\0");
        all.update(hex(digest(&SHA256, data).as_ref()).as_bytes());
        all.update(b"\n");
    }
    hex(all.finish().as_ref())
}

impl ApprovedPlugin {
    // The hash must come from the trusted approval, never the bundle's review field.
    pub fn from_bundle(bytes: &[u8], trusted_hash: &str) -> Result<Self, &'static str> {
        if trusted_hash.len() != 64 || bytes.len() > BYTE_LIMIT * 2 + 128 * 1024 {
            return Err("Invalid plugin approval or bundle size");
        }
        let bundle: Bundle = serde_json::from_slice(bytes).map_err(|_| "Invalid plugin bundle")?;
        if bundle.files.len() > 200 {
            return Err("Too many plugin files");
        }
        let mut assets = BTreeMap::new();
        let mut total = 0;
        for file in bundle.files {
            total += file.hex.len();
            if total > BYTE_LIMIT * 2 || !valid_path(&file.rel) {
                return Err("Invalid plugin file path or size");
            }
            let data = unhex(&file.hex).ok_or("Invalid plugin file encoding")?;
            if assets.insert(file.rel, data).is_some() {
                return Err("Duplicate plugin path");
            }
        }
        if fingerprint(&assets) != trusted_hash {
            return Err("Plugin changed since review");
        }
        Self::from_assets(assets)
    }

    pub(crate) fn from_assets(assets: BTreeMap<String, Vec<u8>>) -> Result<Self, &'static str> {
        let manifest: Manifest =
            serde_json::from_slice(assets.get("plugin.json").ok_or("Missing plugin manifest")?)
                .map_err(|_| "Invalid approved manifest")?;
        let permits = |permission| manifest.permissions.contains(&permission);
        let entry =
            |name: &str, extension: &str| name.ends_with(extension) && assets.contains_key(name);
        let valid_title = |s: &str| {
            !s.trim().is_empty()
                && s.encode_utf16().count() <= 60
                && !s.chars().any(char::is_control)
        };
        let version = manifest.version.split(['-', '+']).next().unwrap_or("");
        let parts: Vec<_> = version.split('.').collect();
        let valid_version = parts.len() == 3
            && parts
                .iter()
                .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            && manifest.version.len() <= 40
            && manifest.version.get(version.len() + 1..).is_none_or(|s| {
                !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
            });
        let valid_entries = |entries: Vec<(&str, &str)>, limit| {
            let mut seen = std::collections::BTreeSet::new();
            entries.len() <= limit
                && entries
                    .into_iter()
                    .all(|(id, title)| valid_id(id) && valid_title(title) && seen.insert(id))
        };
        if !valid_id(&manifest.id)
            || manifest.id.len() < 2
            || !valid_title(&manifest.name)
            || !valid_version
            || manifest.permissions.len() > 10
            || !valid_entries(
                manifest
                    .commands
                    .iter()
                    .map(|c| (c.id.as_str(), c.title.as_str()))
                    .collect(),
                20,
            )
            || !valid_entries(
                manifest
                    .panels
                    .iter()
                    .map(|p| (p.id.as_str(), p.title.as_str()))
                    .collect(),
                5,
            )
            || manifest.api != 0
            || manifest.code.is_some() == manifest.commands.is_empty()
            || manifest
                .code
                .as_ref()
                .is_some_and(|code| !permits(Permission::Commands) || !entry(code, ".js"))
            || manifest
                .style
                .as_ref()
                .is_some_and(|style| !permits(Permission::Style) || !entry(style, ".css"))
            || (!manifest.panels.is_empty() && !permits(Permission::Panels))
            || manifest
                .panels
                .iter()
                .any(|panel| !entry(&panel.file, ".html"))
        {
            return Err("Invalid approved plugin capabilities");
        }
        Ok(Self { manifest, assets })
    }

    pub(crate) fn within_capabilities_of(&self, previous: &Self) -> bool {
        let (next, old) = (&self.manifest, &previous.manifest);
        next.permissions.iter().all(|p| old.permissions.contains(p))
            && next.code.as_ref().is_none_or(|file| old.code.as_ref() == Some(file))
            && next.style.as_ref().is_none_or(|file| old.style.as_ref() == Some(file))
            && next.commands.iter().all(|c| old.commands.iter().any(|o| c.id == o.id))
            && next.panels.iter().all(|p| old.panels.iter().any(|o| p.id == o.id && p.file == o.file))
            && self.assets.keys().all(|path| {
                !matches!(path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str(),
                    "js" | "mjs" | "html" | "htm" | "wasm" | "svg" | "xhtml")
                    || previous.assets.contains_key(path)
            })
    }

    pub(crate) fn fingerprint(&self) -> String {
        fingerprint(&self.assets)
    }

    pub(crate) fn bundle(&self) -> Vec<u8> {
        serde_json::to_vec(&Bundle {
            files: self
                .assets
                .iter()
                .map(|(rel, data)| File {
                    rel: rel.clone(),
                    hex: hex(data),
                })
                .collect(),
        })
        .expect("serializable bundle")
    }

    pub(crate) fn summary(&self) -> serde_json::Value {
        serde_json::json!({"id":self.id(), "name": self.name(), "version":self.manifest.version,
            "permissions":self.manifest.permissions, "commands":self.commands(), "panels":self.panels(),
            "files":self.assets.len(), "bytes":self.assets.values().map(Vec::len).sum::<usize>()})
    }

    pub fn id(&self) -> &str {
        &self.manifest.id
    }
    pub fn name(&self) -> &str {
        self.manifest.name.trim()
    }
    pub fn commands(&self) -> &[Command] {
        &self.manifest.commands
    }
    pub fn panels(&self) -> &[Panel] {
        &self.manifest.panels
    }

    pub fn command_code(&self, id: &str) -> Option<&[u8]> {
        self.commands().iter().find(|command| command.id == id)?;
        Some(self.assets.get(self.manifest.code.as_ref()?)?)
    }

    pub fn panel_html(&self, id: &str) -> Option<&[u8]> {
        let panel = self.panels().iter().find(|panel| panel.id == id)?;
        Some(self.assets.get(&panel.file)?)
    }

    pub fn theme_css(&self) -> Option<&[u8]> {
        Some(self.assets.get(self.manifest.style.as_ref()?)?)
    }

    pub fn operation(&self, raw: &str) -> Option<PluginOperation> {
        if raw.len() > 8192 || !self.manifest.permissions.contains(&Permission::Commands) {
            return None;
        }
        let permits = |permission| self.manifest.permissions.contains(&permission);
        match serde_json::from_str(raw).ok()? {
            Request::Message { text }
                if !text.trim().is_empty()
                    && text.len() <= 1000
                    && !text.chars().any(char::is_control) =>
            {
                Some(PluginOperation::Message(text))
            }
            Request::ActiveTab {} if permits(Permission::Read) => Some(PluginOperation::ActiveTab),
            Request::OpenTab { url } if permits(Permission::Control) => {
                Some(PluginOperation::OpenTab(web_url(&url)?))
            }
            Request::NavigateTab { url } if permits(Permission::Control) => {
                Some(PluginOperation::NavigateTab(web_url(&url)?))
            }
            _ => None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum PluginAsset {
    Document,
    Bridge,
    Command,
    Invoke,
}

pub fn plugin_asset(origin: &str, command: bool, method: &str, url: &str) -> Option<PluginAsset> {
    if method != "GET" {
        return None;
    }
    match url.strip_prefix(origin)? {
        "panel.html" if !command => Some(PluginAsset::Document),
        "command.html" if command => Some(PluginAsset::Document),
        "bridge.js" if command => Some(PluginAsset::Bridge),
        "command.js" if command => Some(PluginAsset::Command),
        "invoke.js" if command => Some(PluginAsset::Invoke),
        _ => None,
    }
}
