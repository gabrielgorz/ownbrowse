use super::*;
const MANAGED: &[&str] = &[
    "settings.json",
    "keys.json",
    "style.css",
    "my-instructions.md",
    "terminals.json",
    "terminais.json",
    "boosts.json",
    "interface",
    "plugins",
    "my-plugins",
    "logo.svg",
    "logo.png",
    "icon.png",
];

fn check(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.is_dir() {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            if entry.file_name() == ".removed" {
                return Err(io::Error::other("Unmanaged directory in customization"));
            }
            check(&entry.path())?;
        }
    } else if !meta.is_file() {
        return Err(io::Error::other("Unsupported customization entry"));
    }
    Ok(())
}

// Record exact source/destination pairs before changing anything. Unknown user files and removed plugins stay in place.
fn moves(
    config: &Path,
    prefs: &Path,
    other: &Path,
    other_prefs: &Path,
) -> io::Result<Vec<(PathBuf, PathBuf)>> {
    let mut entries = Vec::new();
    for &name in MANAGED {
        let path = config.join(name);
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        };
        if ["interface", "plugins", "my-plugins"].contains(&name) != meta.is_dir() {
            return Err(io::Error::other("Invalid customization entry"));
        }
        if name == "plugins" {
            crate::private_dir(&other.join(name))?;
            for entry in fs::read_dir(path)? {
                let entry = entry?;
                if entry.file_name() == ".removed" {
                    continue;
                }
                check(&entry.path())?;
                entries.push((entry.path(), other.join(name).join(entry.file_name())));
            }
        } else {
            check(&path)?;
            entries.push((path, other.join(name)));
        }
    }
    match fs::symlink_metadata(prefs) {
        Ok(m) if m.is_file() => entries.push((prefs.into(), other_prefs.into())),
        Ok(_) => return Err(io::Error::other("Expected regular preferences file")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e),
    }
    Ok(entries)
}

fn transact(
    entries: &[(PathBuf, PathBuf)],
    finish: impl FnOnce() -> io::Result<()>,
) -> io::Result<()> {
    fn move_to(src: &Path, dst: &Path) -> io::Result<()> {
        match fs::symlink_metadata(dst) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => fs::rename(src, dst),
            Err(e) => Err(e),
            Ok(_) => Err(io::Error::other("Customization changed during restore")),
        }
    }
    let mut moved = 0;
    let result = (|| {
        for (src, dst) in entries {
            move_to(src, dst)?;
            moved += 1;
        }
        finish()
    })();
    if result.is_err() {
        for (src, dst) in entries[..moved].iter().rev() {
            move_to(dst, src)?;
        }
    }
    result
}

pub(super) fn reset(root: &Path, backup: &Path) -> io::Result<()> {
    let live = super::config(root)?;
    let old = backup.join("cef-config");
    let stage = tempfile::tempdir_in(backup)?;
    let next = stage.path().join("cef-config");
    crate::private_dir(&old)?;
    crate::private_dir(&next)?;
    let keep_update = super::read_config(root, "settings.json", 32768)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|settings| settings["check_updates"].as_bool());
    let settings = keep_update.map_or_else(
        || serde_json::json!({}),
        |v| serde_json::json!({"check_updates":v}),
    );
    for (name, text) in [
        ("keys.json", keys::DEFAULT),
        ("style.css", ""),
        ("boosts.json", "[]"),
        ("settings.json", &settings.to_string()),
    ] {
        fs::write(next.join(name), text)?;
    }
    let mut default = serde_json::to_value(crate::preferences::Preferences::default())?;
    let previous = files::read(root, &["preferences.json"], 64 * 1024).ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
    if let Some(enabled) = previous.and_then(|p| p["check_updates"].as_bool()) {
        default["check_updates"] = enabled.into();
    }
    fs::write(
        stage.path().join("preferences.json"),
        serde_json::to_vec(&default)?,
    )?;
    let mut entries = moves(
        &live,
        &root.join("preferences.json"),
        &old,
        &backup.join("preferences.json"),
    )?;
    entries.extend(moves(
        &next,
        &stage.path().join("preferences.json"),
        &live,
        &root.join("preferences.json"),
    )?);
    transact(&entries, || fs::write(backup.join("complete"), b"1"))
}

pub(super) fn undo(root: &Path, backup: &Path) -> io::Result<()> {
    let live = super::config(root)?;
    let after = tempfile::Builder::new()
        .prefix("after-reset-")
        .tempdir_in(backup)?
        .keep();
    let saved = after.join("cef-config");
    crate::private_dir(&saved)?;
    let mut entries = moves(
        &live,
        &root.join("preferences.json"),
        &saved,
        &after.join("preferences.json"),
    )?;
    entries.extend(moves(
        &backup.join("cef-config"),
        &backup.join("preferences.json"),
        &live,
        &root.join("preferences.json"),
    )?);
    transact(&entries, || fs::remove_file(backup.join("complete")))
}
