//! Linux-only tests of the exact native coordinator source, without a Tauri host.
//! This adapter substitutes ONLY the runtime spawn entrypoint. It does not replace
//! fish-capture, fabricate successful OS captures, or implement an HTTP transport.

#[cfg(not(target_os = "linux"))]
compile_error!("observation-harness is Linux-only; use the real host build on Windows");

extern crate self as tauri;

pub mod async_runtime {
    pub use tokio::spawn;
}

#[path = "../../../src-tauri/src/observation.rs"]
pub mod observation;
