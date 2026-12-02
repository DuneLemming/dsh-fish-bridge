//! One explicitly requested, fresh Windows Graphics Capture frame; never a recorder.
//!
//! The host MUST enforce its default-off switch and successfully exclude every host
//! top-level window (`WDA_EXCLUDEFROMCAPTURE`) before calling either entry point.
//! This crate deliberately cannot inspect host state or enable itself. Call capture
//! on a blocking worker, set `cancel` on revocation, and await worker completion;
//! dropping an async timeout alone is not cancellation. There is no hidden thread.

use serde::{Deserialize, Serialize};
use std::{
    fmt,
    sync::{atomic::AtomicBool, Arc},
};

#[cfg(windows)]
mod native;
#[cfg(any(windows, test))]
mod policy;

pub const MAX_MONITORS: usize = 16;
pub const MAX_RAW_PIXELS: u64 = 64_000_000;
pub const MAX_ENCODED_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_OUTPUT_EDGE: u32 = 2560;
pub const CAPTURE_TIMEOUT_SECS: u64 = 8;

pub type Result<T> = std::result::Result<T, CaptureError>;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct MonitorCatalog {
    /// SHA-256 of sorted stable identities plus physical geometry and mapping.
    pub topology: String,
    pub monitors: Vec<Monitor>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Monitor {
    /// One-based number in this catalog, NOT Windows Settings' display number.
    pub number: u32,
    /// Opaque SHA-256 identity. No device paths leave this crate.
    pub id: String,
    /// Generic display label, never a user-configured name or filesystem path.
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub scale_factor: f64,
    pub primary: bool,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Crop {
    /// Physical pixels relative to the selected monitor's upper-left corner.
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct CaptureRequest {
    pub topology: String,
    pub monitor_id: String,
    pub screen: u32,
    pub crop: Option<Crop>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CaptureFrame {
    /// Raw JPEG bytes, not base64. Host must avoid logging or persisting them.
    pub data: Vec<u8>,
    pub media_type: String,
    /// Encoded image dimensions, with no upscaling and long edge <= 2560.
    pub width: u32,
    pub height: u32,
    /// Full monitor physical dimensions before crop/downscale.
    pub original_width: u32,
    pub original_height: u32,
    /// Effective physical crop; full monitor when no crop was requested.
    pub crop: Crop,
    /// Unix epoch milliseconds at receipt of this newly produced frame.
    pub captured_at: u64,
}

// Accidental host debug logging must not dump screen pixels into logs.
impl fmt::Debug for CaptureFrame {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CaptureFrame")
            .field("data_bytes", &self.data.len())
            .field("media_type", &self.media_type)
            .field("width", &self.width)
            .field("height", &self.height)
            .field("original_width", &self.original_width)
            .field("original_height", &self.original_height)
            .field("crop", &self.crop)
            .field("captured_at", &self.captured_at)
            .finish()
    }
}

/// Stable sanitized errors: never propagate Windows messages, paths, or HRESULTs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptureError {
    UnsupportedPlatform,
    UnsupportedWindows,
    CaptureUnavailable,
    DesktopUnavailable,
    RemoteSessionUnsupported,
    TopologyChanged,
    InvalidMonitor,
    InvalidCrop,
    TooManyMonitors,
    SizeLimit,
    UnsupportedDisplayMode,
    DeviceLost,
    Cancelled,
    Timeout,
    Busy,
    EncodingFailed,
}

impl CaptureError {
    pub const fn code(self) -> &'static str {
        match self {
            Self::UnsupportedPlatform => "unsupported_platform",
            Self::UnsupportedWindows => "unsupported_windows",
            Self::CaptureUnavailable => "capture_unavailable",
            Self::DesktopUnavailable => "desktop_unavailable",
            Self::RemoteSessionUnsupported => "remote_session_unsupported",
            Self::TopologyChanged => "topology_changed",
            Self::InvalidMonitor => "invalid_monitor",
            Self::InvalidCrop => "invalid_crop",
            Self::TooManyMonitors => "too_many_monitors",
            Self::SizeLimit => "size_limit",
            Self::UnsupportedDisplayMode => "unsupported_display_mode",
            Self::DeviceLost => "device_lost",
            Self::Cancelled => "cancelled",
            Self::Timeout => "timeout",
            Self::Busy => "busy",
            Self::EncodingFailed => "encoding_failed",
        }
    }
}
impl fmt::Display for CaptureError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}
impl std::error::Error for CaptureError {}

/// Enumerate metadata only. Does not start capture or request permissions.
pub fn list_monitors() -> Result<MonitorCatalog> {
    #[cfg(windows)]
    {
        native::list_monitors()
    }
    #[cfg(not(windows))]
    {
        Err(CaptureError::UnsupportedPlatform)
    }
}

/// Capture exactly one fresh frame. No frame cache, background polling, or retry.
/// Rotated, HDR/advanced-color, cloned, and remote displays fail closed.
pub fn capture(request: CaptureRequest, cancel: Arc<AtomicBool>) -> Result<CaptureFrame> {
    #[cfg(windows)]
    {
        native::capture(request, cancel)
    }
    #[cfg(not(windows))]
    {
        let _ = (request, cancel);
        Err(CaptureError::UnsupportedPlatform)
    }
}
