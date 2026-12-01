//! Injected in-memory response streams only; no business service/network access.
use async_trait::async_trait;
use fish_core::{
    api::{HttpRequest, HttpResponse, Transport},
    contract::*,
    *,
};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};
const BASE: &str = "https://example.test/fish/v1/";
const KEY: &str = "synthetic-test-key-not-real";
const RID: &str = "2fa23a8d-7ce0-4c29-9d32-385b98c5989e";
struct Mock {
    responses: Mutex<VecDeque<Result<HttpResponse>>>,
    requests: Mutex<Vec<HttpRequest>>,
}
#[async_trait]
impl Transport for Mock {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse> {
        self.requests.lock().unwrap().push(req);
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected request")
    }
}
fn response(status: u16, ct: &str, chunks: Vec<Vec<u8>>) -> HttpResponse {
    HttpResponse {
        status,
        content_type: Some(ct.into()),
        body: Box::pin(futures_util::stream::iter(chunks.into_iter().map(Ok))),
    }
}
fn json_response(status: u16, v: Value) -> HttpResponse {
    response(
        status,
        "application/json",
        vec![serde_json::to_vec(&v).unwrap()],
    )
}
fn setup(responses: Vec<Result<HttpResponse>>) -> (HttpApi, Arc<Mock>) {
    let m = Arc::new(Mock {
        responses: Mutex::new(responses.into()),
        requests: Mutex::new(Vec::new()),
    });
    (HttpApi::with_transport(BASE, KEY, m.clone()).unwrap(), m)
}
#[tokio::test]
async fn routes_auth_body_and_single_post_match_protocol() {
    let (api, m) = setup(vec![Ok(json_response(
        202,
        json!({"requestId":RID,"sessionId":"s","status":"accepted"}),
    ))]);
    api.post(RID, "完整文字", &[], Some("s"), true)
        .await
        .unwrap();
    let requests = m.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    let r = &requests[0];
    assert_eq!(r.url, format!("{BASE}conversation/messages"));
    assert_eq!(r.headers["Authorization"], format!("Bearer {KEY}"));
    assert!(!r.headers.contains_key("Cookie"));
    assert_eq!(
        serde_json::from_slice::<Value>(r.body.as_ref().unwrap()).unwrap(),
        json!({"requestId":RID,"text":"完整文字","sessionId":"s","attachments":[]})
    );
}
#[tokio::test]
async fn oversized_json_rejected_while_streaming_and_boundary_accepted() {
    let prefix = format!(
        "{{\"requestId\":\"{RID}\",\"sessionId\":\"s\",\"status\":\"completed\",\"reply\":\""
    );
    let suffix = "\",\"error\":null}";
    let chars = RESPONSE_LIMIT - prefix.len() - suffix.len();
    let (api, _) = setup(vec![Ok(response(
        200,
        "application/json",
        vec![
            prefix.as_bytes().to_vec(),
            vec![b'x'; chars],
            suffix.as_bytes().to_vec(),
        ],
    ))]);
    let result = api.request(RID, false).await.unwrap();
    assert_eq!(result["reply"].as_str().unwrap().len(), chars);
    let (api, _) = setup(vec![Ok(response(
        200,
        "application/json",
        vec![vec![b' '; RESPONSE_LIMIT], vec![b' ']],
    ))]);
    assert_eq!(api.status().await.unwrap_err().code, "RESPONSE_TOO_LARGE");
}
#[tokio::test]
async fn unicode_long_reply_preserved_verbatim() {
    let reply = "中文🌊\n".repeat(100000);
    let (api, _) = setup(vec![Ok(json_response(
        200,
        json!({"requestId":RID,"sessionId":"s","status":"completed","reply":reply,"error":null}),
    ))]);
    assert_eq!(api.request(RID, false).await.unwrap()["reply"], reply);
}
#[tokio::test]
async fn errors_never_echo_remote_or_transport_secrets_and_do_not_retry() {
    let (api, m) = setup(vec![Ok(response(
        500,
        "text/plain",
        vec![format!("secret={KEY}").into_bytes()],
    ))]);
    let e = api.status().await.unwrap_err();
    assert_eq!(e.code, "HTTP_ERROR");
    assert!(!e.to_string().contains(KEY));
    assert_eq!(m.requests.lock().unwrap().len(), 1);
    let (api, m) = setup(vec![Err(ClientError::new(format!("Bearer {KEY}")))]);
    assert_eq!(
        api.post(RID, "once", &[], None, false)
            .await
            .unwrap_err()
            .code,
        "NETWORK_ERROR"
    );
    assert_eq!(m.requests.lock().unwrap().len(), 1);
    let (api, m) = setup(vec![Ok(response(302, "text/plain", vec![]))]);
    assert_eq!(
        api.post(RID, "once", &[], None, false)
            .await
            .unwrap_err()
            .status,
        302
    );
    assert_eq!(m.requests.lock().unwrap().len(), 1);
}
#[tokio::test(start_paused = true)]
async fn timeout_covers_hanging_response_body() {
    let r = HttpResponse {
        status: 200,
        content_type: Some("application/json".into()),
        body: Box::pin(futures_util::stream::pending()),
    };
    let (api, _) = setup(vec![Ok(r)]);
    assert_eq!(api.status().await.unwrap_err().code, "TIMEOUT");
}
#[tokio::test]
async fn media_type_and_malformed_json_rejected() {
    for (ct, bytes) in [
        ("text/plain", b"{}".to_vec()),
        ("application/json", b"not-json".to_vec()),
    ] {
        let (api, _) = setup(vec![Ok(response(200, ct, vec![bytes]))]);
        assert_eq!(api.status().await.unwrap_err().code, "INVALID_RESPONSE");
    }
}
#[tokio::test]
async fn upload_original_bytes_and_encoded_filename() {
    let mut item = DraftAttachment::new("文件 a.txt", b"original".to_vec(), None).unwrap();
    item.id = RID.into();
    let (api, m) = setup(vec![Ok(json_response(
        201,
        json!({"uploadId":RID,"sessionId":"s","attachment":{"name":item.name,"kind":"file","bytes":8}}),
    ))]);
    let value = api
        .upload(&item, "s", &UploadControl::default())
        .await
        .unwrap();
    assert_eq!(value.attachment["bytes"], 8);
    let calls = m.requests.lock().unwrap();
    assert_eq!(
        calls[0].headers["X-Fish-Filename"],
        "%E6%96%87%E4%BB%B6%20a.txt"
    );
    assert_eq!(calls[0].headers["X-Fish-Session-ID"], "s");
    assert_eq!(calls[0].body.as_deref(), Some(b"original".as_slice()));
}
#[tokio::test]
async fn download_is_index_addressed_and_checks_length_mime() {
    let descriptor = json!({"kind":"image","name":"a.png","bytes":3,"mediaType":"image/png","width":1,"height":1});
    let (api, m) = setup(vec![Ok(response(
        200,
        "image/png; charset=binary",
        vec![b"abc".to_vec()],
    ))]);
    let bytes = api
        .read_attachment("message/one", 0, &descriptor, &UploadControl::default())
        .await
        .unwrap();
    assert_eq!(bytes.data, b"abc");
    assert_eq!(
        m.requests.lock().unwrap()[0].url,
        format!("{BASE}conversation/messages/message%2Fone/attachments/0")
    );
    for (data, ct, code) in [
        (b"abcd".to_vec(), "image/png", "ATTACHMENT_TOO_LARGE"),
        (b"ab".to_vec(), "image/png", "ATTACHMENT_INVALID"),
        (b"abc".to_vec(), "image/jpeg", "ATTACHMENT_INVALID"),
    ] {
        let (api, _) = setup(vec![Ok(response(200, ct, vec![data]))]);
        let error = api
            .read_attachment("message", 0, &descriptor, &UploadControl::default())
            .await
            .err()
            .unwrap();
        assert_eq!(error.code, code);
    }
}
struct EmptyStore;
impl ProgressStore for EmptyStore {
    fn load_progress(&self, _: &str) -> Result<Option<Value>> {
        Ok(None)
    }
    fn save_progress(&self, _: Value) -> Result<()> {
        Ok(())
    }
}
#[tokio::test(start_paused = true)]
async fn cancellation_interrupts_hanging_transport_and_discards_attempt() {
    let status = json!({"version":1,"sessionId":"s","busy":false,"cursor":0,"capabilities":{"conversation":2,"attachments":{"maxCount":5,"maxFileBytes":26214400,"maxTotalBytes":26214400,"maxImageBytes":1024,"maxImages":4,"maxImageTotalBytes":2048,"imageMediaTypes":["image/png"]}}});
    let (api, m) = setup(vec![
        Ok(json_response(200, status.clone())),
        Ok(json_response(200, json!({"sessionId":"s","messages":[]}))),
        Ok(json_response(200, json!({"cursor":0,"events":[]}))),
        Ok(json_response(200, status)),
        Ok(HttpResponse {
            status: 201,
            content_type: Some("application/json".into()),
            body: Box::pin(futures_util::stream::pending()),
        }),
        Ok(json_response(200, json!({"discarded":true}))),
    ]);
    let mut client = Client::with_api(Arc::new(api), Arc::new(EmptyStore), None).unwrap();
    client.poll_once().await.unwrap();
    let control = client.upload_control();
    let started = tokio::time::Instant::now();
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        control.cancel();
    };
    let items = vec![DraftAttachment::new("file.txt", vec![1, 2, 3], None).unwrap()];
    let (result, ()) = tokio::join!(client.submit("", &items, Some("s")), cancel);
    assert_eq!(result.unwrap_err().code, "UPLOAD_CANCELLED");
    assert!(started.elapsed() < std::time::Duration::from_secs(1));
    assert_eq!(client.pending_request_id(), None);
    let calls = m.requests.lock().unwrap();
    assert_eq!(calls.len(), 6);
    assert_eq!(calls[4].method, reqwest::Method::POST);
    assert_eq!(calls[5].method, reqwest::Method::DELETE);
    assert_eq!(calls[4].url, calls[5].url);
    assert!(calls
        .iter()
        .all(|r| !r.url.ends_with("conversation/messages")));
}
#[tokio::test(start_paused = true)]
async fn transfer_and_cleanup_have_independent_deadlines() {
    let pending = || HttpResponse {
        status: 200,
        content_type: Some("application/json".into()),
        body: Box::pin(futures_util::stream::pending()),
    };
    let (api, _) = setup(vec![Ok(pending()), Ok(pending())]);
    let descriptor = json!({"kind":"file","name":"a","bytes":1});
    let start = tokio::time::Instant::now();
    assert_eq!(
        api.read_attachment("m", 0, &descriptor, &UploadControl::default())
            .await
            .err()
            .unwrap()
            .code,
        "TIMEOUT"
    );
    assert_eq!(start.elapsed(), std::time::Duration::from_secs(120));
    let start = tokio::time::Instant::now();
    assert_eq!(api.discard(RID, "s").await.unwrap_err().code, "TIMEOUT");
    assert_eq!(start.elapsed(), std::time::Duration::from_secs(10));
}
#[tokio::test]
async fn invalid_descriptors_and_cursor_never_send() {
    let (api, m) = setup(vec![]);
    let d = json!({"kind":"file","name":"a.txt","bytes":ATTACHMENT_LIMIT+1});
    assert!(api
        .read_attachment("message", 0, &d, &UploadControl::default())
        .await
        .is_err());
    assert!(api.events(u64::MAX, true).await.is_err());
    assert!(m.requests.lock().unwrap().is_empty());
}
