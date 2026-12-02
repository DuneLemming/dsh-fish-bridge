#![cfg(windows)]
mod geometry;
mod observation;
mod thumbnail;
mod window_messages;
mod windows;

use base64::{engine::general_purpose::STANDARD, Engine};
use fish_core::{
    AttachmentDraft, AttachmentInput, Client, ClientError, DraftAttachment, UploadControl,
};
use fish_store::{MigrationReport, Preferences, Store};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{Manager, Webview};
use tauri_plugin_dialog::DialogExt;
use windows::DesktopWindows;

pub const BRIDGE_JS: &str = include_str!("../../bridge.js");
type Result<T> = fish_core::Result<T>;

struct Presentation {
    core: Value,
    preferences: Preferences,
    draft: AttachmentDraft,
    uncertain: Option<(String, Vec<String>)>,
    migration: Option<MigrationReport>,
}
struct Runtime {
    app: tauri::AppHandle,
    windows: DesktopWindows,
    store: Arc<Store>,
    client: tokio::sync::Mutex<Option<Client>>,
    presentation: Mutex<Presentation>,
    cancel: Mutex<Option<UploadControl>>,
    mutation: AtomicBool,
    wake: tokio::sync::Notify,
    quitting: AtomicBool,
    recovery_required: AtomicBool,
    observation: observation::Observation,
    observation_id: String,
    observation_mutation: AtomicBool,
}
struct Mutation<'a>(&'a AtomicBool);
impl Drop for Mutation<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
impl Runtime {
    fn begin_mutation(&self) -> Result<Mutation<'_>> {
        self.mutation
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| ClientError::new("BUSY"))?;
        Ok(Mutation(&self.mutation))
    }
    fn snapshot(&self) -> Value {
        let p = self.presentation.lock().unwrap_or_else(|e| e.into_inner());
        let mut value = p.core.clone();
        value["theme"] = json!(p.preferences.theme);
        value["fontSize"] = json!(p.preferences.font_size);
        value["draftAttachments"] = p.draft.snapshot();
        value["version"] = json!(env!("CARGO_PKG_VERSION"));
        if let Some(migration) = &p.migration {
            value["migration"] = serde_json::to_value(migration).unwrap_or(Value::Null);
        }
        drop(p);
        value["desktopObservation"] = self.observation.snapshot();
        if let Some(fields) = self.windows.snapshot_fields().as_object() {
            for (key, field) in fields {
                value[key] = field.clone();
            }
        }
        value
    }
    fn send_state(&self, label: &str, snapshot: &Value) {
        if let Some(webview) = self.app.get_webview(label) {
            // Emitter event listeners default to Any, which is not a confidentiality
            // boundary. Evaluate a serialized value only in the intended local view.
            if let Ok(json) = serde_json::to_string(snapshot) {
                let json = json
                    .replace('\u{2028}', "\\u2028")
                    .replace('\u{2029}', "\\u2029");
                let _ = webview.eval(format!(
                    "window.__fishReceiveState&&window.__fishReceiveState({json});"
                ));
            }
        }
    }
    fn publish(&self) {
        let snapshot = self.snapshot();
        // Pet and settings do not receive every conversation/attachment body.
        self.send_state("chat", &snapshot);
        let mut summary = snapshot;
        summary["messages"] = json!([]);
        summary["draftAttachments"] = json!([]);
        if let Some(request) = summary
            .get_mut("lastRequest")
            .and_then(Value::as_object_mut)
        {
            request.remove("reply");
            request.remove("messages");
        }
        for label in ["pet", "settings"] {
            self.send_state(label, &summary);
        }
    }
    fn accept_core(&self, core: Value) {
        let mut p = self.presentation.lock().unwrap_or_else(|e| e.into_inner());
        let owner = core["baseUrl"]
            .as_str()
            .zip(core["sessionId"].as_str())
            .map(|(url, session)| format!("{url}:{session}"));
        match owner {
            Some(owner) => p.draft.bind(owner),
            None => p.draft.clear(),
        }
        if let Some((request_id, ids)) = p.uncertain.clone() {
            if core["lastRequest"]["requestId"] == request_id
                && matches!(
                    core["lastRequest"]["status"].as_str(),
                    Some("accepted" | "running" | "completed" | "failed")
                )
            {
                for id in ids {
                    let _ = p.draft.remove(&id);
                }
                p.uncertain = None;
            }
        }
        let observation_session = if core["connected"] == true {
            core["sessionId"].as_str().map(str::to_string)
        } else {
            None
        };
        let observation_supported = core["desktopObservationSupported"] == true;
        p.core = core;
        drop(p);
        self.observation
            .sync_session(observation_session, observation_supported);
        self.publish();
    }
    fn attach(self: &Arc<Self>, client: &mut Client) {
        let weak = Arc::downgrade(self);
        client.set_publisher(Arc::new(move |snapshot| {
            if let Some(state) = weak.upgrade() {
                state.accept_core(snapshot);
            }
        }));
        *self.cancel.lock().unwrap_or_else(|e| e.into_inner()) = Some(client.upload_control());
    }
    fn editable_owner(&self) -> Result<String> {
        let p = self.presentation.lock().unwrap_or_else(|e| e.into_inner());
        let s = &p.core;
        require(s["configured"] == true, "NOT_CONFIGURED")?;
        require(s["connected"] == true, "NOT_CONNECTED")?;
        require(s["attachmentsSupported"] == true, "ATTACHMENTS_UNSUPPORTED")?;
        require(
            s["busy"] != true && s["sendingAttachments"] != true && s["pendingRequestId"].is_null(),
            "BUSY",
        )?;
        let url = s["baseUrl"]
            .as_str()
            .ok_or_else(|| ClientError::new("NOT_CONFIGURED"))?;
        let session = s["sessionId"]
            .as_str()
            .ok_or_else(|| ClientError::new("SESSION_CHANGED"))?;
        Ok(format!("{url}:{session}"))
    }
}
fn require(condition: bool, code: &str) -> Result<()> {
    if condition {
        Ok(())
    } else {
        Err(ClientError::new(code))
    }
}
fn text(value: &Value) -> Result<&str> {
    value
        .as_str()
        .ok_or_else(|| ClientError::new("INVALID_INPUT"))
}
fn exact(value: &Value, keys: &[&str]) -> Result<()> {
    let map = value
        .as_object()
        .ok_or_else(|| ClientError::new("INVALID_INPUT"))?;
    require(
        map.len() == keys.len() && keys.iter().all(|key| map.contains_key(*key)),
        "INVALID_INPUT",
    )
}
fn native<T>(value: tauri::Result<T>, code: &'static str) -> Result<T> {
    // Fixed operation-specific codes only: no native exception, path or secret.
    value.map_err(|_| ClientError::new(code))
}
fn initial_snapshot(migration: Option<&MigrationReport>, progress: Option<&Value>) -> Value {
    json!({"configured":false,"baseUrl":migration.and_then(|m|m.base_url.clone()).unwrap_or_default(),
        "sessionId":progress.and_then(|p|p.get("sessionId")).cloned().unwrap_or(Value::Null),
        "cursor":progress.and_then(|p|p.get("cursor")).cloned().unwrap_or(Value::Null),
        "pendingRequestId":progress.and_then(|p|p.get("pendingRequestId")).cloned().unwrap_or(Value::Null),
        "connected":false,"busy":false,"messages":[],"lastRequest":null,"notice":"SETUP_REQUIRED",
        "unreadCount":0,"unreadRevision":0,"historyReady":false,"appearancePose":"auto",
        "attachmentsSupported":false,"sendingAttachments":false,"attachmentProgress":null})
}

fn authorize(webview: &Webview, operation: &str, payload: &Value) -> Result<()> {
    let label = webview.label();
    require(["pet", "chat", "settings"].contains(&label), "IPC_DENIED")?;
    let url = webview.url().map_err(|_| ClientError::new("IPC_DENIED"))?;
    require(
        url.as_str() == format!("http://tauri.localhost/ui/{label}.html"),
        "IPC_DENIED",
    )?;
    let allowed: &[&str] = match operation {
        "snapshot" => &["pet", "chat", "settings"],
        "configure" | "theme" | "font-size" | "quit" | "hide-settings" | "desktop-observation" => {
            &["settings"]
        }
        "submit"
        | "read"
        | "cancel-attachment-upload"
        | "choose-attachments"
        | "add-attachments"
        | "remove-attachment"
        | "preview-attachment"
        | "save-attachment"
        | "hide-chat"
        | "reading" => &["chat"],
        "show-chat" => &["pet", "settings"],
        "show-settings" => &["pet", "chat"],
        "toggle-chat" | "menu" | "drag" => &["pet"],
        "start-window-drag" => &["chat", "settings"],
        _ => return Err(ClientError::new("IPC_DENIED")),
    };
    require(allowed.contains(&label), "IPC_DENIED")?;
    if matches!(
        operation,
        "snapshot"
            | "quit"
            | "hide-settings"
            | "cancel-attachment-upload"
            | "choose-attachments"
            | "hide-chat"
            | "reading"
            | "show-chat"
            | "show-settings"
            | "toggle-chat"
            | "menu"
            | "start-window-drag"
    ) {
        require(payload.is_null(), "INVALID_INPUT")?;
    }
    Ok(())
}

#[tauri::command]
async fn fish_command(
    app: tauri::AppHandle,
    webview: Webview,
    operation: String,
    payload: Value,
) -> std::result::Result<Value, String> {
    let result = async {
        authorize(&webview, &operation, &payload)?;
        // WebView scripts can run during DesktopWindows::create, before setup
        // registers Runtime. Report this bounded startup state explicitly rather
        // than letting Tauri reject a missing State argument as an opaque IPC error.
        let state = app
            .try_state::<Arc<Runtime>>()
            .ok_or_else(|| ClientError::new("HOST_STARTING"))?;
        execute(state.inner(), webview.label(), &operation, payload).await
    }
    .await;
    Ok(match result {
        Ok(data) => json!({"ok":true,"data":data}),
        Err(error) => json!({"ok":false,"code":error.code}),
    })
}

async fn execute(
    state: &Arc<Runtime>,
    label: &str,
    operation: &str,
    payload: Value,
) -> Result<Value> {
    match operation {
        "snapshot" => {
            let mut snapshot = state.snapshot();
            if label != "chat" {
                snapshot["messages"] = json!([]);
                snapshot["draftAttachments"] = json!([]);
                if let Some(request) = snapshot
                    .get_mut("lastRequest")
                    .and_then(Value::as_object_mut)
                {
                    request.remove("reply");
                    request.remove("messages");
                }
            }
            return Ok(snapshot);
        }
        "show-chat" => native(state.windows.show_chat(), "WINDOW_CHAT_FAILED")?,
        "hide-chat" => native(state.windows.hide_chat(), "WINDOW_CHAT_FAILED")?,
        "toggle-chat" => native(state.windows.toggle_chat(), "WINDOW_CHAT_FAILED")?,
        "reading" => {
            let target = native(state.windows.toggle_reading(), "WINDOW_READING_FAILED")?;
            state.publish();
            return Ok(target);
        }
        "show-settings" => native(state.windows.show_settings(), "WINDOW_SETTINGS_FAILED")?,
        "hide-settings" => native(state.windows.hide_settings(), "WINDOW_SETTINGS_FAILED")?,
        "menu" => native(state.windows.show_menu(), "WINDOW_MENU_FAILED")?,
        "drag" => {
            native(
                state.windows.move_pet(text(&payload)?),
                "WINDOW_DRAG_FAILED",
            )?;
            return Ok(Value::Null);
        }
        "start-window-drag" => {
            native(state.windows.start_dragging(label), "WINDOW_DRAG_FAILED")?;
            return Ok(Value::Null);
        }
        "quit" => {
            state.quitting.store(true, Ordering::Release);
            state.observation.clear_connection();
            if let Some(cancel) = state
                .cancel
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
            {
                cancel.cancel();
            }
            state.windows.begin_quit();
            state.app.exit(0);
            return Ok(Value::Null);
        }
        "cancel-attachment-upload" => {
            if let Some(cancel) = state
                .cancel
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
            {
                cancel.cancel();
            }
            return Ok(json!({}));
        }
        "read" => {
            let revision = payload
                .as_u64()
                .ok_or_else(|| ClientError::new("INVALID_UNREAD_REVISION"))?;
            require(state.windows.is_chat_focused_visible(), "CHAT_NOT_FOCUSED")?;
            let mut lock = state.client.lock().await;
            require(state.windows.is_chat_focused_visible(), "CHAT_NOT_FOCUSED")?;
            if let Some(client) = lock.as_mut() {
                client.mark_read(revision)?;
            }
            return Ok(Value::Null);
        }
        "desktop-observation" => {
            let enabled = payload
                .as_bool()
                .ok_or_else(|| ClientError::new("INVALID_INPUT"))?;
            state
                .observation_mutation
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .map_err(|_| ClientError::new("BUSY"))?;
            let _guard = Mutation(&state.observation_mutation);
            let store = state.store.clone();
            let id = state.observation_id.clone();
            if !enabled {
                state.observation.revoke();
                // Persist revocation while awaiting native teardown, not afterwards.
                // A driver that stalls must not leave the next launch enabled.
                let (stopped, saved) = tokio::join!(
                    state.observation.set_enabled(false),
                    tauri::async_runtime::spawn_blocking(move || store.save_observation(false, &id))
                );
                saved.map_err(|_| ClientError::new("STORAGE_WRITE_FAILED"))??;
                stopped.map_err(|_| ClientError::new("OBSERVATION_STOP_FAILED"))?;
            } else {
                tauri::async_runtime::spawn_blocking(move || store.save_observation(true, &id))
                    .await
                    .map_err(|_| ClientError::new("STORAGE_WRITE_FAILED"))??;
                state
                    .observation
                    .set_enabled(true)
                    .await
                    .map_err(|_| ClientError::new("OBSERVATION_UNAVAILABLE"))?;
            }
            state.publish();
            return Ok(state.observation.snapshot());
        }
        "theme" | "font-size" => {
            let _guard = state.begin_mutation()?;
            let current = state
                .presentation
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .preferences
                .clone();
            let theme = if operation == "theme" {
                text(&payload)?.to_string()
            } else {
                current.theme
            };
            let size = if operation == "font-size" {
                text(&payload)?.to_string()
            } else {
                current.font_size
            };
            let store = state.store.clone();
            let preferences =
                tauri::async_runtime::spawn_blocking(move || store.save_preferences(&theme, &size))
                    .await
                    .map_err(|_| ClientError::new("STORAGE_WRITE_FAILED"))??;
            native(
                state.windows.set_theme(&preferences.theme),
                "WINDOW_THEME_FAILED",
            )?;
            state
                .presentation
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .preferences = preferences.clone();
            state.publish();
            return Ok(json!({"theme":preferences.theme,"fontSize":preferences.font_size}));
        }
        "configure" => return configure(state, payload).await,
        "submit" => return submit(state, payload).await,
        "choose-attachments" | "add-attachments" | "remove-attachment" => {
            return change_attachments(state, operation, payload).await
        }
        "preview-attachment" | "save-attachment" => {
            return download_attachment(state, operation, payload).await
        }
        _ => return Err(ClientError::new("IPC_DENIED")),
    }
    state.publish();
    Ok(Value::Null)
}

async fn configure(state: &Arc<Runtime>, payload: Value) -> Result<Value> {
    exact(&payload, &["baseUrl", "key"])?;
    let base = fish_core::contract::validate_base_url(text(&payload["baseUrl"])?)?;
    let key = fish_core::contract::validate_key(text(&payload["key"])?)?;
    let _guard = state.begin_mutation()?;
    require(
        !state.recovery_required.load(Ordering::Acquire),
        "STORAGE_RESTART_REQUIRED",
    )?;
    let mut lock = state.client.lock().await;
    if let Some(old) = lock.as_ref() {
        require(
            old.pending_request_id().is_none() || old.base_url() == base,
            "PENDING_ENDPOINT_CHANGE",
        )?;
    }
    let store = state.store.clone();
    let same = lock.as_ref().map(|c| c.base_url() == base).unwrap_or(false);
    let switching = lock.as_ref().map(|c| c.base_url() != base).unwrap_or(false);
    // Validate the replacement before persisting. Key material never enters a snapshot.
    let progress = if switching {
        None
    } else {
        store.load_progress(&base)?
    };
    let mut replacement = Client::new(&base, &key, store.clone(), progress)?;
    if let Some(previous) = lock.as_ref() {
        replacement
            .seed_unread_revision(previous.snapshot()["unreadRevision"].as_u64().unwrap_or(0))?;
    }
    let config = match store.save_config(&base, &key) {
        Ok(config) => config,
        Err(_) => {
            // A durable switch journal may already commit a different endpoint.
            // Stop the old owner instead of sending or writing stale state. Startup
            // recovers the journal before loading either config or progress.
            if let Some(old) = lock.as_mut() {
                old.stop();
            }
            *lock = None;
            *state.cancel.lock().unwrap_or_else(|e| e.into_inner()) = None;
            state.recovery_required.store(true, Ordering::Release);
            state.observation.clear_connection();
            let mut snapshot = state
                .presentation
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .core
                .clone();
            snapshot["connected"] = json!(false);
            snapshot["busy"] = json!(false);
            snapshot["notice"] = json!("STORAGE_RESTART_REQUIRED");
            drop(lock);
            state.accept_core(snapshot);
            return Err(ClientError::new("STORAGE_RESTART_REQUIRED"));
        }
    };
    if same {
        let client = lock.as_mut().unwrap();
        client.reconfigure_same_endpoint(&config.key)?;
        state.attach(client);
    } else {
        state.attach(&mut replacement);
        *lock = Some(replacement);
    }
    state
        .presentation
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .migration = store.load_migration()?;
    let snapshot = lock.as_ref().unwrap().snapshot();
    drop(lock);
    state
        .observation
        .set_connection(config.base_url.clone(), config.key.clone())
        .map_err(|_| ClientError::new("OBSERVATION_UNAVAILABLE"))?;
    state.accept_core(snapshot);
    state.wake.notify_one();
    Ok(json!({"baseUrl":base}))
}

async fn submit(state: &Arc<Runtime>, payload: Value) -> Result<Value> {
    let text = text(&payload)?.to_string();
    let _guard = state.begin_mutation()?;
    let (items, expected, base) = {
        let p = state.presentation.lock().unwrap_or_else(|e| e.into_inner());
        (
            p.draft.items().to_vec(),
            p.core["sessionId"].as_str().map(str::to_string),
            p.core["baseUrl"].as_str().unwrap_or("").to_string(),
        )
    };
    let mut lock = state.client.lock().await;
    let client = lock
        .as_mut()
        .ok_or_else(|| ClientError::new("NOT_CONFIGURED"))?;
    require(
        client.base_url() == base && client.session_id() == expected.as_deref(),
        "SESSION_CHANGED",
    )?;
    let result = client.submit(&text, &items, expected.as_deref()).await?;
    {
        let mut p = state.presentation.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(
            result["status"].as_str(),
            Some("accepted" | "running" | "completed" | "failed")
        ) {
            p.draft.clear();
        } else if result["status"] == "uncertain" {
            p.uncertain = Some((
                result["requestId"].as_str().unwrap_or("").into(),
                items.iter().map(|i| i.id.clone()).collect(),
            ));
        }
    }
    let snapshot = client.snapshot();
    drop(lock);
    state.accept_core(snapshot);
    state.wake.notify_one();
    Ok(result)
}

async fn change_attachments(
    state: &Arc<Runtime>,
    operation: &str,
    payload: Value,
) -> Result<Value> {
    let _guard = state.begin_mutation()?;
    let owner = state.editable_owner()?;
    if operation == "remove-attachment" {
        let mut p = state.presentation.lock().unwrap_or_else(|e| e.into_inner());
        p.draft.remove(text(&payload)?)?;
        drop(p);
        state.publish();
        return Ok(json!({}));
    }
    let inputs = if operation == "choose-attachments" {
        let app = state.app.clone();
        let window = state.windows.active_chat();
        let files = tauri::async_runtime::spawn_blocking(move || {
            app.dialog()
                .file()
                .set_parent(&window)
                .set_title("添加图片或附件")
                .blocking_pick_files()
        })
        .await
        .map_err(|_| ClientError::new("LOCAL_ERROR"))?;
        let Some(files) = files else {
            return Ok(json!({"cancelled":true}));
        };
        let paths = files
            .into_iter()
            .map(|p| {
                p.into_path()
                    .map_err(|_| ClientError::new("ATTACHMENT_INVALID"))
            })
            .collect::<Result<Vec<_>>>()?;
        tauri::async_runtime::spawn_blocking(move || fish_store::read_chosen_files(&paths))
            .await
            .map_err(|_| ClientError::new("ATTACHMENT_INVALID"))??
    } else {
        let values = payload
            .as_array()
            .ok_or_else(|| ClientError::new("ATTACHMENT_INVALID"))?;
        require(!values.is_empty() && values.len() <= 5, "ATTACHMENT_LIMIT")?;
        let mut inputs = Vec::new();
        let mut total = 0;
        for value in values {
            exact(value, &["name", "mediaType", "dataBase64"])?;
            let encoded = text(&value["dataBase64"])?;
            require(encoded.len() <= 35 * 1024 * 1024, "ATTACHMENT_TOO_LARGE")?;
            let data = STANDARD
                .decode(encoded)
                .map_err(|_| ClientError::new("ATTACHMENT_INVALID"))?;
            total += data.len();
            require(total <= 25 * 1024 * 1024, "ATTACHMENT_TOO_LARGE")?;
            inputs.push(AttachmentInput {
                name: text(&value["name"])?.into(),
                data,
                media_type: value["mediaType"].as_str().map(str::to_string),
            });
        }
        inputs
    };
    require(state.editable_owner()? == owner, "SESSION_CHANGED")?;
    let mut items = Vec::new();
    for input in inputs {
        let mut item = DraftAttachment::new(input.name, input.data, input.media_type)?;
        if item.kind == "image" {
            item.preview_url = thumbnail::make(&item.data);
        }
        items.push(item);
    }
    {
        let mut p = state.presentation.lock().unwrap_or_else(|e| e.into_inner());
        p.draft.bind(owner);
        p.draft.add_items(items)?;
    }
    state.publish();
    Ok(json!({"cancelled":false}))
}

async fn download_attachment(
    state: &Arc<Runtime>,
    operation: &str,
    payload: Value,
) -> Result<Value> {
    exact(&payload, &["messageId", "index"])?;
    let message_id = text(&payload["messageId"])?.to_string();
    let index = payload["index"]
        .as_u64()
        .filter(|i| *i < 100)
        .ok_or_else(|| ClientError::new("ATTACHMENT_INVALID"))? as usize;
    let _guard = state.begin_mutation()?;
    let download = {
        let lock = state.client.lock().await;
        let client = lock
            .as_ref()
            .ok_or_else(|| ClientError::new("NOT_CONFIGURED"))?;
        client.download_context(&message_id, index)?
    };
    let expected = download.descriptor();
    let destination = if operation == "save-attachment" {
        let app = state.app.clone();
        let window = state.windows.active_chat();
        let name = expected["name"]
            .as_str()
            .unwrap_or("attachment")
            .to_string();
        let target = tauri::async_runtime::spawn_blocking(move || {
            app.dialog()
                .file()
                .set_parent(&window)
                .set_title("保存附件")
                .set_file_name(name)
                .blocking_save_file()
        })
        .await
        .map_err(|_| ClientError::new("LOCAL_ERROR"))?;
        let Some(target) = target else {
            return Ok(json!({"cancelled":true}));
        };
        Some(
            target
                .into_path()
                .map_err(|_| ClientError::new("ATTACHMENT_SAVE_FAILED"))?,
        )
    } else {
        require(expected["kind"] == "image", "ATTACHMENT_INVALID")?;
        None
    };
    let bytes = download.read().await?;
    let lock = state.client.lock().await;
    let client = lock
        .as_ref()
        .ok_or_else(|| ClientError::new("NOT_CONFIGURED"))?;
    client.validate_download_context(&download)?;
    if let Some(path) = destination {
        fish_store::write_download(&path, &bytes.data)?;
        Ok(json!({"cancelled":false}))
    } else {
        Ok(
            json!({"dataUrl":format!("data:{};base64,{}",bytes.media_type.unwrap_or_else(||"image/png".into()),STANDARD.encode(bytes.data))}),
        )
    }
}

fn start_polling(state: Arc<Runtime>) {
    tauri::async_runtime::spawn(async move {
        loop {
            if state.quitting.load(Ordering::Acquire) {
                break;
            }
            let delay = {
                let mut lock = state.client.lock().await;
                if let Some(client) = lock.as_mut() {
                    let _ = client.poll_once().await;
                    client.next_poll_delay()
                } else {
                    Duration::from_secs(30)
                }
            };
            tokio::select! { _=tokio::time::sleep(delay)=>{}, _=state.wake.notified()=>{} }
        }
    });
}

pub fn run() {
    let application = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(state) = app.try_state::<Arc<Runtime>>() {
                let _ = state.windows.show_chat();
                state.publish();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![fish_command])
        .setup(|app| {
            let roaming = std::env::var_os("APPDATA")
                .map(PathBuf::from)
                .ok_or("Windows APPDATA unavailable")?;
            let store = Arc::new(Store::new(roaming.join("fish-desktop-tauri")));
            let legacy = roaming.join("fish-desktop-client");
            // Fixed legacy product identifiers only; no arbitrary filesystem search.
            let candidates = [
                legacy.join("Local State"),
                roaming.join("Fish Desktop/Local State"),
                roaming.join("fish-desktop/Local State"),
            ];
            if !roaming.join("fish-desktop-tauri/connection.json").exists() && legacy.exists() {
                store.import_legacy(&legacy, &candidates)?;
            }
            let migration = store.load_migration()?;
            let preferences = store.load_preferences()?;
            let config = store.load_config()?;
            let progress = match config
                .as_ref()
                .map(|c| c.base_url.as_str())
                .or_else(|| migration.as_ref().and_then(|m| m.base_url.as_deref()))
            {
                Some(url) => store.load_progress(url)?,
                None => None,
            };
            let observation_settings = store.load_observation(&uuid::Uuid::new_v4().to_string())?;
            let client = match &config {
                Some(config) => Some(Client::new(
                    &config.base_url,
                    &config.key,
                    store.clone(),
                    progress.clone(),
                )?),
                None => None,
            };
            let windows =
                DesktopWindows::create(app.handle(), &preferences.theme, client.is_some())?;
            let core = client
                .as_ref()
                .map(Client::snapshot)
                .unwrap_or_else(|| initial_snapshot(migration.as_ref(), progress.as_ref()));
            let observation_app = app.handle().clone();
            let exclusion_windows = windows.clone();
            let observation = observation::Observation::new(
                observation_settings.enabled,
                observation_settings.client_id.clone(),
                Arc::new(move |_| {
                    if let Some(runtime) = observation_app.try_state::<Arc<Runtime>>() {
                        runtime.publish();
                    }
                }),
                Arc::new(move || {
                    exclusion_windows
                        .exclude_from_capture()
                        .map_err(|_| "permission_denied".to_string())
                }),
            );
            if let Some(config) = &config {
                observation
                    .set_connection(config.base_url.clone(), config.key.clone())
                    .map_err(std::io::Error::other)?;
            }
            let state = Arc::new(Runtime {
                app: app.handle().clone(),
                windows,
                store,
                client: tokio::sync::Mutex::new(None),
                presentation: Mutex::new(Presentation {
                    core,
                    preferences,
                    draft: AttachmentDraft::new(),
                    uncertain: None,
                    migration,
                }),
                cancel: Mutex::new(None),
                mutation: AtomicBool::new(false),
                wake: tokio::sync::Notify::new(),
                quitting: AtomicBool::new(false),
                recovery_required: AtomicBool::new(false),
                observation,
                observation_id: observation_settings.client_id,
                observation_mutation: AtomicBool::new(false),
            });
            if let Some(mut client) = client {
                state.attach(&mut client);
                *state.client.blocking_lock() = Some(client);
            }
            app.manage(state.clone());
            state.publish();
            state.observation.start();
            start_polling(state);
            Ok(())
        })
        .build(tauri::generate_context!());
    let application = match application {
        Ok(application) => application,
        Err(_) => {
            // A fixed native dialog works even if WebView2 initialization failed.
            let message: Vec<u16> = "Fish Desktop 启动失败。请确认已安装 Microsoft Edge WebView2 Runtime，并检查本地数据权限。旧客户端数据不会被覆盖；请勿删除待确认状态。\0".encode_utf16().collect();
            let title: Vec<u16> = "Fish Desktop WebView2\0".encode_utf16().collect();
            unsafe {
                ::windows::Win32::UI::WindowsAndMessaging::MessageBoxW(
                    None,
                    ::windows::core::PCWSTR(message.as_ptr()),
                    ::windows::core::PCWSTR(title.as_ptr()),
                    ::windows::Win32::UI::WindowsAndMessaging::MB_OK
                        | ::windows::Win32::UI::WindowsAndMessaging::MB_ICONERROR,
                );
            }
            return;
        }
    };
    application.run(|app, event| {
        if let tauri::RunEvent::ExitRequested { .. } = event {
            if let Some(state) = app.try_state::<Arc<Runtime>>() {
                state.quitting.store(true, Ordering::Release);
                state.observation.clear_connection();
                if let Some(cancel) = state
                    .cancel
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .as_ref()
                {
                    cancel.cancel();
                }
                state.windows.begin_quit();
            }
        }
    });
}
