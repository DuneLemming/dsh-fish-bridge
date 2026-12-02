use crate::{api::*, contract::*};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::Instant;
use uuid::Uuid;

pub trait ProgressStore: Send + Sync {
    fn load_progress(&self, base_url: &str) -> Result<Option<Value>>;
    fn save_progress(&self, progress: Value) -> Result<()>;
}
/// A short, non-blocking host callback. It must never re-enter or lock Client.
pub type Publisher = Arc<dyn Fn(Value) + Send + Sync>;
#[derive(Default)]
struct Publication {
    snapshot: Value,
    generation: u64,
}

/// Read-only download authorization captured from trusted message metadata.
/// The host may release Client's mutex before `read`, then must validate the
/// context against the current owner before saving bytes or returning a preview.
#[derive(Clone)]
pub struct AttachmentDownload {
    api: Arc<dyn Api>,
    owner: Arc<()>,
    base_url: String,
    session_id: String,
    message_id: String,
    index: usize,
    descriptor: Value,
}
impl AttachmentDownload {
    pub fn base_url(&self) -> &str {
        &self.base_url
    }
    pub fn session_id(&self) -> &str {
        &self.session_id
    }
    pub fn message_id(&self) -> &str {
        &self.message_id
    }
    pub fn index(&self) -> usize {
        self.index
    }
    pub fn descriptor(&self) -> &Value {
        &self.descriptor
    }
    pub async fn read(&self) -> Result<AttachmentBytes> {
        self.api
            .read_attachment(
                &self.message_id,
                self.index,
                &self.descriptor,
                &UploadControl::default(),
            )
            .await
    }
}

/// The sole owner of conversation state. The host serializes poll/submit with
/// one async mutex; publication and cancellation must never acquire that mutex.
pub struct Client {
    api: Arc<dyn Api>,
    download_owner: Arc<()>,
    store: Arc<dyn ProgressStore>,
    publisher: Option<Publisher>,
    cursor: Option<u64>,
    session_id: Option<String>,
    pending_request_id: Option<String>,
    messages: Vec<Value>,
    capabilities: Option<Value>,
    conversation: bool,
    sending_attachments: bool,
    upload_control: UploadControl,
    attachment_progress: Option<Value>,
    history_cursor: Option<u64>,
    history_message_ids: HashSet<String>,
    replayed_messages: usize,
    unread_ids: HashSet<String>,
    unread_revision: u64,
    busy: bool,
    connected: bool,
    initialized: bool,
    last_request: Option<Value>,
    notice: Option<String>,
    failures: u32,
    appearance_pose: String,
    appearance_deadline: Option<Instant>,
    appearance_timer: Option<tokio::task::JoinHandle<()>>,
    published: Arc<Mutex<Publication>>,
}
impl Drop for Client {
    fn drop(&mut self) {
        self.upload_control.cancel();
        if let Some(timer) = self.appearance_timer.take() {
            timer.abort();
        }
    }
}
impl Client {
    pub fn new(
        base_url: &str,
        key: &str,
        store: Arc<dyn ProgressStore>,
        progress: Option<Value>,
    ) -> Result<Self> {
        Self::with_api(Arc::new(HttpApi::new(base_url, key)?), store, progress)
    }
    /// Dependency injection for deterministic, network-free contract tests.
    pub fn with_api(
        api: Arc<dyn Api>,
        store: Arc<dyn ProgressStore>,
        progress: Option<Value>,
    ) -> Result<Self> {
        validate_base_url(api.base_url())?;
        validate_key(api.key())?;
        let (mut cursor, mut session_id, mut pending_request_id) = (None, None, None);
        if let Some(p) = progress {
            require(p.is_object(), "STORAGE_INVALID")?;
            if let Some(base) = p.get("baseUrl") {
                require(
                    base.as_str() == Some(api.base_url()),
                    "PROGRESS_ENDPOINT_MISMATCH",
                )?;
            }
            if let Some(v) = p.get("version") {
                require(v.as_u64() == Some(1), "STORAGE_INVALID")?;
            }
            let c = p
                .get("cursor")
                .ok_or_else(|| ClientError::new("STORAGE_INVALID"))?;
            if !c.is_null() {
                cursor = Some(validate_cursor(c)?);
            }
            let s = p
                .get("sessionId")
                .ok_or_else(|| ClientError::new("STORAGE_INVALID"))?;
            if !s.is_null() {
                session_id = Some(validate_id(
                    s.as_str()
                        .ok_or_else(|| ClientError::new("STORAGE_INVALID"))?,
                )?);
            }
            let r = p
                .get("pendingRequestId")
                .ok_or_else(|| ClientError::new("STORAGE_INVALID"))?;
            if !r.is_null() {
                pending_request_id = Some(validate_uuid(
                    r.as_str()
                        .ok_or_else(|| ClientError::new("STORAGE_INVALID"))?,
                )?);
            }
        }
        Ok(Self {
            api,
            download_owner: Arc::new(()),
            store,
            publisher: None,
            cursor,
            session_id,
            pending_request_id,
            messages: Vec::new(),
            capabilities: None,
            conversation: false,
            sending_attachments: false,
            upload_control: UploadControl::default(),
            attachment_progress: None,
            history_cursor: None,
            history_message_ids: HashSet::new(),
            replayed_messages: 0,
            unread_ids: HashSet::new(),
            unread_revision: 0,
            busy: false,
            connected: false,
            initialized: false,
            last_request: None,
            notice: None,
            failures: 0,
            appearance_pose: "auto".into(),
            appearance_deadline: None,
            appearance_timer: None,
            published: Arc::new(Mutex::new(Publication::default())),
        })
    }
    pub fn base_url(&self) -> &str {
        self.api.base_url()
    }
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }
    pub fn pending_request_id(&self) -> Option<&str> {
        self.pending_request_id.as_deref()
    }
    pub fn failures(&self) -> u32 {
        self.failures
    }
    pub fn next_poll_delay(&self) -> Duration {
        Duration::from_millis(if self.failures == 0 {
            2000
        } else {
            (2000u64 * 2u64.pow(self.failures.min(4))).min(30000)
        })
    }
    pub fn upload_control(&self) -> UploadControl {
        self.upload_control.clone()
    }
    pub fn set_publisher(&mut self, publisher: Publisher) {
        self.publisher = Some(publisher);
    }
    fn publish(&self) {
        let value = self.snapshot();
        let mut published = self.published.lock().unwrap_or_else(|e| e.into_inner());
        published.snapshot = value.clone();
        // Serialize callbacks with the expiry callback: an old expiry snapshot
        // must never arrive after a newer poll/submit snapshot.
        if let Some(p) = &self.publisher {
            p(value);
        }
    }
    pub fn snapshot(&self) -> Value {
        let pose = if self
            .appearance_deadline
            .map(|d| Instant::now() < d)
            .unwrap_or(false)
        {
            self.appearance_pose.as_str()
        } else {
            "auto"
        };
        json!({"configured":true,"baseUrl":self.api.base_url(),"sessionId":self.session_id,"cursor":self.cursor,"connected":self.connected,"busy":self.busy,"pendingRequestId":self.pending_request_id,"appearancePose":pose,"attachmentsSupported":self.capabilities.as_ref().and_then(|c|c.get("attachments")).map(|a|!a.is_null()).unwrap_or(false),"desktopObservationSupported":self.capabilities.as_ref().and_then(|c|c["desktopObservation"].as_u64())==Some(1),"sendingAttachments":self.sending_attachments,"attachmentProgress":self.attachment_progress,"messages":self.messages,"lastRequest":self.last_request,"notice":self.notice,"unreadCount":self.unread_ids.len(),"unreadRevision":self.unread_revision,"historyReady":self.initialized})
    }
    /// Seed a freshly constructed endpoint's revision above the UI's previous
    /// owner. Never use this to lower or replace a live conversation revision.
    pub fn seed_unread_revision(&mut self, previous: u64) -> Result<()> {
        require(!self.initialized && self.unread_ids.is_empty(), "BUSY")?;
        require(
            previous < 9_007_199_254_740_991,
            "UNREAD_REVISION_EXHAUSTED",
        )?;
        self.unread_revision = self.unread_revision.max(previous + 1);
        self.publish();
        Ok(())
    }
    pub fn mark_read(&mut self, revision: u64) -> Result<bool> {
        require(revision <= 9_007_199_254_740_991, "INVALID_UNREAD_REVISION")?;
        if revision != self.unread_revision || self.unread_ids.is_empty() {
            return Ok(false);
        }
        self.unread_ids.clear();
        self.publish();
        Ok(true)
    }
    fn advance_unread(&mut self) -> Result<()> {
        require(
            self.unread_revision < 9_007_199_254_740_991,
            "UNREAD_REVISION_EXHAUSTED",
        )?;
        self.unread_revision += 1;
        Ok(())
    }
    fn persist(&self) -> Result<()> {
        self.store.save_progress(json!({"baseUrl":self.api.base_url(),"sessionId":self.session_id,"cursor":self.cursor,"pendingRequestId":self.pending_request_id}))
    }
    fn appearance(&mut self, value: &Value, started: Instant) {
        if let Some(timer) = self.appearance_timer.take() {
            timer.abort();
        }
        self.appearance_pose = value["pose"].as_str().unwrap_or("auto").into();
        let remaining = value["expiresAt"]
            .as_u64()
            .unwrap_or(0)
            .saturating_sub(value["serverTime"].as_u64().unwrap_or(0))
            .saturating_sub(started.elapsed().as_millis().min(u64::MAX as u128) as u64);
        self.appearance_deadline = if self.appearance_pose != "auto" && remaining > 0 {
            Some(Instant::now() + Duration::from_millis(remaining))
        } else {
            None
        };
        // Publish from a detached snapshot while poll/submit owns the main lock.
        let generation = {
            let mut published = self.published.lock().unwrap_or_else(|e| e.into_inner());
            published.generation = published.generation.wrapping_add(1);
            published.snapshot = self.snapshot();
            published.generation
        };
        if let (Some(deadline), Some(publisher)) =
            (self.appearance_deadline, self.publisher.clone())
        {
            let published = self.published.clone();
            self.appearance_timer = Some(tokio::spawn(async move {
                tokio::time::sleep_until(deadline).await;
                let mut state = published.lock().unwrap_or_else(|e| e.into_inner());
                if state.generation == generation && state.snapshot.is_object() {
                    state.snapshot["appearancePose"] = Value::String("auto".into());
                    publisher(state.snapshot.clone());
                }
            }));
        }
    }
    fn take_status(&mut self, status: &Value, started: Instant) {
        self.capabilities = status.get("capabilities").filter(|x| !x.is_null()).cloned();
        self.conversation = self
            .capabilities
            .as_ref()
            .and_then(|x| x["conversation"].as_u64())
            == Some(2);
        self.busy = status["busy"].as_bool().unwrap_or(false);
        self.appearance(&status["appearance"], started);
    }
    async fn sync_history(&mut self, reset: bool) -> Result<()> {
        let start = Instant::now();
        let status = self.api.status().await?;
        let conversation = status["capabilities"]["conversation"].as_u64() == Some(2);
        let history = self.api.history(conversation).await?;
        require(
            status["sessionId"] == history["sessionId"],
            "SESSION_CHANGED",
        )?;
        let cursor = status["cursor"]
            .as_u64()
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
        let session = status["sessionId"]
            .as_str()
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
        let next_cursor =
            if reset || self.cursor.is_none() || self.session_id.as_deref() != Some(session) {
                cursor
            } else {
                self.cursor.unwrap()
            };
        require(next_cursor <= cursor, "CURSOR_AHEAD")?;
        if self.initialized {
            self.advance_unread()?;
        }
        self.cursor = Some(next_cursor);
        self.unread_ids.clear();
        if self.session_id.as_deref() != Some(session) {
            self.download_owner = Arc::new(());
        }
        self.session_id = Some(session.into());
        self.messages = history["messages"]
            .as_array()
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?
            .clone();
        self.history_message_ids = self
            .messages
            .iter()
            .filter_map(|m| m["id"].as_str().map(str::to_string))
            .collect();
        self.history_cursor = Some(cursor);
        self.replayed_messages = 0;
        self.take_status(&status, start);
        self.initialized = true;
        Ok(())
    }
    async fn consume_events(&mut self) -> Result<()> {
        let after = self
            .cursor
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
        let batch = match self.api.events(after, self.conversation).await {
            Ok(v) => v,
            Err(e) if e.status == 409 => {
                self.sync_history(true).await?;
                self.notice = Some("HISTORY_RESYNC".into());
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        for event in batch["events"]
            .as_array()
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?
        {
            let id = event["id"]
                .as_u64()
                .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
            if id <= self.cursor.unwrap_or(0) {
                continue;
            }
            if event["sessionId"].as_str() != self.session_id.as_deref()
                || event["kind"] == "session"
            {
                self.sync_history(true).await?;
                self.notice = Some("SESSION_RESYNC".into());
                return Ok(());
            }
            if event["kind"] == "assistant" || event["kind"] == "user" {
                self.apply_message(event)?;
            }
            self.cursor = Some(id);
        }
        self.cursor = batch["cursor"].as_u64();
        Ok(())
    }
    fn metadata(event: &Value, message: &mut Value) {
        for k in ["requestId", "time", "attachments"] {
            if let Some(v) = event.get(k) {
                message[k] = v.clone();
            }
        }
    }
    fn apply_message(&mut self, event: &Value) -> Result<()> {
        let seq = event["id"].as_u64().unwrap_or(0);
        let id = event["messageId"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| format!("event-{seq}"));
        let role = if event["kind"] == "user" {
            "user"
        } else {
            "assistant"
        };
        let request = event["requestId"].as_str();
        let local_index = if role == "user" {
            request.and_then(|r| {
                self.messages
                    .iter()
                    .position(|m| m["id"] == format!("local-{r}"))
            })
        } else {
            None
        };
        if let Some(r) = request {
            self.messages.retain(|m| {
                !(m["role"] == role
                    && m["requestId"] == r
                    && m["id"]
                        .as_str()
                        .map(|s| s.starts_with("local-") || s.starts_with("recovery-"))
                        .unwrap_or(false)
                    && m["id"] != id)
            });
        }
        let index = self.messages.iter().position(|m| m["id"] == id);
        let historical = self.history_cursor.map(|h| seq <= h).unwrap_or(false);
        if let Some(i) = index {
            require(self.messages[i]["role"] == role, "MESSAGE_ID_CONFLICT")?;
            if historical {
                self.replayed_messages = self.replayed_messages.max(i + 1);
                if self.history_message_ids.contains(&id) {
                    return Ok(());
                }
            }
            if self.messages[i]["text"] == event["text"]
                && self.messages[i].get("attachments") == event.get("attachments")
                && self.messages[i].get("time") == event.get("time")
            {
                return Ok(());
            }
        }
        if role == "assistant" && self.history_cursor.is_some() && !historical {
            self.advance_unread()?;
            self.unread_ids.insert(id.clone());
        }
        if let Some(i) = index {
            self.messages[i]["text"] = event["text"].clone();
            Self::metadata(event, &mut self.messages[i]);
            return Ok(());
        }
        let mut message = json!({"id":id,"role":role,"text":event["text"]});
        Self::metadata(event, &mut message);
        if let Some(i) = local_index {
            self.messages.insert(i.min(self.messages.len()), message);
        } else if historical {
            self.messages
                .insert(self.replayed_messages.min(self.messages.len()), message);
            self.replayed_messages += 1;
        } else {
            self.messages.push(message);
        }
        Ok(())
    }
    fn merge_recovery(&mut self, request: &Value) -> Result<()> {
        if request["sessionId"].as_str() != self.session_id.as_deref() {
            return Ok(());
        }
        let id = request["requestId"]
            .as_str()
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
        if let Some(messages) = request["messages"].as_array().filter(|m| !m.is_empty()) {
            self.messages
                .retain(|m| m["id"] != format!("recovery-{id}"));
            for (index, m) in messages.iter().enumerate() {
                let mut value = m.clone();
                value["requestId"] = Value::String(id.into());
                if let Some(i) = self.messages.iter().position(|x| x["id"] == m["id"]) {
                    require(
                        self.messages[i]["role"] == "assistant",
                        "MESSAGE_ID_CONFLICT",
                    )?;
                    for (k, v) in value.as_object().unwrap() {
                        self.messages[i][k] = v.clone();
                    }
                } else {
                    let next = self.messages.iter().position(|x| {
                        messages[index + 1..]
                            .iter()
                            .any(|later| later["id"] == x["id"])
                    });
                    let previous = index.checked_sub(1).and_then(|p| {
                        self.messages
                            .iter()
                            .position(|x| x["id"] == messages[p]["id"])
                    });
                    let after = m["time"].as_u64().and_then(|t| {
                        self.messages
                            .iter()
                            .position(|x| x["time"].as_u64().map(|mt| mt > t).unwrap_or(false))
                    });
                    let at = next
                        .or_else(|| previous.map(|p| p + 1))
                        .or(after)
                        .unwrap_or(self.messages.len());
                    self.messages.insert(at, value);
                }
            }
            return Ok(());
        }
        let Some(reply) = request["reply"].as_str().filter(|s| !s.is_empty()) else {
            return Ok(());
        };
        let texts = self
            .messages
            .iter()
            .filter(|m| m["role"] == "assistant")
            .filter_map(|m| m["text"].as_str())
            .collect::<Vec<_>>();
        if texts.contains(&reply) || texts.join("\n\n").contains(reply) {
            return Ok(());
        }
        self.apply_message(&json!({"id":self.history_cursor.or(self.cursor).unwrap_or(0),"messageId":format!("recovery-{id}"),"kind":"assistant","text":reply,"requestId":id}))
    }
    async fn query_pending(&mut self) -> Result<()> {
        let Some(id) = self.pending_request_id.clone() else {
            return Ok(());
        };
        let result = match self.api.request(&id, self.conversation).await {
            Ok(v) => v,
            Err(e) if e.status == 404 => {
                self.notice = Some("REQUEST_NOT_FOUND".into());
                self.last_request =
                    Some(json!({"requestId":id,"status":"uncertain","reply":null,"error":null}));
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        self.last_request = Some(result.clone());
        if !ACTIVE_STATES.contains(&result["status"].as_str().unwrap_or("")) {
            if !result["messages"].is_array()
                && result["reply"]
                    .as_str()
                    .map(|s| !s.is_empty())
                    .unwrap_or(false)
                && result["sessionId"].as_str() == self.session_id.as_deref()
            {
                let history = self.api.history(self.conversation).await?;
                require(
                    history["sessionId"].as_str() == self.session_id.as_deref(),
                    "SESSION_CHANGED",
                )?;
                self.messages.retain(|m| m["id"] != format!("local-{id}"));
                for m in history["messages"]
                    .as_array()
                    .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?
                {
                    if !self.messages.iter().any(|x| x["id"] == m["id"]) {
                        self.messages.push(m.clone());
                    }
                }
            }
            self.merge_recovery(&result)?;
            self.pending_request_id = None;
        }
        if result["status"] == "uncertain" {
            self.notice = Some("OUTCOME_UNKNOWN".into());
        } else if matches!(
            self.notice.as_deref(),
            Some("OUTCOME_UNKNOWN" | "REQUEST_NOT_FOUND")
        ) {
            self.notice = None;
        }
        Ok(())
    }
    pub async fn poll_once(&mut self) -> Result<()> {
        let result = self.poll_inner().await;
        match &result {
            Ok(()) => {
                self.connected = true;
                self.failures = 0;
                if matches!(
                    self.notice.as_deref(),
                    Some(
                        "NETWORK_ERROR"
                            | "TIMEOUT"
                            | "AUTH_REJECTED"
                            | "HTTP_ERROR"
                            | "STORAGE_ERROR"
                    )
                ) {
                    self.notice = None;
                }
            }
            Err(e) => {
                self.connected = false;
                self.appearance(&Value::Null, Instant::now());
                self.failures = self.failures.saturating_add(1);
                self.notice = Some(e.code.clone());
            }
        }
        self.publish();
        result
    }
    async fn poll_inner(&mut self) -> Result<()> {
        if !self.initialized {
            self.sync_history(false).await?;
        }
        self.consume_events().await?;
        self.query_pending().await?;
        let start = Instant::now();
        let status = self.api.status().await?;
        if status["sessionId"].as_str() != self.session_id.as_deref() {
            self.sync_history(true).await?;
            self.notice = Some("SESSION_RESYNC".into());
        } else {
            self.take_status(&status, start);
        }
        self.persist()
    }
    async fn discard_uploads(&self, attempted: &[String], session: &str) {
        futures_util::future::join_all(attempted.iter().map(|id| self.api.discard(id, session)))
            .await;
    }
    pub async fn submit(
        &mut self,
        text: &str,
        attachments: &[DraftAttachment],
        expected_session_id: Option<&str>,
    ) -> Result<Value> {
        require(
            expected_session_id == self.session_id.as_deref(),
            "SESSION_CHANGED",
        )?;
        validate_text(text, !attachments.is_empty())?;
        require(self.connected && self.initialized, "NOT_CONNECTED")?;
        require(
            !self.busy && !self.sending_attachments && self.pending_request_id.is_none(),
            "BUSY",
        )?;
        let mut uploaded = Vec::<UploadedAttachment>::new();
        let mut attempted = Vec::new();
        let session = self
            .session_id
            .clone()
            .ok_or_else(|| ClientError::new("SESSION_CHANGED"))?;
        if !attachments.is_empty() {
            let limits = self
                .capabilities
                .as_ref()
                .and_then(|c| c.get("attachments"))
                .filter(|x| !x.is_null())
                .ok_or_else(|| ClientError::new("ATTACHMENTS_UNSUPPORTED"))?;
            let limit = |k: &str| limits[k].as_u64().unwrap_or(0) as usize;
            require(
                attachments.len() <= 5.min(limit("maxCount")),
                "ATTACHMENT_LIMIT",
            )?;
            require(
                attachments.iter().map(|x| x.data.len()).sum::<usize>()
                    <= ATTACHMENT_LIMIT.min(limit("maxTotalBytes")),
                "ATTACHMENT_TOO_LARGE",
            )?;
            let images = attachments
                .iter()
                .filter(|x| x.kind == "image")
                .collect::<Vec<_>>();
            require(images.len() <= limit("maxImages"), "ATTACHMENT_LIMIT")?;
            require(
                images.iter().map(|x| x.data.len()).sum::<usize>() <= limit("maxImageTotalBytes"),
                "ATTACHMENT_TOO_LARGE",
            )?;
            for item in attachments {
                crate::attachments::validate_draft(item)?;
                require(
                    item.data.len() <= ATTACHMENT_LIMIT.min(limit("maxFileBytes")),
                    "ATTACHMENT_TOO_LARGE",
                )?;
                if item.kind == "image" {
                    require(
                        limits["imageMediaTypes"]
                            .as_array()
                            .map(|a| a.iter().any(|x| x.as_str() == item.media_type.as_deref()))
                            .unwrap_or(false)
                            && item.data.len() <= limit("maxImageBytes"),
                        "ATTACHMENT_INVALID",
                    )?;
                }
            }
            self.upload_control.begin();
            self.sending_attachments = true;
            self.attachment_progress = Some(json!({"completed":0,"total":attachments.len()}));
            self.publish();
            let upload_result: Result<()> = async {
                for item in attachments {
                    require(!self.upload_control.is_cancelled(), "UPLOAD_CANCELLED")?;
                    let mut item = item.clone();
                    item.id = Uuid::new_v4().to_string();
                    attempted.push(item.id.clone());
                    let value = self
                        .api
                        .upload(&item, &session, &self.upload_control)
                        .await?;
                    uploaded.push(value);
                    self.attachment_progress =
                        Some(json!({"completed":uploaded.len(),"total":attachments.len()}));
                    self.publish();
                }
                require(!self.upload_control.is_cancelled(), "UPLOAD_CANCELLED")
            }
            .await;
            let cancelled = self.upload_control.end();
            let upload_result = if cancelled {
                Err(ClientError::new("UPLOAD_CANCELLED"))
            } else {
                upload_result
            };
            if upload_result.is_err() {
                self.discard_uploads(&attempted, &session).await;
            }
            self.sending_attachments = false;
            self.attachment_progress = None;
            self.publish();
            if let Err(e) = upload_result {
                return Err(if cancelled {
                    ClientError::new("UPLOAD_CANCELLED")
                } else {
                    e
                });
            }
        }
        let id = Uuid::new_v4().to_string();
        self.pending_request_id = Some(id.clone());
        self.last_request =
            Some(json!({"requestId":id,"status":"submitting","reply":null,"error":null}));
        if let Err(e) = self.persist() {
            self.pending_request_id = None;
            self.last_request = Some(
                json!({"requestId":id,"status":"rejected","reply":null,"error":"STORAGE_ERROR"}),
            );
            self.notice = Some("STORAGE_ERROR".into());
            self.discard_uploads(&attempted, &session).await;
            self.publish();
            return Err(e);
        }
        self.publish();
        let ids = uploaded
            .iter()
            .map(|x| x.upload_id.clone())
            .collect::<Vec<_>>();
        match self
            .api
            .post(
                &id,
                text,
                &ids,
                self.session_id.as_deref(),
                self.conversation,
            )
            .await
        {
            Ok(result) => {
                self.last_request = Some(result.clone());
                self.messages.push(json!({"id":format!("local-{id}"),"role":"user","text":text,"requestId":id,"time":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64,"attachments":uploaded.iter().map(|u|u.attachment.clone()).collect::<Vec<_>>()}));
                self.busy = ACTIVE_STATES.contains(&result["status"].as_str().unwrap_or(""));
                self.notice = if result["status"] == "uncertain" {
                    Some("OUTCOME_UNKNOWN".into())
                } else {
                    None
                };
            }
            Err(e) => {
                if [400, 401, 403, 404, 409, 410, 413, 415, 422, 429].contains(&e.status) {
                    self.discard_uploads(&attempted, &session).await;
                    self.pending_request_id = None;
                    self.last_request = Some(
                        json!({"requestId":id,"status":"rejected","reply":null,"error":e.code}),
                    );
                    self.notice = Some(
                        if e.status == 409 {
                            "BUSY_NOT_SUBMITTED"
                        } else {
                            "SUBMISSION_REJECTED"
                        }
                        .into(),
                    );
                } else {
                    self.last_request = Some(
                        json!({"requestId":id,"status":"uncertain","reply":null,"error":null}),
                    );
                    self.notice = Some("OUTCOME_UNKNOWN".into());
                }
            }
        }
        let persisted = self.persist();
        if persisted.is_err() {
            self.notice = Some("STORAGE_ERROR".into());
            if let Some(last) = self.last_request.as_mut() {
                last["storageWarning"] = Value::String("STORAGE_ERROR".into());
            }
        }
        // The first save already durably recorded the UUID. A failed final save
        // must not turn an admitted/uncertain POST into a UI-level failed send:
        // return its actual outcome so the host will clear or retain its draft
        // correctly, and report persistence failure separately.
        self.publish();
        Ok(self.last_request.clone().unwrap())
    }
    pub fn reconfigure_same_endpoint(&mut self, key: &str) -> Result<()> {
        let api = HttpApi::new(self.base_url(), key)?;
        self.api = Arc::new(api);
        self.download_owner = Arc::new(());
        self.initialized = false;
        self.connected = false;
        self.conversation = false;
        self.capabilities = None;
        self.appearance(&Value::Null, Instant::now());
        self.publish();
        Ok(())
    }
    pub fn stop(&mut self) {
        self.upload_control.cancel();
        self.appearance(&Value::Null, Instant::now());
        self.publish();
    }
    pub fn lookup_attachment(&self, message_id: &str, index: usize) -> Result<Value> {
        require(index < 100, "ATTACHMENT_INVALID")?;
        let message = self
            .messages
            .iter()
            .find(|m| m["id"] == message_id)
            .ok_or_else(|| ClientError::new("NOT_FOUND"))?;
        let attachment = message["attachments"]
            .as_array()
            .and_then(|a| a.get(index))
            .ok_or_else(|| ClientError::new("ATTACHMENT_INVALID"))?;
        validate_attachment(attachment)
    }
    pub fn download_context(&self, message_id: &str, index: usize) -> Result<AttachmentDownload> {
        require(self.conversation, "ATTACHMENTS_UNSUPPORTED")?;
        let descriptor = self.lookup_attachment(message_id, index)?;
        require(
            descriptor["bytes"].as_u64().unwrap() <= ATTACHMENT_LIMIT as u64,
            "ATTACHMENT_TOO_LARGE",
        )?;
        Ok(AttachmentDownload {
            api: self.api.clone(),
            owner: self.download_owner.clone(),
            base_url: self.base_url().into(),
            session_id: self
                .session_id
                .clone()
                .ok_or_else(|| ClientError::new("SESSION_CHANGED"))?,
            message_id: message_id.into(),
            index,
            descriptor,
        })
    }
    pub fn validate_download_context(&self, context: &AttachmentDownload) -> Result<()> {
        require(
            Arc::ptr_eq(&self.download_owner, &context.owner)
                && self.base_url() == context.base_url()
                && self.session_id() == Some(context.session_id()),
            "SESSION_CHANGED",
        )?;
        require(self.conversation, "ATTACHMENTS_UNSUPPORTED")?;
        require(
            self.lookup_attachment(context.message_id(), context.index())? == context.descriptor,
            "ATTACHMENT_CHANGED",
        )
    }
    pub async fn read_attachment(
        &self,
        message_id: &str,
        index: usize,
        expected: &Value,
    ) -> Result<AttachmentBytes> {
        let context = self.download_context(message_id, index)?;
        require(context.descriptor() == expected, "ATTACHMENT_INVALID")?;
        context.read().await
    }
}
