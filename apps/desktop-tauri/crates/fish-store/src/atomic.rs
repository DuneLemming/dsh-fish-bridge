use fish_core::{ClientError, Result};
use serde::Serialize;
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

pub(crate) const MAX_JSON: u64 = 4 * 1024 * 1024;

pub(crate) fn read_json(path: &Path) -> Result<Option<serde_json::Value>> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(ClientError::new("STORAGE_READ_FAILED")),
    };
    if !file
        .metadata()
        .map_err(|_| ClientError::new("STORAGE_READ_FAILED"))?
        .is_file()
    {
        return Err(ClientError::new("STORAGE_INVALID"));
    }
    let mut content = Vec::new();
    file.take(MAX_JSON + 1)
        .read_to_end(&mut content)
        .map_err(|_| ClientError::new("STORAGE_READ_FAILED"))?;
    if content.len() as u64 > MAX_JSON {
        return Err(ClientError::new("STORAGE_TOO_LARGE"));
    }
    serde_json::from_slice(&content)
        .map(Some)
        .map_err(|_| ClientError::new("STORAGE_INVALID"))
}

pub(crate) fn prepare_directory(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(path)
        .map_err(|_| ClientError::new("STORAGE_WRITE_FAILED"))
}

pub(crate) fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    write_json_with(path, value, replace)
}

fn write_json_with<T: Serialize>(
    path: &Path,
    value: &T,
    commit: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> Result<()> {
    let bytes = serde_json::to_vec(value).map_err(|_| ClientError::new("STORAGE_INVALID"))?;
    if bytes.len() as u64 > MAX_JSON {
        return Err(ClientError::new("STORAGE_TOO_LARGE"));
    }
    write_bytes_with(path, &bytes, commit)
}

pub(crate) fn write_bytes(path: &Path, bytes: &[u8]) -> Result<()> {
    write_bytes_with(path, bytes, replace)
}

fn write_bytes_with(
    path: &Path,
    bytes: &[u8],
    commit: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| ClientError::new("STORAGE_WRITE_FAILED"))?;
    prepare_directory(parent)?;
    // Unique, create_new, same-volume file. tempfile defaults to mode 0600 on Unix.
    let mut tmp = tempfile::Builder::new()
        .prefix(".fish-write-")
        .tempfile_in(parent)
        .map_err(|_| ClientError::new("STORAGE_WRITE_FAILED"))?;
    tmp.write_all(bytes)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|_| ClientError::new("STORAGE_WRITE_FAILED"))?;
    // Close the handle before Windows rename.
    let temp_path = tmp.into_temp_path();
    // Never unlink the destination to "help" a failed rename. Until commit the
    // prior destination stays intact. TempPath removes only our unique temp file.
    commit(&temp_path, path).map_err(|_| ClientError::new("STORAGE_WRITE_FAILED"))?;
    Ok(())
}

#[cfg(not(windows))]
fn replace(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::rename(from, to)?;
    #[cfg(unix)]
    fs::File::open(to.parent().ok_or(std::io::ErrorKind::InvalidInput)?)?.sync_all()?;
    Ok(())
}

#[cfg(windows)]
fn replace(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    fn wide(path: &Path) -> std::io::Result<Vec<u16>> {
        let mut result: Vec<u16> = path.as_os_str().encode_wide().collect();
        if result.contains(&0) {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        result.push(0);
        Ok(result)
    }
    let source = wide(from)?;
    let dest = wide(to)?;
    // Same-directory move; no COPY_ALLOWED and no delete-before-rename gap.
    // Sharing/antivirus errors are returned with the original target untouched.
    let ok = unsafe {
        MoveFileExW(
            source.as_ptr(),
            dest.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_commit_keeps_old_bytes_and_cleans_own_temp() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("preferences.json");
        fs::write(&path, b"original bytes").unwrap();
        let error = write_json_with(&path, &serde_json::json!({"version":2}), |_, _| {
            Err(std::io::ErrorKind::PermissionDenied.into())
        })
        .unwrap_err();
        assert_eq!(error.code, "STORAGE_WRITE_FAILED");
        assert_eq!(fs::read(&path).unwrap(), b"original bytes");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
