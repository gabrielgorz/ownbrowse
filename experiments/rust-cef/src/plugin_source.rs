//! Anonymous HTTPS transport. Read only plain blobs, never check out a worktree.
use crate::declarative_plugins::{ApprovedPlugin, BYTE_LIMIT, valid_path};
use std::{
    collections::BTreeMap,
    io::{Read, Seek},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};
use url::Url;

type Result<T> = std::result::Result<T, &'static str>;
const BAD_ORIGIN: &str = "Enter an HTTPS Git repository URL without credentials.";
const DOWNLOAD: &str = "Could not fetch the public Git repository.";
const BAD_TREE: &str = "Git repository contains unsupported plugin files.";

pub(crate) fn origin(raw: &str) -> Result<String> {
    let raw = raw.trim_matches(' ');
    let (authority, path) = raw
        .strip_prefix("https://")
        .and_then(|value| value.split_once('/'))
        .ok_or(BAD_ORIGIN)?;
    if raw.len() > 2048
        || authority.is_empty()
        || !authority
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b))
        || !path.split('/').all(|p| {
            !p.is_empty()
                && !matches!(p, "." | "..")
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return Err(BAD_ORIGIN);
    }
    let url = Url::parse(raw).map_err(|_| BAD_ORIGIN)?;
    if !url.has_host() || url.path().strip_prefix('/') != Some(path) {
        return Err(BAD_ORIGIN);
    }
    Ok(url.into())
}

fn snapshot(
    tree: &[u8],
    mut blob: impl FnMut(&str, usize) -> Result<Vec<u8>>,
) -> Result<ApprovedPlugin> {
    let tree = std::str::from_utf8(tree).map_err(|_| BAD_TREE)?;
    let entries = tree.strip_suffix('\0').ok_or(BAD_TREE)?;
    let mut files = BTreeMap::new();
    let mut remaining = BYTE_LIMIT;
    for entry in entries.split('\0') {
        let (info, path) = entry.split_once('\t').ok_or(BAD_TREE)?;
        let mut fields = info.split_ascii_whitespace();
        if files.len() >= 200
            || !valid_path(path)
            || !matches!(fields.next(), Some("100644" | "100755"))
            || fields.next() != Some("blob")
        {
            return Err(BAD_TREE);
        }
        let oid = fields
            .next()
            .filter(|oid| {
                matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit())
            })
            .ok_or(BAD_TREE)?;
        let size: usize = fields.next().and_then(|s| s.parse().ok()).ok_or(BAD_TREE)?;
        if fields.next().is_some() || size > remaining {
            return Err(BAD_TREE);
        }
        let bytes = blob(oid, size)?;
        if bytes.len() != size || files.insert(path.to_owned(), bytes).is_some() {
            return Err(BAD_TREE);
        }
        remaining -= size;
    }
    ApprovedPlugin::from_assets(files)
}

fn git_path() -> Result<PathBuf> {
    #[cfg(not(windows))]
    let candidates = [PathBuf::from("/usr/bin/git")];
    #[cfg(windows)]
    let candidates = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|folder| PathBuf::from(folder).join("Git/cmd/git.exe"));
    candidates
        .into_iter()
        .find(|p| p.is_absolute() && p.is_file())
        .ok_or("Git is not installed in a supported location.")
}

fn command(git: &Path, staging: &Path) -> Command {
    let mut cmd = Command::new(git);
    cmd.current_dir(staging)
        .env_clear()
        .env("HOME", staging)
        .env("USERPROFILE", staging)
        .env("XDG_CONFIG_HOME", staging)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", staging.join("empty-config"))
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.https.allow=always",
            "-c",
            "http.followRedirects=false",
            "-c",
            "http.sslVerify=true",
            "-c",
            "http.lowSpeedLimit=1",
            "-c",
            "http.lowSpeedTime=10",
            "-c",
            "credential.helper=",
            "-c",
            "fetch.fsckObjects=true",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") {
        cmd.env("SystemRoot", root);
    }
    cmd
}

struct Runner<'a> {
    git: PathBuf,
    staging: &'a Path,
    deadline: Instant,
}

impl Runner<'_> {
    fn run(&self, args: &[&str], limit: usize) -> Result<Vec<u8>> {
        let mut out = tempfile::tempfile_in(self.staging).map_err(|_| DOWNLOAD)?;
        let mut child = command(&self.git, self.staging)
            .args(args)
            .stdout(out.try_clone().map_err(|_| DOWNLOAD)?)
            .spawn()
            .map_err(|_| DOWNLOAD)?;
        loop {
            if Instant::now() >= self.deadline
                || !out.metadata().is_ok_and(|m| m.len() <= limit as u64)
            {
                break;
            }
            match child.try_wait() {
                Ok(Some(status)) if status.success() => {
                    out.rewind().map_err(|_| DOWNLOAD)?;
                    let mut bytes = Vec::new();
                    out.take(limit as u64 + 1)
                        .read_to_end(&mut bytes)
                        .map_err(|_| DOWNLOAD)?;
                    return (bytes.len() <= limit).then_some(bytes).ok_or(DOWNLOAD);
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(5)),
                _ => break,
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        Err(DOWNLOAD)
    }
}

fn fetch_with(
    url: &str,
    mut run: impl FnMut(&[&str], usize) -> Result<Vec<u8>>,
) -> Result<ApprovedPlugin> {
    let url = origin(url)?;
    run(
        &[
            "clone",
            "--bare",
            "--depth=1",
            "--single-branch",
            "--no-tags",
            "--no-local",
            "--template=",
            "--quiet",
            "--",
            &url,
            "repo",
        ],
        0,
    )?;
    let tree = run(&["--git-dir=repo", "ls-tree", "-rlz", "HEAD"], 48 * 1024)?;
    snapshot(&tree, |oid, size| {
        run(&["--git-dir=repo", "cat-file", "blob", oid], size)
    })
}

pub(crate) fn fetch(url: &str) -> Result<ApprovedPlugin> {
    // A canceled review can leave its anonymous transport winding down.
    static FETCH: Mutex<()> = Mutex::new(());
    let _fetch = FETCH.try_lock().map_err(|_| DOWNLOAD)?;
    let staging = tempfile::tempdir().map_err(|_| DOWNLOAD)?;
    let runner = Runner {
        git: git_path()?,
        staging: staging.path(),
        deadline: Instant::now() + Duration::from_secs(30),
    };
    fetch_with(url, |args, limit| runner.run(args, limit))
}

#[cfg(test)]
pub(crate) fn mock_fetch(url: &str, version: &str, css: &[u8]) -> Result<ApprovedPlugin> {
    let manifest = format!(
        r#"{{"api":0,"id":"theme","name":"Theme","version":"{version}","permissions":["interface.style"],"style":"theme.css"}}"#
    );
    let m = "a".repeat(40);
    let c = "b".repeat(40);
    fetch_with(url, |args, limit| match args {
        [
            "clone",
            "--bare",
            "--depth=1",
            "--single-branch",
            "--no-tags",
            "--no-local",
            "--template=",
            "--quiet",
            "--",
            origin,
            "repo",
        ] => {
            assert_eq!(*origin, url);
            assert_eq!(limit, 0);
            Ok(Vec::new())
        }
        ["--git-dir=repo", "ls-tree", "-rlz", "HEAD"] => Ok(format!(
            concat!(
                "100644 blob {} {}\tplugin.json\0",
                "100644 blob {} {}\ttheme.css\0"
            ),
            m,
            manifest.len(),
            c,
            css.len()
        )
        .into_bytes()),
        ["--git-dir=repo", "cat-file", "blob", oid] if *oid == m => {
            assert_eq!(limit, manifest.len());
            Ok(manifest.as_bytes().to_vec())
        }
        ["--git-dir=repo", "cat-file", "blob", oid] if *oid == c => {
            assert_eq!(limit, css.len());
            Ok(css.to_vec())
        }
        _ => panic!("unexpected Git command"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_origin_rejects_credentials_and_ambiguous_paths() {
        assert_eq!(
            origin("https://EXAMPLE.test:443/team/example.git").unwrap(),
            "https://example.test/team/example.git"
        );
        for invalid in [
            "http://example.test/repo",
            "file:///tmp/repo",
            "git@example.test:repo",
            "https://name:secret@example.test/repo",
            "https://@example.test/repo",
            "https://example.test/repo?token=secret",
            "https://example.test/repo#ref",
            "https://example.test/a/../repo",
            "https://example.test/a/%2e%2e/repo",
            "https://example.test//repo",
            "https://example.test/",
            "https:///repo",
        ] {
            assert!(origin(invalid).is_err());
        }
    }

    #[test]
    fn git_runs_without_user_configuration_or_credential_channels() {
        let staging = tempfile::tempdir().unwrap();
        let git = staging.path().join("git");
        let cmd = command(&git, staging.path());
        let envs = cmd.get_envs().collect::<BTreeMap<_, _>>();
        for key in ["HOME", "USERPROFILE", "XDG_CONFIG_HOME"] {
            assert_eq!(
                envs.get(std::ffi::OsStr::new(key)),
                Some(&Some(staging.path().as_os_str()))
            );
        }
        let args = cmd
            .get_args()
            .map(|arg| arg.to_str().unwrap())
            .collect::<Vec<_>>();
        for arg in [
            "protocol.allow=never",
            "protocol.https.allow=always",
            "http.followRedirects=false",
            "http.sslVerify=true",
            "credential.helper=",
        ] {
            assert!(args.contains(&arg));
        }
        assert!(matches!(
            fetch_with("https://example.test/repo", |_, _| Err(DOWNLOAD)),
            Err(DOWNLOAD)
        ));
        assert!(matches!(
            fetch_with("file:///repo", |_, _| unreachable!()),
            Err(BAD_ORIGIN)
        ));
    }

    #[test]
    fn rejects_tree_entries_that_cannot_be_plain_plugin_bytes() {
        let oid = "a".repeat(40);
        for entry in [
            format!("120000 blob {oid} 4\tlink\0"),
            format!("160000 commit {oid} -\tmodule\0"),
            format!("100644 blob {oid} 9999999\tlarge\0"),
            format!("100644 blob {oid} 4\t../outside\0"),
        ] {
            assert!(snapshot(entry.as_bytes(), |_, _| unreachable!()).is_err());
        }
    }
}
