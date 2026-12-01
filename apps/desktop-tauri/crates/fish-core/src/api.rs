use crate::contract::*;
use async_trait::async_trait;
use futures_util::{Stream, StreamExt};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    pin::Pin,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub struct DraftAttachment {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub media_type: Option<String>,
    pub data: Vec<u8>,
    pub preview_url: Option<String>,
}
pub struct AttachmentBytes {
    pub data: Vec<u8>,
    pub media_type: Option<String>,
}
#[derive(Clone)]
pub struct UploadedAttachment {
    pub upload_id: String,
    pub session_id: String,
    pub attachment: Value,
}
/// Clones refer to the current upload, not a previous upload's cancelled token.
/// Calling cancel while idle is a no-op. This handle never locks Client.
#[derive(Clone, Default)]
pub struct UploadControl {
    current: Arc<Mutex<Option<CancellationToken>>>,
}
impl UploadControl {
    pub fn cancel(&self) {
        if let Some(t) = self
            .current
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            t.cancel();
        }
    }
    pub fn is_cancelled(&self) -> bool {
        self.current
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map(CancellationToken::is_cancelled)
            .unwrap_or(false)
    }
    pub(crate) fn begin(&self) {
        *self.current.lock().unwrap_or_else(|e| e.into_inner()) = Some(CancellationToken::new());
    }
    /// Linearization point between cancellable upload and message submission.
    /// A cancellation acknowledged before this point must prevent the POST.
    pub(crate) fn end(&self) -> bool {
        self.current
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
            .map(|token| token.is_cancelled())
            .unwrap_or(false)
    }
    fn token(&self) -> CancellationToken {
        self.current
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .unwrap_or_default()
    }
}

#[async_trait]
pub trait Api: Send + Sync {
    async fn status(&self) -> Result<Value>;
    async fn history(&self, conversation: bool) -> Result<Value>;
    async fn events(&self, after: u64, conversation: bool) -> Result<Value>;
    async fn request(&self, request_id: &str, conversation: bool) -> Result<Value>;
    async fn post(
        &self,
        request_id: &str,
        text: &str,
        attachments: &[String],
        session_id: Option<&str>,
        conversation: bool,
    ) -> Result<Value>;
    async fn upload(
        &self,
        item: &DraftAttachment,
        session_id: &str,
        control: &UploadControl,
    ) -> Result<UploadedAttachment>;
    async fn discard(&self, upload_id: &str, session_id: &str) -> Result<()>;
    async fn read_attachment(
        &self,
        message_id: &str,
        index: usize,
        expected: &Value,
        control: &UploadControl,
    ) -> Result<AttachmentBytes>;
    fn base_url(&self) -> &str;
    fn key(&self) -> &str;
}

/// A trusted transport seam, used by tests without opening sockets or services.
/// Deliberately no Debug implementation: requests contain credentials and text.
pub struct HttpRequest {
    pub method: reqwest::Method,
    pub url: String,
    pub headers: BTreeMap<String, String>,
    pub body: Option<Vec<u8>>,
}
pub type ResponseStream = Pin<Box<dyn Stream<Item = Result<Vec<u8>>> + Send>>;
pub struct HttpResponse {
    pub status: u16,
    pub content_type: Option<String>,
    pub body: ResponseStream,
}
#[async_trait]
pub trait Transport: Send + Sync {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse>;
}
struct HttpsTransport {
    client: reqwest::Client,
}
impl HttpsTransport {
    fn new() -> Result<Self> {
        let client = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .use_rustls_tls()
            .build()
            .map_err(|_| ClientError::new("NETWORK_ERROR"))?;
        Ok(Self { client })
    }
}
#[async_trait]
impl Transport for HttpsTransport {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse> {
        let mut req = self.client.request(request.method, request.url);
        for (k, v) in request.headers {
            let name = reqwest::header::HeaderName::from_bytes(k.as_bytes())
                .map_err(|_| ClientError::new("INVALID_RESPONSE"))?;
            let mut value = reqwest::header::HeaderValue::from_str(&v)
                .map_err(|_| ClientError::new("INVALID_RESPONSE"))?;
            if name == reqwest::header::AUTHORIZATION {
                value.set_sensitive(true);
            }
            req = req.header(name, value);
        }
        if let Some(body) = request.body {
            req = req.body(body);
        }
        let response = req
            .send()
            .await
            .map_err(|_| ClientError::new("NETWORK_ERROR"))?;
        let status = response.status().as_u16();
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|x| x.to_str().ok())
            .map(str::to_string);
        let body = Box::pin(response.bytes_stream().map(|r| {
            r.map(|b| b.to_vec())
                .map_err(|_| ClientError::new("NETWORK_ERROR"))
        }));
        Ok(HttpResponse {
            status,
            content_type,
            body,
        })
    }
}
#[derive(Clone)]
pub struct HttpApi {
    transport: Arc<dyn Transport>,
    base_url: String,
    key: String,
}
impl HttpApi {
    pub fn new(base_url: &str, key: &str) -> Result<Self> {
        Self::with_transport(base_url, key, Arc::new(HttpsTransport::new()?))
    }
    pub fn with_transport(
        base_url: &str,
        key: &str,
        transport: Arc<dyn Transport>,
    ) -> Result<Self> {
        Ok(Self {
            transport,
            base_url: validate_base_url(base_url)?,
            key: validate_key(key)?,
        })
    }
    fn request_body(
        &self,
        path: &str,
        method: reqwest::Method,
        body: Option<Vec<u8>>,
        mut headers: BTreeMap<String, String>,
    ) -> HttpRequest {
        headers.insert("Authorization".into(), format!("Bearer {}", self.key));
        headers.insert("Cache-Control".into(), "no-store".into());
        HttpRequest {
            method,
            url: format!("{}{}", self.base_url, path),
            headers,
            body,
        }
    }
    async fn json(
        &self,
        path: &str,
        method: reqwest::Method,
        body: Option<Value>,
        expected: u16,
    ) -> Result<Value> {
        let mut headers = BTreeMap::from([("Accept".into(), "application/json".into())]);
        let body = body
            .map(|v| serde_json::to_vec(&v))
            .transpose()
            .map_err(|_| ClientError::new("INVALID_RESPONSE"))?;
        if body.is_some() {
            headers.insert("Content-Type".into(), "application/json".into());
        }
        let req = self.request_body(path, method, body, headers);
        tokio::time::timeout(Duration::from_secs(12), async {
            let response = self
                .transport
                .send(req)
                .await
                .map_err(sanitize_transport_error)?;
            if response.status != expected {
                return Err(http_error(response.status, false));
            }
            read_json(response).await
        })
        .await
        .map_err(|_| ClientError::new("TIMEOUT"))?
    }
    async fn transfer(
        &self,
        request: HttpRequest,
        control: Option<&UploadControl>,
        timeout: u64,
        expected: Option<&Value>,
    ) -> Result<TransferResult> {
        let token = control.map(UploadControl::token).unwrap_or_default();
        let operation = async {
            let response = self
                .transport
                .send(request)
                .await
                .map_err(sanitize_transport_error)?;
            if !(200..300).contains(&response.status) {
                return Err(http_error(response.status, true));
            }
            if let Some(expected) = expected {
                let media_type = response
                    .content_type
                    .as_deref()
                    .map(|s| s.split(';').next().unwrap_or("").trim().to_string());
                if expected["kind"] == "image" {
                    require(
                        media_type.as_deref() == expected["mediaType"].as_str(),
                        "ATTACHMENT_INVALID",
                    )?;
                }
                let expected_bytes = expected["bytes"]
                    .as_u64()
                    .ok_or_else(|| ClientError::new("ATTACHMENT_INVALID"))?;
                require(
                    expected_bytes <= ATTACHMENT_LIMIT as u64,
                    "ATTACHMENT_TOO_LARGE",
                )?;
                let data = read_limited(
                    response.body,
                    expected_bytes as usize,
                    "ATTACHMENT_TOO_LARGE",
                )
                .await?;
                require(data.len() as u64 == expected_bytes, "ATTACHMENT_INVALID")?;
                Ok(TransferResult::Bytes(AttachmentBytes { data, media_type }))
            } else {
                Ok(TransferResult::Json(read_json(response).await?))
            }
        };
        tokio::select! {
            biased;
            _=token.cancelled()=>Err(ClientError::new("UPLOAD_CANCELLED")),
            result=tokio::time::timeout(Duration::from_secs(timeout),operation)=>result.map_err(|_|ClientError::new("TIMEOUT"))?,
        }
    }
}
enum TransferResult {
    Json(Value),
    Bytes(AttachmentBytes),
}
fn sanitize_transport_error(error: ClientError) -> ClientError {
    ClientError::new(if error.code == "TIMEOUT" {
        "TIMEOUT"
    } else {
        "NETWORK_ERROR"
    })
}
fn http_error(status: u16, transfer: bool) -> ClientError {
    let code = match status {
        401 | 403 => "AUTH_REJECTED",
        404 => "NOT_FOUND",
        409 if transfer => "SESSION_CHANGED",
        409 => "CONFLICT",
        413 => "ATTACHMENT_TOO_LARGE",
        422 => "ATTACHMENT_INVALID",
        _ if transfer => "ATTACHMENT_INVALID",
        _ => "HTTP_ERROR",
    };
    ClientError::status(code, status)
}
async fn read_limited(mut stream: ResponseStream, limit: usize, code: &str) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(sanitize_transport_error)?;
        require(chunk.len() <= limit.saturating_sub(bytes.len()), code)?;
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
async fn read_json(response: HttpResponse) -> Result<Value> {
    require(
        response
            .content_type
            .as_deref()
            .map(|s| s.to_ascii_lowercase().contains("application/json"))
            .unwrap_or(false),
        "INVALID_RESPONSE",
    )?;
    let bytes = read_limited(response.body, RESPONSE_LIMIT, "RESPONSE_TOO_LARGE").await?;
    serde_json::from_slice(&bytes).map_err(|_| ClientError::new("INVALID_RESPONSE"))
}
fn component(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}
#[async_trait]
impl Api for HttpApi {
    async fn status(&self) -> Result<Value> {
        validate_status(&self.json("status", reqwest::Method::GET, None, 200).await?)
    }
    async fn history(&self, conversation: bool) -> Result<Value> {
        validate_history(
            &self
                .json(
                    if conversation {
                        "conversation/history"
                    } else {
                        "history"
                    },
                    reqwest::Method::GET,
                    None,
                    200,
                )
                .await?,
        )
    }
    async fn events(&self, after: u64, conversation: bool) -> Result<Value> {
        validate_cursor(&Value::from(after))?;
        let path = format!(
            "{}events?after={after}&limit=100",
            if conversation { "conversation/" } else { "" }
        );
        validate_events(
            &self.json(&path, reqwest::Method::GET, None, 200).await?,
            after,
            conversation,
        )
    }
    async fn request(&self, id: &str, conversation: bool) -> Result<Value> {
        validate_uuid(id)?;
        validate_request(
            &self
                .json(
                    &format!(
                        "{}messages/{id}",
                        if conversation { "conversation/" } else { "" }
                    ),
                    reqwest::Method::GET,
                    None,
                    200,
                )
                .await?,
            id,
            false,
            conversation,
        )
    }
    async fn post(
        &self,
        id: &str,
        text: &str,
        attachments: &[String],
        session_id: Option<&str>,
        conversation: bool,
    ) -> Result<Value> {
        validate_uuid(id)?;
        validate_text(text, !attachments.is_empty())?;
        require(attachments.len() <= 5, "ATTACHMENT_LIMIT")?;
        for a in attachments {
            validate_uuid(a)?;
        }
        let (path, body) = if conversation {
            let s = validate_id(session_id.ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?)?;
            (
                "conversation/messages",
                serde_json::json!({"requestId":id,"text":text,"sessionId":s,"attachments":attachments}),
            )
        } else {
            require(attachments.is_empty(), "ATTACHMENTS_UNSUPPORTED")?;
            ("messages", serde_json::json!({"requestId":id,"text":text}))
        };
        validate_request(
            &self
                .json(path, reqwest::Method::POST, Some(body), 202)
                .await?,
            id,
            true,
            conversation,
        )
    }
    async fn upload(
        &self,
        item: &DraftAttachment,
        session_id: &str,
        control: &UploadControl,
    ) -> Result<UploadedAttachment> {
        crate::attachments::validate_draft(item)?;
        let id = validate_uuid(&item.id)?;
        validate_id(session_id)?;
        let mut headers = BTreeMap::from([
            ("Content-Type".into(), "application/octet-stream".into()),
            ("X-Fish-Filename".into(), component(&item.name)),
            ("X-Fish-Kind".into(), item.kind.clone()),
            ("X-Fish-Session-ID".into(), session_id.into()),
        ]);
        if item.kind == "image" {
            headers.insert("X-Fish-Media-Type".into(), item.media_type.clone().unwrap());
        }
        let req = self.request_body(
            &format!("attachments/{id}"),
            reqwest::Method::POST,
            Some(item.data.clone()),
            headers,
        );
        let TransferResult::Json(v) = self.transfer(req, Some(control), 120, None).await? else {
            return Err(ClientError::new("INVALID_RESPONSE"));
        };
        require(
            v["uploadId"].as_str() == Some(id.as_str())
                && v["sessionId"].as_str() == Some(session_id),
            "INVALID_RESPONSE",
        )?;
        Ok(UploadedAttachment {
            upload_id: id,
            session_id: session_id.into(),
            attachment: validate_attachment(&v["attachment"])?,
        })
    }
    async fn discard(&self, id: &str, session_id: &str) -> Result<()> {
        validate_uuid(id)?;
        validate_id(session_id)?;
        let req = self.request_body(
            &format!("attachments/{id}"),
            reqwest::Method::DELETE,
            None,
            BTreeMap::from([("X-Fish-Session-ID".into(), session_id.into())]),
        );
        self.transfer(req, None, 10, None).await?;
        Ok(())
    }
    async fn read_attachment(
        &self,
        message_id: &str,
        index: usize,
        expected: &Value,
        control: &UploadControl,
    ) -> Result<AttachmentBytes> {
        validate_id(message_id)?;
        require(index < 100, "ATTACHMENT_INVALID")?;
        let expected = validate_attachment(expected)?;
        require(
            expected["bytes"].as_u64().unwrap() <= ATTACHMENT_LIMIT as u64,
            "ATTACHMENT_TOO_LARGE",
        )?;
        let req = self.request_body(
            &format!(
                "conversation/messages/{}/attachments/{index}",
                component(message_id)
            ),
            reqwest::Method::GET,
            None,
            BTreeMap::new(),
        );
        let TransferResult::Bytes(bytes) = self
            .transfer(req, Some(control), 120, Some(&expected))
            .await?
        else {
            return Err(ClientError::new("INVALID_RESPONSE"));
        };
        Ok(bytes)
    }
    fn base_url(&self) -> &str {
        &self.base_url
    }
    fn key(&self) -> &str {
        &self.key
    }
}
