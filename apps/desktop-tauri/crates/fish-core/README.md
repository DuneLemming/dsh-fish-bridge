# fish-core

Pure Rust trusted conversation/attachment core migrated from Desktop 0.1.8. It has no Tauri or Windows API dependency, no credential persistence implementation, no UI commands, and no model-submission retry mechanism.

## Host integration contract

```rust,ignore
use std::sync::Arc;
use fish_core::{Client, ProgressStore, Result};
use serde_json::Value;

// Implemented by the trusted host. Errors must be public error codes only.
trait HostStore: ProgressStore {
    // ProgressStore itself declares:
    // fn load_progress(&self, base_url: &str) -> Result<Option<Value>>;
    // fn save_progress(&self, progress: Value) -> Result<()>;
}

let progress = store.load_progress(base_url)?;
let mut client = Client::new(base_url, key, store, progress)?;
let cancel = client.upload_control(); // retain outside the main async mutex
client.set_publisher(Arc::new(move |snapshot| {
    // Non-blocking host event/cache update only. Do not re-enter Client.
    // Add host-owned preferences/window fields here, without locking Client.
}));
let client = Arc::new(tokio::sync::Mutex::new(client));
// Poll and submit through this one owner, serialized with the same mutex.
client.lock().await.poll_once().await?;
// cancel.cancel() does not need that mutex and interrupts the current upload.
```

`Client::new` validates its arguments and supplied progress but does **not** implicitly load progress. This makes endpoint migration and mismatch decisions explicit at the host boundary.

Public operations:

- `snapshot() -> Value`: exact core snapshot field names used by Desktop UI: `configured`, `baseUrl`, `sessionId`, `cursor`, `connected`, `busy`, `pendingRequestId`, `appearancePose`, `attachmentsSupported`, `sendingAttachments`, `attachmentProgress`, `messages`, `lastRequest`, `notice`, `unreadCount`, `unreadRevision`, `historyReady`.
- `poll_once(&mut self).await -> Result<()>`: always updates/publishes its success or failure snapshot. Host schedules the next poll using `next_poll_delay()` (2 s, bounded exponential failure delay up to 30 s).
- `submit(&mut self, text: &str, attachments: &[DraftAttachment], expected_session_id: Option<&str>).await -> Result<Value>`: capture the expected session before queueing. Upload attempts are cleaned up on cancellation/failure or definite rejection. Persist UUID **before** the sole message POST. Unknown outcomes retain UUID/receipts and only query that UUID on future polls. Never call submit again to recover an unknown result. A pre-POST persistence failure returns `Err` without sending. A post-POST persistence failure returns the actual result as `Ok` with `storageWarning: "STORAGE_ERROR"` and sets snapshot `notice`, retaining an unresolved UUID; this prevents the UI from treating an admitted request as an unsent draft.
- `mark_read(&mut self, revision: u64) -> Result<bool>`: stale acknowledgements do nothing; changed content advances the revision.
- `seed_unread_revision(&mut self, previous: u64) -> Result<()>`: for a fresh endpoint owner, seed above the previous UI owner's revision before polling. Rejects exhausted or already-initialized state.
- `reconfigure_same_endpoint(&mut self, key: &str) -> Result<()>`: replaces HTTPS transport and forces status negotiation before advancing the preserved cursor; retains pending request and revision. The endpoint cannot change through this method.
- `lookup_attachment(message_id, index) -> Result<Value>`: only canonical message metadata from the core authorizes downloads.
- `download_context(message_id, index) -> Result<AttachmentDownload>`: capture this immutable, cloneable context while holding the owner mutex, then **release the mutex** before native dialogs or `context.read().await`. Accessors: `base_url()`, `session_id()`, `message_id()`, `index()`, `descriptor()`. Before saving downloaded bytes or publishing a preview, reacquire the current owner and call `validate_download_context(&context)`. This checks a private owner generation (including same-endpoint reconfiguration and session changes), endpoint/session and authoritative descriptor. Metadata never comes from renderer input. The legacy `read_attachment(message_id, index, expected)` remains available, but host UI should use the detached context so downloads do not block poll/mark-read.
- `base_url()`, `session_id()`, `pending_request_id()`, `failures()` accessors; `stop()` clears appearance timers and cancels any active upload. To cancel while submit holds the mutex, use the saved `UploadControl` instead.

`UploadControl` clones stay valid across sequential uploads and same-endpoint reconfiguration. Idle cancellation is a no-op. The current cancellation token is atomically retired before message admission; cancellation observed before retirement prevents the message POST. Do not abort/drop the submit future as a replacement for cancellation: dropping it cannot run asynchronous receipt cleanup.

`set_publisher` receives full core snapshots during upload progress and on monotonic appearance expiry even while the next network poll holds the main owner mutex. Callbacks are serialized by a small publication lock and must remain short/non-reentrant. Expiry generation checks prevent an obsolete timer from replacing a renewed pose.

## Attachments and native files

`AttachmentInput::new(name, bytes)` or `AttachmentInput { name, data, media_type }` feeds `AttachmentDraft::add`. Draft insertion is atomic, max 5 files and max 25 MiB **combined**, with no UI-visible raw bytes or local paths in snapshots. Extension/media-type classification follows the original implementation. `bind(owner)` clears drafts when endpoint/session ownership changes; `items()` returns the trusted submit slice. Trusted host code can build `DraftAttachment::new(...)` and assign `preview_url` before `add_items` to attach safe generated image previews.

The local and network attachment hard limit is **25 MiB**, not 128 MiB; advertised server limits may only lower the local cap. Image count/per-image/combined image limits are additionally enforced.

`read_chosen_files` is a portable bounded local reader for **trusted native dialog paths**, not a path IPC API. On Unix it opens with `O_NOFOLLOW | O_NONBLOCK` and checks device/inode identity. A Windows host must use its platform-safe no-reparse/file-identity reader and supply `AttachmentInput`; the portable non-Unix fallback only compares timestamps and is not an atomic Windows reparse/TOCTOU security guarantee. Windows-specific safety belongs in the host crate, not this pure core.

## Network policy

- Reqwest with rustls, HTTPS-only, redirects disabled, automatic retries disabled, no cookie jar.
- Bearer header marked sensitive. No remote error body, request body, key, or raw reqwest error is included in `ClientError` or logs.
- JSON response cap: 32 MiB, enforced while streaming; finite 12 s request **and body** deadline.
- Attachment upload/download: finite 120 s deadline; cleanup DELETE: 10 s. Download bytes must exactly equal trusted metadata and image MIME must match.
- `Api` and `Transport` are trusted dependency-injection seams for tests, not WebView commands. `HttpRequest` intentionally has no `Debug` implementation because it carries credentials/text.

## Tests and validation

Tests use injected in-memory transports/stores, synthetic credentials and temporary local files only. They do not contact a business service, load a real profile, or open network sockets. The transport suite exercises the real validators/stream reader including exact 32 MiB JSON success, +1 byte rejection, body deadlines, redirect rejection and error sanitization. Core tests cover replay/cursor/session changes, request recovery, stable message ordering/local echo replacement, stale unread acknowledgements, persistence-before-POST, all definite 4xx rejection codes, unknown outcomes never resent, partial receipt cleanup, lock-free cancellation and pose publication.

```sh
source apps/desktop-tauri/validation/toolchain/env.sh
CARGO_TARGET_DIR=/tmp/fish-tauri-tools/fish-core-target \
  cargo test --manifest-path apps/desktop-tauri/crates/fish-core/Cargo.toml --locked
CARGO_TARGET_DIR=/tmp/fish-tauri-tools/fish-core-target \
  cargo xwin check --manifest-path apps/desktop-tauri/crates/fish-core/Cargo.toml \
  --target x86_64-pc-windows-msvc --all-targets --locked
```

A successful cross-check is compile evidence only; it does not claim Windows execution, WebView2 rendering, native filesystem validation, or business-service integration testing.
