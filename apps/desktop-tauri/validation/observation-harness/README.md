# Observation coordinator: reproducible Linux test harness

This standalone Cargo crate compiles the **actual** [observation coordinator](../../src-tauri/src/observation.rs) via `#[path]`, including its [pure policy module](../../src-tauri/src/observation_policy.rs). It does not copy the implementation and does not build the Tauri/WebView host.

## Run

Prerequisites: Linux, Rust/Cargo **1.93.1 or later**, and the usual C compiler required by the TLS dependency. From the repository root:

```bash
CARGO_TARGET_DIR=/tmp/fish-observertest \
  cargo test --locked \
  --manifest-path apps/desktop-tauri/validation/observation-harness/Cargo.toml
```

The committed lockfile fixes the dependency graph; direct versions match the host lockfile when this harness was created. A fresh machine may download dependencies during the build. With dependencies already cached, use `cargo test --locked --offline` to prohibit registry access as well. Choose a separate `/tmp` target directory for concurrent jobs; no host build directory is shared.

For this workspace's optional isolated toolchain, first source `apps/desktop-tauri/validation/toolchain/env.sh`; that is an environment convenience, not a harness requirement. This crate uses ordinary Cargo resolution and never relies on private `rustc --extern` paths or precompiled artifacts.

### Independent policy-only check

No Cargo dependencies are required for the pure policy tests:

```bash
rustc --edition 2021 --test \
  apps/desktop-tauri/src-tauri/src/observation_policy.rs \
  -o /tmp/fish-observation-policy-tests
/tmp/fish-observation-policy-tests
```

## What the adapter does — and does not do

[The adapter](src/lib.rs) uses `extern crate self as tauri` and exposes only `async_runtime::spawn = tokio::spawn`. It is **only a runtime-spawn adapter**, not a mock Tauri application. It does not initialize WebViews, native windows, plugins, credentials, or persistent configuration.

Both `fish-core` and `fish-capture` are the real repository path dependencies. On Linux, fish-capture's native entrypoints remain unsupported; the adapter does **not** substitute a successful capture result or claim that fixture bytes represent a real screen.

The unit tests do **not** call `Observation::start`, `fish_capture::list_monitors`, `fish_capture::capture`, or a network request. They exercise configuration, epochs, protocol serialization, bounded identities, metadata/frame validation and cancellation strategy. Synthetic JPEG-marker bytes test only metadata/size validation; they are not an encoded screenshot or evidence of successful capture. Blocking-work tests control a mock RPC with a channel/guard and test that cancellation and saving the off preference do not falsely signal native completion.

## Shutdown contract and residual limits

`revoke()` synchronously changes the local authorization to off and cancels native/flight work. The host may persist off immediately, concurrently with `set_enabled(false).await`. UI stays `stopping` until **both** local native/flight drain and the remote lease barrier finish; native OS RPC still cannot be forcibly interrupted.

The remote barrier first settles any already-sent metadata poll under its existing 3-second timeout, then sends one disabled poll. Only a valid version/session/null-request response is an off ACK. The broker tombstones that instance, preventing a delayed enabled poll from resurrecting it; re-enable and metadata recovery use a fresh instance ID. This is not an HTTP retry.

Without an off ACK, the coordinator waits for conservative local lease expiry: an acknowledged heartbeat is bounded by its local receipt time + 10 seconds + 250 ms; an unacknowledged poll reserves the server's 15-second body-processing budget + 10-second lease + 250 ms from dispatch. Consequently an unknown-result shutdown may wait about 25 seconds rather than claim immediate completion. These are bounded protocol assumptions, not a guarantee against arbitrarily delayed network/proxy delivery; the server body timeout begins at server receipt. Cancellation does not roll back an image already delivered to or stored by the server, or retract content already consumed by a model. The shutdown barrier establishes local drain and lease revocation, not transactional undo of previous disclosure.

## Expected coverage and limits

Current Cargo run: **21 unique tests = 13 coordinator tests + 8 policy tests**, plus 0 doctests. The separate policy-only command reruns the same 8 policy tests; it does not add another 8 unique cases.

Covered: safe snapshot fields, connection/instance rotation (including re-enable and health recovery), unsupported/invalid connection revocation, camelCase heartbeat metadata, request identity/topology/crop checks, local monotonic TTL, JPEG/downscale bounds, one native worker, asynchronous stop waiting for native completion, synchronous revoke allowing off persistence before drain, bounded token/request deduplication, null-poll distinction between capture and upload, exact off-ACK validation, held off-ACK/flight response completion in either order, and no-ACK conservative lease-deadline waiting. The delayed-ACK/flight tests use channels/futures, not a real broker or network.

Not covered: real Windows Graphics Capture, driver cancellation timing, `WDA_EXCLUDEFROMCAPTURE`, real HTTPS or broker integration, actual Tauri runtime behavior, and host persistence/UI wiring. The independent-heartbeat policy test checks timing constants; this suite is **not** an end-to-end scheduler/network fault simulation. Windows xwin compilation and real-platform acceptance remain separate checks.
