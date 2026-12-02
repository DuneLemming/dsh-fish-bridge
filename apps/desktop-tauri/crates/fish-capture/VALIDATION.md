# Validation evidence — 2026-12-02

Scope: only newly added files in this crate. No parent Cargo, host, UI, or other
crate edits. No actual screen capture, real user profile access, or native
monitor enumeration was performed.

Environment: Rust `1.93.1 (01f6ddf75 2026-02-11)`, isolated existing toolchain
configured by `source apps/desktop-tauri/validation/toolchain/env.sh`; exclusive
`CARGO_TARGET_DIR=/tmp/fish-tauri-tools/fish-capture-target`. Native bindings
locked to windows 0.61.3; image 0.25.10.

Final combined validation command exited **0**:

```bash
cargo fmt --manifest-path apps/desktop-tauri/crates/fish-capture/Cargo.toml
cargo test --manifest-path apps/desktop-tauri/crates/fish-capture/Cargo.toml --locked
cargo xwin check --manifest-path apps/desktop-tauri/crates/fish-capture/Cargo.toml --target x86_64-pc-windows-msvc --locked
cargo xwin test --manifest-path apps/desktop-tauri/crates/fish-capture/Cargo.toml --target x86_64-pc-windows-msvc --locked --no-run
cargo fmt --manifest-path apps/desktop-tauri/crates/fish-capture/Cargo.toml -- --check
```

Linux: **17 passed, 0 failed, 0 ignored**, no warnings. Tests:

- Enumeration reorder preserves topology and catalog numbering.
- Physical geometry and device identity changes invalidate topology.
- Monitor ID and number must agree within the exact topology.
- Crop rejects empty, overflow, and outside bounds in physical pixels.
- 16-screen, 64M pixel, raw-buffer and encoded-byte bounds.
- Downscale-only sizing including narrow and portrait sources.
- Synthetic BGRA stride/channel conversion and JPEG decode verification.
- Synthetic image actually encodes at the downscaled dimensions.
- Fake-clock first-frame timeout exits at 8s with <=16ms polling slices.
- Cancellation/deadline races discard late frames.
- A rejected late resource is dropped (models GPU-map/frame RAII).
- First-frame only; device errors are not retried.
- Encoder cancellation and bounded writer rejection.
- Negative/unknown crop JSON fields are rejected.
- Frame Debug output redacts pixel bytes.

Windows x86_64 MSVC: **cargo-xwin check passed; test --no-run linked successfully**,
no warnings. Test executable:
`/tmp/fish-tauri-tools/fish-capture-target/x86_64-pc-windows-msvc/debug/deps/fish_capture-3f252c80704f61e3.exe`.
This executable was not run. The tests themselves are synthetic and never invoke
native capture even when built for Windows.

A supplementary `cargo clippy` attempt could not run because the existing
isolated toolchain does not have `cargo-clippy` installed. No toolchain or system
installation was modified to add it. Clippy is **not** claimed as passed.

Native code was reviewed for pool/session/event/frame ownership, mapped-resource
RAII, sanitized errors, default desktop checks, physical DPI scope, stable ID
binding, and no GDI acquisition or message loop. Compiler/link success and policy
tests do **not** prove runtime WGC/GPU correctness. See the [README](README.md)
for explicit OS/driver RPC timeout limitations and required Windows synthetic
runtime acceptance (including four-window exclusion, lock/UAC, hotplug and DPI).
