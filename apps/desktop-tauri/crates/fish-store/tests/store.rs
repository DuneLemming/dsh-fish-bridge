use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use fish_store::{cipher::Cipher, ClientError, Result, Store};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

const URL: &str = "https://api.example.test/fish/v1/";
const OTHER: &str = "https://other.example.test/";
const KEY: &str = "fictional-key-for-tests-only";
const PENDING: &str = "2fa23a8d-7ce0-4c29-9d32-385b98c5989e";

// A deterministic test adapter backed by an in-memory token map, not an
// encryption implementation or a production fallback. Files never hold keys.
#[derive(Default)]
struct MockCipher {
    values: Mutex<Vec<Vec<u8>>>,
    fail_protect: bool,
    fail_unprotect: bool,
}
impl Cipher for MockCipher {
    fn protect(&self, value: &[u8]) -> Result<Vec<u8>> {
        if self.fail_protect {
            return Err(ClientError::new("ENCRYPTION_FAILED"));
        }
        let mut values = self.values.lock().unwrap();
        values.push(value.to_vec());
        Ok(format!("mock-token-{}", values.len()).into_bytes())
    }
    fn unprotect(&self, token: &[u8]) -> Result<Vec<u8>> {
        if self.fail_unprotect {
            return Err(ClientError::new("DECRYPTION_FAILED"));
        }
        let index = std::str::from_utf8(token)
            .ok()
            .and_then(|x| x.strip_prefix("mock-token-"))
            .and_then(|x| x.parse::<usize>().ok())
            .and_then(|x| x.checked_sub(1));
        index
            .and_then(|i| self.values.lock().unwrap().get(i).cloned())
            .ok_or_else(|| ClientError::new("DECRYPTION_FAILED"))
    }
}
fn mock_store(path: &Path) -> Store {
    Store::with_cipher(path, Arc::new(MockCipher::default()))
}
fn put(path: &Path, value: &Value) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, serde_json::to_vec(value).unwrap()).unwrap();
}
fn get(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}
fn progress() -> Value {
    json!({"version":1,"baseUrl":URL,"sessionId":"session-fixture","cursor":99,"pendingRequestId":PENDING})
}
fn setup_legacy(root: &Path, cipher: &dyn Cipher) -> (PathBuf, PathBuf) {
    let legacy = root.join("legacy");
    let local_state = root.join("explicit-electron-profile").join("Local State");
    put(&legacy.join("progress.json"), &progress());
    put(
        &legacy.join("preferences.json"),
        &json!({"version":1,"theme":"dark"}),
    );
    // Fixture uses real AES-256-GCM with synthetic master/key/nonce. Only the
    // Windows DPAPI boundary is mocked on Linux.
    let master = [0x35; 32];
    let nonce = [0x43; 12];
    let aes = Aes256Gcm::new_from_slice(&master).unwrap();
    let mut payload = b"v10".to_vec();
    payload.extend_from_slice(&nonce);
    payload.extend(
        aes.encrypt(Nonce::from_slice(&nonce), KEY.as_bytes())
            .unwrap(),
    );
    // Independent Node crypto/OpenSSL known-answer vector, generated with
    // createCipheriv('aes-256-gcm', Buffer.alloc(32,0x35), Buffer.alloc(12,0x43)),
    // update(KEY), final(), getAuthTag(); avoids testing only a self-roundtrip.
    assert_eq!(
        STANDARD.encode(&payload),
        "djEwQ0NDQ0NDQ0NDQ0NDFPsPp1TlgDF2tyrQpbrCgEvW4CisIP477pCP63ObxMA1k80BGT5g9OO5nHI="
    );
    let mut wrapped = b"DPAPI".to_vec();
    wrapped.extend(cipher.protect(&master).unwrap());
    put(
        &local_state,
        &json!({"os_crypt":{"encrypted_key":STANDARD.encode(wrapped)}}),
    );
    put(
        &legacy.join("connection.json"),
        &json!({"version":1,"baseUrl":URL,"keyCiphertext":STANDARD.encode(payload)}),
    );
    (legacy, local_state)
}

#[test]
fn config_is_versioned_encrypted_and_roundtrips_after_restart() {
    let dir = tempfile::tempdir().unwrap();
    let cipher = Arc::new(MockCipher::default());
    let store = Store::with_cipher(dir.path(), cipher.clone());
    assert!(store.load_config().unwrap().is_none());
    store.save_config(URL, KEY).unwrap();
    let raw = fs::read_to_string(dir.path().join("connection.json")).unwrap();
    assert!(!raw.contains(KEY));
    let value: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(value["version"], 2);
    assert_eq!(value["format"], "fish-desktop-tauri");
    assert_eq!(value["protection"], "windows-dpapi-current-user");
    let restart = Store::with_cipher(dir.path(), cipher);
    let config = restart.load_config().unwrap().unwrap();
    assert_eq!(config.key, KEY);
    assert_eq!(config.base_url, URL);
}

#[test]
fn config_does_not_accept_electron_or_plaintext_and_failures_keep_old_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let store = mock_store(dir.path());
    let path = dir.path().join("connection.json");
    for value in [
        json!({"version":1,"baseUrl":URL,"keyCiphertext":"djEw"}),
        json!({"version":2,"format":"fish-desktop-tauri","protection":"plaintext","baseUrl":URL,"keyCiphertext":KEY}),
        json!({"version":2,"baseUrl":URL,"key":KEY}),
    ] {
        put(&path, &value);
        assert!(store.load_config().is_err());
        assert_eq!(get(&path), value);
    }
    store.save_config(URL, KEY).unwrap();
    let old = fs::read(&path).unwrap();
    let failing = Store::with_cipher(
        dir.path(),
        Arc::new(MockCipher {
            fail_protect: true,
            ..Default::default()
        }),
    );
    assert_eq!(
        failing
            .save_config(URL, "another-fictional-secret")
            .err()
            .unwrap()
            .code,
        "ENCRYPTION_FAILED"
    );
    assert_eq!(fs::read(&path).unwrap(), old);
    let failing = Store::with_cipher(
        dir.path(),
        Arc::new(MockCipher {
            fail_unprotect: true,
            ..Default::default()
        }),
    );
    assert_eq!(
        failing.load_config().err().unwrap().code,
        "DECRYPTION_FAILED"
    );
    assert_eq!(fs::read(&path).unwrap(), old);
}

#[test]
#[cfg(not(windows))]
fn no_non_windows_plaintext_fallback() {
    assert_eq!(
        fish_store::cipher::Dpapi
            .protect(KEY.as_bytes())
            .unwrap_err()
            .code,
        "ENCRYPTION_UNAVAILABLE"
    );
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path());
    assert!(store.load_config().unwrap().is_none());
    assert!(store.save_config(URL, KEY).is_err());
    assert!(!dir.path().join("connection.json").exists());
}

#[test]
fn preferences_initialize_validate_and_upgrade_v1() {
    let dir = tempfile::tempdir().unwrap();
    let store = mock_store(dir.path());
    let path = dir.path().join("preferences.json");
    assert_eq!(
        serde_json::to_value(store.load_preferences().unwrap()).unwrap(),
        json!({"version":2,"theme":"light","fontSize":"medium"})
    );
    for theme in ["light", "dark"] {
        put(&path, &json!({"version":1,"theme":theme}));
        let prefs = store.load_preferences().unwrap();
        assert_eq!(prefs.theme, theme);
        assert_eq!(prefs.font_size, "medium");
        assert_eq!(
            get(&path),
            json!({"version":2,"theme":theme,"fontSize":"medium"})
        );
        for size in ["small", "medium", "large"] {
            store.save_preferences(theme, size).unwrap();
            assert_eq!(store.load_preferences().unwrap().font_size, size);
        }
    }
    for invalid in [
        Value::Null,
        json!([]),
        json!({"version":1,"theme":"dark","extra":1}),
        json!({"version":2,"theme":"dark"}),
        json!({"version":3,"theme":"dark","fontSize":"large"}),
        json!({"version":1,"theme":"system"}),
        json!({"version":2,"theme":"dark","fontSize":" medium "}),
    ] {
        put(&path, &invalid);
        assert!(store.load_preferences().is_err());
        assert_eq!(get(&path), invalid);
    }
    fs::write(&path, b"malformed JSON").unwrap();
    assert_eq!(
        store.load_preferences().unwrap_err().code,
        "STORAGE_INVALID"
    );
    assert_eq!(fs::read(&path).unwrap(), b"malformed JSON");
}

#[test]
fn progress_preserves_pending_and_rejects_endpoint_and_invalid_overwrites() {
    let dir = tempfile::tempdir().unwrap();
    let store = mock_store(dir.path());
    fish_core::ProgressStore::save_progress(&store, progress()).unwrap();
    assert_eq!(
        fish_core::ProgressStore::load_progress(&store, URL)
            .unwrap()
            .unwrap(),
        progress()
    );
    assert_eq!(
        store.load_progress(OTHER).unwrap_err().code,
        "PROGRESS_ENDPOINT_MISMATCH"
    );
    assert_eq!(
        store.save_config(OTHER, KEY).err().unwrap().code,
        "PROGRESS_ENDPOINT_MISMATCH"
    );
    for (field, value) in [
        ("version", json!(2)),
        ("cursor", json!(9_007_199_254_740_992u64)),
        ("cursor", json!(-1)),
        ("pendingRequestId", json!("not-a-uuid")),
        ("sessionId", json!(false)),
        ("baseUrl", json!(OTHER)),
    ] {
        let mut data = progress();
        data[field] = value;
        assert!(store.save_progress(data).is_err());
        assert_eq!(store.load_progress(URL).unwrap().unwrap(), progress());
    }
    let mut missing = progress();
    missing.as_object_mut().unwrap().remove("cursor");
    assert!(store.save_progress(missing).is_err());
    let mut no_version = progress();
    no_version.as_object_mut().unwrap().remove("version");
    store.save_progress(no_version).unwrap();
    store.clear_progress().unwrap();
    store.clear_progress().unwrap();
    assert!(store.load_progress(URL).unwrap().is_none());
}

#[test]
fn endpoint_switch_resets_only_nonpending_progress_and_same_endpoint_preserves_it() {
    let root = tempfile::tempdir().unwrap();
    let cipher = Arc::new(MockCipher::default());
    let store = Store::with_cipher(root.path(), cipher);
    store.save_config(URL, KEY).unwrap();
    let mut old = progress();
    old["pendingRequestId"] = Value::Null;
    store.save_progress(old.clone()).unwrap();
    store
        .save_config(URL, "same-endpoint-fictional-new-key")
        .unwrap();
    assert_eq!(store.load_progress(URL).unwrap().unwrap(), old);
    assert!(!root.path().join("switch-config.json").exists());
    store.save_config(OTHER, KEY).unwrap();
    assert_eq!(store.load_config().unwrap().unwrap().base_url, OTHER);
    assert_eq!(
        store.load_progress(OTHER).unwrap().unwrap(),
        json!({"version":1,"baseUrl":OTHER,"sessionId":null,"cursor":null,"pendingRequestId":null})
    );
    assert_eq!(
        get(&root.path().join("switch-config.json")),
        json!({"version":1,"format":"fish-desktop-tauri-endpoint-switch","completed":true})
    );
    // A retired marker never rolls an old switch over subsequently saved pending.
    let mut new_progress = progress();
    new_progress["baseUrl"] = json!(OTHER);
    store.save_progress(new_progress.clone()).unwrap();
    assert_eq!(store.load_progress(OTHER).unwrap().unwrap(), new_progress);
    assert_eq!(
        store.save_config(URL, KEY).err().unwrap().code,
        "PROGRESS_ENDPOINT_MISMATCH"
    );
}

#[test]
fn endpoint_switch_recovers_every_committed_phase_on_restart() {
    for phase in ["before-intent", "intent", "config", "progress", "retired"] {
        let root = tempfile::tempdir().unwrap();
        let cipher = Arc::new(MockCipher::default());
        let source = root.path().join("store");
        let store = Store::with_cipher(&source, cipher.clone());
        store.save_config(URL, KEY).unwrap();
        let mut old = progress();
        old["pendingRequestId"] = Value::Null;
        store.save_progress(old.clone()).unwrap();
        let old_config = get(&source.join("connection.json"));
        let next_store = Store::with_cipher(root.path().join("next-fixture"), cipher.clone());
        next_store
            .save_config(OTHER, "fictional-next-endpoint-key")
            .unwrap();
        let next_config = get(&root.path().join("next-fixture/connection.json"));
        let reset = json!({"version":1,"baseUrl":OTHER,"sessionId":null,"cursor":null,"pendingRequestId":null});
        let marker = json!({"version":1,"format":"fish-desktop-tauri-endpoint-switch","oldConfig":old_config,"newConfig":next_config,"oldProgress":old});
        if phase != "before-intent" {
            put(&source.join("switch-config.json"), &marker);
        }
        if matches!(phase, "config" | "progress" | "retired") {
            put(&source.join("connection.json"), &next_config);
        }
        if matches!(phase, "progress" | "retired") {
            put(&source.join("progress.json"), &reset);
        }
        if phase == "retired" {
            put(
                &source.join("switch-config.json"),
                &json!({"version":1,"format":"fish-desktop-tauri-endpoint-switch","completed":true}),
            );
        }
        let restart = Store::with_cipher(&source, cipher);
        let expected_endpoint = if phase == "before-intent" { URL } else { OTHER };
        // Progress-first and config-first startup access both recover.
        assert_eq!(
            restart.load_progress(expected_endpoint).unwrap().unwrap(),
            if phase == "before-intent" { old } else { reset }
        );
        assert_eq!(
            restart.load_config().unwrap().unwrap().base_url,
            expected_endpoint
        );
        assert!(!fs::read_to_string(source.join("connection.json"))
            .unwrap()
            .contains("fictional-next-endpoint-key"));
    }
}

#[test]
fn endpoint_switch_conflicting_pending_blocks_recovery_without_losing_pending() {
    let root = tempfile::tempdir().unwrap();
    let cipher = Arc::new(MockCipher::default());
    let source = root.path().join("store");
    let store = Store::with_cipher(&source, cipher.clone());
    let mut old = progress();
    old["pendingRequestId"] = Value::Null;
    store.save_progress(old.clone()).unwrap();
    // Deliberately obstruct only the config commit, after a valid progress file
    // exists. No user data is touched; the old valid config lives in the journal.
    let old_config = json!({"version":2,"format":"fish-desktop-tauri","protection":"windows-dpapi-current-user","baseUrl":URL,"keyCiphertext":STANDARD.encode(cipher.protect(KEY.as_bytes()).unwrap())});
    let next_config = json!({"version":2,"format":"fish-desktop-tauri","protection":"windows-dpapi-current-user","baseUrl":OTHER,"keyCiphertext":STANDARD.encode(cipher.protect(KEY.as_bytes()).unwrap())});
    let marker = json!({"version":1,"format":"fish-desktop-tauri-endpoint-switch","oldConfig":old_config,"newConfig":next_config,"oldProgress":old});
    put(&source.join("connection.json"), &old_config);
    put(&source.join("switch-config.json"), &marker);
    // Inject a destination conflict at the progress phase after config commit.
    put(&source.join("connection.json"), &next_config);
    let mut conflicting = old.clone();
    conflicting["pendingRequestId"] = json!(PENDING);
    put(&source.join("progress.json"), &conflicting);
    let restart = Store::with_cipher(&source, cipher.clone());
    assert_eq!(
        restart.load_config().err().unwrap().code,
        "CONFIG_TRANSACTION_CONFLICT"
    );
    assert_eq!(get(&source.join("progress.json")), conflicting);
    assert_eq!(get(&source.join("switch-config.json")), marker);
    // Restoring the verified nonpending snapshot models a transient phase
    // failure resolved externally; recovery is idempotent and needs no old key.
    put(&source.join("progress.json"), &old);
    assert_eq!(
        Store::with_cipher(&source, cipher)
            .load_config()
            .unwrap()
            .unwrap()
            .base_url,
        OTHER
    );
}

#[test]
fn endpoint_switch_invalid_cipher_never_changes_config_or_progress() {
    let root = tempfile::tempdir().unwrap();
    let cipher = Arc::new(MockCipher::default());
    let store = Store::with_cipher(root.path(), cipher.clone());
    store.save_config(URL, KEY).unwrap();
    let mut old = progress();
    old["pendingRequestId"] = Value::Null;
    store.save_progress(old.clone()).unwrap();
    let old_config = get(&root.path().join("connection.json"));
    let mut bad = old_config.clone();
    bad["baseUrl"] = json!(OTHER);
    bad["keyCiphertext"] = json!(STANDARD.encode(b"unknown-token"));
    put(
        &root.path().join("switch-config.json"),
        &json!({"version":1,"format":"fish-desktop-tauri-endpoint-switch","oldConfig":old_config,"newConfig":bad,"oldProgress":old}),
    );
    let restart = Store::with_cipher(root.path(), cipher);
    assert_eq!(
        restart.load_config().err().unwrap().code,
        "DECRYPTION_FAILED"
    );
    assert_eq!(get(&root.path().join("connection.json")), old_config);
    assert_eq!(get(&root.path().join("progress.json")), old);
}

#[test]
fn imports_real_gcm_format_without_mutating_any_legacy_file() {
    let root = tempfile::tempdir().unwrap();
    let cipher = Arc::new(MockCipher::default());
    let (legacy, state) = setup_legacy(root.path(), cipher.as_ref());
    let legacy_before: Vec<_> = ["connection.json", "progress.json", "preferences.json"]
        .iter()
        .map(|name| (*name, fs::read(legacy.join(name)).unwrap()))
        .collect();
    let state_before = fs::read(&state).unwrap();
    let store = Store::with_cipher(root.path().join("new"), cipher);
    let report = store
        .import_legacy(&legacy, &[root.path().join("missing-state"), state.clone()])
        .unwrap();
    assert!(report.completed && report.progress_imported && report.preferences_imported);
    assert!(!report.needs_key);
    assert_eq!(report.key_status, "imported");
    assert_eq!(report.pending_request_id.as_deref(), Some(PENDING));
    assert_eq!(store.load_config().unwrap().unwrap().key, KEY);
    assert_eq!(store.load_progress(URL).unwrap().unwrap(), progress());
    assert_eq!(store.load_preferences().unwrap().theme, "dark");
    for (name, bytes) in legacy_before {
        assert_eq!(fs::read(legacy.join(name)).unwrap(), bytes);
    }
    assert_eq!(fs::read(state).unwrap(), state_before);
    // Completed import is idempotent and no longer needs any old profile paths.
    assert_eq!(
        store
            .import_legacy(&root.path().join("nonexistent"), &[])
            .unwrap(),
        report
    );
}

#[test]
fn missing_local_state_preserves_pending_then_same_endpoint_reentry_resolves() {
    let root = tempfile::tempdir().unwrap();
    let cipher = Arc::new(MockCipher::default());
    let (legacy, _) = setup_legacy(root.path(), cipher.as_ref());
    let store = Store::with_cipher(root.path().join("new"), cipher);
    let report = store.import_legacy(&legacy, &[]).unwrap();
    assert!(report.needs_key && report.progress_imported && report.preferences_imported);
    assert_eq!(
        report.error_code.as_deref(),
        Some("LEGACY_LOCAL_STATE_REQUIRED")
    );
    assert_eq!(report.base_url.as_deref(), Some(URL));
    assert!(store.load_config().unwrap().is_none());
    assert_eq!(store.load_migration().unwrap().unwrap(), report);
    assert!(store.save_config(OTHER, KEY).is_err());
    assert_eq!(
        store.load_progress(URL).unwrap().unwrap()["pendingRequestId"],
        PENDING
    );
    store.save_config(URL, KEY).unwrap();
    let resolved = store.load_migration().unwrap().unwrap();
    assert!(!resolved.needs_key);
    assert_eq!(resolved.key_status, "reentered");
    assert_eq!(store.load_progress(URL).unwrap().unwrap(), progress());
}

#[test]
fn invalid_cipher_variants_and_wrong_master_never_import_a_config() {
    for case in [
        "v11",
        "v20",
        "raw-dpapi",
        "truncated",
        "tampered",
        "wrong-master",
        "master-prefix",
        "bad-base64",
    ] {
        let root = tempfile::tempdir().unwrap();
        let cipher = Arc::new(MockCipher::default());
        let (legacy, state) = setup_legacy(root.path(), cipher.as_ref());
        let mut value = get(&legacy.join("connection.json"));
        let mut ciphertext = STANDARD
            .decode(value["keyCiphertext"].as_str().unwrap())
            .unwrap();
        match case {
            "v11" | "v20" => ciphertext[..3].copy_from_slice(case.as_bytes()),
            "raw-dpapi" => ciphertext = b"DPAPI-fictional-blob".to_vec(),
            "truncated" => ciphertext.truncate(20),
            "tampered" => {
                let last = ciphertext.len() - 1;
                ciphertext[last] ^= 1;
            }
            "wrong-master" => {
                let mut wrapped = b"DPAPI".to_vec();
                wrapped.extend(cipher.protect(&[0x76; 32]).unwrap());
                put(
                    &state,
                    &json!({"os_crypt":{"encrypted_key":STANDARD.encode(wrapped)}}),
                );
            }
            "master-prefix" => put(
                &state,
                &json!({"os_crypt":{"encrypted_key":STANDARD.encode(b"APPB-unrecognized")}}),
            ),
            _ => {}
        }
        value["keyCiphertext"] = if case == "bad-base64" {
            json!("not base64!")
        } else {
            json!(STANDARD.encode(ciphertext))
        };
        put(&legacy.join("connection.json"), &value);
        let store = Store::with_cipher(root.path().join("new"), cipher);
        let report = store.import_legacy(&legacy, &[state]).unwrap();
        assert!(report.needs_key, "{case}");
        assert!(report.error_code.is_some(), "{case}");
        assert!(store.load_config().unwrap().is_none(), "{case}");
        assert_eq!(
            store.load_progress(URL).unwrap().unwrap(),
            progress(),
            "{case}"
        );
    }
}

#[test]
fn malformed_config_or_endpoint_mismatch_still_preserves_progress() {
    for case in ["json", "url", "version", "absent"] {
        let root = tempfile::tempdir().unwrap();
        let cipher = Arc::new(MockCipher::default());
        let (legacy, state) = setup_legacy(root.path(), cipher.as_ref());
        let config = legacy.join("connection.json");
        match case {
            "json" => fs::write(&config, b"malformed").unwrap(),
            "url" => {
                let mut v = get(&config);
                v["baseUrl"] = json!(OTHER);
                put(&config, &v);
            }
            "version" => {
                let mut v = get(&config);
                v["version"] = json!(7);
                put(&config, &v);
            }
            "absent" => fs::remove_file(&config).unwrap(),
            _ => unreachable!(),
        }
        let store = Store::with_cipher(root.path().join("new"), cipher);
        let report = store.import_legacy(&legacy, &[state]).unwrap();
        assert!(report.needs_key);
        assert_eq!(report.base_url.as_deref(), Some(URL));
        assert!(store.load_config().unwrap().is_none());
        assert_eq!(store.load_progress(URL).unwrap().unwrap(), progress());
    }
}

#[test]
fn invalid_preferences_do_not_lose_copied_pending_and_retry_uses_stage() {
    let root = tempfile::tempdir().unwrap();
    let cipher = Arc::new(MockCipher::default());
    let (legacy, state) = setup_legacy(root.path(), cipher.as_ref());
    put(
        &legacy.join("preferences.json"),
        &json!({"version":1,"theme":"invalid"}),
    );
    let store = Store::with_cipher(root.path().join("new"), cipher);
    assert!(store
        .import_legacy(&legacy, std::slice::from_ref(&state))
        .is_err());
    assert_eq!(store.load_progress(URL).unwrap().unwrap(), progress());
    assert!(!store.load_migration().unwrap().unwrap().completed);
    // Simulate old app changing progress after the verified snapshot was taken.
    let mut changed = progress();
    changed["pendingRequestId"] = Value::Null;
    put(&legacy.join("progress.json"), &changed);
    put(
        &legacy.join("preferences.json"),
        &json!({"version":1,"theme":"dark"}),
    );
    assert!(store.import_legacy(&legacy, &[state]).unwrap().completed);
    assert_eq!(store.load_progress(URL).unwrap().unwrap(), progress());
}

#[test]
fn interrupted_import_never_replaces_a_newly_reentered_credential() {
    let root = tempfile::tempdir().unwrap();
    let cipher = Arc::new(MockCipher::default());
    let (legacy, state) = setup_legacy(root.path(), cipher.as_ref());
    put(
        &legacy.join("preferences.json"),
        &json!({"version":1,"theme":"invalid"}),
    );
    let store = Store::with_cipher(root.path().join("new"), cipher);
    assert!(store
        .import_legacy(&legacy, std::slice::from_ref(&state))
        .is_err());
    let reentered = "fictional-new-key-after-import-interruption";
    store.save_config(URL, reentered).unwrap();
    put(
        &legacy.join("preferences.json"),
        &json!({"version":1,"theme":"light"}),
    );
    assert!(store.import_legacy(&legacy, &[state]).unwrap().completed);
    assert_eq!(store.load_config().unwrap().unwrap().key, reentered);
    assert_eq!(store.load_progress(URL).unwrap().unwrap(), progress());
}

#[test]
fn initialized_destination_and_aliasing_source_are_refused() {
    let root = tempfile::tempdir().unwrap();
    let store = mock_store(&root.path().join("new"));
    assert_eq!(
        store
            .import_legacy(&root.path().join("new"), &[])
            .unwrap_err()
            .code,
        "MIGRATION_PATH_OVERLAP"
    );
    assert_eq!(
        store.import_legacy(root.path(), &[]).unwrap_err().code,
        "MIGRATION_PATH_OVERLAP"
    );
    store.load_preferences().unwrap();
    assert_eq!(
        store
            .import_legacy(&root.path().join("legacy"), &[])
            .unwrap_err()
            .code,
        "MIGRATION_DESTINATION_INITIALIZED"
    );
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.path().join("new"), root.path().join("alias")).unwrap();
        assert_eq!(
            store
                .import_legacy(&root.path().join("alias"), &[])
                .unwrap_err()
                .code,
            "MIGRATION_PATH_OVERLAP"
        );
    }
}

#[test]
fn downloads_atomically_replace_and_clean_temporary_files() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("fictional-download.bin");
    fs::write(&target, b"old").unwrap();
    fish_store::write_download(&target, b"new verified payload").unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"new verified payload");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    let directory_target = dir.path().join("not-a-file");
    fs::create_dir(&directory_target).unwrap();
    assert!(fish_store::write_download(&directory_target, b"payload").is_err());
    assert!(directory_target.is_dir());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[test]
#[cfg(windows)]
fn windows_dpapi_roundtrip_and_locked_target_preserves_old_data() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let store = Store::new(dir.path());
    store.save_config(URL, KEY).unwrap();
    assert_eq!(
        Store::new(dir.path()).load_config().unwrap().unwrap().key,
        KEY
    );
    let target = dir.path().join("locked.bin");
    fs::write(&target, b"old bytes").unwrap();
    let handle = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&target)
        .unwrap();
    assert!(fish_store::write_download(&target, b"new bytes").is_err());
    drop(handle);
    assert_eq!(fs::read(target).unwrap(), b"old bytes");
}
