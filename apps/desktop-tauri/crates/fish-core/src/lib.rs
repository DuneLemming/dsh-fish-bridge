//! Trusted, platform-independent Desktop 0.1.8 conversation core.
//! No webview, IPC, credential storage, platform UI or model retry policy lives here.
pub mod api;
pub mod attachments;
mod client;
pub mod contract;
pub use api::{Api, AttachmentBytes, DraftAttachment, HttpApi, UploadControl, UploadedAttachment};
pub use attachments::{read_chosen_files, AttachmentDraft, AttachmentInput};
pub use client::{AttachmentDownload, Client, ProgressStore, Publisher};
pub use contract::{ClientError, Result};
