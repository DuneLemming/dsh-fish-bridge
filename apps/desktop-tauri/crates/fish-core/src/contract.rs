use serde_json::{Map, Value};
use uuid::Uuid;

pub const RESPONSE_LIMIT: usize = 32 * 1024 * 1024;
pub const ATTACHMENT_LIMIT: usize = 25 * 1024 * 1024;
pub const IMAGE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/webp", "image/gif"];
pub const ACTIVE_STATES: &[&str] = &["submitting", "accepted", "running", "uncertain"];
pub const REQUEST_STATES: &[&str] = &[
    "submitting",
    "accepted",
    "running",
    "completed",
    "failed",
    "uncertain",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientError {
    pub code: String,
    pub status: u16,
}
impl ClientError {
    pub fn new(code: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            status: 0,
        }
    }
    pub fn status(code: impl Into<String>, status: u16) -> Self {
        Self {
            code: code.into(),
            status,
        }
    }
}
impl std::fmt::Display for ClientError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.code)
    }
}
impl std::error::Error for ClientError {}
pub type Result<T> = std::result::Result<T, ClientError>;
pub fn require(ok: bool, code: &str) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(ClientError::new(code))
    }
}

fn u16_len(s: &str) -> usize {
    s.encode_utf16().count()
}
fn obj<'a>(v: &'a Value, code: &str) -> Result<&'a Map<String, Value>> {
    v.as_object().ok_or_else(|| ClientError::new(code))
}
fn exact_keys(m: &Map<String, Value>, keys: &[&str], code: &str) -> Result<()> {
    if m.len() != keys.len() || keys.iter().any(|k| !m.contains_key(*k)) {
        return Err(ClientError::new(code));
    }
    Ok(())
}
fn safe_u64(v: &Value, code: &str) -> Result<u64> {
    let n = v.as_u64().ok_or_else(|| ClientError::new(code))?;
    require(n <= 9_007_199_254_740_991, code)?;
    Ok(n)
}

pub fn validate_base_url(value: &str) -> Result<String> {
    require(value.len() <= 2048 && value == value.trim(), "INVALID_URL")?;
    require(
        value
            .get(..8)
            .map(|s| s.eq_ignore_ascii_case("https://"))
            .unwrap_or(false),
        "INVALID_URL",
    )?;
    let authority = value
        .get(8..)
        .and_then(|s| s.split('/').next())
        .unwrap_or("");
    require(
        !authority.is_empty()
            && !authority.contains('@')
            && value.get(8..).map(|s| s.contains('/')).unwrap_or(false),
        "INVALID_URL",
    )?;
    require(
        !value.contains('?')
            && !value.contains('#')
            && !value.contains('\\')
            && !value
                .chars()
                .any(|c| c.is_ascii_control() || c.is_whitespace()),
        "INVALID_URL",
    )?;
    let u = url::Url::parse(value).map_err(|_| ClientError::new("INVALID_URL"))?;
    require(
        u.scheme() == "https"
            && u.host_str().is_some()
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none()
            && u.path().ends_with('/'),
        "INVALID_URL",
    )?;
    Ok(u.to_string())
}
pub fn validate_key(value: &str) -> Result<String> {
    let body = value.trim_end_matches('=');
    require(
        (16..=4096).contains(&value.len())
            && !body.is_empty()
            && body.chars().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '~' | '+' | '/' | '-')
            }),
        "INVALID_KEY",
    )?;
    Ok(value.to_string())
}
pub fn validate_connection(value: &Value) -> Result<Value> {
    let value = obj(value, "INVALID_CONFIG")?;
    exact_keys(value, &["baseUrl", "key"], "INVALID_CONFIG")?;
    let base = value["baseUrl"]
        .as_str()
        .ok_or_else(|| ClientError::new("INVALID_URL"))?;
    let key = value["key"]
        .as_str()
        .ok_or_else(|| ClientError::new("INVALID_KEY"))?;
    Ok(serde_json::json!({"baseUrl":validate_base_url(base)?,"key":validate_key(key)?}))
}
pub fn validate_text(value: &str, allow_empty: bool) -> Result<String> {
    require(
        (allow_empty || !value.trim().is_empty())
            && u16_len(value) <= 4000
            && !value.contains('\0'),
        "INVALID_TEXT",
    )?;
    Ok(value.to_string())
}
pub fn validate_uuid(value: &str) -> Result<String> {
    require(
        value.len() == 36
            && value.bytes().enumerate().all(|(i, b)| {
                if [8, 13, 18, 23].contains(&i) {
                    b == b'-'
                } else {
                    b.is_ascii_hexdigit()
                }
            }),
        "INVALID_REQUEST_ID",
    )?;
    let id = Uuid::parse_str(value).map_err(|_| ClientError::new("INVALID_REQUEST_ID"))?;
    require(
        id.get_version_num() == 4 && id.get_variant() == uuid::Variant::RFC4122,
        "INVALID_REQUEST_ID",
    )?;
    Ok(value.to_string())
}
pub fn validate_id(value: &str) -> Result<String> {
    require(
        !value.is_empty() && u16_len(value) <= 512,
        "INVALID_RESPONSE",
    )?;
    Ok(value.to_string())
}
pub fn validate_cursor(v: &Value) -> Result<u64> {
    safe_u64(v, "INVALID_RESPONSE")
}
pub fn validate_theme(value: &str) -> Result<String> {
    require(matches!(value, "light" | "dark"), "INVALID_THEME")?;
    Ok(value.to_string())
}
pub fn validate_font_size(value: &str) -> Result<String> {
    require(
        matches!(value, "small" | "medium" | "large"),
        "INVALID_FONT_SIZE",
    )?;
    Ok(value.to_string())
}

pub fn validate_appearance(data: Option<&Value>) -> Result<Option<Value>> {
    let Some(data) = data else { return Ok(None) };
    let m = obj(data, "INVALID_RESPONSE")?;
    exact_keys(
        m,
        &[
            "expiresAt",
            "pose",
            "revision",
            "serverTime",
            "updatedAt",
            "version",
        ],
        "INVALID_RESPONSE",
    )?;
    require(
        m.get("version").and_then(Value::as_u64) == Some(1),
        "INVALID_RESPONSE",
    )?;
    let pose = m
        .get("pose")
        .and_then(Value::as_str)
        .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
    require(
        matches!(pose, "auto" | "idle" | "coding" | "thinking"),
        "INVALID_RESPONSE",
    )?;
    let revision = safe_u64(m.get("revision").unwrap(), "INVALID_RESPONSE")?;
    let server = safe_u64(m.get("serverTime").unwrap(), "INVALID_RESPONSE")?;
    let updated = if m.get("updatedAt").unwrap().is_null() {
        None
    } else {
        Some(safe_u64(m.get("updatedAt").unwrap(), "INVALID_RESPONSE")?)
    };
    let expires = if m.get("expiresAt").unwrap().is_null() {
        None
    } else {
        Some(safe_u64(m.get("expiresAt").unwrap(), "INVALID_RESPONSE")?)
    };
    if pose == "auto" {
        require(expires.is_none(), "INVALID_RESPONSE")?;
    } else {
        let u = updated.ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
        let e = expires.ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
        require(
            e > u && e - u <= 1_800_000 && e.saturating_sub(server) <= 1_800_000,
            "INVALID_RESPONSE",
        )?;
    }
    Ok(Some(
        serde_json::json!({"version":1,"pose":pose,"revision":revision,"updatedAt":updated,"expiresAt":expires,"serverTime":server}),
    ))
}

pub fn validate_attachment(data: &Value) -> Result<Value> {
    let m = obj(data, "ATTACHMENT_INVALID")?;
    let kind = m
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| ClientError::new("ATTACHMENT_INVALID"))?;
    require(matches!(kind, "image" | "file"), "ATTACHMENT_INVALID")?;
    let name = m
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| ClientError::new("ATTACHMENT_INVALID"))?;
    require(
        !name.is_empty()
            && u16_len(name) <= 512
            && !name
                .chars()
                .any(|c| c == '\\' || c == '/' || c.is_ascii_control()),
        "ATTACHMENT_INVALID",
    )?;
    let bytes = safe_u64(m.get("bytes").unwrap_or(&Value::Null), "ATTACHMENT_INVALID")?;
    let mut out = serde_json::json!({"kind":kind,"name":name,"bytes":bytes});
    if kind == "image" {
        let media = m
            .get("mediaType")
            .and_then(Value::as_str)
            .ok_or_else(|| ClientError::new("ATTACHMENT_INVALID"))?;
        require(IMAGE_TYPES.contains(&media), "ATTACHMENT_INVALID")?;
        let width = safe_u64(m.get("width").unwrap_or(&Value::Null), "ATTACHMENT_INVALID")?;
        let height = safe_u64(
            m.get("height").unwrap_or(&Value::Null),
            "ATTACHMENT_INVALID",
        )?;
        require(width > 0 && height > 0, "ATTACHMENT_INVALID")?;
        out["mediaType"] = Value::String(media.to_string());
        out["width"] = Value::from(width);
        out["height"] = Value::from(height);
    }
    Ok(out)
}
pub fn validate_capabilities(data: Option<&Value>) -> Result<Option<Value>> {
    let Some(data) = data else { return Ok(None) };
    let m = obj(data, "INVALID_RESPONSE")?;
    require(
        m.get("conversation").and_then(Value::as_u64) == Some(2),
        "INVALID_RESPONSE",
    )?;
    let desktop = match m.get("desktopObservation") {
        None => None,
        Some(value) => { require(value.as_u64() == Some(1), "INVALID_RESPONSE")?; Some(1u64) }
    };
    let a = m
        .get("attachments")
        .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
    if a.is_null() {
        let mut value=serde_json::json!({"conversation":2,"attachments":null});
        if let Some(version)=desktop { value["desktopObservation"]=Value::from(version); }
        return Ok(Some(value));
    }
    let am = obj(a, "INVALID_RESPONSE")?;
    let mut out = serde_json::Map::new();
    for key in [
        "maxCount",
        "maxFileBytes",
        "maxTotalBytes",
        "maxImageBytes",
        "maxImages",
        "maxImageTotalBytes",
    ] {
        let limit = safe_u64(am.get(key).unwrap_or(&Value::Null), "INVALID_RESPONSE")?;
        require(limit > 0, "INVALID_RESPONSE")?;
        out.insert(key.to_string(), Value::from(limit));
    }
    let types = am
        .get("imageMediaTypes")
        .and_then(Value::as_array)
        .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
    require(
        types.iter().all(|x| {
            x.as_str()
                .map(|s| IMAGE_TYPES.contains(&s))
                .unwrap_or(false)
        }),
        "INVALID_RESPONSE",
    )?;
    out.insert("imageMediaTypes".into(), Value::Array(types.clone()));
    let mut value=serde_json::json!({"conversation":2,"attachments":Value::Object(out)});
    if let Some(version)=desktop { value["desktopObservation"]=Value::from(version); }
    Ok(Some(value))
}
fn message_metadata(m: &Map<String, Value>) -> Result<Map<String, Value>> {
    let mut out = Map::new();
    if let Some(time) = m.get("time") {
        if !time.is_null() {
            require(
                safe_u64(time, "INVALID_RESPONSE")? <= 8_640_000_000_000_000,
                "INVALID_RESPONSE",
            )?;
        }
        out.insert("time".into(), time.clone());
    }
    if let Some(request) = m.get("requestId") {
        out.insert(
            "requestId".into(),
            Value::String(validate_uuid(
                request
                    .as_str()
                    .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?,
            )?),
        );
    }
    if let Some(attachments) = m.get("attachments") {
        let a = attachments
            .as_array()
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
        require(a.len() <= 100, "INVALID_RESPONSE")?;
        out.insert(
            "attachments".into(),
            Value::Array(
                a.iter()
                    .map(validate_attachment)
                    .collect::<Result<Vec<_>>>()?,
            ),
        );
    }
    Ok(out)
}
pub fn validate_message(data: &Value) -> Result<Value> {
    let m = obj(data, "INVALID_RESPONSE")?;
    let role = m
        .get("role")
        .and_then(Value::as_str)
        .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
    require(matches!(role, "user" | "assistant"), "INVALID_RESPONSE")?;
    let id = validate_id(
        m.get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?,
    )?;
    let text = m
        .get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
    let mut out = serde_json::json!({"id":id,"role":role,"text":text});
    for (k, v) in message_metadata(m)? {
        out[k] = v;
    }
    Ok(out)
}
pub fn validate_status(data: &Value) -> Result<Value> {
    let m = obj(data, "INVALID_RESPONSE")?;
    require(
        m.get("version").and_then(Value::as_u64) == Some(1)
            && m.get("busy").and_then(Value::as_bool).is_some(),
        "INVALID_RESPONSE",
    )?;
    let session = validate_id(
        m.get("sessionId")
            .and_then(Value::as_str)
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?,
    )?;
    let cursor = validate_cursor(m.get("cursor").unwrap_or(&Value::Null))?;
    let appearance = validate_appearance(m.get("appearance"))?;
    let caps = validate_capabilities(m.get("capabilities"))?;
    Ok(
        serde_json::json!({"version":1,"sessionId":session,"busy":m["busy"],"cursor":cursor,"appearance":appearance,"capabilities":caps}),
    )
}
pub fn validate_history(data: &Value) -> Result<Value> {
    let m = obj(data, "INVALID_RESPONSE")?;
    let session = validate_id(
        m.get("sessionId")
            .and_then(Value::as_str)
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?,
    )?;
    let a = m
        .get("messages")
        .and_then(Value::as_array)
        .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
    let mut ids = std::collections::HashSet::new();
    let mut messages = Vec::new();
    for x in a {
        let v = validate_message(x)?;
        require(
            ids.insert(v["id"].as_str().unwrap().to_string()),
            "INVALID_RESPONSE",
        )?;
        messages.push(v);
    }
    Ok(serde_json::json!({"sessionId":session,"messages":messages}))
}
pub fn validate_events(data: &Value, after: u64, conversation: bool) -> Result<Value> {
    let m = obj(data, "INVALID_RESPONSE")?;
    let a = m
        .get("events")
        .and_then(Value::as_array)
        .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
    require(a.len() <= 100, "INVALID_RESPONSE")?;
    let cursor = validate_cursor(m.get("cursor").unwrap_or(&Value::Null))?;
    require(cursor >= after, "INVALID_RESPONSE")?;
    let mut previous = None;
    let mut out = Vec::new();
    for x in a {
        let em = obj(x, "INVALID_RESPONSE")?;
        let kind = em
            .get("kind")
            .and_then(Value::as_str)
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
        require(
            (conversation && matches!(kind, "assistant" | "user" | "status" | "session"))
                || (!conversation && matches!(kind, "assistant" | "status" | "session")),
            "INVALID_RESPONSE",
        )?;
        let id = validate_cursor(em.get("id").unwrap_or(&Value::Null))?;
        require(
            id <= cursor && previous.map(|p| id > p).unwrap_or(true),
            "INVALID_RESPONSE",
        )?;
        previous = Some(id);
        let session = validate_id(
            em.get("sessionId")
                .and_then(Value::as_str)
                .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?,
        )?;
        let mut v = serde_json::json!({"id":id,"kind":kind,"sessionId":session});
        for k in ["requestId", "messageId"] {
            if let Some(x) = em.get(k) {
                let s = x
                    .as_str()
                    .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
                v[k] = Value::String(if k == "requestId" {
                    validate_uuid(s)?
                } else {
                    validate_id(s)?
                });
            }
        }
        if let Some(s) = em.get("status") {
            let st = s
                .as_str()
                .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
            require(
                REQUEST_STATES.contains(&st) || st == "idle",
                "INVALID_RESPONSE",
            )?;
            v["status"] = Value::String(st.into());
        }
        if matches!(kind, "assistant" | "user") {
            let text = em
                .get("text")
                .and_then(Value::as_str)
                .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
            v["text"] = Value::String(text.into());
            for (k, x) in message_metadata(em)? {
                v[k] = x;
            }
        }
        out.push(v);
    }
    Ok(serde_json::json!({"events":out,"cursor":cursor}))
}
pub fn validate_request(
    data: &Value,
    request_id: &str,
    accepted: bool,
    conversation: bool,
) -> Result<Value> {
    let m = obj(data, "INVALID_RESPONSE")?;
    require(
        m.get("requestId").and_then(Value::as_str) == Some(request_id),
        "INVALID_RESPONSE",
    )?;
    let status = m
        .get("status")
        .and_then(Value::as_str)
        .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
    require(REQUEST_STATES.contains(&status), "INVALID_RESPONSE")?;
    let session = validate_id(
        m.get("sessionId")
            .and_then(Value::as_str)
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?,
    )?;
    let mut out = serde_json::json!({"requestId":request_id,"status":status,"sessionId":session,"reply":null,"error":null});
    if !accepted {
        let r = m
            .get("reply")
            .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
        require(r.is_null() || r.is_string(), "INVALID_RESPONSE")?;
        if status == "completed" {
            require(r.is_string(), "INVALID_RESPONSE")?;
        }
        out["reply"] = r.clone();
        if m.get("error").map(|x| !x.is_null()).unwrap_or(false) {
            out["error"] = Value::String("REQUEST_FAILED".into());
        }
    }
    if conversation {
        if let Some(a) = m.get("messages") {
            let arr = a
                .as_array()
                .ok_or_else(|| ClientError::new("INVALID_RESPONSE"))?;
            let ms = arr
                .iter()
                .map(validate_message)
                .collect::<Result<Vec<_>>>()?;
            require(
                ms.iter().all(|x| x["role"] == "assistant"),
                "INVALID_RESPONSE",
            )?;
            out["messages"] = Value::Array(ms);
        }
    }
    Ok(out)
}
