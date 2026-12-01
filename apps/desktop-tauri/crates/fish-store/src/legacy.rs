//! Electron 45.5.0 synchronous safeStorage, Windows only.
//!
//! Verified against the tagged Electron sources (the Chromium sync backend is
//! restored by Electron's patch, so a Chromium upstream path alone is insufficient):
//! https://github.com/electron/electron/blob/v45.5.0/shell/browser/api/electron_api_safe_storage.cc
//! https://github.com/electron/electron/blob/v45.5.0/patches/chromium/revert_oscrypt_remove_sync_backend.patch
//!
//! os_crypt_win.cc: key length 32, nonce 12, prefix "v10", AES_256_GCM
//! Seal/Open with empty associated data. Local State stores
//! os_crypt.encrypted_key = base64("DPAPI" || DPAPI(master)).
//! Unsupported v11/v20 and raw/unknown DPAPI payloads are deliberately refused;
//! a failed authentication must never turn into a plaintext or alternate-mode fallback.

use crate::{atomic::read_json, cipher::Cipher};
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use fish_core::{ClientError, Result};
use std::path::PathBuf;
use zeroize::Zeroizing;

pub(crate) fn decrypt(
    ciphertext: &str,
    candidates: &[PathBuf],
    cipher: &dyn Cipher,
) -> Result<Zeroizing<String>> {
    let data = STANDARD
        .decode(ciphertext)
        .map_err(|_| ClientError::new("LEGACY_CIPHERTEXT_INVALID"))?;
    if !data.starts_with(b"v10") {
        return Err(ClientError::new("LEGACY_CIPHER_UNSUPPORTED"));
    }
    if data.len() < 3 + 12 + 16 {
        return Err(ClientError::new("LEGACY_CIPHERTEXT_INVALID"));
    }
    let mut last = ClientError::new("LEGACY_LOCAL_STATE_REQUIRED");
    // Only these explicit files are opened. No environment lookup or discovery.
    for path in candidates {
        let attempt = (|| {
            let state =
                read_json(path)?.ok_or_else(|| ClientError::new("LEGACY_LOCAL_STATE_REQUIRED"))?;
            let encoded = state
                .pointer("/os_crypt/encrypted_key")
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| ClientError::new("LEGACY_MASTER_KEY_INVALID"))?;
            let wrapped = STANDARD
                .decode(encoded)
                .map_err(|_| ClientError::new("LEGACY_MASTER_KEY_INVALID"))?;
            let blob = wrapped
                .strip_prefix(b"DPAPI")
                .filter(|x| !x.is_empty())
                .ok_or_else(|| ClientError::new("LEGACY_MASTER_KEY_INVALID"))?;
            let master = Zeroizing::new(cipher.unprotect(blob)?);
            if master.len() != 32 {
                return Err(ClientError::new("LEGACY_MASTER_KEY_INVALID"));
            }
            let aes = Aes256Gcm::new_from_slice(&master)
                .map_err(|_| ClientError::new("LEGACY_MASTER_KEY_INVALID"))?;
            let plaintext = Zeroizing::new(
                aes.decrypt(Nonce::from_slice(&data[3..15]), &data[15..])
                    .map_err(|_| ClientError::new("LEGACY_AUTHENTICATION_FAILED"))?,
            );
            let key =
                std::str::from_utf8(&plaintext).map_err(|_| ClientError::new("INVALID_KEY"))?;
            Ok(Zeroizing::new(fish_core::contract::validate_key(key)?))
        })();
        match attempt {
            Ok(key) => return Ok(key),
            Err(error) => last = error,
        }
    }
    Err(last)
}
