//! Native-only, default-off coordinator for one explicitly requested desktop frame.
//! No core Client lock, automatic wake, background image sampling, or capture retry.
//! start() owns one independent async actor. Native RPC is cooperative: cancellation
//! sets an atomic flag and ALWAYS joins the blocking worker before admitting another.

#[path = "observation_policy.rs"]
mod policy;

use fish_capture::{CaptureError, CaptureFrame, CaptureRequest, Crop, MonitorCatalog};
use policy::{Phase, RecentRequests, SafeError};
use reqwest::{header, Client, Response};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    future::pending,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::Duration,
};
use tokio::{sync::Notify, task::JoinHandle, time::Instant};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub type ObservationResult<T = ()> = Result<T, String>;
type Update = Arc<dyn Fn(Value) + Send + Sync>;
type Exclude = Arc<dyn Fn() -> Result<(), String> + Send + Sync>;

/// Intentionally not Debug: native credentials must never enter diagnostic output.
#[derive(Clone)]
struct Connection {
    base_url: String,
    key: String,
}

struct Control {
    enabled: bool,
    connection: Option<Connection>,
    session_id: Option<String>,
    supported: bool,
    epoch: u64,
    instance_id: String,
    cancel: CancellationToken,
    native_cancel: Option<Arc<AtomicBool>>,
    native_workers: usize,
    active_epoch: Option<u64>,
    state: &'static str,
    error: Option<SafeError>,
    monitor_count: usize,
    last_capture_at: Option<u64>,
}

struct Inner {
    client_id: String,
    control: Mutex<Control>,
    on_update: Update,
    exclude: Exclude,
    started: AtomicBool,
    wake: Notify,
    native_done: Notify,
}

/// Cloneable handle; neither its public snapshot nor its callbacks contain a key,
/// task token, monitor identity, image bytes, or endpoint URL.
#[derive(Clone)]
pub struct Observation(Arc<Inner>);

impl Observation {
    pub fn new(enabled: bool, client_id: String, on_update: Update, exclude: Exclude) -> Self {
        Self(Arc::new(Inner {
            client_id,
            control: Mutex::new(Control {
                enabled,
                connection: None,
                session_id: None,
                supported: false,
                epoch: 1,
                instance_id: Uuid::new_v4().to_string(),
                cancel: CancellationToken::new(),
                native_cancel: None,
                native_workers: 0,
                active_epoch: None,
                state: if enabled { "waiting" } else { "disabled" },
                error: None,
                monitor_count: 0,
                last_capture_at: None,
            }),
            on_update,
            exclude,
            started: AtomicBool::new(false),
            wake: Notify::new(),
            native_done: Notify::new(),
        }))
    }

    /// Idempotent. Host calls once after installing its publisher and config.
    /// Tauri's runtime works even when start is called outside a Tokio enter guard.
    pub fn start(&self) {
        if !self.0.started.swap(true, Ordering::AcqRel) {
            let this = self.clone();
            tauri::async_runtime::spawn(async move { this.run().await });
        }
    }

    /// Immediately turn the native authorization off, without waiting for any OS
    /// worker. Host can persist the off switch concurrently with native draining,
    /// so a stuck driver cannot delay saving the user's privacy choice. Follow with
    /// set_enabled(false).await to join native/flight drain and remote revocation.
    pub fn revoke(&self) {
        let mut c = self.lock();
        if c.enabled {
            c.enabled = false;
            Self::revoke_epoch(&mut c, false);
        }
        Self::idle_state(&mut c);
        drop(c);
        self.changed();
    }

    /// Revocation occurs before the first await. Waiting is async; a native OS RPC
    /// cannot be forcibly interrupted. UI stays stopping until native/flight drain
    /// AND the disabled heartbeat ACK (or conservative server lease expiry).
    pub async fn set_enabled(&self, enabled: bool) -> ObservationResult {
        {
            let mut c = self.lock();
            if c.enabled != enabled {
                c.enabled = enabled;
                Self::revoke_epoch(&mut c, enabled);
                Self::idle_state(&mut c);
            }
        }
        self.changed();
        if !enabled {
            loop {
                // Enable the waiter before checking to avoid losing the final join.
                let done = self.0.native_done.notified();
                tokio::pin!(done);
                done.as_mut().enable();
                {
                    let c = self.lock();
                    if c.native_workers == 0 && c.active_epoch.is_none() {
                        break;
                    }
                }
                done.await;
            }
            let mut c = self.lock();
            if !c.enabled {
                c.state = "disabled";
            }
            drop(c);
            self.publish();
        }
        Ok(())
    }

    /// Synchronous, in-memory only. Invalid input revokes the previous connection
    /// rather than leaving an old authenticated desktop lease running.
    pub fn set_connection(&self, base_url: String, key: String) -> ObservationResult {
        let validated = fish_core::contract::validate_base_url(&base_url)
            .and_then(|base| fish_core::contract::validate_key(&key).map(|key| (base, key)));
        let (base_url, key) = match validated {
            Ok(value) => value,
            Err(_) => {
                self.clear_connection();
                return Err(SafeError::CaptureUnavailable.code().to_owned());
            }
        };
        let mut c = self.lock();
        if c.connection
            .as_ref()
            .is_some_and(|old| old.base_url == base_url && old.key == key)
        {
            return Ok(());
        }
        c.connection = Some(Connection { base_url, key });
        Self::revoke_epoch(&mut c, true);
        Self::idle_state(&mut c);
        drop(c);
        self.changed();
        Ok(())
    }

    pub fn clear_connection(&self) {
        let mut c = self.lock();
        if c.connection.take().is_none() {
            return;
        }
        Self::revoke_epoch(&mut c, true);
        Self::idle_state(&mut c);
        drop(c);
        self.changed();
    }

    /// Call directly from the core snapshot publisher, never by locking Client.
    /// A disconnected snapshot should supply None; unsupported clears the lease.
    pub fn sync_session(&self, session_id: Option<String>, supported: bool) {
        let session_id = session_id.filter(|value| valid_session(value));
        let mut c = self.lock();
        if c.session_id == session_id && c.supported == supported {
            return;
        }
        c.session_id = session_id;
        c.supported = supported;
        Self::revoke_epoch(&mut c, false);
        Self::idle_state(&mut c);
        drop(c);
        self.changed();
    }

    pub fn snapshot(&self) -> Value {
        let c = self.lock();
        json!({
            "enabled": c.enabled,
            "state": c.state,
            "error": c.error.map(SafeError::code),
            "monitorCount": c.monitor_count,
            "lastCaptureAt": c.last_capture_at,
        })
    }

    fn lock(&self) -> MutexGuard<'_, Control> {
        self.0.control.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn publish(&self) {
        // Never invoke host code while holding the observation mutex.
        (self.0.on_update)(self.snapshot());
    }

    fn changed(&self) {
        self.0.wake.notify_one();
        self.publish();
    }

    fn revoke_epoch(c: &mut Control, rotate_instance: bool) {
        c.cancel.cancel();
        if let Some(flag) = &c.native_cancel {
            flag.store(true, Ordering::Release);
        }
        c.epoch = c.epoch.wrapping_add(1);
        c.cancel = CancellationToken::new();
        c.monitor_count = 0;
        c.error = None;
        if rotate_instance {
            c.instance_id = Uuid::new_v4().to_string();
        }
    }

    fn idle_state(c: &mut Control) {
        c.state = if c.native_workers != 0 || c.active_epoch.is_some() {
            "stopping"
        } else if !c.enabled {
            "disabled"
        } else if c.connection.is_none() || c.session_id.is_none() {
            "waiting"
        } else if !c.supported {
            "unsupported"
        } else {
            "listing"
        };
    }

    fn current(&self, epoch: &Epoch) -> bool {
        let c = self.lock();
        c.epoch == epoch.number && c.enabled && !epoch.cancel.is_cancelled()
    }

    fn update(&self, epoch: &Epoch, state: &'static str, error: Option<SafeError>, count: usize) {
        let mut c = self.lock();
        if c.epoch != epoch.number || epoch.cancel.is_cancelled() {
            return;
        }
        let changed = c.state != state || c.error != error || c.monitor_count != count;
        c.state = state;
        c.error = error;
        c.monitor_count = count;
        drop(c);
        if changed {
            self.publish();
        }
    }

    fn epoch(&self) -> Option<Epoch> {
        let c = self.lock();
        if !c.enabled || !c.supported || !valid_uuid(&self.0.client_id) {
            return None;
        }
        Some(Epoch {
            number: c.epoch,
            client_id: self.0.client_id.clone(),
            instance_id: c.instance_id.clone(),
            session_id: c.session_id.clone()?,
            connection: c.connection.clone()?,
            cancel: c.cancel.clone(),
        })
    }

    fn begin_epoch(&self, epoch: &Epoch) -> bool {
        let mut c = self.lock();
        if c.epoch != epoch.number
            || !c.enabled
            || epoch.cancel.is_cancelled()
            || c.active_epoch.is_some()
        {
            return false;
        }
        c.active_epoch = Some(epoch.number);
        true
    }

    fn complete_epoch(&self, epoch: &Epoch) {
        let mut c = self.lock();
        if c.active_epoch == Some(epoch.number) {
            c.active_epoch = None;
            if c.enabled && c.instance_id == epoch.instance_id {
                // The old instance was revoked remotely, even for a transient
                // health failure. Recovery must acquire a fresh instance lease.
                Self::revoke_epoch(&mut c, true);
            }
            Self::idle_state(&mut c);
        }
        drop(c);
        self.0.native_done.notify_waiters();
        self.publish();
    }

    /// Completion is a barrier: both local flight/native drain and remote off
    /// acknowledgement (or conservative lease expiry) must finish first.
    async fn finish_shutdown<A, D>(&self, epoch: &Epoch, lease_deadline: Instant, off: A, drain: D)
    where
        A: std::future::Future<Output = bool>,
        D: std::future::Future<Output = ()>,
    {
        let revoked = async {
            if !off.await {
                tokio::time::sleep_until(lease_deadline).await;
            }
        };
        tokio::join!(revoked, drain);
        self.complete_epoch(epoch);
    }

    async fn run(self) {
        let http = match Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .use_rustls_tls()
            .connect_timeout(policy::HEARTBEAT_GRACE)
            .build()
        {
            Ok(client) => client,
            Err(_) => {
                let mut c = self.lock();
                c.error = Some(SafeError::CaptureUnavailable);
                c.state = if c.enabled { "error" } else { "disabled" };
                drop(c);
                self.publish();
                return;
            }
        };
        let mut recent = RecentRequests::default();
        loop {
            let changed = self.0.wake.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if let Some(epoch) = self.epoch() {
                let failure = self.run_epoch(&http, &epoch, &mut recent).await;
                if let Some(error) = failure {
                    if let Some(recovery) = self.epoch() {
                        self.update(&recovery, "error", Some(error), 0);
                        // A transient failure never retries a frame. Only metadata
                        // reconnects with a new instance; dedup survives all epochs.
                        tokio::select! {
                            _ = recovery.cancel.cancelled() => {},
                            _ = tokio::time::sleep(policy::HEARTBEAT_INTERVAL) => {},
                        }
                    }
                }
            } else {
                changed.await;
            }
        }
    }

    /// The heartbeat select remains live while both native capture and upload run.
    async fn run_epoch(
        &self,
        http: &Client,
        epoch: &Epoch,
        recent: &mut RecentRequests,
    ) -> Option<SafeError> {
        if !self.begin_epoch(epoch) {
            return None;
        }
        let mut catalog_job = self.enumerate(epoch);
        let mut catalog: Option<MonitorCatalog> = None;
        let mut flight: Option<Flight> = None;
        let mut poll_job: Option<JoinHandle<Result<PollReply, SafeError>>> = None;
        let mut next_poll = Instant::now();
        let mut next_catalog = Instant::now() + policy::HEARTBEAT_INTERVAL;
        let mut last_heartbeat: Option<Instant> = None;
        let mut lease_deadline = Instant::now();
        let mut tick = tokio::time::interval(Duration::from_millis(50));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        self.update(epoch, "listing", None, 0);

        let failure = loop {
            tokio::select! {
                biased;
                _ = epoch.cancel.cancelled() => break None,
                result = join_optional(&mut catalog_job), if catalog_job.is_some() => {
                    catalog_job = None;
                    let next = match result {
                        Ok(Ok(value)) if !value.monitors.is_empty() => value,
                        Ok(Err(error)) => break Some(error),
                        _ => break Some(SafeError::CaptureUnavailable),
                    };
                    if let Some(previous) = &catalog {
                        if previous != &next {
                            break Some(SafeError::TopologyChanged);
                        }
                    }
                    let count = next.monitors.len();
                    catalog = Some(next);
                    next_catalog = Instant::now() + policy::HEARTBEAT_INTERVAL;
                    if flight.is_none() {
                        self.update(epoch, "ready", None, count);
                    }
                },
                result = join_optional(&mut poll_job), if poll_job.is_some() => {
                    poll_job = None;
                    let reply = match result {
                        Ok(Ok(reply)) if reply.version == 1 && reply.session_id == epoch.session_id => reply,
                        Ok(Err(error)) => break Some(error),
                        _ => break Some(SafeError::CaptureUnavailable),
                    };
                    // A late HTTP reply cannot retroactively repair a lost local lease.
                    if last_heartbeat.is_some_and(|last| last.elapsed() > policy::HEARTBEAT_GRACE) {
                        break Some(SafeError::CaptureUnavailable);
                    }
                    last_heartbeat = Some(Instant::now());
                    // A received ACK bounds server renewal by local receipt time.
                    lease_deadline = Instant::now() + policy::SERVER_LEASE + policy::LEASE_MARGIN;
                    if let Some(active) = &flight {
                        let same = reply.request.as_ref().map(|request| {
                            request.request_id == active.request.request_id && request.token == active.request.token
                        });
                        if policy::poll_revokes(active.phase(), same) {
                            active.cancel();
                        }
                    }
                    if flight.is_none() {
                        if let (Some(request), Some(catalog)) = (reply.request, catalog.as_ref()) {
                            if recent.admit(&request.request_id, &request.token) {
                                flight = Some(self.launch(http, epoch, catalog, request));
                            }
                        }
                    }
                },
                result = finish_optional(&mut flight), if flight.is_some() => {
                    flight = None;
                    let error = match result {
                        Ok(Ok(())) => None,
                        Ok(Err(error)) => Some(error),
                        Err(_) => Some(SafeError::CaptureFailed),
                    };
                    if let Some(catalog) = &catalog {
                        self.update(epoch, "ready", error, catalog.monitors.len());
                    }
                },
                _ = tick.tick() => {
                    if last_heartbeat.is_some_and(|last| last.elapsed() > policy::HEARTBEAT_GRACE) {
                        break Some(SafeError::CaptureUnavailable);
                    }
                    if let Some(active) = &flight {
                        if active.started.elapsed() >= policy::REQUEST_BUDGET {
                            active.cancel();
                        }
                    }
                },
            }
            if !self.current(epoch) {
                break None;
            }
            // Exactly one native worker: metadata enumeration waits during capture;
            // existing catalog heartbeat does NOT wait for native work or upload.
            let metadata_allowed = flight
                .as_ref()
                .is_none_or(|active| matches!(active.phase(), Phase::Uploading | Phase::Reporting));
            if catalog_job.is_none() && metadata_allowed && Instant::now() >= next_catalog {
                catalog_job = self.enumerate(epoch);
            }
            if poll_job.is_none() && Instant::now() >= next_poll {
                if let Some(catalog) = &catalog {
                    let http = http.clone();
                    let epoch = epoch.clone();
                    let body = poll_body(&epoch, Some(catalog));
                    lease_deadline = Instant::now()
                        + policy::SERVER_BODY_BUDGET
                        + policy::SERVER_LEASE
                        + policy::LEASE_MARGIN;
                    poll_job = Some(tokio::spawn(async move {
                        if epoch.cancel.is_cancelled() {
                            return Err(SafeError::CaptureCancelled);
                        }
                        // Once sent, settle this metadata-only POST before the off
                        // barrier; a local abort does not undo server-side renewal.
                        let value = json_post(&http, &epoch, "desktop/poll", body).await?;
                        serde_json::from_value(value).map_err(|_| SafeError::CaptureUnavailable)
                    }));
                    next_poll = Instant::now() + policy::HEARTBEAT_INTERVAL;
                }
            }
        };

        if let Some(active) = &flight {
            active.cancel();
        }
        self.update(epoch, "stopping", failure, 0);
        // Metadata revocation runs concurrently with real native/upload drain.
        // The broker tombstones this instance on disabled, so a delayed enabled
        // poll cannot resurrect it after the off ACK. Never reuse that instance.
        let disabled = async {
            if let Some(poll) = poll_job {
                let _ = poll.await; // Existing 3-second timeout; ignore returned work.
            }
            match json_post(http, epoch, "desktop/poll", poll_body(epoch, None)).await {
                Ok(value) => valid_off_ack(&value, &epoch.session_id),
                Err(_) => false,
            }
        };
        let drain = async {
            if let Some(active) = flight {
                let _ = active.job.await; // NEVER abort a task owning spawn_blocking.
            }
            if let Some(job) = catalog_job {
                let _ = job.await;
            }
        };
        self.finish_shutdown(epoch, lease_deadline, disabled, drain)
            .await;
        failure
    }

    fn enumerate(&self, epoch: &Epoch) -> Option<JoinHandle<Result<MonitorCatalog, SafeError>>> {
        let guard = self.native_guard(epoch, None)?;
        let exclude = self.0.exclude.clone();
        let cancel = epoch.cancel.clone();
        Some(tokio::spawn(async move {
            // The async owner holds the guard until the OS worker is truly joined,
            // not merely until its last native call returned. Never abort this task.
            let _guard = guard;
            tokio::task::spawn_blocking(move || {
                if cancel.is_cancelled() {
                    return Err(SafeError::CaptureCancelled);
                }
                exclude().map_err(|_| SafeError::PermissionDenied)?;
                if cancel.is_cancelled() {
                    return Err(SafeError::CaptureCancelled);
                }
                // fish-capture enumerates metadata on this worker's MTA, never an image.
                fish_capture::list_monitors().map_err(capture_error)
            })
            .await
            .unwrap_or(Err(SafeError::CaptureUnavailable))
        }))
    }

    /// Register before spawn under the same lock used by synchronous revocation.
    fn native_guard(&self, epoch: &Epoch, flag: Option<Arc<AtomicBool>>) -> Option<NativeGuard> {
        let mut c = self.lock();
        if c.epoch != epoch.number
            || !c.enabled
            || epoch.cancel.is_cancelled()
            || c.native_workers != 0
        {
            return None;
        }
        c.native_workers += 1;
        c.native_cancel = flag;
        Some(NativeGuard(self.clone()))
    }

    fn launch(
        &self,
        http: &Client,
        epoch: &Epoch,
        catalog: &MonitorCatalog,
        request: WireRequest,
    ) -> Flight {
        let cancel = epoch.cancel.child_token();
        let native_cancel = Arc::new(AtomicBool::new(false));
        let phase = Arc::new(AtomicU8::new(0));
        let started = Instant::now();
        let work = RequestWork {
            request: request.clone(),
            cancel: cancel.clone(),
            native_cancel: native_cancel.clone(),
            phase: phase.clone(),
            started,
        };
        let this = self.clone();
        let http = http.clone();
        let epoch = epoch.clone();
        let catalog = catalog.clone();
        let job =
            tokio::spawn(async move { this.run_request(&http, &epoch, &catalog, work).await });
        Flight {
            request,
            cancel,
            native_cancel,
            phase,
            started,
            job,
        }
    }

    async fn run_request(
        &self,
        http: &Client,
        epoch: &Epoch,
        catalog: &MonitorCatalog,
        work: RequestWork,
    ) -> Result<(), SafeError> {
        let validation = validate_request(&work.request, epoch, catalog);
        if let Err(error) = validation {
            return self.report(http, epoch, &work, error).await;
        }
        // A metadata worker can still be draining when a task arrives. It is not
        // dropped or overlapped with capture, and the request's local TTL still runs.
        let native_guard = loop {
            let done = self.0.native_done.notified();
            tokio::pin!(done);
            done.as_mut().enable();
            if !self.request_current(epoch, &work) {
                return Err(SafeError::CaptureCancelled);
            }
            if let Some(guard) = self.native_guard(epoch, Some(work.native_cancel.clone())) {
                break guard;
            }
            tokio::select! {
                _ = work.cancel.cancelled() => return Err(SafeError::CaptureCancelled),
                _ = tokio::time::sleep_until(work.started + policy::REQUEST_BUDGET) => return Err(SafeError::CaptureCancelled),
                _ = done => {},
            }
        };
        work.phase.store(1, Ordering::Release);
        self.update(epoch, "capturing", None, catalog.monitors.len());
        let exclude = self.0.exclude.clone();
        let native_cancel = work.native_cancel.clone();
        let request = CaptureRequest {
            topology: work.request.topology.clone(),
            monitor_id: work.request.monitor_id.clone(),
            screen: work.request.monitor_number,
            crop: work.request.crop,
        };
        let mut native = tokio::task::spawn_blocking(move || {
            if native_cancel.load(Ordering::Acquire) {
                return Err(SafeError::CaptureCancelled);
            }
            exclude().map_err(|_| SafeError::PermissionDenied)?;
            if native_cancel.load(Ordering::Acquire) {
                return Err(SafeError::CaptureCancelled);
            }
            fish_capture::capture(request, native_cancel).map_err(capture_error)
        });
        let captured = tokio::select! {
            biased;
            _ = work.cancel.cancelled() => {
                work.native_cancel.store(true, Ordering::Release);
                self.update(epoch, "stopping", Some(SafeError::CaptureCancelled), catalog.monitors.len());
                let _ = native.await;
                drop(native_guard);
                return Err(SafeError::CaptureCancelled);
            },
            _ = tokio::time::sleep(policy::CAPTURE_BUDGET) => {
                work.native_cancel.store(true, Ordering::Release);
                self.update(epoch, "stopping", Some(SafeError::CaptureCancelled), catalog.monitors.len());
                let _ = native.await;
                drop(native_guard);
                return self.report(http, epoch, &work, SafeError::CaptureCancelled).await;
            },
            result = &mut native => result.unwrap_or(Err(SafeError::CaptureFailed)),
        };
        drop(native_guard);
        if !self.request_current(epoch, &work) {
            return Err(SafeError::CaptureCancelled);
        }
        let frame = match captured {
            Ok(frame) if valid_frame(&frame, catalog, &work.request) => frame,
            Ok(_) => {
                return self
                    .report(http, epoch, &work, SafeError::CaptureFailed)
                    .await
            }
            Err(error) => return self.report(http, epoch, &work, error).await,
        };
        // Mark upload BEFORE dispatch: broker's null heartbeat is normal from here.
        work.phase.store(2, Ordering::Release);
        self.update(epoch, "uploading", None, catalog.monitors.len());
        let captured_at = frame.captured_at;
        let sent = tokio::select! {
            biased;
            _ = work.cancel.cancelled() => return Err(SafeError::CaptureCancelled),
            _ = tokio::time::sleep_until(work.started + policy::REQUEST_BUDGET) => return Err(SafeError::CaptureCancelled),
            result = upload(http, epoch, &work.request, frame) => result,
        };
        // Lost upload ACK never triggers another capture or upload of this token.
        sent?;
        let mut c = self.lock();
        if !policy::may_deliver(
            epoch.number,
            c.epoch,
            c.enabled,
            work.cancel.is_cancelled(),
            work.started.elapsed(),
        ) {
            return Err(SafeError::CaptureCancelled);
        }
        c.last_capture_at = Some(captured_at);
        drop(c);
        self.publish();
        Ok(())
    }

    fn request_current(&self, epoch: &Epoch, work: &RequestWork) -> bool {
        let c = self.lock();
        policy::may_deliver(
            epoch.number,
            c.epoch,
            c.enabled,
            work.cancel.is_cancelled(),
            work.started.elapsed(),
        )
    }

    async fn report(
        &self,
        http: &Client,
        epoch: &Epoch,
        work: &RequestWork,
        error: SafeError,
    ) -> Result<(), SafeError> {
        if !self.request_current(epoch, work) {
            return Err(SafeError::CaptureCancelled);
        }
        work.phase.store(3, Ordering::Release);
        let body = json!({
            "clientId": epoch.client_id,
            "instanceId": epoch.instance_id,
            "sessionId": epoch.session_id,
            "requestId": work.request.request_id,
            "token": work.request.token,
            "error": error.code(),
        });
        tokio::select! {
            biased;
            _ = work.cancel.cancelled() => {},
            _ = tokio::time::sleep_until(work.started + policy::REQUEST_BUDGET) => {},
            _ = json_post(http, epoch, "desktop/result", body) => {},
        }
        Err(error)
    }
}

/// Counts *actual* blocking work, including any non-interruptible native RPC.
struct NativeGuard(Observation);
impl Drop for NativeGuard {
    fn drop(&mut self) {
        let mut c = self.0.lock();
        c.native_workers -= 1;
        c.native_cancel = None;
        if !c.enabled && c.native_workers == 0 && c.active_epoch.is_none() {
            c.state = "disabled";
        }
        drop(c);
        let observation = &self.0;
        observation.0.native_done.notify_waiters();
    }
}

#[derive(Clone)]
struct Epoch {
    number: u64,
    client_id: String,
    instance_id: String,
    session_id: String,
    connection: Connection,
    cancel: CancellationToken,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PollReply {
    version: u8,
    session_id: String,
    request: Option<WireRequest>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireRequest {
    request_id: String,
    token: String,
    session_id: String,
    topology: String,
    monitor_id: String,
    monitor_number: u32,
    crop: Option<Crop>,
    // Parse the protocol field but NEVER compare server time to the local clock.
    #[serde(rename = "expiresAt")]
    _expires_at: u64,
}

struct RequestWork {
    request: WireRequest,
    cancel: CancellationToken,
    native_cancel: Arc<AtomicBool>,
    phase: Arc<AtomicU8>,
    started: Instant,
}

struct Flight {
    request: WireRequest,
    cancel: CancellationToken,
    native_cancel: Arc<AtomicBool>,
    phase: Arc<AtomicU8>,
    started: Instant,
    job: JoinHandle<Result<(), SafeError>>,
}

impl Flight {
    fn phase(&self) -> Phase {
        match self.phase.load(Ordering::Acquire) {
            0 => Phase::Queued,
            1 => Phase::Capturing,
            2 => Phase::Uploading,
            _ => Phase::Reporting,
        }
    }

    fn cancel(&self) {
        self.native_cancel.store(true, Ordering::Release);
        self.cancel.cancel();
    }
}

async fn join_optional<T>(job: &mut Option<JoinHandle<T>>) -> Result<T, tokio::task::JoinError> {
    match job {
        Some(job) => job.await,
        None => pending().await,
    }
}

async fn finish_optional(
    flight: &mut Option<Flight>,
) -> Result<Result<(), SafeError>, tokio::task::JoinError> {
    match flight {
        Some(flight) => (&mut flight.job).await,
        None => pending().await,
    }
}

fn valid_off_ack(value: &Value, session_id: &str) -> bool {
    value.get("version").and_then(Value::as_u64) == Some(1)
        && value.get("sessionId").and_then(Value::as_str) == Some(session_id)
        && value.get("request") == Some(&Value::Null)
}

fn valid_uuid(value: &str) -> bool {
    value.len() == 36 && Uuid::parse_str(value).is_ok()
}

fn valid_session(value: &str) -> bool {
    value.strip_prefix("session-").is_some_and(valid_uuid)
}

fn validate_request(
    request: &WireRequest,
    epoch: &Epoch,
    catalog: &MonitorCatalog,
) -> Result<(), SafeError> {
    if !valid_uuid(&request.request_id)
        || !valid_uuid(&request.token)
        || request.session_id != epoch.session_id
    {
        return Err(SafeError::CaptureUnavailable);
    }
    if request.topology != catalog.topology {
        return Err(SafeError::TopologyChanged);
    }
    let monitor = catalog
        .monitors
        .iter()
        .find(|monitor| {
            monitor.id == request.monitor_id && monitor.number == request.monitor_number
        })
        .ok_or(SafeError::ScreenUnavailable)?;
    if let Some(crop) = request.crop {
        if crop.width == 0
            || crop.height == 0
            || u64::from(crop.x) + u64::from(crop.width) > u64::from(monitor.width)
            || u64::from(crop.y) + u64::from(crop.height) > u64::from(monitor.height)
        {
            return Err(SafeError::ScreenUnavailable);
        }
    }
    Ok(())
}

fn valid_frame(frame: &CaptureFrame, catalog: &MonitorCatalog, request: &WireRequest) -> bool {
    let Some(monitor) = catalog
        .monitors
        .iter()
        .find(|monitor| monitor.id == request.monitor_id)
    else {
        return false;
    };
    let crop = request.crop.unwrap_or(Crop {
        x: 0,
        y: 0,
        width: monitor.width,
        height: monitor.height,
    });
    let edge = u64::from(crop.width.max(crop.height));
    if edge == 0 {
        return false;
    }
    let output_edge = edge.min(u64::from(fish_capture::MAX_OUTPUT_EDGE));
    frame.media_type == "image/jpeg"
        && frame.data.len() <= policy::MAX_JPEG_BYTES
        && frame.data.starts_with(&[0xff, 0xd8])
        && frame.data.ends_with(&[0xff, 0xd9])
        && frame.original_width == monitor.width
        && frame.original_height == monitor.height
        && frame.crop == crop
        && u64::from(frame.width) == (u64::from(crop.width) * output_edge / edge).max(1)
        && u64::from(frame.height) == (u64::from(crop.height) * output_edge / edge).max(1)
}

fn capture_error(error: CaptureError) -> SafeError {
    match error {
        CaptureError::Cancelled | CaptureError::Timeout => SafeError::CaptureCancelled,
        CaptureError::TopologyChanged => SafeError::TopologyChanged,
        CaptureError::InvalidMonitor
        | CaptureError::InvalidCrop
        | CaptureError::DesktopUnavailable
        | CaptureError::UnsupportedDisplayMode
        | CaptureError::RemoteSessionUnsupported => SafeError::ScreenUnavailable,
        CaptureError::UnsupportedPlatform
        | CaptureError::UnsupportedWindows
        | CaptureError::CaptureUnavailable
        | CaptureError::TooManyMonitors
        | CaptureError::Busy => SafeError::CaptureUnavailable,
        CaptureError::SizeLimit | CaptureError::DeviceLost | CaptureError::EncodingFailed => {
            SafeError::CaptureFailed
        }
    }
}

fn poll_body(epoch: &Epoch, catalog: Option<&MonitorCatalog>) -> Value {
    let monitors: Vec<Value> = catalog
        .map(|catalog| {
            catalog
                .monitors
                .iter()
                .map(|monitor| {
                    json!({
                        "number": monitor.number,
                        "id": monitor.id,
                        "name": monitor.name,
                        "width": monitor.width,
                        "height": monitor.height,
                        "x": monitor.x,
                        "y": monitor.y,
                        "scaleFactor": monitor.scale_factor,
                        "primary": monitor.primary,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "version": 1,
        "clientId": epoch.client_id,
        "instanceId": epoch.instance_id,
        "sessionId": epoch.session_id,
        "enabled": catalog.is_some(),
        "topology": catalog.map(|catalog| catalog.topology.as_str()).unwrap_or(""),
        "monitors": monitors,
    })
}

fn authenticated(
    http: &Client,
    epoch: &Epoch,
    path: &str,
) -> Result<reqwest::RequestBuilder, SafeError> {
    let mut authorization =
        header::HeaderValue::from_str(&format!("Bearer {}", epoch.connection.key))
            .map_err(|_| SafeError::CaptureUnavailable)?;
    authorization.set_sensitive(true);
    Ok(http
        .post(format!("{}{}", epoch.connection.base_url, path))
        .header(header::AUTHORIZATION, authorization)
        .header(header::ACCEPT, "application/json")
        .header(header::CACHE_CONTROL, "no-store"))
}

async fn json_post(
    http: &Client,
    epoch: &Epoch,
    path: &str,
    body: Value,
) -> Result<Value, SafeError> {
    let request = authenticated(http, epoch, path)?
        .timeout(policy::HEARTBEAT_GRACE)
        .json(&body);
    let response = request
        .send()
        .await
        .map_err(|_| SafeError::CaptureUnavailable)?;
    bounded_json(response).await
}

async fn upload(
    http: &Client,
    epoch: &Epoch,
    request: &WireRequest,
    frame: CaptureFrame,
) -> Result<(), SafeError> {
    let response = authenticated(
        http,
        epoch,
        &format!("attachments/desktop/{}", request.request_id),
    )?
    .timeout(policy::UPLOAD_BUDGET)
    .header(header::CONTENT_TYPE, "image/jpeg")
    .header("x-fish-client-id", &epoch.client_id)
    .header("x-fish-instance-id", &epoch.instance_id)
    .header("x-fish-session-id", &epoch.session_id)
    .header("x-fish-request-token", &request.token)
    .header("x-fish-topology", &request.topology)
    .header("x-fish-captured-at", frame.captured_at.to_string())
    .body(frame.data)
    .send()
    .await
    .map_err(|_| SafeError::CaptureUnavailable)?;
    let reply = bounded_json(response).await?;
    if reply.get("version").and_then(Value::as_u64) != Some(1)
        || reply.get("accepted").and_then(Value::as_bool) != Some(true)
        || reply.get("requestId").and_then(Value::as_str) != Some(request.request_id.as_str())
    {
        return Err(SafeError::CaptureUnavailable);
    }
    Ok(())
}

async fn bounded_json(mut response: Response) -> Result<Value, SafeError> {
    let status = response.status();
    if response
        .content_length()
        .is_some_and(|length| length > policy::MAX_RESPONSE_BYTES as u64)
    {
        return Err(SafeError::CaptureUnavailable);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| SafeError::CaptureUnavailable)?
    {
        if chunk.len() > policy::MAX_RESPONSE_BYTES.saturating_sub(bytes.len()) {
            return Err(SafeError::CaptureUnavailable);
        }
        bytes.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| SafeError::CaptureUnavailable)?;
    if !status.is_success() {
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(SafeError::PermissionDenied);
        }
        return Err(SafeError::from_server(
            value
                .get("error")
                .and_then(|error| {
                    error
                        .as_str()
                        .or_else(|| error.get("code").and_then(Value::as_str))
                })
                .unwrap_or(""),
        ));
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn configured() -> Observation {
        let observation = Observation::new(
            true,
            Uuid::new_v4().to_string(),
            Arc::new(|_| {}),
            Arc::new(|| Ok(())),
        );
        observation
            .set_connection(
                "https://example.invalid/fish/".to_owned(),
                "test-key-only-never-sent".to_owned(),
            )
            .unwrap();
        observation.sync_session(Some(format!("session-{}", Uuid::new_v4())), true);
        observation
    }

    fn catalog() -> MonitorCatalog {
        MonitorCatalog {
            topology: "a".repeat(64),
            monitors: vec![fish_capture::Monitor {
                number: 1,
                id: "b".repeat(64),
                name: "Display 1".to_owned(),
                width: 3840,
                height: 2160,
                x: -3840,
                y: 0,
                scale_factor: 1.5,
                primary: true,
            }],
        }
    }

    fn request(epoch: &Epoch) -> WireRequest {
        WireRequest {
            request_id: Uuid::new_v4().to_string(),
            token: Uuid::new_v4().to_string(),
            session_id: epoch.session_id.clone(),
            topology: "a".repeat(64),
            monitor_id: "b".repeat(64),
            monitor_number: 1,
            crop: None,
            _expires_at: 1, // Deliberately ancient; local monotonic budget is authoritative.
        }
    }

    #[test]
    fn snapshot_exposes_only_public_safe_fields() {
        let observation = configured();
        let snapshot = observation.snapshot();
        let keys: Vec<_> = snapshot
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            ["enabled", "error", "lastCaptureAt", "monitorCount", "state"]
        );
        let text = snapshot.to_string();
        assert!(!text.contains("test-key"));
        assert!(!text.contains("example.invalid"));
        assert!(!text.contains("instanceId"));
    }

    #[test]
    fn connection_rotation_revokes_before_return_and_noop_is_stable() {
        let observation = configured();
        let first = observation.epoch().unwrap();
        observation
            .set_connection(
                "https://example.invalid/fish/".to_owned(),
                "test-key-only-never-sent".to_owned(),
            )
            .unwrap();
        assert_eq!(first.instance_id, observation.epoch().unwrap().instance_id);
        assert!(!first.cancel.is_cancelled());
        observation
            .set_connection(
                "https://example.invalid/fish/".to_owned(),
                "different-key-never-sent".to_owned(),
            )
            .unwrap();
        let second = observation.epoch().unwrap();
        assert!(first.cancel.is_cancelled());
        assert_ne!(first.instance_id, second.instance_id);
        assert_eq!(first.client_id, second.client_id);
        assert!(!observation.current(&first));
        assert!(observation.current(&second));
    }

    #[test]
    fn unsupported_session_and_invalid_endpoint_revoke_fail_closed() {
        let observation = configured();
        let epoch = observation.epoch().unwrap();
        observation.sync_session(Some(epoch.session_id.clone()), false);
        assert!(epoch.cancel.is_cancelled());
        assert!(observation.epoch().is_none());
        assert_eq!(observation.snapshot()["state"], "unsupported");
        assert!(observation
            .set_connection("http://example.invalid/".to_owned(), "key".to_owned())
            .is_err());
        assert!(observation.lock().connection.is_none());
    }

    #[test]
    fn heartbeat_catalog_uses_camel_case_and_disabled_has_no_monitors() {
        let epoch = configured().epoch().unwrap();
        let body = poll_body(&epoch, Some(&catalog()));
        assert_eq!(body["version"], 1);
        assert_eq!(body["enabled"], true);
        assert_eq!(body["monitors"][0]["scaleFactor"], 1.5);
        assert!(body["monitors"][0].get("scale_factor").is_none());
        let disabled = poll_body(&epoch, None);
        assert_eq!(disabled["enabled"], false);
        assert_eq!(disabled["topology"], "");
        assert_eq!(disabled["monitors"], json!([]));
    }

    #[test]
    fn request_checks_identity_topology_crop_but_not_remote_clock() {
        let epoch = configured().epoch().unwrap();
        let mut wire = request(&epoch);
        assert_eq!(validate_request(&wire, &epoch, &catalog()), Ok(()));
        wire.crop = Some(Crop {
            x: u32::MAX,
            y: 0,
            width: 1,
            height: 1,
        });
        assert_eq!(
            validate_request(&wire, &epoch, &catalog()),
            Err(SafeError::ScreenUnavailable)
        );
        wire.crop = None;
        wire.topology = "c".repeat(64);
        assert_eq!(
            validate_request(&wire, &epoch, &catalog()),
            Err(SafeError::TopologyChanged)
        );
    }

    #[test]
    fn frame_matches_broker_downscale_and_jpeg_limit() {
        let epoch = configured().epoch().unwrap();
        let wire = request(&epoch);
        let mut frame = CaptureFrame {
            data: vec![0xff, 0xd8, 0xff, 0xd9],
            media_type: "image/jpeg".to_owned(),
            width: 2560,
            height: 1440,
            original_width: 3840,
            original_height: 2160,
            crop: Crop {
                x: 0,
                y: 0,
                width: 3840,
                height: 2160,
            },
            captured_at: 1,
        };
        assert!(valid_frame(&frame, &catalog(), &wire));
        frame.width = 2559;
        assert!(!valid_frame(&frame, &catalog(), &wire));
        frame.width = 2560;
        frame.data.resize(policy::MAX_JPEG_BYTES + 1, 0);
        assert!(!valid_frame(&frame, &catalog(), &wire));
    }

    #[tokio::test]
    async fn off_waits_for_real_native_completion_without_blocking_runtime() {
        let observation = configured();
        let epoch = observation.epoch().unwrap();
        let native_cancel = Arc::new(AtomicBool::new(false));
        // Mock OS RPC: release is externally controlled; cancellation alone does
        // not end it. No list/capture call, HTTP request, or image is produced.
        let guard = observation
            .native_guard(&epoch, Some(native_cancel.clone()))
            .unwrap();
        assert!(observation.native_guard(&epoch, None).is_none());
        let (release, wait) = std::sync::mpsc::channel::<()>();
        let native = tokio::spawn(async move {
            let _guard = guard;
            tokio::task::spawn_blocking(move || wait.recv().unwrap())
                .await
                .unwrap();
        });
        let stop = observation.set_enabled(false);
        tokio::pin!(stop);
        tokio::select! {
            _ = &mut stop => panic!("off returned before native RPC finished"),
            _ = tokio::time::sleep(Duration::from_millis(10)) => {},
        }
        assert!(native_cancel.load(Ordering::Acquire));
        assert_eq!(observation.snapshot()["state"], "stopping");
        assert_eq!(observation.snapshot()["enabled"], false);
        assert!(epoch.cancel.is_cancelled());
        release.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), &mut stop)
            .await
            .unwrap()
            .unwrap();
        native.await.unwrap();
        assert_eq!(observation.snapshot()["state"], "disabled");
    }

    #[tokio::test]
    async fn synchronous_revoke_allows_off_persistence_before_native_join() {
        let observation = configured();
        let epoch = observation.epoch().unwrap();
        let native_cancel = Arc::new(AtomicBool::new(false));
        let guard = observation
            .native_guard(&epoch, Some(native_cancel.clone()))
            .unwrap();
        observation.revoke();
        assert!(native_cancel.load(Ordering::Acquire));
        assert!(epoch.cancel.is_cancelled());
        assert_eq!(observation.snapshot()["enabled"], false);
        assert_eq!(observation.snapshot()["state"], "stopping");
        assert_eq!(observation.lock().native_workers, 1);
        let revoked_epoch = observation.lock().epoch;
        observation.revoke();
        assert_eq!(observation.lock().epoch, revoked_epoch);

        let persisted = Arc::new(AtomicBool::new(false));
        let save_flag = persisted.clone();
        let (saved_notice, saved_wait) = tokio::sync::oneshot::channel();
        let operation = async {
            tokio::join!(
                observation.set_enabled(false),
                tokio::task::spawn_blocking(move || {
                    save_flag.store(true, Ordering::Release);
                    saved_notice.send(()).unwrap();
                }),
            )
        };
        tokio::pin!(operation);
        tokio::select! {
            _ = &mut operation => panic!("off returned before native worker join"),
            saved = tokio::time::timeout(Duration::from_secs(2), saved_wait) => {
                saved.unwrap().unwrap();
            },
        }
        assert!(persisted.load(Ordering::Acquire));
        assert_eq!(observation.snapshot()["state"], "stopping");
        drop(guard); // Simulated native owner has now joined its worker.
        let (stopped, saved) = operation.await;
        stopped.unwrap();
        saved.unwrap();
        assert_eq!(observation.snapshot()["state"], "disabled");
    }

    #[tokio::test]
    async fn off_completion_waits_for_both_remote_ack_and_held_flight() {
        for ack_first in [false, true] {
            let observation = configured();
            let epoch = observation.epoch().unwrap();
            assert!(observation.begin_epoch(&epoch));
            observation.revoke();
            assert_eq!(observation.snapshot()["state"], "stopping");
            let (ack_send, ack_wait) = tokio::sync::oneshot::channel();
            let (flight_send, flight_wait) = tokio::sync::oneshot::channel();
            let closing = observation.clone();
            let cleanup = tokio::spawn(async move {
                closing
                    .finish_shutdown(
                        &epoch,
                        Instant::now() + Duration::from_secs(30),
                        async { ack_wait.await.unwrap() },
                        async { flight_wait.await.unwrap() },
                    )
                    .await;
            });
            let stop = observation.set_enabled(false);
            tokio::pin!(stop);
            assert!(tokio::time::timeout(Duration::from_millis(5), &mut stop)
                .await
                .is_err());
            // Delayed off response and held upload/tool response are independent:
            // either may finish first, neither alone makes shutdown complete.
            if ack_first {
                ack_send.send(true).unwrap();
                assert!(tokio::time::timeout(Duration::from_millis(5), &mut stop)
                    .await
                    .is_err());
                assert_eq!(observation.snapshot()["state"], "stopping");
                flight_send.send(()).unwrap();
            } else {
                flight_send.send(()).unwrap();
                assert!(tokio::time::timeout(Duration::from_millis(5), &mut stop)
                    .await
                    .is_err());
                assert_eq!(observation.snapshot()["state"], "stopping");
                ack_send.send(true).unwrap();
            }
            tokio::time::timeout(Duration::from_secs(2), &mut stop)
                .await
                .unwrap()
                .unwrap();
            cleanup.await.unwrap();
            assert_eq!(observation.snapshot()["state"], "disabled");
        }
    }

    #[tokio::test]
    async fn missing_off_ack_waits_for_conservative_local_lease_deadline() {
        let observation = configured();
        let epoch = observation.epoch().unwrap();
        assert!(observation.begin_epoch(&epoch));
        observation.revoke();
        let deadline = Instant::now() + Duration::from_millis(35);
        let closing = observation.clone();
        let cleanup = tokio::spawn(async move {
            closing
                .finish_shutdown(&epoch, deadline, async { false }, async {})
                .await;
        });
        let stop = observation.set_enabled(false);
        tokio::pin!(stop);
        assert!(tokio::time::timeout(Duration::from_millis(5), &mut stop)
            .await
            .is_err());
        assert_eq!(observation.snapshot()["state"], "stopping");
        tokio::time::timeout(Duration::from_secs(2), &mut stop)
            .await
            .unwrap()
            .unwrap();
        assert!(Instant::now() >= deadline);
        cleanup.await.unwrap();
        assert_eq!(observation.snapshot()["state"], "disabled");
    }

    #[tokio::test]
    async fn reenable_and_health_recovery_never_reuse_revoked_instance() {
        let observation = configured();
        let first = observation.epoch().unwrap();
        observation.revoke();
        observation.set_enabled(true).await.unwrap();
        let second = observation.epoch().unwrap();
        assert_ne!(first.instance_id, second.instance_id);
        assert!(observation.begin_epoch(&second));
        observation
            .finish_shutdown(&second, Instant::now(), async { true }, async {})
            .await;
        let third = observation.epoch().unwrap();
        assert_ne!(second.instance_id, third.instance_id);
        assert_eq!(first.client_id, third.client_id);
        assert!(second.cancel.is_cancelled());
    }

    #[test]
    fn off_ack_requires_exact_session_and_explicit_null_request() {
        let session = format!("session-{}", Uuid::new_v4());
        assert!(valid_off_ack(
            &json!({"version":1,"sessionId":session,"request":null}),
            &session
        ));
        assert!(!valid_off_ack(
            &json!({"version":1,"sessionId":session}),
            &session
        ));
        assert!(!valid_off_ack(
            &json!({"version":1,"sessionId":"other","request":null}),
            &session
        ));
        assert!(!valid_off_ack(
            &json!({"version":1,"sessionId":session,"request":{}}),
            &session
        ));
    }

    #[tokio::test]
    async fn disabled_before_start_never_admits_native_work() {
        let observation = configured();
        let epoch = observation.epoch().unwrap();
        observation.set_enabled(false).await.unwrap();
        assert!(observation.native_guard(&epoch, None).is_none());
        assert!(observation.epoch().is_none());
        assert_eq!(observation.snapshot()["state"], "disabled");
    }
}
