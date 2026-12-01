//! Recoverable endpoint switches. A flushed atomic journal is the commit intent;
//! all Store operations roll it forward before exposing configuration/progress.
//! The journal contains DPAPI ciphertext, never a plaintext credential.
use crate::{
    atomic::{read_json, write_json},
    exact, validate_progress, ClientError, Result, Store,
};
use serde_json::{json, Value};

const MARKER: &str = "switch-config.json";

impl Store {
    pub(super) fn commit_config(&self, encrypted: &Value, base_url: &str) -> Result<()> {
        let old_progress = read_json(&self.path("progress.json"))?;
        let Some(ref raw) = old_progress else {
            return write_json(&self.path("connection.json"), encrypted);
        };
        let checked = validate_progress(raw.clone())?;
        if checked["baseUrl"] == base_url {
            return write_json(&self.path("connection.json"), encrypted);
        }
        if !checked["pendingRequestId"].is_null() {
            return Err(ClientError::new("PROGRESS_ENDPOINT_MISMATCH"));
        }
        let old_config = read_json(&self.path("connection.json"))?;
        let journal = json!({"version":1,"format":"fish-desktop-tauri-endpoint-switch",
            "oldConfig":old_config,"newConfig":encrypted,"oldProgress":raw});
        write_json(&self.path(MARKER), &journal)?;
        self.recover_switch()
    }

    pub(super) fn recover_switch(&self) -> Result<()> {
        self.recover_switch_with(|_| Ok(()))
    }

    fn recover_switch_with(&self, phase: impl Fn(&str) -> Result<()>) -> Result<()> {
        let Some(journal) = read_json(&self.path(MARKER))? else {
            return Ok(());
        };
        if journal["version"] != 1 || journal["format"] != "fish-desktop-tauri-endpoint-switch" {
            return Err(ClientError::new("CONFIG_TRANSACTION_INVALID"));
        }
        if journal["completed"] == true {
            exact(
                &journal,
                &["version", "format", "completed"],
                "CONFIG_TRANSACTION_INVALID",
            )?;
            return Ok(());
        }
        exact(
            &journal,
            &["version", "format", "oldConfig", "newConfig", "oldProgress"],
            "CONFIG_TRANSACTION_INVALID",
        )?;
        // Authenticate/validate the new key again after a restart before any
        // mutation; a broken or foreign-user DPAPI blob cannot discard progress.
        let next = self.decode_config(&journal["newConfig"])?;
        let old_progress = validate_progress(journal["oldProgress"].clone())?;
        if !old_progress["pendingRequestId"].is_null() || old_progress["baseUrl"] == next.base_url {
            return Err(ClientError::new("CONFIG_TRANSACTION_INVALID"));
        }
        // Only the version-1 progress fields are carried across endpoints. No
        // additive endpoint-specific metadata is allowed to leak to the new one.
        let reset = json!({"version":1,"baseUrl":next.base_url,"sessionId":null,"cursor":null,"pendingRequestId":null});
        let current_config = read_json(&self.path("connection.json"))?;
        let current_progress = read_json(&self.path("progress.json"))?;
        if current_config.as_ref() != journal.get("newConfig")
            && current_config.as_ref() != journal.get("oldConfig").filter(|v| !v.is_null())
        {
            return Err(ClientError::new("CONFIG_TRANSACTION_CONFLICT"));
        }
        if let Some(ref progress) = current_progress {
            if progress != &journal["oldProgress"] && progress != &reset {
                return Err(ClientError::new("CONFIG_TRANSACTION_CONFLICT"));
            }
        }
        phase("intent")?;
        if current_config.as_ref() != journal.get("newConfig") {
            write_json(&self.path("connection.json"), &journal["newConfig"])?;
        }
        phase("config")?;
        // Use an atomic reset rather than unlink: a flushed replacement is an
        // observable, durable phase on Windows and avoids delete durability gaps.
        if current_progress.as_ref() != Some(&reset) {
            write_json(&self.path("progress.json"), &reset)?;
        }
        phase("progress")?;
        // Atomically retire the intent, rather than unlink it: otherwise a
        // crash after an unflushed deletion could resurrect a stale intent over
        // subsequent new progress. The small completed tombstone carries no
        // key/cursor and is safely replaced by the next endpoint-switch intent.
        write_json(
            &self.path(MARKER),
            &json!({"version":1,
            "format":"fish-desktop-tauri-endpoint-switch","completed":true}),
        )?;
        phase("retired")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cipher::Cipher;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::sync::Arc;

    // Fixed lookup only: no test encryption algorithm or release fallback.
    struct FixtureCipher;
    impl Cipher for FixtureCipher {
        fn protect(&self, _: &[u8]) -> Result<Vec<u8>> {
            unreachable!()
        }
        fn unprotect(&self, value: &[u8]) -> Result<Vec<u8>> {
            if value == b"fixture-token" {
                Ok(b"fictional-transaction-key".to_vec())
            } else {
                Err(ClientError::new("DECRYPTION_FAILED"))
            }
        }
    }
    #[test]
    fn injected_failure_after_each_commit_phase_rolls_forward_on_restart() {
        for fail_at in ["intent", "config", "progress", "retired"] {
            let root = tempfile::tempdir().unwrap();
            let old_config = json!({"version":2,"format":"fish-desktop-tauri","protection":"windows-dpapi-current-user","baseUrl":"https://old.example.test/","keyCiphertext":STANDARD.encode(b"fixture-token")});
            let mut next_config = old_config.clone();
            next_config["baseUrl"] = json!("https://new.example.test/");
            let old_progress = json!({"version":1,"baseUrl":"https://old.example.test/","sessionId":"old-session","cursor":72,"pendingRequestId":null});
            write_json(&root.path().join("connection.json"), &old_config).unwrap();
            write_json(&root.path().join("progress.json"), &old_progress).unwrap();
            write_json(&root.path().join(MARKER), &json!({"version":1,"format":"fish-desktop-tauri-endpoint-switch","oldConfig":old_config,"newConfig":next_config,"oldProgress":old_progress})).unwrap();
            let store = Store::with_cipher(root.path(), Arc::new(FixtureCipher));
            let error = store
                .recover_switch_with(|phase| {
                    if phase == fail_at {
                        Err(ClientError::new("INJECTED_IO_FAILURE"))
                    } else {
                        Ok(())
                    }
                })
                .unwrap_err();
            assert_eq!(error.code, "INJECTED_IO_FAILURE");
            // The same live Store may be called by an old A client after the
            // failed switch. Recovery must commit B then reject A's stale write.
            assert_eq!(
                store.save_progress(old_progress.clone()).unwrap_err().code,
                "PROGRESS_ENDPOINT_MISMATCH"
            );
            let restarted = Store::with_cipher(root.path(), Arc::new(FixtureCipher));
            assert_eq!(
                restarted.load_config().unwrap().unwrap().base_url,
                "https://new.example.test/"
            );
            assert_eq!(
                restarted
                    .load_progress("https://new.example.test/")
                    .unwrap()
                    .unwrap(),
                json!({"version":1,"baseUrl":"https://new.example.test/","sessionId":null,"cursor":null,"pendingRequestId":null})
            );
        }
    }
}
