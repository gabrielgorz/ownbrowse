// Only fixed relative names are passed by this module. Pin ancestors while opening
// user-editable assets so a link or replacement directory cannot redirect the read.
use std::{
    fs::File,
    io::{self, Read},
    path::Path,
};

#[cfg(unix)]
fn open(root: &Path, parts: &[&str]) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, open, openat};
    use std::os::unix::fs::MetadataExt;
    let flags = OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK | OFlags::RDONLY;
    let (name, dirs) = parts.split_last().unwrap();
    let mut dir = open(root, flags | OFlags::DIRECTORY, Mode::empty())?;
    for part in dirs {
        dir = openat(&dir, *part, flags | OFlags::DIRECTORY, Mode::empty())?;
    }
    let file = File::from(openat(&dir, *name, flags, Mode::empty())?);
    if file.metadata()?.nlink() != 1 {
        return Err(io::Error::other("Linked customization file"));
    }
    Ok(file)
}

#[cfg(windows)]
fn open(root: &Path, parts: &[&str]) -> io::Result<File> {
    use std::os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    };
    use windows_sys::Win32::Storage::FileSystem::*;
    let mut path = root.to_owned();
    let mut pinned = Vec::new();
    for part in parts {
        path.push(part);
        let file = File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(&path)?;
        if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::other("Linked customization path"));
        }
        pinned.push(file);
    }
    let file = pinned.pop().unwrap();
    let mut info = std::mem::MaybeUninit::uninit();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if unsafe { info.assume_init().nNumberOfLinks } != 1 {
        return Err(io::Error::other("Linked customization file"));
    }
    Ok(file)
}

pub(crate) fn read(root: &Path, parts: &[&str], limit: usize) -> io::Result<String> {
    String::from_utf8(read_bytes(root, parts, limit)?)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

pub(crate) fn read_bytes(root: &Path, parts: &[&str], limit: usize) -> io::Result<Vec<u8>> {
    let file = open(root, parts)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > limit as u64 {
        return Err(io::Error::other("Invalid customization file"));
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::other("Customization file too large"));
    }
    Ok(bytes)
}
