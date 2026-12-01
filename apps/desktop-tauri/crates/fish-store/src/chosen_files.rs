//! Native dialog files only. This module is not an IPC path-opening API.
use fish_core::{AttachmentInput, Result};
use std::path::PathBuf;

/// Read a native file-dialog selection. Windows holds no-follow read handles
/// without write/delete sharing and verifies file IDs, length and mtime before
/// and after reading. Non-Windows keeps the core's no-follow portable reader.
pub fn read_chosen_files(paths: &[PathBuf]) -> Result<Vec<AttachmentInput>> {
    #[cfg(windows)]
    {
        windows::read_files(paths)
    }
    #[cfg(not(windows))]
    {
        fish_core::read_chosen_files(paths)
    }
}

#[cfg(any(windows, test))]
#[derive(Debug, Clone, PartialEq, Eq)]
struct Snapshot {
    volume: u64,
    file_id: [u8; 16],
    length: u64,
    modified: u64,
}

#[cfg(windows)]
mod windows {
    use super::*;
    use fish_core::{contract::ATTACHMENT_LIMIT, ClientError};
    use std::{
        fs::File,
        io::Read,
        os::windows::{
            ffi::OsStrExt,
            io::{AsRawHandle, FromRawHandle},
        },
        path::{Component, Path, Prefix},
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        Storage::FileSystem::{
            CreateFileW, FileIdInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
            GetFileType, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DEVICE,
            FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_FLAG_SEQUENTIAL_SCAN, FILE_GENERIC_READ, FILE_ID_INFO, FILE_SHARE_READ,
            FILE_TYPE_DISK, OPEN_EXISTING,
        },
    };

    fn invalid() -> ClientError {
        ClientError::new("ATTACHMENT_INVALID")
    }
    fn changed() -> ClientError {
        ClientError::new("ATTACHMENT_CHANGED")
    }

    fn name(path: &Path) -> Result<String> {
        if !path.is_absolute()
            || path.components().any(|part| match part {
                Component::ParentDir => true,
                Component::Prefix(p) => {
                    matches!(p.kind(), Prefix::DeviceNS(_) | Prefix::Verbatim(_))
                }
                _ => false,
            })
        {
            return Err(invalid());
        }
        let name = path
            .file_name()
            .and_then(|x| x.to_str())
            .ok_or_else(invalid)?;
        // Reject alternate data streams and Win32 normalized aliases. No secret
        // paths or path segments are returned in errors or AttachmentInput.
        if name.is_empty()
            || name.encode_utf16().count() > 512
            || name.ends_with(['.', ' '])
            || name
                .chars()
                .any(|c| c == ':' || c == '/' || c == '\\' || c.is_ascii_control())
        {
            return Err(invalid());
        }
        Ok(name.to_string())
    }

    fn open(path: &Path) -> Result<File> {
        let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        if wide.contains(&0) {
            return Err(invalid());
        }
        wide.push(0);
        // No FILE_SHARE_WRITE or FILE_SHARE_DELETE: a selected file being
        // written/replaced is rejected rather than read from an unstable view.
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_GENERIC_READ,
                FILE_SHARE_READ,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN,
                null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(invalid());
        }
        // Ownership transfers exactly once; File closes even on an error path.
        Ok(unsafe { File::from_raw_handle(handle) })
    }

    fn inspect(file: &File) -> Result<Snapshot> {
        let handle = file.as_raw_handle();
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        let mut id = FILE_ID_INFO::default();
        let ok = unsafe {
            GetFileType(handle) == FILE_TYPE_DISK
                && GetFileInformationByHandle(handle, &mut info) != 0
                && GetFileInformationByHandleEx(
                    handle,
                    FileIdInfo,
                    (&mut id as *mut FILE_ID_INFO).cast(),
                    std::mem::size_of::<FILE_ID_INFO>() as u32,
                ) != 0
        };
        if !ok
            || info.dwFileAttributes
                & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_DEVICE | FILE_ATTRIBUTE_REPARSE_POINT)
                != 0
        {
            return Err(invalid());
        }
        // Fail closed if this filesystem cannot provide an actual FileId. Do
        // not substitute creation/modified timestamps as identity evidence.
        Ok(Snapshot {
            volume: id.VolumeSerialNumber,
            file_id: id.FileId.Identifier,
            length: ((info.nFileSizeHigh as u64) << 32) | info.nFileSizeLow as u64,
            modified: ((info.ftLastWriteTime.dwHighDateTime as u64) << 32)
                | info.ftLastWriteTime.dwLowDateTime as u64,
        })
    }

    pub(super) fn read_files(paths: &[PathBuf]) -> Result<Vec<AttachmentInput>> {
        if paths.is_empty() || paths.len() > 5 {
            return Err(ClientError::new("ATTACHMENT_LIMIT"));
        }
        let mut output = Vec::with_capacity(paths.len());
        let mut total = 0u64;
        for path in paths {
            let name = name(path)?;
            let mut file = open(path)?;
            let before = inspect(&file)?;
            total = total
                .checked_add(before.length)
                .ok_or_else(|| ClientError::new("ATTACHMENT_TOO_LARGE"))?;
            if before.length > ATTACHMENT_LIMIT as u64 || total > ATTACHMENT_LIMIT as u64 {
                return Err(ClientError::new("ATTACHMENT_TOO_LARGE"));
            }
            // Reopening also catches a parent directory/reparse target being
            // switched after native selection while our original handle lives.
            if inspect(&open(path).map_err(|_| changed())?)? != before {
                return Err(changed());
            }
            let mut data = Vec::with_capacity(before.length as usize);
            let mut buffer = [0u8; 64 * 1024];
            loop {
                let n = file.read(&mut buffer).map_err(|_| invalid())?;
                if n == 0 {
                    break;
                }
                if data.len() + n > before.length as usize || data.len() + n > ATTACHMENT_LIMIT {
                    return Err(changed());
                }
                data.extend_from_slice(&buffer[..n]);
            }
            let after = inspect(&file)?;
            let by_path = inspect(&open(path).map_err(|_| changed())?)?;
            if before != after || before != by_path || data.len() as u64 != before.length {
                return Err(changed());
            }
            output.push(AttachmentInput::new(name, data));
        }
        Ok(output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_times_and_size_do_not_hide_changed_file_identity() {
        let before = Snapshot {
            volume: 7,
            file_id: [1; 16],
            length: 100,
            modified: 99,
        };
        let mut after = before.clone();
        after.file_id[12] = 2;
        assert_ne!(before, after);
        after = before.clone();
        after.volume = 8;
        assert_ne!(before, after);
        after = before.clone();
        after.length = 101;
        assert_ne!(before, after);
        after = before.clone();
        after.modified = 100;
        assert_ne!(before, after);
    }
}
