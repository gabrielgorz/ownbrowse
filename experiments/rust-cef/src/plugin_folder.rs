//! Read the native picker's selection once. Keep directory handles while walking
//! so replacing a pathname cannot redirect the read outside the selected folder.
use crate::declarative_plugins::{ApprovedPlugin, BYTE_LIMIT, valid_path};
use std::{collections::BTreeMap, fs::File, io::Read, path::Path};

const INVALID: &str = "Invalid plugin folder";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
struct Snapshot {
    files: BTreeMap<String, Vec<u8>>,
    total: usize,
    directories: usize,
}

impl Snapshot {
    fn dir(&mut self) -> Result<()> {
        self.directories += 1;
        if self.directories > 200 {
            Err(INVALID)
        } else {
            Ok(())
        }
    }

    fn add(&mut self, path: String, file: File, links: u64) -> Result<()> {
        let meta = file.metadata().map_err(|_| INVALID)?;
        if !meta.is_file()
            || links != 1
            || self.files.len() >= 200
            || meta.len() > (BYTE_LIMIT - self.total) as u64
        {
            return Err(INVALID);
        }
        let mut bytes = Vec::new();
        file.take(meta.len() + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID)?;
        if bytes.len() as u64 != meta.len() {
            return Err(INVALID);
        }
        self.total += bytes.len();
        if self.files.insert(path, bytes).is_some() {
            return Err(INVALID);
        }
        Ok(())
    }
}

fn child(prefix: &str, name: &str) -> Result<String> {
    let rel = if prefix.is_empty() {
        name.to_owned()
    } else {
        format!("{prefix}/{name}")
    };
    valid_path(&rel).then_some(rel).ok_or(INVALID)
}

#[cfg(unix)]
pub(crate) fn read(folder: &Path) -> Result<ApprovedPlugin> {
    use rustix::fs::{Dir, Mode, OFlags, open, openat};
    use std::os::unix::fs::MetadataExt;
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
    fn walk(snapshot: &mut Snapshot, dir: &File, prefix: &str, flags: OFlags) -> Result<()> {
        snapshot.dir()?;
        for entry in Dir::read_from(dir).map_err(|_| INVALID)? {
            let entry = entry.map_err(|_| INVALID)?;
            let name = entry.file_name().to_str().map_err(|_| INVALID)?;
            if matches!(name, "." | "..") {
                continue;
            }
            if !matches!(
                entry.file_type(),
                rustix::fs::FileType::Directory
                    | rustix::fs::FileType::RegularFile
                    | rustix::fs::FileType::Unknown
            ) {
                return Err(INVALID);
            }
            let rel = child(prefix, name)?;
            let file = File::from(openat(dir, name, flags, Mode::empty()).map_err(|_| INVALID)?);
            let meta = file.metadata().map_err(|_| INVALID)?;
            if meta.is_dir() {
                walk(snapshot, &file, &rel, flags)?;
            } else {
                snapshot.add(rel, file, meta.nlink())?;
            }
        }
        Ok(())
    }
    if !folder.is_absolute() || folder.parent().is_none() {
        return Err(INVALID);
    }
    let mut dir = open("/", flags | OFlags::DIRECTORY, Mode::empty()).map_err(|_| INVALID)?;
    for component in folder.components().skip(1) {
        let std::path::Component::Normal(name) = component else {
            return Err(INVALID);
        };
        dir = openat(&dir, name, flags | OFlags::DIRECTORY, Mode::empty()).map_err(|_| INVALID)?;
    }
    let mut snapshot = Snapshot::default();
    walk(&mut snapshot, &dir.into(), "", flags)?;
    ApprovedPlugin::from_assets(snapshot.files)
}

#[cfg(windows)]
pub(crate) fn read(folder: &Path) -> Result<ApprovedPlugin> {
    use std::os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    };
    use windows_sys::Win32::Storage::FileSystem::*;
    fn pinned(path: &Path) -> Result<File> {
        let file = File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
            .map_err(|_| INVALID)?;
        if file.metadata().map_err(|_| INVALID)?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT
            != 0
        {
            return Err(INVALID);
        }
        Ok(file)
    }
    fn walk(snapshot: &mut Snapshot, dir: &Path, prefix: &str) -> Result<()> {
        snapshot.dir()?;
        for entry in std::fs::read_dir(dir).map_err(|_| INVALID)? {
            let entry = entry.map_err(|_| INVALID)?;
            let rel = child(prefix, entry.file_name().to_str().ok_or(INVALID)?)?;
            let path = entry.path();
            let file = pinned(&path)?;
            if file.metadata().map_err(|_| INVALID)?.is_dir() {
                walk(snapshot, &path, &rel)?;
            } else {
                let mut info = std::mem::MaybeUninit::uninit();
                // The handle remains open through both metadata validation and the read.
                if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) }
                    == 0
                {
                    return Err(INVALID);
                }
                snapshot.add(
                    rel,
                    file,
                    unsafe { info.assume_init().nNumberOfLinks }.into(),
                )?;
            }
        }
        Ok(())
    }
    if !folder.is_absolute()
        || folder.parent().is_none()
        || folder
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(INVALID);
    }
    let mut ancestors: Vec<_> = folder.ancestors().collect();
    ancestors.reverse();
    let _handles: Vec<_> = ancestors.into_iter().map(pinned).collect::<Result<_>>()?;
    let mut snapshot = Snapshot::default();
    walk(&mut snapshot, folder, "")?;
    ApprovedPlugin::from_assets(snapshot.files)
}
