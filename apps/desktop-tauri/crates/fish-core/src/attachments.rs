use crate::{api::DraftAttachment, contract::*};
use serde_json::{json, Value};
use std::{io::Read, path::PathBuf};

pub fn validate_draft(item: &DraftAttachment) -> Result<()> {
    require(
        !item.name.is_empty()
            && item.name.encode_utf16().count() <= 512
            && item.name != "."
            && item.name != ".."
            && !item
                .name
                .chars()
                .any(|c| c == '/' || c == '\\' || c.is_ascii_control()),
        "ATTACHMENT_INVALID",
    )?;
    require(
        matches!(item.kind.as_str(), "file" | "image"),
        "ATTACHMENT_INVALID",
    )?;
    require(item.data.len() <= ATTACHMENT_LIMIT, "ATTACHMENT_TOO_LARGE")?;
    if item.kind == "image" {
        require(
            item.media_type
                .as_deref()
                .map(|s| IMAGE_TYPES.contains(&s))
                .unwrap_or(false),
            "ATTACHMENT_INVALID",
        )?;
    }
    Ok(())
}
#[derive(Clone, Debug)]
pub struct AttachmentInput {
    pub name: String,
    pub data: Vec<u8>,
    pub media_type: Option<String>,
}
impl AttachmentInput {
    pub fn new(name: impl Into<String>, data: Vec<u8>) -> Self {
        Self {
            name: name.into(),
            data,
            media_type: None,
        }
    }
}
impl DraftAttachment {
    pub fn new(name: impl Into<String>, data: Vec<u8>, media_type: Option<String>) -> Result<Self> {
        let name = name.into();
        let ext = std::path::Path::new(&name)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let media = media_type
            .filter(|s| IMAGE_TYPES.contains(&s.as_str()))
            .or_else(|| match ext.as_str() {
                "png" => Some("image/png".into()),
                "jpg" | "jpeg" => Some("image/jpeg".into()),
                "webp" => Some("image/webp".into()),
                "gif" => Some("image/gif".into()),
                _ => None,
            });
        let result = Self {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            kind: if media.is_some() {
                "image".into()
            } else {
                "file".into()
            },
            media_type: media,
            data,
            preview_url: None,
        };
        validate_draft(&result)?;
        Ok(result)
    }
}
#[derive(Default)]
pub struct AttachmentDraft {
    items: Vec<DraftAttachment>,
    owner: Option<String>,
}
impl AttachmentDraft {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn items(&self) -> &[DraftAttachment] {
        &self.items
    }
    pub fn clear(&mut self) {
        self.items.clear();
        self.owner = None;
    }
    pub fn bind(&mut self, owner: impl Into<String>) {
        let owner = owner.into();
        if self.owner.as_deref() != Some(owner.as_str()) {
            self.clear();
            self.owner = Some(owner);
        }
    }
    pub fn owner(&self) -> Option<&str> {
        self.owner.as_deref()
    }
    pub fn snapshot(&self) -> Value {
        Value::Array(
            self.items
                .iter()
                .map(|i| {
                    let mut v = json!({"id":i.id,"name":i.name,"kind":i.kind,"bytes":i.data.len()});
                    if let Some(url) = &i.preview_url {
                        v["previewUrl"] = Value::String(url.clone());
                    }
                    v
                })
                .collect(),
        )
    }
    pub fn remove(&mut self, id: &str) -> Result<()> {
        self.items.retain(|i| i.id != id);
        Ok(())
    }
    pub fn add(&mut self, inputs: Vec<AttachmentInput>) -> Result<Value> {
        let next = inputs
            .into_iter()
            .map(|i| DraftAttachment::new(i.name, i.data, i.media_type))
            .collect::<Result<Vec<_>>>()?;
        self.add_items(next)
    }
    /// Preview URLs are assigned by the trusted host, never read from files or IPC.
    pub fn add_items(&mut self, items: Vec<DraftAttachment>) -> Result<Value> {
        require(
            !items.is_empty() && self.items.len() + items.len() <= 5,
            "ATTACHMENT_LIMIT",
        )?;
        let mut total = self.items.iter().map(|i| i.data.len()).sum::<usize>();
        for i in &items {
            validate_draft(i)?;
            total = total
                .checked_add(i.data.len())
                .ok_or_else(|| ClientError::new("ATTACHMENT_TOO_LARGE"))?;
            require(total <= ATTACHMENT_LIMIT, "ATTACHMENT_TOO_LARGE")?;
        }
        self.items.extend(items);
        Ok(self.snapshot())
    }
}
/// Only trusted native dialog paths may enter this function. Host chooses the
/// platform's no-follow/open-identity policy; this portable reader also checks
/// link/type, identity, length and modification time before and after the read.
pub fn read_chosen_files(paths: &[PathBuf]) -> Result<Vec<AttachmentInput>> {
    require(!paths.is_empty() && paths.len() <= 5, "ATTACHMENT_LIMIT")?;
    let mut out = Vec::new();
    let mut total = 0u64;
    for path in paths {
        let before =
            std::fs::symlink_metadata(path).map_err(|_| ClientError::new("ATTACHMENT_INVALID"))?;
        require(
            before.is_file() && !before.file_type().is_symlink(),
            "ATTACHMENT_INVALID",
        )?;
        total = total
            .checked_add(before.len())
            .ok_or_else(|| ClientError::new("ATTACHMENT_TOO_LARGE"))?;
        require(
            before.len() <= ATTACHMENT_LIMIT as u64 && total <= ATTACHMENT_LIMIT as u64,
            "ATTACHMENT_TOO_LARGE",
        )?;
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let mut file = options
            .open(path)
            .map_err(|_| ClientError::new("ATTACHMENT_INVALID"))?;
        let opened = file
            .metadata()
            .map_err(|_| ClientError::new("ATTACHMENT_INVALID"))?;
        require(
            opened.is_file() && opened.len() == before.len() && same_identity(&before, &opened),
            "ATTACHMENT_CHANGED",
        )?;
        let checked =
            std::fs::symlink_metadata(path).map_err(|_| ClientError::new("ATTACHMENT_CHANGED"))?;
        require(
            !checked.file_type().is_symlink() && same_identity(&checked, &opened),
            "ATTACHMENT_CHANGED",
        )?;
        let mut data = Vec::with_capacity(opened.len() as usize);
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = file
                .read(&mut buf)
                .map_err(|_| ClientError::new("ATTACHMENT_INVALID"))?;
            if n == 0 {
                break;
            }
            require(
                data.len() + n <= before.len() as usize && data.len() + n <= ATTACHMENT_LIMIT,
                "ATTACHMENT_TOO_LARGE",
            )?;
            data.extend_from_slice(&buf[..n]);
        }
        let after = file
            .metadata()
            .map_err(|_| ClientError::new("ATTACHMENT_CHANGED"))?;
        require(
            data.len() as u64 == before.len()
                && after.len() == opened.len()
                && after.modified().ok() == opened.modified().ok(),
            "ATTACHMENT_CHANGED",
        )?;
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| ClientError::new("ATTACHMENT_INVALID"))?
            .to_string();
        let input = AttachmentInput::new(name, data);
        let draft = DraftAttachment::new(input.name.clone(), input.data.clone(), None)?;
        drop(draft);
        out.push(input);
    }
    Ok(out)
}
#[cfg(unix)]
fn same_identity(a: &std::fs::Metadata, b: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}
#[cfg(not(unix))]
fn same_identity(a: &std::fs::Metadata, b: &std::fs::Metadata) -> bool {
    a.created().ok() == b.created().ok() && a.modified().ok() == b.modified().ok()
}
