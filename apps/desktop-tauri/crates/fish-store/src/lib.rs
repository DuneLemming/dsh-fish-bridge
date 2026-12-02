//! Host-owned storage for `%APPDATA%/fish-desktop-tauri`.
//!
//! The host supplies all paths and calls `import_legacy` before first-use
//! preference initialization. No user profile or environment variable is searched.
//! Reuse one `Arc<Store>` in the host; the instance serializes file operations.
//! The host must enforce a single app instance for this directory.
//! Blocking filesystem/DPAPI calls should run on the host's blocking executor.
//! `Config` contains a secret and intentionally implements neither Serialize nor Debug.

mod atomic;
mod chosen_files;
pub use chosen_files::read_chosen_files;
pub mod cipher;
mod legacy;
mod transaction;

use atomic::{read_json, write_json};
use base64::{engine::general_purpose::STANDARD, Engine};
use cipher::{Cipher, Dpapi};
use fish_core::contract::{
    validate_base_url, validate_cursor, validate_font_size, validate_id, validate_key,
    validate_theme, validate_uuid,
};
pub use fish_core::{ClientError, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};
use zeroize::{Zeroize, Zeroizing};

/// Atomic download commit. The host supplies a trusted native save-dialog path
/// after checking session identity; never accept this path from a webview.
/// A failed commit leaves the existing destination intact.
pub fn write_download(path: &Path, data: &[u8]) -> Result<()> {
    atomic::write_bytes(path, data)
}

const CONFIG_FORMAT: &str = "fish-desktop-tauri";
const CONFIG_PROTECTION: &str = "windows-dpapi-current-user";

#[derive(Clone, PartialEq, Eq)]
pub struct Config {
    pub base_url: String,
    pub key: String,
}
impl Drop for Config {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    pub version: u32,
    pub theme: String,
    pub font_size: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ObservationSettings {
    pub version: u32,
    pub enabled: bool,
    pub client_id: String,
}

/// Safe for host snapshots; no secrets or user directory paths are included.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MigrationReport {
    pub version: u32,
    pub base_url: Option<String>,
    pub progress_imported: bool,
    pub preferences_imported: bool,
    pub pending_request_id: Option<String>,
    pub needs_key: bool,
    /// absent / needsKey / imported / reentered
    pub key_status: String,
    pub error_code: Option<String>,
    /// False means interruption may have left a staged copy to recover.
    pub completed: bool,
}
impl Default for MigrationReport {
    fn default() -> Self {
        Self {
            version: 1,
            base_url: None,
            progress_imported: false,
            preferences_imported: false,
            pending_request_id: None,
            needs_key: false,
            key_status: "absent".into(),
            error_code: None,
            completed: false,
        }
    }
}

pub struct Store {
    directory: PathBuf,
    cipher: Arc<dyn Cipher>,
    gate: Mutex<()>,
}

impl Store {
    pub fn new(directory: impl Into<PathBuf>) -> Self {
        Self::with_cipher(directory, Arc::new(Dpapi))
    }

    /// Dependency injection for isolated tests. Production should use `new`.
    pub fn with_cipher(directory: impl Into<PathBuf>, cipher: Arc<dyn Cipher>) -> Self {
        Self {
            directory: directory.into(),
            cipher,
            gate: Mutex::new(()),
        }
    }
    fn lock(&self) -> Result<MutexGuard<'_, ()>> {
        let guard = self
            .gate
            .lock()
            .map_err(|_| ClientError::new("STORAGE_LOCK_FAILED"))?;
        // Every public read/write observes a recovered config/progress pair.
        // Recovery uses private helpers only and never recursively takes this lock.
        self.recover_switch()?;
        Ok(guard)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.directory.join(name)
    }

    pub fn load_observation(&self, initial_client_id: &str) -> Result<ObservationSettings> {
        let _guard=self.lock()?;
        if let Some(value)=read_json(&self.path("desktop-observation.json"))? {
            let settings:ObservationSettings=serde_json::from_value(value).map_err(|_|ClientError::new("OBSERVATION_CONFIG_INVALID"))?;
            if settings.version!=1 { return Err(ClientError::new("OBSERVATION_CONFIG_INVALID")); }
            validate_uuid(&settings.client_id)?;
            return Ok(settings);
        }
        let settings=ObservationSettings{version:1,enabled:false,client_id:validate_uuid(initial_client_id)?};
        write_json(&self.path("desktop-observation.json"),&settings)?;
        Ok(settings)
    }

    pub fn save_observation(&self, enabled: bool, client_id: &str) -> Result<ObservationSettings> {
        let _guard=self.lock()?;
        let settings=ObservationSettings{version:1,enabled,client_id:validate_uuid(client_id)?};
        if let Some(value)=read_json(&self.path("desktop-observation.json"))? {
            if value["clientId"]!=settings.client_id { return Err(ClientError::new("OBSERVATION_ID_MISMATCH")); }
        }
        write_json(&self.path("desktop-observation.json"),&settings)?;
        Ok(settings)
    }

    pub fn load_config(&self) -> Result<Option<Config>> {
        let _guard = self.lock()?;
        self.load_config_inner()
    }
    fn load_config_inner(&self) -> Result<Option<Config>> {
        let Some(value) = read_json(&self.path("connection.json"))? else {
            return Ok(None);
        };
        self.decode_config(&value).map(Some)
    }
    fn decode_config(&self, value: &Value) -> Result<Config> {
        exact(
            value,
            &[
                "version",
                "format",
                "protection",
                "baseUrl",
                "keyCiphertext",
            ],
            "CONFIG_INVALID",
        )?;
        if value["version"] != 2
            || value["format"] != CONFIG_FORMAT
            || value["protection"] != CONFIG_PROTECTION
        {
            return Err(ClientError::new("CONFIG_FORMAT_UNSUPPORTED"));
        }
        let base_url = validate_base_url(string(&value, "baseUrl", "CONFIG_INVALID")?)?;
        let bytes = STANDARD
            .decode(string(&value, "keyCiphertext", "CONFIG_INVALID")?)
            .map_err(|_| ClientError::new("CONFIG_INVALID"))?;
        if bytes.is_empty() {
            return Err(ClientError::new("CONFIG_INVALID"));
        }
        let plaintext = Zeroizing::new(self.cipher.unprotect(&bytes)?);
        let key = validate_key(
            std::str::from_utf8(&plaintext).map_err(|_| ClientError::new("DECRYPTION_FAILED"))?,
        )?;
        Ok(Config { base_url, key })
    }

    /// Saving a different endpoint atomically journals the encrypted new config
    /// and resets only verified non-pending old progress. Callers must not clear
    /// progress separately. A durable journal is a commit intent: after an I/O
    /// error, the next operation/restart rolls it forward before returning data.
    /// Same-endpoint key changes preserve progress byte-for-byte.
    pub fn save_config(&self, base_url: &str, key: &str) -> Result<Config> {
        let _guard = self.lock()?;
        let config = self.save_config_inner(base_url, key)?;
        // Config commit is authoritative. load_migration also derives resolved
        // state from a valid config if interruption prevents this marker update.
        if let Some(mut report) = self.migration_inner()? {
            report.needs_key = false;
            report.key_status = "reentered".into();
            report.error_code = None;
            write_json(&self.path("migration.json"), &report)?;
        }
        Ok(config)
    }
    fn save_config_inner(&self, base_url: &str, key: &str) -> Result<Config> {
        let base_url = validate_base_url(base_url)?;
        let key = Zeroizing::new(validate_key(key)?);
        if let Some(progress) = self.progress_inner()? {
            if !progress["pendingRequestId"].is_null() && progress["baseUrl"] != base_url {
                return Err(ClientError::new("PROGRESS_ENDPOINT_MISMATCH"));
            }
        }
        if let Some(report) = self.migration_inner()? {
            if report.needs_key && report.base_url.as_ref().is_some_and(|url| url != &base_url) {
                return Err(ClientError::new("MIGRATION_ENDPOINT_MISMATCH"));
            }
        }
        let ciphertext = self.cipher.protect(key.as_bytes())?;
        if ciphertext.is_empty() {
            return Err(ClientError::new("ENCRYPTION_FAILED"));
        }
        // Confirm platform encryption before replacing a previously valid file.
        let verified = Zeroizing::new(self.cipher.unprotect(&ciphertext)?);
        if verified.as_slice() != key.as_bytes() {
            return Err(ClientError::new("ENCRYPTION_FAILED"));
        }
        let encrypted = json!({"version":2,"format":CONFIG_FORMAT,
            "protection":CONFIG_PROTECTION,"baseUrl":base_url,"keyCiphertext":STANDARD.encode(ciphertext)});
        self.commit_config(&encrypted, &base_url)?;
        Ok(Config {
            base_url,
            key: key.to_string(),
        })
    }

    pub fn load_preferences(&self) -> Result<Preferences> {
        let _guard = self.lock()?;
        match read_json(&self.path("preferences.json"))? {
            None => self.save_preferences_inner("light", "medium"),
            Some(value) => {
                let prefs = preferences(&value)?;
                if value["version"] == 1 {
                    write_json(&self.path("preferences.json"), &prefs)?;
                }
                Ok(prefs)
            }
        }
    }
    pub fn save_preferences(&self, theme: &str, font_size: &str) -> Result<Preferences> {
        let _guard = self.lock()?;
        self.save_preferences_inner(theme, font_size)
    }
    fn save_preferences_inner(&self, theme: &str, font_size: &str) -> Result<Preferences> {
        let prefs = Preferences {
            version: 2,
            theme: validate_theme(theme)?,
            font_size: validate_font_size(font_size)?,
        };
        write_json(&self.path("preferences.json"), &prefs)?;
        Ok(prefs)
    }

    pub fn load_progress(&self, base_url: &str) -> Result<Option<Value>> {
        let _guard = self.lock()?;
        let base_url = validate_base_url(base_url)?;
        let progress = self.progress_inner()?;
        if progress.as_ref().is_some_and(|p| p["baseUrl"] != base_url) {
            return Err(ClientError::new("PROGRESS_ENDPOINT_MISMATCH"));
        }
        Ok(progress)
    }
    fn progress_inner(&self) -> Result<Option<Value>> {
        read_json(&self.path("progress.json"))?
            .map(validate_progress)
            .transpose()
    }
    pub fn save_progress(&self, mut data: Value) -> Result<()> {
        let _guard = self.lock()?;
        let object = data
            .as_object_mut()
            .ok_or_else(|| ClientError::new("PROGRESS_INVALID"))?;
        object.entry("version").or_insert(Value::from(1));
        let data = validate_progress(data)?;
        // A failed switch may already have a durable commit intent. lock()
        // finishes it first; a stale old-endpoint Client must not write A back
        // over the reset progress for committed config B, even without pending.
        if let Some(config) = read_json(&self.path("connection.json"))? {
            let endpoint = validate_base_url(string(&config, "baseUrl", "CONFIG_INVALID")?)?;
            if data["baseUrl"] != endpoint {
                return Err(ClientError::new("PROGRESS_ENDPOINT_MISMATCH"));
            }
        }
        if let Some(old) = self.progress_inner()? {
            if !old["pendingRequestId"].is_null() && old["baseUrl"] != data["baseUrl"] {
                return Err(ClientError::new("PROGRESS_ENDPOINT_MISMATCH"));
            }
        }
        write_json(&self.path("progress.json"), &data)
    }
    pub fn clear_progress(&self) -> Result<()> {
        let _guard = self.lock()?;
        // Removal is explicit; all implicit migration/config paths preserve it.
        let target = self.path("progress.json");
        match fs::remove_file(target) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(ClientError::new("STORAGE_WRITE_FAILED")),
        }
    }

    pub fn load_migration(&self) -> Result<Option<MigrationReport>> {
        let _guard = self.lock()?;
        let Some(mut report) = self.migration_inner()? else {
            return Ok(None);
        };
        if let Some(config) = self.load_config_inner()? {
            if report
                .base_url
                .as_ref()
                .is_some_and(|url| url == &config.base_url)
            {
                report.needs_key = false;
                if report.key_status == "needsKey" {
                    report.key_status = "reentered".into();
                }
                report.error_code = None;
            }
        }
        Ok(Some(report))
    }
    fn migration_inner(&self) -> Result<Option<MigrationReport>> {
        let Some(value) = read_json(&self.path("migration.json"))? else {
            return Ok(None);
        };
        let report: MigrationReport =
            serde_json::from_value(value).map_err(|_| ClientError::new("MIGRATION_INVALID"))?;
        if report.version != 1
            || !matches!(
                report.key_status.as_str(),
                "absent" | "needsKey" | "imported" | "reentered"
            )
        {
            return Err(ClientError::new("MIGRATION_INVALID"));
        }
        if let Some(url) = &report.base_url {
            validate_base_url(url)?;
        }
        if let Some(id) = &report.pending_request_id {
            validate_uuid(id)?;
        }
        Ok(Some(report))
    }

    /// Read-only legacy import. Paths must be explicit. Repeated completed
    /// imports return the report without reopening legacy files. An interrupted
    /// import can resume from verified local staging; it never overwrites a
    /// conflicting initialized destination. Cipher failures are report.needs_key.
    pub fn import_legacy(
        &self,
        legacy_dir: &Path,
        explicit_local_state_paths: &[PathBuf],
    ) -> Result<MigrationReport> {
        let _guard = self.lock()?;
        if let Some(report) = self.migration_inner()? {
            if report.completed {
                return Ok(report);
            }
        }
        ensure_disjoint(&self.directory, legacy_dir)?;
        let existing = self.migration_inner()?;
        if existing.is_none() {
            for name in ["connection.json", "progress.json", "preferences.json"] {
                match fs::symlink_metadata(self.path(name)) {
                    Ok(_) => return Err(ClientError::new("MIGRATION_DESTINATION_INITIALIZED")),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(_) => return Err(ClientError::new("STORAGE_READ_FAILED")),
                }
            }
        }
        let stage = self.path("legacy-import");
        ensure_disjoint(&stage, legacy_dir)?;
        // Copy non-secret recovery information first. Stage JSON is validated
        // before publication and never overwrites a previous staged snapshot.
        let progress = stage_json(legacy_dir, &stage, "progress.json", |v| {
            validate_progress(v)
        })?;
        let mut report = existing.unwrap_or_default();
        if let Some(value) = &progress {
            report.base_url = Some(string(value, "baseUrl", "PROGRESS_INVALID")?.to_string());
            report.pending_request_id = value["pendingRequestId"].as_str().map(str::to_string);
            report.needs_key = true;
            report.key_status = "needsKey".into();
        }
        write_json(&self.path("migration.json"), &report)?;
        if let Some(value) = &progress {
            publish_if_absent(&self.path("progress.json"), value)?;
            report.progress_imported = true;
            write_json(&self.path("migration.json"), &report)?;
        }
        let prefs = stage_json(legacy_dir, &stage, "preferences.json", |v| {
            serde_json::to_value(preferences(&v)?)
                .map_err(|_| ClientError::new("PREFERENCES_INVALID"))
        })?;
        if let Some(value) = &prefs {
            publish_if_absent(&self.path("preferences.json"), value)?;
            report.preferences_imported = true;
            write_json(&self.path("migration.json"), &report)?;
        }
        // A prior run may have committed config just before interruption, or
        // the user may already have reentered a key. Never replace that with an
        // older credential while resuming the non-secret import.
        if let Some(config) = self.load_config_inner()? {
            if report
                .base_url
                .as_ref()
                .is_some_and(|url| url != &config.base_url)
            {
                return Err(ClientError::new("MIGRATION_DESTINATION_CONFLICT"));
            }
            report.base_url = Some(config.base_url.clone());
            report.needs_key = false;
            report.key_status = "reentered".into();
            report.error_code = None;
            report.completed = true;
            write_json(&self.path("migration.json"), &report)?;
            return Ok(report);
        }
        // A corrupt/unavailable config must not unwind the progress copy.
        let config_result = (|| -> Result<Option<Config>> {
            let Some(value) = read_json(&legacy_dir.join("connection.json"))? else {
                return Ok(None);
            };
            report.needs_key = true;
            report.key_status = "needsKey".into();
            let base_url = validate_base_url(string(&value, "baseUrl", "CONFIG_INVALID")?)?;
            if let Some(endpoint) = &report.base_url {
                if endpoint != &base_url {
                    return Err(ClientError::new("PROGRESS_ENDPOINT_MISMATCH"));
                }
            } else {
                report.base_url = Some(base_url.clone());
            }
            exact(
                &value,
                &["version", "baseUrl", "keyCiphertext"],
                "CONFIG_INVALID",
            )?;
            if value["version"] != 1 {
                return Err(ClientError::new("LEGACY_CIPHER_UNSUPPORTED"));
            }
            let key = legacy::decrypt(
                string(&value, "keyCiphertext", "CONFIG_INVALID")?,
                explicit_local_state_paths,
                self.cipher.as_ref(),
            )?;
            Ok(Some(Config {
                base_url,
                key: key.to_string(),
            }))
        })();
        write_json(&self.path("migration.json"), &report)?;
        match config_result {
            Ok(Some(config)) => match self.save_config_inner(&config.base_url, &config.key) {
                Ok(_) => {
                    report.needs_key = false;
                    report.key_status = "imported".into();
                    report.error_code = None;
                }
                Err(error) => {
                    report.needs_key = true;
                    report.error_code = Some(error.code);
                }
            },
            Ok(None) if report.needs_key => {
                report.error_code = Some("LEGACY_CONFIG_MISSING".into())
            }
            Ok(None) => {}
            Err(error) => {
                report.needs_key = true;
                report.key_status = "needsKey".into();
                report.error_code = Some(error.code);
            }
        }
        report.completed = true;
        write_json(&self.path("migration.json"), &report)?;
        Ok(report)
    }
}

impl fish_core::ProgressStore for Store {
    fn load_progress(&self, base_url: &str) -> Result<Option<Value>> {
        Store::load_progress(self, base_url)
    }
    fn save_progress(&self, data: Value) -> Result<()> {
        Store::save_progress(self, data)
    }
}

fn string<'a>(v: &'a Value, key: &str, code: &str) -> Result<&'a str> {
    v.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| ClientError::new(code))
}
fn exact(v: &Value, keys: &[&str], code: &str) -> Result<()> {
    let Some(m) = v.as_object() else {
        return Err(ClientError::new(code));
    };
    if m.len() != keys.len() || keys.iter().any(|key| !m.contains_key(*key)) {
        return Err(ClientError::new(code));
    }
    Ok(())
}
fn preferences(value: &Value) -> Result<Preferences> {
    let font_size = if value["version"] == 1 {
        exact(value, &["version", "theme"], "PREFERENCES_INVALID")?;
        "medium"
    } else if value["version"] == 2 {
        exact(
            value,
            &["version", "theme", "fontSize"],
            "PREFERENCES_INVALID",
        )?;
        string(value, "fontSize", "INVALID_FONT_SIZE")?
    } else {
        return Err(ClientError::new("PREFERENCES_INVALID"));
    };
    Ok(Preferences {
        version: 2,
        theme: validate_theme(string(value, "theme", "INVALID_THEME")?)?,
        font_size: validate_font_size(font_size)?,
    })
}
fn validate_progress(mut value: Value) -> Result<Value> {
    let object = value
        .as_object()
        .ok_or_else(|| ClientError::new("PROGRESS_INVALID"))?;
    if object.get("version").and_then(Value::as_u64) != Some(1)
        || ["baseUrl", "sessionId", "cursor", "pendingRequestId"]
            .iter()
            .any(|k| !object.contains_key(*k))
    {
        return Err(ClientError::new("PROGRESS_INVALID"));
    }
    let endpoint = validate_base_url(string(&value, "baseUrl", "PROGRESS_INVALID")?)?;
    if !value["sessionId"].is_null() {
        validate_id(string(&value, "sessionId", "PROGRESS_INVALID")?)?;
    }
    if !value["cursor"].is_null() {
        validate_cursor(&value["cursor"])?;
    }
    if !value["pendingRequestId"].is_null() {
        validate_uuid(string(&value, "pendingRequestId", "PROGRESS_INVALID")?)?;
    }
    value["baseUrl"] = Value::String(endpoint);
    Ok(value) // Preserve additive fields and original pending UUID spelling.
}
fn publish_if_absent(path: &Path, value: &Value) -> Result<()> {
    if let Some(existing) = read_json(path)? {
        if &existing != value {
            return Err(ClientError::new("MIGRATION_DESTINATION_CONFLICT"));
        }
        return Ok(());
    }
    write_json(path, value)
}
fn stage_json(
    from: &Path,
    stage: &Path,
    name: &str,
    validate: impl Fn(Value) -> Result<Value>,
) -> Result<Option<Value>> {
    if let Some(value) = read_json(&stage.join(name))? {
        return validate(value).map(Some);
    }
    let Some(value) = read_json(&from.join(name))? else {
        return Ok(None);
    };
    let value = validate(value)?;
    write_json(&stage.join(name), &value)?;
    let copied =
        read_json(&stage.join(name))?.ok_or_else(|| ClientError::new("MIGRATION_COPY_FAILED"))?;
    if copied != value {
        return Err(ClientError::new("MIGRATION_COPY_FAILED"));
    }
    validate(copied).map(Some)
}
fn ensure_disjoint(destination: &Path, source: &Path) -> Result<()> {
    fn resolve(path: &Path) -> Result<PathBuf> {
        let absolute =
            std::path::absolute(path).map_err(|_| ClientError::new("MIGRATION_PATH_INVALID"))?;
        if absolute
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return Err(ClientError::new("MIGRATION_PATH_INVALID"));
        }
        let mut ancestor = absolute.as_path();
        let mut tail = Vec::new();
        while !ancestor
            .try_exists()
            .map_err(|_| ClientError::new("MIGRATION_PATH_INVALID"))?
        {
            tail.push(
                ancestor
                    .file_name()
                    .ok_or_else(|| ClientError::new("MIGRATION_PATH_INVALID"))?
                    .to_os_string(),
            );
            ancestor = ancestor
                .parent()
                .ok_or_else(|| ClientError::new("MIGRATION_PATH_INVALID"))?;
        }
        let mut resolved =
            fs::canonicalize(ancestor).map_err(|_| ClientError::new("MIGRATION_PATH_INVALID"))?;
        for component in tail.into_iter().rev() {
            resolved.push(component);
        }
        Ok(resolved)
    }
    let destination = resolve(destination)?;
    let source = resolve(source)?;
    if destination.starts_with(&source) || source.starts_with(&destination) {
        return Err(ClientError::new("MIGRATION_PATH_OVERLAP"));
    }
    Ok(())
}
