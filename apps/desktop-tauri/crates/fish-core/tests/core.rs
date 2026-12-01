//! All tests use in-memory transports/stores or temporary local files.
//! No business service, real key, profile, or network socket is used.
use async_trait::async_trait;
use fish_core::{contract::*, *};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
const BASE: &str = "https://example.test/fish/v1/";
const KEY: &str = "synthetic-test-key-not-real";
const RID: &str = "2fa23a8d-7ce0-4c29-9d32-385b98c5989e";
#[derive(Default)]
struct Store {
    saved: Mutex<Vec<Value>>,
    fail: AtomicBool,
}
impl ProgressStore for Store {
    fn load_progress(&self, _: &str) -> Result<Option<Value>> {
        Ok(self.saved.lock().unwrap().last().cloned())
    }
    fn save_progress(&self, v: Value) -> Result<()> {
        if self.fail.load(Ordering::SeqCst) {
            return Err(ClientError::new("STORAGE_ERROR"));
        }
        self.saved.lock().unwrap().push(v);
        Ok(())
    }
}
struct State {
    status: Value,
    history: Result<Value>,
    events: Option<Result<Value>>,
    request: Result<Value>,
    post_error: Option<ClientError>,
    post_count: usize,
    queries: Vec<String>,
    afters: Vec<u64>,
    uploads: Vec<String>,
    discards: Vec<String>,
    fail_upload: Option<usize>,
    cancel_upload: bool,
    fail_after_post: bool,
    download_gate: Option<Arc<tokio::sync::Notify>>,
    store: Arc<Store>,
}
struct Mock(Mutex<State>);
fn status(session: &str, cursor: u64) -> Value {
    json!({"version":1,"sessionId":session,"cursor":cursor,"busy":false})
}
fn caps() -> Value {
    json!({"conversation":2,"attachments":{"maxCount":5,"maxFileBytes":26214400,"maxTotalBytes":26214400,"maxImageBytes":1024,"maxImages":4,"maxImageTotalBytes":2048,"imageMediaTypes":["image/png"]}})
}
fn fixture(progress: Option<Value>) -> (Client, Arc<Mock>, Arc<Store>) {
    let store = Arc::new(Store::default());
    let api = Arc::new(Mock(Mutex::new(State {
        status: status("s", 10),
        history: Ok(json!({"sessionId":"s","messages":[]})),
        events: None,
        request: Ok(
            json!({"requestId":RID,"status":"running","sessionId":"s","reply":"","error":null}),
        ),
        post_error: None,
        post_count: 0,
        queries: Vec::new(),
        afters: Vec::new(),
        uploads: Vec::new(),
        discards: Vec::new(),
        fail_upload: None,
        cancel_upload: false,
        fail_after_post: false,
        download_gate: None,
        store: store.clone(),
    })));
    (
        Client::with_api(api.clone(), store.clone(), progress).unwrap(),
        api,
        store,
    )
}
fn progress(cursor: u64, pending: Option<&str>) -> Value {
    json!({"cursor":cursor,"sessionId":"s","pendingRequestId":pending})
}
#[async_trait]
impl Api for Mock {
    async fn status(&self) -> Result<Value> {
        Ok(self.0.lock().unwrap().status.clone())
    }
    async fn history(&self, _: bool) -> Result<Value> {
        self.0.lock().unwrap().history.clone()
    }
    async fn events(&self, after: u64, _: bool) -> Result<Value> {
        let mut s = self.0.lock().unwrap();
        s.afters.push(after);
        s.events
            .clone()
            .unwrap_or_else(|| Ok(json!({"events":[],"cursor":after})))
    }
    async fn request(&self, id: &str, _: bool) -> Result<Value> {
        let mut s = self.0.lock().unwrap();
        s.queries.push(id.into());
        let mut r = s.request.clone()?;
        r["requestId"] = json!(id);
        Ok(r)
    }
    async fn post(
        &self,
        id: &str,
        _: &str,
        _: &[String],
        session: Option<&str>,
        _: bool,
    ) -> Result<Value> {
        let mut s = self.0.lock().unwrap();
        assert_eq!(
            s.store.saved.lock().unwrap().last().unwrap()["pendingRequestId"],
            id
        );
        s.post_count += 1;
        if s.fail_after_post {
            s.store.fail.store(true, Ordering::SeqCst);
        }
        if let Some(e) = &s.post_error {
            return Err(e.clone());
        }
        Ok(
            json!({"requestId":id,"status":"accepted","sessionId":session,"reply":null,"error":null}),
        )
    }
    async fn upload(
        &self,
        item: &DraftAttachment,
        session: &str,
        control: &UploadControl,
    ) -> Result<UploadedAttachment> {
        let mut s = self.0.lock().unwrap();
        s.uploads.push(item.id.clone());
        if s.cancel_upload {
            control.cancel();
        }
        if s.fail_upload == Some(s.uploads.len()) {
            return Err(ClientError::new("NETWORK_ERROR"));
        }
        Ok(UploadedAttachment {
            upload_id: item.id.clone(),
            session_id: session.into(),
            attachment: json!({"kind":"file","name":item.name,"bytes":item.data.len()}),
        })
    }
    async fn discard(&self, id: &str, _: &str) -> Result<()> {
        self.0.lock().unwrap().discards.push(id.into());
        Ok(())
    }
    async fn read_attachment(
        &self,
        _: &str,
        _: usize,
        _: &Value,
        _: &UploadControl,
    ) -> Result<AttachmentBytes> {
        let gate = self.0.lock().unwrap().download_gate.clone();
        if let Some(gate) = gate {
            gate.notified().await;
        }
        Ok(AttachmentBytes {
            data: vec![],
            media_type: None,
        })
    }
    fn base_url(&self) -> &str {
        BASE
    }
    fn key(&self) -> &str {
        KEY
    }
}
fn event(seq: u64, id: &str, text: &str) -> Value {
    json!({"id":seq,"kind":"assistant","sessionId":"s","messageId":id,"text":text})
}
fn set_events(mock: &Mock, cursor: u64, events: Vec<Value>) {
    mock.0.lock().unwrap().events = Some(Ok(json!({"cursor":cursor,"events":events})));
}
fn text_messages(client: &Client) -> Vec<String> {
    client.snapshot()["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["text"].as_str().unwrap().into())
        .collect()
}

#[tokio::test]
async fn endpoint_revision_seed_prevents_old_ack_from_clearing_new_arrival() {
    let (mut c, m, _) = fixture(None);
    c.seed_unread_revision(75).unwrap();
    assert_eq!(c.snapshot()["unreadRevision"], 76);
    c.poll_once().await.unwrap();
    set_events(&m, 11, vec![event(11, "new-owner", "new reply")]);
    c.poll_once().await.unwrap();
    assert_eq!(c.snapshot()["unreadRevision"], 77);
    assert!(!c.mark_read(75).unwrap());
    assert!(c.mark_read(77).unwrap());
    assert!(c.seed_unread_revision(80).is_err());
    let (mut fresh, _, _) = fixture(None);
    assert!(fresh.seed_unread_revision(9_007_199_254_740_991).is_err());
}
#[tokio::test]
async fn final_persistence_failure_keeps_uuid_and_publishes_known_outcome() {
    let (mut c, m, s) = fixture(None);
    c.poll_once().await.unwrap();
    m.0.lock().unwrap().fail_after_post = true;
    let published = Arc::new(Mutex::new(Vec::new()));
    let copy = published.clone();
    c.set_publisher(Arc::new(move |v| copy.lock().unwrap().push(v)));
    let result = c.submit("once", &[], Some("s")).await.unwrap();
    assert_eq!(result["status"], "accepted");
    assert_eq!(result["storageWarning"], "STORAGE_ERROR");
    let snapshot = c.snapshot();
    let id = snapshot["pendingRequestId"].as_str().unwrap();
    assert_eq!(snapshot["lastRequest"]["status"], "accepted");
    assert_eq!(
        published.lock().unwrap().last().unwrap()["notice"],
        "STORAGE_ERROR"
    );
    assert_eq!(
        s.saved.lock().unwrap().last().unwrap()["pendingRequestId"],
        id
    );
    assert_eq!(
        c.submit("again", &[], Some("s")).await.unwrap_err().code,
        "BUSY"
    );
    assert_eq!(m.0.lock().unwrap().post_count, 1);
}
#[tokio::test]
async fn unknown_final_save_failure_returns_uncertain_then_recovers_same_uuid() {
    let (mut c, m, s) = fixture(None);
    c.poll_once().await.unwrap();
    {
        let mut state = m.0.lock().unwrap();
        state.fail_after_post = true;
        state.post_error = Some(ClientError::new("NETWORK_ERROR"));
    }
    let result = c.submit("once", &[], Some("s")).await.unwrap();
    assert_eq!(result["status"], "uncertain");
    assert_eq!(result["storageWarning"], "STORAGE_ERROR");
    let id = result["requestId"].as_str().unwrap();
    assert_eq!(c.pending_request_id(), Some(id));
    s.fail.store(false, Ordering::SeqCst);
    m.0.lock().unwrap().request = Ok(
        json!({"requestId":id,"sessionId":"s","status":"completed","reply":"recovered","error":null}),
    );
    c.poll_once().await.unwrap();
    assert_eq!(c.pending_request_id(), None);
    assert_eq!(m.0.lock().unwrap().post_count, 1);
    assert_eq!(m.0.lock().unwrap().queries, vec![id]);
    assert_eq!(text_messages(&c), vec!["recovered"]);
}
#[tokio::test]
async fn detached_download_allows_poll_and_rejects_changed_owner_metadata() {
    let (mut c, m, _) = fixture(None);
    m.0.lock().unwrap().status["capabilities"] = caps();
    m.0.lock().unwrap().history = Ok(
        json!({"sessionId":"s","messages":[{"id":"m","role":"assistant","text":"","attachments":[{"kind":"file","name":"safe.txt","bytes":0}]}]}),
    );
    c.poll_once().await.unwrap();
    let context = c.download_context("m", 0).unwrap();
    assert_eq!(context.base_url(), BASE);
    assert_eq!(context.session_id(), "s");
    let gate = Arc::new(tokio::sync::Notify::new());
    m.0.lock().unwrap().download_gate = Some(gate.clone());
    let reading = context.clone();
    let handle = tokio::spawn(async move { reading.read().await });
    tokio::task::yield_now().await;
    c.poll_once().await.unwrap(); // no Client borrow or mutex held by download
    c.validate_download_context(&context).unwrap();
    gate.notify_one();
    assert!(handle.await.unwrap().is_ok());
    let mut e = event(11, "m", "");
    e["attachments"] = json!([{"kind":"file","name":"changed.txt","bytes":0}]);
    set_events(&m, 11, vec![e]);
    c.poll_once().await.unwrap();
    assert_eq!(
        c.validate_download_context(&context).unwrap_err().code,
        "ATTACHMENT_CHANGED"
    );
    let current = c.download_context("m", 0).unwrap();
    c.reconfigure_same_endpoint(KEY).unwrap();
    assert_eq!(
        c.validate_download_context(&current).unwrap_err().code,
        "SESSION_CHANGED"
    );
}
#[tokio::test(start_paused = true)]
async fn renewed_pose_does_not_expire_at_old_deadline_and_offline_clears_timer() {
    let (mut c, m, _) = fixture(None);
    m.0.lock().unwrap().status["appearance"] = json!({"version":1,"pose":"thinking","revision":1,"updatedAt":1000,"expiresAt":2100,"serverTime":2000});
    let published = Arc::new(Mutex::new(Vec::new()));
    let copy = published.clone();
    c.set_publisher(Arc::new(move |v| copy.lock().unwrap().push(v)));
    c.poll_once().await.unwrap();
    tokio::time::advance(std::time::Duration::from_millis(50)).await;
    m.0.lock().unwrap().status["appearance"]["expiresAt"] = json!(2200);
    c.poll_once().await.unwrap();
    tokio::time::advance(std::time::Duration::from_millis(51)).await;
    tokio::task::yield_now().await;
    assert_eq!(
        published.lock().unwrap().last().unwrap()["appearancePose"],
        "thinking"
    );
    m.0.lock().unwrap().events = Some(Err(ClientError::new("NETWORK_ERROR")));
    assert!(c.poll_once().await.is_err());
    let count = published.lock().unwrap().len();
    tokio::time::advance(std::time::Duration::from_millis(200)).await;
    tokio::task::yield_now().await;
    assert_eq!(published.lock().unwrap().len(), count);
    assert_eq!(c.snapshot()["appearancePose"], "auto");
}
#[tokio::test]
async fn ahead_cursor_and_mismatched_history_fail_without_advancing_progress() {
    let (mut c, m, s) = fixture(Some(progress(11, None)));
    assert_eq!(c.poll_once().await.unwrap_err().code, "CURSOR_AHEAD");
    assert_eq!(c.snapshot()["cursor"], 11);
    assert_eq!(c.snapshot()["historyReady"], false);
    assert!(s.saved.lock().unwrap().is_empty());
    m.0.lock().unwrap().history = Ok(json!({"sessionId":"wrong","messages":[]}));
    assert_eq!(c.poll_once().await.unwrap_err().code, "SESSION_CHANGED");
    assert_eq!(c.snapshot()["sessionId"], "s");
    assert_eq!(m.0.lock().unwrap().post_count, 0);
}
#[tokio::test]
async fn reconnect_preserves_cursor_and_backoff_without_duplicate_messages() {
    let (mut c, m, _) = fixture(Some(progress(4, None)));
    m.0.lock().unwrap().events = Some(Err(ClientError::new("NETWORK_ERROR")));
    assert!(c.poll_once().await.is_err());
    assert_eq!(c.snapshot()["cursor"], 4);
    assert_eq!(c.next_poll_delay(), std::time::Duration::from_secs(4));
    set_events(
        &m,
        6,
        vec![
            event(4, "skip", "old"),
            event(5, "one", "first"),
            event(6, "two", "second"),
        ],
    );
    c.poll_once().await.unwrap();
    c.poll_once().await.unwrap();
    assert_eq!(m.0.lock().unwrap().afters, vec![4, 4, 6]);
    assert_eq!(text_messages(&c), vec!["first", "second"]);
    assert_eq!(c.next_poll_delay(), std::time::Duration::from_secs(2));
}
#[tokio::test]
async fn legacy_completion_replaces_only_its_own_local_echo() {
    let (mut c, m, _) = fixture(None);
    c.poll_once().await.unwrap();
    let request = c.submit("same text", &[], Some("s")).await.unwrap();
    {
        let mut state = m.0.lock().unwrap();
        state.history = Ok(
            json!({"sessionId":"s","messages":[{"id":"unrelated","role":"user","text":"same text"},{"id":"canonical","role":"user","text":"same text"},{"id":"answer","role":"assistant","text":"reply"}]}),
        );
        state.request = Ok(
            json!({"requestId":request["requestId"],"sessionId":"s","status":"completed","reply":"reply","error":null}),
        );
    }
    c.poll_once().await.unwrap();
    let snapshot = c.snapshot();
    let ids = snapshot["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["id"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(ids, vec!["unrelated", "canonical", "answer"]);
}
#[tokio::test]
async fn download_metadata_must_come_from_current_trusted_history() {
    let (mut c, m, _) = fixture(None);
    m.0.lock().unwrap().status["capabilities"] = caps();
    m.0.lock().unwrap().history = Ok(
        json!({"sessionId":"s","messages":[{"id":"m","role":"assistant","text":"","attachments":[{"kind":"file","name":"safe.txt","bytes":0}]}]}),
    );
    c.poll_once().await.unwrap();
    let expected = c.lookup_attachment("m", 0).unwrap();
    assert!(c.read_attachment("m", 0, &expected).await.is_ok());
    let mut forged = expected;
    forged["bytes"] = json!(1);
    assert_eq!(
        c.read_attachment("m", 0, &forged).await.err().unwrap().code,
        "ATTACHMENT_INVALID"
    );
    assert_eq!(
        c.lookup_attachment("unknown", 0).unwrap_err().code,
        "NOT_FOUND"
    );
}
#[tokio::test]
async fn baseline_not_ready_until_history_success() {
    let (mut c, m, _) = fixture(Some(progress(4, None)));
    m.0.lock().unwrap().history = Err(ClientError::new("NETWORK_ERROR"));
    assert!(c.poll_once().await.is_err());
    assert_eq!(c.snapshot()["historyReady"], false);
    m.0.lock().unwrap().history = Ok(json!({"sessionId":"s","messages":[]}));
    c.poll_once().await.unwrap();
    assert_eq!(c.snapshot()["historyReady"], true);
}
#[tokio::test]
async fn fresh_start_uses_status_cursor_and_stores_only_progress() {
    let (mut c, m, s) = fixture(None);
    c.poll_once().await.unwrap();
    assert_eq!(m.0.lock().unwrap().afters, vec![10]);
    let saved = s.saved.lock().unwrap();
    let keys = saved.last().unwrap().as_object().unwrap();
    assert_eq!(keys.len(), 4);
    assert!(!keys.contains_key("messages"));
}
#[tokio::test]
async fn replay_precedes_recent_and_never_rolls_back_snapshot() {
    let (mut c, m, _) = fixture(Some(progress(4, None)));
    m.0.lock().unwrap().history = Ok(
        json!({"sessionId":"s","messages":[{"id":"recent","role":"assistant","text":"complete"}]}),
    );
    set_events(
        &m,
        10,
        vec![
            event(5, "older", "fragment"),
            event(6, "older", "old complete"),
            event(8, "recent", "stale"),
        ],
    );
    c.poll_once().await.unwrap();
    assert_eq!(text_messages(&c), vec!["old complete", "complete"]);
    assert_eq!(c.snapshot()["unreadCount"], 0);
    set_events(&m, 11, vec![event(11, "recent", "complete")]);
    c.poll_once().await.unwrap();
    assert_eq!(c.snapshot()["unreadRevision"], 0);
}
#[tokio::test]
async fn live_updates_unique_unread_and_stale_ack_never_clears() {
    let (mut c, m, _) = fixture(None);
    c.poll_once().await.unwrap();
    set_events(
        &m,
        12,
        vec![event(11, "new", "part"), event(12, "new", "whole")],
    );
    c.poll_once().await.unwrap();
    assert_eq!(c.snapshot()["unreadCount"], 1);
    assert_eq!(c.snapshot()["unreadRevision"], 2);
    assert!(!c.mark_read(1).unwrap());
    assert!(c.mark_read(2).unwrap());
    set_events(&m, 13, vec![event(13, "new", "whole")]);
    c.poll_once().await.unwrap();
    assert_eq!(c.snapshot()["unreadCount"], 0);
    assert_eq!(c.snapshot()["unreadRevision"], 2);
    assert!(c.mark_read(9_007_199_254_740_992).is_err());
}
#[tokio::test]
async fn failed_resync_preserves_unread_then_success_invalidates_ack() {
    let (mut c, m, _) = fixture(None);
    c.poll_once().await.unwrap();
    set_events(&m, 11, vec![event(11, "live", "unread")]);
    c.poll_once().await.unwrap();
    {
        let mut s = m.0.lock().unwrap();
        s.events = Some(Err(ClientError::status("CONFLICT", 409)));
        s.history = Err(ClientError::new("NETWORK_ERROR"));
    }
    assert!(c.poll_once().await.is_err());
    assert_eq!(c.snapshot()["unreadCount"], 1);
    assert_eq!(c.snapshot()["unreadRevision"], 1);
    {
        let mut s = m.0.lock().unwrap();
        s.status = status("s", 20);
        s.history = Ok(json!({"sessionId":"s","messages":[]}));
    }
    c.poll_once().await.unwrap();
    assert_eq!(c.snapshot()["notice"], "HISTORY_RESYNC");
    assert_eq!(c.snapshot()["unreadCount"], 0);
    assert_eq!(c.snapshot()["unreadRevision"], 2);
    assert!(!c.mark_read(1).unwrap());
}
#[tokio::test]
async fn session_rotation_reloads_and_rejects_captured_old_session() {
    let (mut c, m, _) = fixture(None);
    c.poll_once().await.unwrap();
    {
        let mut s = m.0.lock().unwrap();
        s.status = status("new", 11);
        s.history = Ok(json!({"sessionId":"new","messages":[]}));
        s.events = Some(Ok(
            json!({"cursor":11,"events":[{"id":11,"kind":"session","sessionId":"new"}]}),
        ));
    }
    c.poll_once().await.unwrap();
    assert_eq!(c.session_id(), Some("new"));
    assert_eq!(
        c.submit("old", &[], Some("s")).await.unwrap_err().code,
        "SESSION_CHANGED"
    );
    assert_eq!(m.0.lock().unwrap().post_count, 0);
}
#[tokio::test]
async fn unknown_post_is_never_resent_and_uuid_is_queried() {
    let (mut c, m, _) = fixture(None);
    c.poll_once().await.unwrap();
    m.0.lock().unwrap().post_error = Some(ClientError::new("NETWORK_ERROR"));
    let r = c.submit("once", &[], Some("s")).await.unwrap();
    assert_eq!(r["status"], "uncertain");
    assert_eq!(
        c.submit("again", &[], Some("s")).await.unwrap_err().code,
        "BUSY"
    );
    c.poll_once().await.unwrap();
    c.poll_once().await.unwrap();
    let s = m.0.lock().unwrap();
    assert_eq!(s.post_count, 1);
    assert_eq!(s.queries, vec![r["requestId"].as_str().unwrap(); 2]);
    assert!(c.pending_request_id().is_some());
}
#[tokio::test]
async fn all_definite_rejections_clear_pending_without_retry() {
    for status in [400, 401, 403, 404, 409, 410, 413, 415, 422, 429] {
        let (mut c, m, _) = fixture(None);
        c.poll_once().await.unwrap();
        m.0.lock().unwrap().post_error = Some(ClientError::status("HTTP_ERROR", status));
        assert_eq!(
            c.submit("once", &[], Some("s")).await.unwrap()["status"],
            "rejected"
        );
        assert_eq!(c.pending_request_id(), None);
        c.poll_once().await.unwrap();
        assert_eq!(m.0.lock().unwrap().post_count, 1);
        assert!(m.0.lock().unwrap().queries.is_empty());
    }
}
#[tokio::test]
async fn pending_404_stays_uncertain_and_keeps_uuid() {
    let (mut c, m, _) = fixture(Some(progress(10, Some(RID))));
    m.0.lock().unwrap().request = Err(ClientError::status("NOT_FOUND", 404));
    c.poll_once().await.unwrap();
    assert_eq!(c.pending_request_id(), Some(RID));
    assert_eq!(c.snapshot()["notice"], "REQUEST_NOT_FOUND");
    assert_eq!(m.0.lock().unwrap().post_count, 0);
}
#[tokio::test]
async fn persistence_failure_prevents_post() {
    let (mut c, m, s) = fixture(None);
    c.poll_once().await.unwrap();
    s.fail.store(true, Ordering::SeqCst);
    assert_eq!(
        c.submit("once", &[], Some("s")).await.unwrap_err().code,
        "STORAGE_ERROR"
    );
    assert_eq!(m.0.lock().unwrap().post_count, 0);
    assert_eq!(c.pending_request_id(), None);
}
#[tokio::test]
async fn legacy_long_reply_recovers_then_canonical_event_replaces_temporary() {
    let (mut c, m, _) = fixture(Some(progress(10, Some(RID))));
    let text = "完整长回复\n".repeat(25000);
    m.0.lock().unwrap().request =
        Ok(json!({"requestId":RID,"status":"completed","sessionId":"s","reply":text,"error":null}));
    c.poll_once().await.unwrap();
    assert_eq!(text_messages(&c), vec![text.clone()]);
    assert_eq!(c.snapshot()["unreadCount"], 0);
    let mut e = event(11, "answer", &text);
    e["requestId"] = json!(RID);
    set_events(&m, 11, vec![e]);
    c.poll_once().await.unwrap();
    assert_eq!(c.snapshot()["messages"].as_array().unwrap().len(), 1);
    assert_eq!(c.snapshot()["messages"][0]["id"], "answer");
}
#[tokio::test]
async fn v2_recovery_orders_missing_parts_around_existing_tail() {
    let (mut c, m, _) = fixture(Some(progress(10, Some(RID))));
    {
        let mut s = m.0.lock().unwrap();
        s.status["capabilities"] = caps();
        s.history = Ok(
            json!({"sessionId":"s","messages":[{"id":"user","role":"user","text":"q","time":1},{"id":"tail","role":"assistant","text":"tail","time":30},{"id":"next","role":"user","text":"next","time":40}]}),
        );
        s.request = Ok(
            json!({"requestId":RID,"status":"completed","sessionId":"s","reply":"first\n\ntail","error":null,"messages":[{"id":"first","role":"assistant","text":"first","time":10},{"id":"middle","role":"assistant","text":"middle","time":20},{"id":"tail","role":"assistant","text":"tail","time":30}]}),
        );
    }
    c.poll_once().await.unwrap();
    assert_eq!(
        text_messages(&c),
        vec!["q", "first", "middle", "tail", "next"]
    );
    assert_eq!(c.snapshot()["unreadCount"], 0);
}
#[tokio::test]
async fn canonical_user_reconciles_local_echo_without_unread() {
    let (mut c, m, _) = fixture(None);
    m.0.lock().unwrap().status["capabilities"] = caps();
    c.poll_once().await.unwrap();
    let r = c.submit("q", &[], Some("s")).await.unwrap();
    set_events(
        &m,
        11,
        vec![
            json!({"id":11,"kind":"user","messageId":"canonical","requestId":r["requestId"],"sessionId":"s","text":"q","time":2,"attachments":[]}),
        ],
    );
    c.poll_once().await.unwrap();
    assert_eq!(c.snapshot()["messages"].as_array().unwrap().len(), 1);
    assert_eq!(c.snapshot()["messages"][0]["id"], "canonical");
    assert_eq!(c.snapshot()["unreadCount"], 0);
}
fn files() -> Vec<DraftAttachment> {
    vec![
        DraftAttachment::new("one.txt", vec![1], None).unwrap(),
        DraftAttachment::new("two.txt", vec![2], None).unwrap(),
    ]
}
#[tokio::test]
async fn partial_upload_failure_discards_every_attempt_and_never_posts() {
    let (mut c, m, _) = fixture(None);
    m.0.lock().unwrap().status["capabilities"] = caps();
    c.poll_once().await.unwrap();
    m.0.lock().unwrap().fail_upload = Some(2);
    assert_eq!(
        c.submit("", &files(), Some("s")).await.unwrap_err().code,
        "NETWORK_ERROR"
    );
    let s = m.0.lock().unwrap();
    assert_eq!(s.discards, s.uploads);
    assert_eq!(s.post_count, 0);
    assert_eq!(c.pending_request_id(), None);
    assert_eq!(c.snapshot()["sendingAttachments"], false);
}
#[tokio::test]
async fn cancellation_from_publisher_works_outside_client_lock_and_can_retry() {
    let (mut c, m, _) = fixture(None);
    m.0.lock().unwrap().status["capabilities"] = caps();
    c.poll_once().await.unwrap();
    let control = c.upload_control();
    let publications = Arc::new(Mutex::new(Vec::new()));
    let recorded = publications.clone();
    c.set_publisher(Arc::new(move |v| {
        if v["sendingAttachments"] == true {
            control.cancel();
        }
        recorded.lock().unwrap().push(v);
    }));
    assert_eq!(
        c.submit("", &files(), Some("s")).await.unwrap_err().code,
        "UPLOAD_CANCELLED"
    );
    assert_eq!(m.0.lock().unwrap().post_count, 0);
    assert_eq!(c.snapshot()["sendingAttachments"], false);
    c.set_publisher(Arc::new(|_| {}));
    let r = c.submit("", &files(), Some("s")).await.unwrap();
    assert_eq!(r["status"], "accepted");
    assert_eq!(m.0.lock().unwrap().post_count, 1);
    assert!(!publications.lock().unwrap().is_empty());
}
#[tokio::test]
async fn cancellation_after_upload_cleans_receipt_before_message_uuid() {
    let (mut c, m, _) = fixture(None);
    m.0.lock().unwrap().status["capabilities"] = caps();
    c.poll_once().await.unwrap();
    m.0.lock().unwrap().cancel_upload = true;
    assert_eq!(
        c.submit("", &files(), Some("s")).await.unwrap_err().code,
        "UPLOAD_CANCELLED"
    );
    let s = m.0.lock().unwrap();
    assert_eq!(s.discards, s.uploads);
    assert_eq!(s.uploads.len(), 1);
    assert_eq!(c.pending_request_id(), None);
}
#[tokio::test]
async fn uploaded_receipts_retained_on_unknown_but_deleted_on_rejection() {
    for status in [0, 410] {
        let (mut c, m, _) = fixture(None);
        m.0.lock().unwrap().status["capabilities"] = caps();
        c.poll_once().await.unwrap();
        m.0.lock().unwrap().post_error = Some(ClientError::status("HTTP_ERROR", status));
        c.submit("", &files(), Some("s")).await.unwrap();
        let s = m.0.lock().unwrap();
        if status == 0 {
            assert!(s.discards.is_empty());
            assert!(c.pending_request_id().is_some());
        } else {
            assert_eq!(s.discards, s.uploads);
            assert_eq!(c.pending_request_id(), None);
        }
    }
}
#[tokio::test(start_paused = true)]
async fn pose_expiry_publishes_without_client_lock() {
    let (mut c, m, _) = fixture(None);
    m.0.lock().unwrap().status["appearance"] = json!({"version":1,"pose":"thinking","revision":1,"updatedAt":1000,"expiresAt":2100,"serverTime":2000});
    let published = Arc::new(Mutex::new(Vec::new()));
    let copy = published.clone();
    c.set_publisher(Arc::new(move |v| copy.lock().unwrap().push(v)));
    c.poll_once().await.unwrap();
    assert_eq!(c.snapshot()["appearancePose"], "thinking");
    tokio::time::advance(std::time::Duration::from_millis(101)).await;
    tokio::task::yield_now().await;
    assert_eq!(
        published.lock().unwrap().last().unwrap()["appearancePose"],
        "auto"
    );
    assert_eq!(c.snapshot()["appearancePose"], "auto");
}
#[test]
fn strict_url_key_uuid_text_contract() {
    assert_eq!(
        validate_base_url("HTTPS://example.test/fish/").unwrap(),
        "https://example.test/fish/"
    );
    for s in [
        "http://example.test/",
        "https://@example.test/",
        "https://user:pass@example.test/",
        "https://example.test/?",
        "https://example.test/#",
        "https://example.test/no-slash",
        " https://example.test/",
        "https://example.test/\n",
    ] {
        assert!(validate_base_url(s).is_err(), "{s}");
    }
    for s in [
        "abcdefghijkl=mnopqrst",
        "short",
        " key-not-valid-0123456789",
        "abcdefghijklmnop\n",
    ] {
        assert!(validate_key(s).is_err());
    }
    assert!(validate_key("abcdefghijklmnop==").is_ok());
    assert!(validate_uuid(&RID.replace('-', "")).is_err());
    assert!(validate_text(&"😀".repeat(2001), false).is_err());
    assert!(validate_text("\0", true).is_err());
    assert!(validate_text("", true).is_ok());
}
#[test]
fn strict_response_contract_and_secret_error_scrubbing() {
    assert!(
        validate_status(&json!({"version":2,"busy":false,"sessionId":"s","cursor":0})).is_err()
    );
    assert!(validate_events(&json!({"events":[{"id":3,"kind":"status","sessionId":"s"},{"id":2,"kind":"status","sessionId":"s"}],"cursor":3}),0,false).is_err());
    assert!(validate_request(
        &json!({"requestId":RID,"sessionId":"s","status":"completed"}),
        RID,
        false,
        false
    )
    .is_err());
    let r=validate_request(&json!({"requestId":RID,"sessionId":"s","status":"failed","reply":null,"error":"private content"}),RID,false,false).unwrap();
    assert_eq!(r["error"], "REQUEST_FAILED");
    assert!(validate_capabilities(Some(
        &json!({"conversation":2,"attachments":{"maxCount":0}})
    ))
    .is_err());
}
#[test]
fn drafts_are_atomic_bounded_and_session_owned() {
    let mut d = AttachmentDraft::new();
    d.bind("endpoint:s");
    d.add(vec![AttachmentInput::new("a.txt", vec![1])]).unwrap();
    for name in ["../bad", "a/b", "a\\b", ".", "..", "", "bad\0name"] {
        assert!(d.add(vec![AttachmentInput::new(name, vec![])]).is_err());
    }
    assert!(d
        .add(vec![AttachmentInput::new(
            "large",
            vec![0; ATTACHMENT_LIMIT]
        )])
        .is_err());
    assert_eq!(d.items().len(), 1);
    assert!(d.snapshot()[0].get("data").is_none());
    d.bind("endpoint:new");
    assert!(d.items().is_empty());
}
#[test]
fn selected_files_are_regular_bounded_and_not_links() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("file.txt");
    std::fs::write(&path, "hi").unwrap();
    assert_eq!(read_chosen_files(&[path.clone()]).unwrap()[0].data, b"hi");
    assert!(read_chosen_files(&[dir.path().into()]).is_err());
    #[cfg(unix)]
    {
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(read_chosen_files(&[link]).is_err());
    }
    let f = std::fs::File::create(dir.path().join("large")).unwrap();
    f.set_len(ATTACHMENT_LIMIT as u64 + 1).unwrap();
    assert_eq!(
        read_chosen_files(&[dir.path().join("large")])
            .unwrap_err()
            .code,
        "ATTACHMENT_TOO_LARGE"
    );
}
