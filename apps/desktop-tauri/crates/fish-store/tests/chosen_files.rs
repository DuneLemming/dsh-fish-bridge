use fish_store::read_chosen_files;
use std::{fs, path::PathBuf};

#[test]
fn reads_only_selected_files_and_preserves_order_and_bytes() {
    let root = tempfile::tempdir().unwrap();
    let first = root.path().join("first.txt");
    let second = root.path().join("second.bin");
    fs::write(&first, b"fictional fixture").unwrap();
    fs::write(&second, b"\0\x01\x02").unwrap();
    let inputs = read_chosen_files(&[second, first]).unwrap();
    assert_eq!(inputs.len(), 2);
    assert_eq!(inputs[0].name, "second.bin");
    assert_eq!(inputs[0].data, b"\0\x01\x02");
    assert_eq!(inputs[1].name, "first.txt");
    assert_eq!(inputs[1].data, b"fictional fixture");
}

#[test]
fn rejects_count_directories_missing_paths_and_size_limits() {
    let root = tempfile::tempdir().unwrap();
    assert_eq!(read_chosen_files(&[]).unwrap_err().code, "ATTACHMENT_LIMIT");
    assert_eq!(
        read_chosen_files(&vec![PathBuf::from("not-read"); 6])
            .unwrap_err()
            .code,
        "ATTACHMENT_LIMIT"
    );
    assert!(read_chosen_files(&[root.path().to_path_buf()]).is_err());
    assert!(read_chosen_files(&[root.path().join("missing")]).is_err());
    let huge = root.path().join("oversize.bin");
    fs::File::create(&huge)
        .unwrap()
        .set_len(25 * 1024 * 1024 + 1)
        .unwrap();
    assert_eq!(
        read_chosen_files(&[huge]).unwrap_err().code,
        "ATTACHMENT_TOO_LARGE"
    );
    let first = root.path().join("first.bin");
    let second = root.path().join("second.bin");
    fs::File::create(&first)
        .unwrap()
        .set_len(13 * 1024 * 1024)
        .unwrap();
    fs::File::create(&second)
        .unwrap()
        .set_len(13 * 1024 * 1024)
        .unwrap();
    assert_eq!(
        read_chosen_files(&[first, second]).unwrap_err().code,
        "ATTACHMENT_TOO_LARGE"
    );
}

#[test]
#[cfg(unix)]
fn portable_reader_rejects_symlinks() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("regular.txt");
    let alias = root.path().join("link.txt");
    fs::write(&file, b"fixture").unwrap();
    std::os::unix::fs::symlink(&file, &alias).unwrap();
    assert!(read_chosen_files(&[alias]).is_err());
}

#[test]
#[cfg(windows)]
fn windows_reader_rejects_writer_handles_devices_and_alternate_streams() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("regular.txt");
    fs::write(&file, b"fixture").unwrap();
    let writing = fs::OpenOptions::new()
        .write(true)
        .share_mode(7)
        .open(&file)
        .unwrap();
    // Existing FILE_WRITE_DATA is incompatible with our FILE_SHARE_READ-only open.
    assert!(read_chosen_files(std::slice::from_ref(&file)).is_err());
    drop(writing);
    assert_eq!(
        read_chosen_files(std::slice::from_ref(&file)).unwrap()[0].data,
        b"fixture"
    );
    assert!(read_chosen_files(&[PathBuf::from(r"\\.\NUL")]).is_err());
    assert!(read_chosen_files(&[root.path().join("regular.txt:stream")]).is_err());
    assert!(read_chosen_files(&[PathBuf::from("relative.txt")]).is_err());
}

#[test]
#[cfg(windows)]
fn windows_reader_rejects_reparse_point_when_symlink_privilege_is_available() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("regular.txt");
    let alias = root.path().join("link.txt");
    fs::write(&file, b"fixture").unwrap();
    match std::os::windows::fs::symlink_file(&file, &alias) {
        Ok(()) => assert!(read_chosen_files(&[alias]).is_err()),
        Err(error) if error.raw_os_error() == Some(1314) => {
            eprintln!("symlink creation requires Windows Developer Mode or SeCreateSymbolicLinkPrivilege; skipped fixture");
        }
        Err(error) => panic!("unexpected symlink fixture error: {error}"),
    }
}
