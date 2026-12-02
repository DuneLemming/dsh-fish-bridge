# fish-capture — one fresh Windows monitor frame

Standalone Windows-only library. The Linux build only supports policy/encoder
unit tests; public capture and monitor-list entry points return
`unsupported_platform`. No test in this crate calls native capture, lists actual
monitors, or reads a real user's screen.

## Host integration contract

```rust
pub fn list_monitors() -> Result<MonitorCatalog>;
pub fn capture(request: CaptureRequest, cancel: Arc<AtomicBool>) -> Result<CaptureFrame>;
```

Public types are defined and documented in [lib.rs](src/lib.rs). Struct serde keys
are **snake_case**; host protocol adapters must deliberately convert keys when a
camelCase transport is required. Errors are fixed enums with a static `code()`;
Windows error messages/HRESULTs/device paths are never exposed.

1. The host owns the **default-off** authorization switch and session/lease checks.
   There is no enable API, permission persistence, or host-data access here.
2. Before capture, the host must set and verify `WDA_EXCLUDEFROMCAPTURE` for **all
   four top-level host windows**, failing closed if any exclusion fails. Windows
   versions before 2004 do not implement that exclusion flag fully: this library
   accepts WGC-capable Windows 1903+, but the host may need to reject older systems
   to satisfy its stronger exclusion guarantee.
3. Run **both** entry points on an MTA blocking worker, not the WebView STA/UI
   thread. The library balances `RoInitialize`/`RoUninitialize` itself. A wrong
   apartment returns `capture_unavailable` rather than creating a hidden thread.
4. Fetch a fresh catalog. Pass its exact `topology`, monitor `id`, and `number`
   (`screen`) together. Do not select a monitor based only on `screen` or assume
   this number is Windows Settings' display number. Stale mapping fails closed.
5. Set the supplied atomic cancellation flag with release ordering when disabled,
   expired, or disconnected. **Await the blocking worker's completion.** Dropping
   a Tokio timeout/join handle is not cancellation. Do not upload if host/session
   authorization changed while capture ran.
6. Return bytes only to the authorized request. Do not log, persist, preview, or
   automatically retry frames. Heartbeats must not depend on this blocking worker.

### Metadata and bounds

- Catalog: 1–16 displays, width/height in physical pixels, signed virtual-desktop
  x/y, scale factor, primary flag. Each dimension <= 16384, each screen <= 64Mpx.
- Identity: `GetMonitorInfoW.szDevice` matches a `QueryDisplayConfig` source to its
  target device interface path. Only a SHA-256 hash of the target identity is
  returned. Ordinal, `DISPLAYn`, adapter LUID, coordinates, and enumeration order
  are **not** identities. Replugging to another connector can change identity;
  callers must relist rather than infer persistence.
- Topology: SHA-256 of records sorted by stable ID with physical geometry, scale,
  primary. Enumeration reorder alone changes neither numbering nor topology.
  IDs plus geometry change the hash on replacement, relocation, resize, or unplug.
- `Crop { x, y, width, height }`: unsigned physical pixels relative to the selected
  monitor. Zero/overflow/outside bounds are strictly rejected, never silently
  clipped, expanded, or interpreted in CSS/DPI-scaled coordinates.
- Output: JPEG, quality 85, <=8 MiB, bilinear downscale with long edge <=2560 and
  no upscale. `width/height` describe encoded pixels; `original_width/height`
  describe the **full physical monitor**; `crop` is the effective physical source
  rectangle. A full-screen request returns a full-screen `crop` explicitly.
  Transport validators must allow the proportional downscale (integer rounding),
  not require encoded dimensions to equal physical dimensions.
- `captured_at`: local Unix epoch milliseconds at receipt of this newly acquired
  frame, **not** a cross-machine lease clock. Native freshness also checks the
  WGC QPC-based `SystemRelativeTime` against the new session start.

### Security and unsupported modes

- Input desktop must be readable and named `Default` before capture, while waiting
  for the frame/GPU, after acquisition, and immediately before return. Locked/UAC
  or unreadable desktops fail closed. RDP and remote-control sessions are rejected.
- WGC `IsSupported()` plus `RtlGetVersion` requires Windows 10 build 18362 (1903)+.
- Rotated outputs, HDR/advanced color, ambiguous clone displays and indirect
  virtual displays return `unsupported_display_mode`; there is no misleading
  rotation, HDR tone mapping, or synthetic black-frame fallback. If advanced-color
  status cannot be established, listing/capture fails closed too.
- No GDI image acquisition, desktop duplication, fallback capture API, capture
  persistence, recorder, continuous observation, or last-frame cache exists.
- OS capture border/cursor remain at their defaults; no borderless-access request.
- Device removal/reset/hang is `device_lost`; native errors are otherwise sanitized.

## Resource lifetime and cancellation

[The native implementation](src/native.rs) creates one free-threaded WGC pool
(buffer count 1), consumes its first new frame, copies only the requested crop to
staging, releases the frame/surface, then unregisters events and closes session
and pool **before encoding**. The frame-arrival callback only performs a bounded
channel `try_send`; it owns no capture resources and cannot wait on the caller.
The item-close callback only sets an atomic. RAII covers every early exit,
including a cancellation race after a successful GPU Map.

All application-controlled waits share an eight-second monotonic budget and
16ms slices. Frame waiting uses `recv_timeout`; GPU readback uses D3D11
`MAP_FLAG_DO_NOT_WAIT`. Resize rows and encoding writes check the same budget.
There is no `GetMessage` loop, dispatcher thread, detached Rust capture thread,
or async timeout masking a live worker. Explicit `pool.Close()` releases WGC's
internal worker and resources; context, staging, device and COM scope then drop.
Concurrent calls return `busy` instead of spawning more GPU sessions.

**Native OS/driver caveat:** the budget bounds our waits, not a wedged kernel or
synchronous WGC service/driver RPC. Rust cannot forcibly interrupt such a call
safely. Frame/surface release before session Close and nonblocking Map avoid the
known application-induced shutdown deadlocks. A strict killable wall-clock bound
under OS/driver failure would require a separately supervised helper process;
this crate does not claim that guarantee or leave a timed-out background thread.

## Dependencies and compatibility research

Direct `windows = "=0.61.3"` matches the existing host, with only serde, SHA-256,
and the already-used `image = "=0.25.10"` (JPEG-only feature here). Validated with
Rust 1.93.1. No Tokio runtime, capture wrapper, rayon, video encoder, or new server.

The published [windows-capture 2.0.1 manifest](https://docs.rs/crate/windows-capture/2.0.1/source/Cargo.toml)
uses edition 2024, windows 0.62.2, rayon and transcoding features. It does **not**
declare `rust-version`; its [toolchain file](https://docs.rs/crate/windows-capture/2.0.1/source/rust-toolchain.toml)
uses `stable`. That is not evidence that Rust 1.94 is mandatory. Direct windows-rs
avoids the mismatch and unnecessary continuous/video pipeline entirely.

Reference: [Microsoft's WGC shutdown discussion](https://learn.microsoft.com/en-us/answers/questions/5516715/winrt-windows-graphics-capture-leads-to-applicatio)
documents why outstanding WGC frames and stopping inside callbacks can block
synchronous Close; this implementation does neither.

## Reproducible validation (no screen access)

From the repository root:

```bash
source apps/desktop-tauri/validation/toolchain/env.sh
export CARGO_TARGET_DIR=/tmp/fish-tauri-tools/fish-capture-target
cargo test --manifest-path apps/desktop-tauri/crates/fish-capture/Cargo.toml --locked
cargo xwin check --manifest-path apps/desktop-tauri/crates/fish-capture/Cargo.toml --target x86_64-pc-windows-msvc --locked
cargo xwin test --manifest-path apps/desktop-tauri/crates/fish-capture/Cargo.toml --target x86_64-pc-windows-msvc --locked --no-run
```

The Windows commands compile/link only. They are **not** Windows image, DPI,
secure-desktop, GPU-lifetime or host-exclusion runtime acceptance. Those require
an explicitly authorized Windows synthetic desktop fixture, not real user data.
