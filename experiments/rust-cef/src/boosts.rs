//! CSS-only boosts. The trusted caller must review the snapshot and exact origin
//! before approving, keep the seal key and store outside the proposal folder,
//! and call the CEF helper only for ordinary web tabs.
use cef::{CefString, Frame, ImplFrame};
use ring::hmac;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use url::Url;

const MAX_BOOSTS: usize = 30;
const MAX_FILE: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Proposal {
    name: String,
    sites: Vec<String>,
    css: String,
}

impl Proposal {
    pub fn new(name: &str, sites: &[impl AsRef<str>], css: &str) -> io::Result<Self> {
        let name = name.trim();
        if name.is_empty() || name.encode_utf16().count() > 40 || name.chars().any(char::is_control)
        {
            return Err(invalid("Invalid boost name"));
        }
        if !(1..=10).contains(&sites.len()) {
            return Err(invalid("Invalid boost site count"));
        }
        let mut cleaned = Vec::new();
        for site in sites {
            let site = site.as_ref().trim().to_ascii_lowercase();
            if !valid_site(&site) {
                return Err(invalid("Invalid boost site"));
            }
            if !cleaned.contains(&site) {
                cleaned.push(site);
            }
        }
        if css.len() > 80_000 || css.encode_utf16().count() > 20_000 || !local_css(css) {
            return Err(invalid("Invalid or unsupported boost CSS"));
        }
        Ok(Self {
            name: name.into(),
            sites: cleaned,
            css: css.into(),
        })
    }

    pub fn name(&self) -> &str {
        &self.name
    }
    fn for_host(&self, host: &str) -> bool {
        self.sites.iter().any(|s| matches(s, host))
    }

    fn stamp(&self) -> String {
        let digest =
            ring::digest::digest(&ring::digest::SHA256, &serde_json::to_vec(self).unwrap());
        digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn sites(&self) -> &[String] {
        &self.sites
    }
    pub fn css(&self) -> &str {
        &self.css
    }

    /// Load untrusted proposals without conferring approval. Malformed rows are ignored.
    pub fn read(path: &Path) -> io::Result<Vec<Self>> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Input {
            List(Vec<serde_json::Value>),
            Object { boosts: Vec<serde_json::Value> },
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| invalid("Invalid proposal file"))?;
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let text = if path.ends_with("agent/cef-config/boosts.json") {
            let root = parent
                .parent()
                .and_then(Path::parent)
                .ok_or_else(|| invalid("Missing profile root"))?;
            crate::customize::read_config(root, "boosts.json", MAX_FILE as usize)?
        } else {
            crate::customize::files::read(parent, &[name], MAX_FILE as usize)?
        };
        let rows = match serde_json::from_str(&text)? {
            Input::List(rows) | Input::Object { boosts: rows } => rows,
        };
        let mut proposals = Vec::<Self>::new();
        for row in rows.into_iter().take(MAX_BOOSTS * 2) {
            let Ok(row) = serde_json::from_value::<Self>(row) else {
                continue;
            };
            let Ok(proposal) = Self::new(&row.name, &row.sites, &row.css) else {
                continue;
            };
            if !proposals
                .iter()
                .any(|other| other.name.to_lowercase() == proposal.name.to_lowercase())
            {
                proposals.push(proposal);
                if proposals.len() == MAX_BOOSTS {
                    break;
                }
            }
        }
        Ok(proposals)
    }
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn read_bounded(path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_FILE + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_FILE {
        return Err(invalid("Boost file too large"));
    }
    Ok(bytes)
}

fn valid_site(site: &str) -> bool {
    if site == "localhost" || site.parse::<std::net::Ipv4Addr>().is_ok() {
        return true;
    }
    let domain = site.strip_prefix("*.").unwrap_or(site);
    let Some((_, tld)) = domain.rsplit_once('.') else {
        return false;
    };
    domain.len() <= 253
        && (2..=63).contains(&tld.len())
        && tld.bytes().all(|b| b.is_ascii_alphabetic())
        && domain.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn matches(site: &str, host: &str) -> bool {
    let host = host.strip_suffix('.').unwrap_or(host);
    if let Some(suffix) = site.strip_prefix('*') {
        host.strip_suffix(suffix)
            .is_some_and(|prefix| !prefix.is_empty())
    } else {
        host == site
    }
}

pub(crate) fn local_css(css: &str) -> bool {
    if css.trim().is_empty()
        || css
            .chars()
            .any(|c| c == '\\' || (c.is_control() && !matches!(c, '\t' | '\n' | '\r')))
    {
        return false;
    }
    // shortcut: allowlisted CSS functions and at-rules, extend only after checking
    // that new syntax cannot load resources or interpolate a network location.
    let lower = css.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let ident = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_') || b >= 128;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                let Some(end) = lower[i + 2..].find("*/") else {
                    return false;
                };
                i += end + 4;
                continue;
            }
            quote @ (b'\'' | b'"') => {
                i += 1;
                while i < bytes.len() && bytes[i] != quote {
                    if matches!(bytes[i], b'\n' | b'\r') {
                        return false;
                    }
                    i += 1;
                }
                if i == bytes.len() {
                    return false;
                }
            }
            b'@' => {
                let end = i + 1 + bytes[i + 1..].iter().take_while(|b| ident(**b)).count();
                if !matches!(
                    &lower[i + 1..end],
                    "media" | "supports" | "layer" | "container" | "keyframes"
                ) {
                    return false;
                }
            }
            b'(' => {
                let start = i - bytes[..i].iter().rev().take_while(|b| ident(**b)).count();
                if !matches!(
                    &lower[start..i],
                    "" | "var"
                        | "rgb"
                        | "rgba"
                        | "hsl"
                        | "hsla"
                        | "oklch"
                        | "color"
                        | "color-mix"
                        | "calc"
                        | "min"
                        | "max"
                        | "clamp"
                        | "linear-gradient"
                        | "radial-gradient"
                        | "conic-gradient"
                        | "repeating-linear-gradient"
                        | "translate"
                        | "translatex"
                        | "translatey"
                        | "rotate"
                        | "scale"
                        | "cubic-bezier"
                        | "repeat"
                        | "minmax"
                        | "is"
                        | "not"
                        | "has"
                        | "where"
                        | "nth-child"
                        | "nth-of-type"
                        | "selector"
                ) {
                    return false;
                }
            }
            b'<' => return false,
            _ => {}
        }
        i += 1;
    }
    true
}

fn web_url(input: &str) -> Option<Url> {
    let url = Url::parse(input).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.host_str().is_some()).then_some(url)
}

#[derive(Clone, Serialize, Deserialize)]
struct Approval {
    #[serde(default)]
    proposed: bool,
    origin: String,
    proposal: Proposal,
}

#[derive(Serialize, Deserialize)]
struct Sealed {
    payload: String,
    tag: Vec<u8>,
}

pub struct Store {
    path: PathBuf,
    key: hmac::Key,
    approved: Vec<Approval>,
    current: Vec<Proposal>,
    disabled: Option<Vec<String>>,
}

impl Store {
    pub(crate) fn profile(root: &Path) -> io::Result<Self> {
        use ring::rand::{SecureRandom, SystemRandom};
        let path = root.join("boosts-approved.json");
        let key_path = root.join("boosts-key");
        let key: [u8; 32] = match read_bounded(&key_path) {
            Ok(key) => key.try_into().map_err(|_| invalid("Invalid boost key"))?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if !matches!(fs::symlink_metadata(&path), Err(error) if error.kind() == io::ErrorKind::NotFound)
                {
                    return Err(invalid("Missing boost key"));
                }
                let mut key = [0; 32];
                SystemRandom::new()
                    .fill(&mut key)
                    .map_err(|_| invalid("Cannot generate boost key"))?;
                let mut file = tempfile::NamedTempFile::new_in(root)?;
                file.write_all(&key)?;
                file.as_file().sync_all()?;
                file.persist_noclobber(key_path)?;
                key
            }
            Err(error) => return Err(error),
        };
        let mut store = Self::open(&path, &key)?;
        if !crate::security::require_approval(root) {
            store.current = Self::proposals(root).unwrap_or_default();
            store.disabled = Some(
                match crate::customize::files::read(root, &["boosts-disabled.json"], 32768) {
                    Ok(text) => serde_json::from_str::<Vec<String>>(&text)?,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
                    Err(e) => return Err(e),
                },
            );
        }
        Ok(store)
    }

    pub fn open(path: &Path, key: &[u8; 32]) -> io::Result<Self> {
        let key = hmac::Key::new(hmac::HMAC_SHA256, key);
        let approved = match read_bounded(path) {
            Ok(bytes) => {
                let sealed: Sealed = serde_json::from_slice(&bytes)?;
                hmac::verify(&key, sealed.payload.as_bytes(), &sealed.tag)
                    .map_err(|_| invalid("Invalid boost seal"))?;
                let (version, approvals): (u8, Vec<Approval>) =
                    serde_json::from_str(&sealed.payload)?;
                if version != 1 || approvals.len() > MAX_BOOSTS {
                    return Err(invalid("Unsupported boost approval store"));
                }
                for entry in &approvals {
                    let p = &entry.proposal;
                    let url =
                        web_url(&entry.origin).ok_or_else(|| invalid("Invalid boost origin"))?;
                    if url.origin().ascii_serialization() != entry.origin
                        || !p
                            .sites
                            .iter()
                            .any(|site| matches(site, url.host_str().unwrap()))
                        || Proposal::new(&p.name, &p.sites, &p.css)? != *p
                    {
                        return Err(invalid("Invalid boost approval"));
                    }
                }
                approvals
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(error),
        };
        Ok(Self {
            path: path.into(),
            key,
            approved,
            current: Vec::new(),
            disabled: None,
        })
    }

    /// Only approve the immutable snapshot and origin shown by trusted UI.
    pub fn approve(&mut self, proposal: &Proposal, reviewed_url: &str) -> io::Result<()> {
        self.save_reviewed(proposal, reviewed_url, false)
    }

    fn proposals(root: &Path) -> io::Result<Vec<Proposal>> {
        match Proposal::read(&root.join("agent/cef-config/boosts.json")) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            result => result,
        }
    }

    pub(crate) fn review(&self, root: &Path, url: &str) -> io::Result<serde_json::Value> {
        let url = web_url(url).ok_or_else(|| invalid("Invalid boost origin"))?;
        let origin = url.origin().ascii_serialization();
        let proposed = Self::proposals(root);
        let invalid = proposed.is_err();
        let proposals = proposed.unwrap_or_default();
        let available=proposals.iter().filter(|p|p.for_host(url.host_str().unwrap()))
            .map(|p|serde_json::json!({"name":p.name,"sites":p.sites,"css":p.css,"stamp":p.stamp(),
            "enabled":self.disabled.as_ref().is_some_and(|off|!off.contains(&p.name.to_lowercase()))})).collect::<Vec<_>>();
        let approved = self
            .approved
            .iter()
            .filter(|a| a.origin == origin && (!a.proposed || self.disabled.is_none()))
            .map(|a| serde_json::json!({"name":a.proposal.name,"active":true}))
            .collect::<Vec<_>>();
        Ok(
            serde_json::json!({"origin":origin,"available":available,"approved":approved,"invalid":invalid,"automatic":self.disabled.is_some()}),
        )
    }

    pub(crate) fn toggle(
        &mut self,
        root: &Path,
        url: &str,
        stamp: &str,
        enabled: bool,
    ) -> io::Result<()> {
        let off = self
            .disabled
            .as_mut()
            .ok_or_else(|| invalid("Explicit approval required"))?;
        let url = web_url(url).ok_or_else(|| invalid("Invalid boost origin"))?;
        let proposals = Self::proposals(root)?;
        let name = proposals
            .iter()
            .find(|p| p.stamp() == stamp && p.for_host(url.host_str().unwrap()))
            .ok_or_else(|| invalid("Proposal changed; review again"))?
            .name
            .to_lowercase();
        let mut next = off.clone();
        next.retain(|value| value != &name);
        if !enabled {
            next.push(name);
        }
        if next.len() > 100 {
            return Err(invalid("Too many disabled boosts"));
        }
        let mut file = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(&mut file, &next)?;
        file.as_file().sync_all()?;
        file.persist(root.join("boosts-disabled.json"))?;
        *off = next;
        Ok(())
    }

    pub(crate) fn approve_review(&mut self, root: &Path, url: &str, stamp: &str) -> io::Result<()> {
        if self.disabled.is_some() {
            return Err(invalid("Use the automatic style toggle"));
        }
        let proposals = Self::proposals(root)?;
        let proposal = proposals
            .iter()
            .find(|p| p.stamp() == stamp)
            .ok_or_else(|| invalid("Proposal changed; review again"))?;
        self.save_reviewed(proposal, url, true)?;
        Ok(())
    }

    fn save_reviewed(
        &mut self,
        proposal: &Proposal,
        reviewed_url: &str,
        proposed: bool,
    ) -> io::Result<()> {
        let proposal = Proposal::new(&proposal.name, &proposal.sites, &proposal.css)?;
        let url = web_url(reviewed_url).ok_or_else(|| invalid("Invalid boost origin"))?;
        if !proposal
            .sites
            .iter()
            .any(|site| matches(site, url.host_str().unwrap()))
        {
            return Err(invalid("Origin does not match this boost"));
        }
        let origin = url.origin().ascii_serialization();
        let mut approved = self.without(proposal.name(), &origin);
        if approved.len() >= MAX_BOOSTS {
            return Err(invalid("Too many boost approvals"));
        }
        approved.push(Approval {
            origin,
            proposal,
            proposed,
        });
        self.save(approved)
    }

    pub fn revoke(&mut self, name: &str, url: &str) -> io::Result<()> {
        let url = web_url(url).ok_or_else(|| invalid("Invalid boost origin"))?;
        let approved = self.without(name, &url.origin().ascii_serialization());
        if approved.len() == self.approved.len() {
            return Ok(());
        }
        self.save(approved)
    }

    fn without(&self, name: &str, origin: &str) -> Vec<Approval> {
        let name = name.to_lowercase();
        self.approved
            .iter()
            .filter(|entry| entry.origin != origin || entry.proposal.name.to_lowercase() != name)
            .cloned()
            .collect()
    }

    fn save(&mut self, approved: Vec<Approval>) -> io::Result<()> {
        let payload = serde_json::to_string(&(1_u8, &approved))?;
        let tag = hmac::sign(&self.key, payload.as_bytes()).as_ref().to_vec();
        let parent = self
            .path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        fs::create_dir_all(parent)?;
        let mut temp = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer(&mut temp, &Sealed { payload, tag })?;
        temp.flush()?;
        temp.as_file().sync_all()?;
        temp.persist(&self.path).map_err(|error| error.error)?;
        self.approved = approved;
        Ok(())
    }

    pub fn css_for_url(&self, url: &str) -> String {
        let Some(url) = web_url(url) else {
            return String::new();
        };
        let origin = url.origin().ascii_serialization();
        let manual = self
            .approved
            .iter()
            .filter(|entry| entry.origin == origin && (!entry.proposed || self.disabled.is_none()))
            .map(|entry| entry.proposal.css());
        let proposed = self
            .current
            .iter()
            .filter(|p| {
                self.disabled
                    .as_ref()
                    .is_some_and(|off| !off.contains(&p.name.to_lowercase()))
                    && p.for_host(url.host_str().unwrap())
            })
            .map(Proposal::css);
        manual.chain(proposed).collect::<Vec<_>>().join("\n")
    }
}

/// Schedule CSS on a main frame. The fixed script rechecks the actual document
/// origin after CEF dispatch, as the frame can navigate before the script runs.
pub fn apply_main_frame(frame: &Frame, store: &Store) {
    refresh_frame(frame, Some(store));
}

pub(crate) fn refresh_frame(frame: &Frame, store: Option<&Store>) {
    if frame.is_main() == 0 {
        return;
    }
    let url = CefString::from(&frame.url()).to_string();
    let Some(parsed) = web_url(&url) else { return };
    let css = store.map(|s| s.css_for_url(&url)).unwrap_or_default();
    let script = application_script(&parsed.origin().ascii_serialization(), &css);
    frame.execute_java_script(Some(&script.as_str().into()), None, 1);
}

fn application_script(origin: &str, css: &str) -> String {
    let origin = serde_json::to_string(origin).unwrap();
    let css = serde_json::to_string(css).unwrap();
    format!(
        r#"(() => {{
        const expected = {origin};
        if (this !== this.top || this.location.origin !== expected || this.origin !== expected) return;
        const css = {css};
        const id = "ownbrowse-approved-boost-css";
        const document = this.document;
        let style = document.getElementById(id);
        if (style && style.localName !== "style") return;
        if (!css) {{ style?.remove(); return; }}
        if (!style) {{
            style = document.createElement("style");
            style.id = id;
            (document.head || document.documentElement).append(style);
        }}
        style.textContent = css;
    }})();"#
    )
}

#[cfg(test)]
mod reviewed_proposal_tests {
    use super::*;
    #[test]
    fn automatic_css_matches_sites_respects_off_and_never_grants_a_strict_approval() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let config = root.join("agent/cef-config");
        fs::create_dir_all(&config).unwrap();
        fs::write(
            config.join("boosts.json"),
            r#"[{"name":"Reading","sites":["example.test"],"css":"body {color: red}"}]"#,
        )
        .unwrap();
        let url = "https://example.test/page";
        let mut store = Store::profile(root).unwrap();
        let stamp = store.review(root, url).unwrap()["available"][0]["stamp"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(store.css_for_url(url), "body {color: red}");
        assert!(store.css_for_url("https://another.test").is_empty());
        assert!(store.css_for_url("ownbrowse://shell/index.html").is_empty());
        store.toggle(root, url, &stamp, false).unwrap();
        assert!(Store::profile(root).unwrap().css_for_url(url).is_empty());
        store.toggle(root, url, &stamp, true).unwrap();
        crate::security::set(root, true).unwrap();
        let mut strict = Store::profile(root).unwrap();
        assert!(strict.css_for_url(url).is_empty());
        assert!(strict.toggle(root, url, &stamp, true).is_err());
        assert!(
            strict.review(root, url).unwrap()["approved"]
                .as_array()
                .unwrap()
                .is_empty()
        );
    }
    #[test]
    fn approved_snapshot_matches_the_reviewed_config_and_one_exact_origin() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let config = root.join("agent/cef-config");
        fs::create_dir_all(&config).unwrap();
        let path = config.join("boosts.json");
        let initial =
            r#"[{"name":"Reading","sites":["*.example.test"],"css":"body {color: red}"}]"#;
        fs::write(&path, initial).unwrap();
        let url = "https://one.example.test:8443/page";
        crate::security::set(root, true).unwrap();
        let mut store = Store::profile(root).unwrap();
        let stamp = store.review(root, url).unwrap()["available"][0]["stamp"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(store.css_for_url(url).is_empty());
        fs::write(&path, initial.replace("red", "blue")).unwrap();
        assert!(store.approve_review(root, url, &stamp).is_err());
        fs::write(&path, initial).unwrap();
        assert!(
            store
                .approve_review(root, "https://other.test", &stamp)
                .is_err()
        );
        store.approve_review(root, url, &stamp).unwrap();
        assert_eq!(store.css_for_url(url), "body {color: red}");
        assert!(
            store
                .css_for_url("https://two.example.test:8443/page")
                .is_empty()
        );
        fs::write(&path, "{").unwrap();
        let mut store = Store::profile(root).unwrap();
        assert_eq!(store.css_for_url(url), "body {color: red}");
        assert_eq!(
            store.review(root, url).unwrap()["approved"][0]["active"],
            true
        );
        store.revoke("Reading", url).unwrap();
        assert_eq!(
            store.review(root, url).unwrap()["approved"],
            serde_json::json!([])
        );
    }
}
