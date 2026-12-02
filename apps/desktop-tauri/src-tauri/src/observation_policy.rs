//! Platform/network-free policy for explicitly requested single-frame observation.
//! Run independently: rustc --edition 2021 --test observation_policy.rs -o <test-binary>.

use std::{collections::VecDeque, time::Duration};

pub const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(2);
pub const HEARTBEAT_GRACE: Duration = Duration::from_secs(3);
pub const SERVER_LEASE: Duration = Duration::from_secs(10);
pub const LEASE_MARGIN: Duration = Duration::from_millis(250);
// An unacknowledged poll may still be read by the broker after client timeout.
pub const SERVER_BODY_BUDGET: Duration = Duration::from_secs(15);
pub const CAPTURE_BUDGET: Duration = Duration::from_secs(8);
pub const REQUEST_BUDGET: Duration = Duration::from_secs(25);
pub const UPLOAD_BUDGET: Duration = Duration::from_secs(15);
pub const MAX_RESPONSE_BYTES: usize = 24 * 1024;
pub const MAX_JPEG_BYTES: usize = 8 * 1024 * 1024;
pub const RECENT_REQUESTS: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SafeError {
    CaptureFailed,
    CaptureUnavailable,
    CaptureCancelled,
    PermissionDenied,
    ScreenUnavailable,
    TopologyChanged,
    DesktopDisabled,
}

impl SafeError {
    pub const fn code(self) -> &'static str {
        match self {
            Self::CaptureFailed => "capture_failed",
            Self::CaptureUnavailable => "capture_unavailable",
            Self::CaptureCancelled => "capture_cancelled",
            Self::PermissionDenied => "permission_denied",
            Self::ScreenUnavailable => "screen_unavailable",
            Self::TopologyChanged => "topology_changed",
            Self::DesktopDisabled => "desktop_disabled",
        }
    }

    /// Never expose response text, URLs, credentials, or native diagnostics to UI.
    pub fn from_server(code: &str) -> Self {
        match code {
            "permission_denied"
            | "desktop_permission_denied"
            | "desktop_agent_forbidden"
            | "desktop_request_forbidden"
            | "unauthorized"
            | "forbidden" => Self::PermissionDenied,
            "topology_changed" | "desktop_topology_changed" => Self::TopologyChanged,
            "screen_unavailable" | "desktop_screen_unavailable" | "desktop_invalid_screen" => {
                Self::ScreenUnavailable
            }
            "capture_cancelled"
            | "desktop_capture_cancelled"
            | "desktop_cancelled"
            | "desktop_request_expired"
            | "desktop_expired"
            | "desktop_session_changed" => Self::CaptureCancelled,
            "desktop_disabled" => Self::DesktopDisabled,
            "capture_failed"
            | "desktop_capture_failed"
            | "desktop_upload_failed"
            | "desktop_invalid_image"
            | "desktop_image_dimensions" => Self::CaptureFailed,
            _ => Self::CaptureUnavailable,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Queued,
    Capturing,
    Uploading,
    Reporting,
}

/// The broker deliberately returns null after upload admission. Only a queued or
/// capturing request interprets null as cancellation; a *different* task revokes
/// any in-flight image, including an upload whose response may have been lost.
pub fn poll_revokes(phase: Phase, same_request: Option<bool>) -> bool {
    match same_request {
        Some(false) => phase != Phase::Reporting,
        None => matches!(phase, Phase::Queued | Phase::Capturing),
        Some(true) => false,
    }
}

pub fn may_deliver(
    expected_epoch: u64,
    current_epoch: u64,
    enabled: bool,
    cancelled: bool,
    elapsed: Duration,
) -> bool {
    expected_epoch == current_epoch && enabled && !cancelled && elapsed < REQUEST_BUDGET
}

/// Both request identity and token are one-shot. Remember before starting native
/// work, not after its acknowledgement. This cache survives local epoch changes.
pub struct RecentRequests {
    entries: VecDeque<(String, String)>,
    limit: usize,
}

impl Default for RecentRequests {
    fn default() -> Self {
        Self::new(RECENT_REQUESTS)
    }
}

impl RecentRequests {
    fn new(limit: usize) -> Self {
        Self {
            entries: VecDeque::new(),
            limit: limit.max(1),
        }
    }

    pub fn admit(&mut self, id: &str, token: &str) -> bool {
        if self
            .entries
            .iter()
            .any(|(seen_id, seen_token)| seen_id == id || seen_token == token)
        {
            return false;
        }
        if self.entries.len() == self.limit {
            self.entries.pop_front();
        }
        self.entries.push_back((id.to_owned(), token.to_owned()));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn null_poll_revokes_capture_but_not_upload_or_result() {
        assert!(poll_revokes(Phase::Queued, None));
        assert!(poll_revokes(Phase::Capturing, None));
        assert!(!poll_revokes(Phase::Uploading, None));
        assert!(!poll_revokes(Phase::Reporting, None));
    }

    #[test]
    fn replacement_request_cancels_old_image_even_during_upload() {
        for phase in [Phase::Queued, Phase::Capturing, Phase::Uploading] {
            assert!(poll_revokes(phase, Some(false)));
            assert!(!poll_revokes(phase, Some(true)));
        }
    }

    #[test]
    fn no_frame_retry_when_acknowledgement_is_lost() {
        let mut recent = RecentRequests::default();
        assert!(recent.admit("request-1", "token-1"));
        assert!(!recent.admit("request-1", "token-1"));
        assert!(!recent.admit("request-1", "changed-token"));
        assert!(!recent.admit("changed-request", "token-1"));
        assert!(recent.admit("request-2", "token-2"));
    }

    #[test]
    fn recent_identity_memory_is_bounded() {
        let mut recent = RecentRequests::new(2);
        assert!(recent.admit("1", "a"));
        assert!(recent.admit("2", "b"));
        assert!(recent.admit("3", "c"));
        assert_eq!(recent.entries.len(), 2);
        assert!(!recent.admit("2", "b"));
        assert!(recent.admit("1", "a"));
        assert_eq!(recent.entries.len(), 2);
    }

    #[test]
    fn off_session_connection_or_health_epoch_discards_late_frame() {
        let age = Duration::from_secs(1);
        assert!(may_deliver(7, 7, true, false, age));
        assert!(!may_deliver(7, 8, true, false, age));
        assert!(!may_deliver(7, 7, false, false, age));
        assert!(!may_deliver(7, 7, true, true, age));
    }

    #[test]
    fn ttl_is_monotonic_local_elapsed_not_server_wall_clock() {
        assert!(may_deliver(
            1,
            1,
            true,
            false,
            Duration::from_millis(24_999)
        ));
        assert!(!may_deliver(1, 1, true, false, REQUEST_BUDGET));
        assert!(!may_deliver(1, 1, true, false, Duration::from_secs(900)));
    }

    #[test]
    fn independent_heartbeat_remains_faster_than_native_capture() {
        assert!(HEARTBEAT_INTERVAL < HEARTBEAT_GRACE);
        assert!(HEARTBEAT_GRACE < CAPTURE_BUDGET);
        assert!(CAPTURE_BUDGET + UPLOAD_BUDGET < REQUEST_BUDGET);
    }

    #[test]
    fn broker_errors_never_escape_allowlist() {
        assert_eq!(
            SafeError::from_server("desktop_topology_changed"),
            SafeError::TopologyChanged
        );
        assert_eq!(
            SafeError::from_server("desktop_request_expired"),
            SafeError::CaptureCancelled
        );
        assert_eq!(
            SafeError::from_server("https://secret/?key=password"),
            SafeError::CaptureUnavailable
        );
        assert_eq!(
            SafeError::from_server("native HRESULT path"),
            SafeError::CaptureUnavailable
        );
        assert_eq!(SafeError::DesktopDisabled.code(), "desktop_disabled");
    }
}
