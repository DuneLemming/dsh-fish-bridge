# Isolated Linux → Windows Tauri toolchain

This directory documents a reproducible, temporary toolchain for building the future Tauri desktop crate from Debian 13. It does not initialize or modify `src-tauri/`, and it never uses the repository's normal Cargo target directory.

## Fast plan

The supported route is Rust `1.93.1` with target `x86_64-pc-windows-msvc`, `cargo-xwin` `0.24.2`, and LLVM/LLD `19.1.7-3+b1`. `cargo-xwin` downloads the Microsoft CRT and Windows SDK into `XWIN_CACHE_DIR`; all downloads and extracted files are under `/tmp/fish-tauri-tools`. `setup.py` uses `dpkg-deb --extract`, so no Debian package is installed and no dpkg database or shell profile is changed.

The Tauri Windows build command, once the parent agent has supplied the project and the Tauri CLI, is below. This setup installs cargo-xwin, not cargo-tauri; the equivalent npm Tauri CLI accepts the same `build --runner cargo-xwin --target x86_64-pc-windows-msvc --no-bundle` arguments. Run the command from the supplied Tauri project's directory after sourcing the environment from the repository root.

```sh
source apps/desktop-tauri/validation/toolchain/env.sh
export CARGO_TARGET_DIR=/tmp/fish-tauri-tools/tauri-target
cargo tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --no-bundle
```

`--no-bundle` is the first validation step: it produces the Windows PE executable without invoking an installer. Tauri documents this runner/target combination for Linux cross compilation. MSI creation requires Windows WiX and therefore must be done on a Windows host. NSIS cross compilation is possible but is a separate, less-tested packaging step and is intentionally not attempted here.

## Prepare and verify

Run from the repository root:

```sh
python3 apps/desktop-tauri/validation/toolchain/setup.py
bash apps/desktop-tauri/validation/toolchain/smoke.sh
bash apps/desktop-tauri/validation/toolchain/resource-smoke.sh
```

`setup.py` downloads pinned artifacts and verifies SHA-256 before extraction. The smoke script generates a tiny crate in `/tmp/fish-tauri-tools/smoke`, builds it with `cargo xwin`, and inspects the resulting PE header with `llvm-readobj`. Its target directory is `/tmp/fish-tauri-tools/smoke-target`. The resource smoke additionally compiles a version resource and a small C program using `windows.h`, then links a second PE with `clang-cl`, `llvm-rc`, `llvm-cvtres`, and `lld-link`.

The first SDK cache fill can spend more than ten minutes unpacking CAB files without further log output. Keep the job running and wait for the real `DONE` marker; do not start concurrent cache fills or create a fake completion marker. If the process stops, retain the cache and capture the error before deciding whether to resume. Downloaded archives are checked and reused; an incompletely extracted CAB package is unpacked again by xwin, so repeated interruption wastes progress.

To preserve output independently of the job viewer, run:

```sh
set -o pipefail
bash apps/desktop-tauri/validation/toolchain/smoke.sh 2>&1 | tee /tmp/fish-tauri-tools/smoke.log
```

The current smoke result is recorded by the command/job output, not committed as a binary. A successful result means Linux produced and inspected a PE file; it does not mean the executable or WebView2 has been run on Windows. No Windows machine is available in this environment.

## Observed validation (2026-12-01)

- Rust smoke: completed with exit code 0 after the initial SDK cache fill (18m 29s), then linked in 0.67s. Artifact: `/tmp/fish-tauri-tools/smoke-target/x86_64-pc-windows-msvc/release/fish-windows-toolchain-smoke.exe`, 129,024 bytes, SHA-256 `9eed1568de4b414a103e5d5d5324de92b8782f01cb657cc54035bdfd11e11bf1`.
- C/resource smoke: completed successfully; artifact `/tmp/fish-tauri-tools/resource-smoke/resource-smoke.exe`, 96,256 bytes, SHA-256 `da4f6dc88e8a30579b801895d02a1997ca03390e655397d8f2f27011157c827f`. LLVM inspection found one `VERSIONINFO` resource.
- Both artifacts: `COFF-x86-64`, `IMAGE_FILE_MACHINE_AMD64 (0x8664)`, PE32+ optional-header magic `0x20B` and executable-image flag. These are real Windows binaries, not renamed Linux executables.
- The C/resource validation emitted Windows SDK casing, pragma and unsupported-attribute warnings, but no error. This is not a warning-free native Windows validation.
- Python AST and Bash syntax checks passed. No Windows execution, WebView2 rendering, installer creation, signing, or remote publication was performed.
- Rust smoke log: `/tmp/fish-tauri-tools/smoke-recovery.log`. Two earlier interrupted job records were lost on session failure; their processes were confirmed absent before resuming. The successful final job was fully collected and no toolchain background job remained at handoff.

PE timestamps make these observed hashes evidence for these artifacts, not a claim that later builds are byte-for-byte deterministic.

## Pinned inputs

- Rust channel: `1.93.1`; rustup-init: `1.28.2`; host `x86_64-unknown-linux-gnu`; target `x86_64-pc-windows-msvc`; components `llvm-tools` and `rustfmt` (minimal profile). Rust's own LLVM is `21.1.8`; the separate native Clang/LLD tools are LLVM 19.
- cargo-xwin: `0.24.2`, `x86_64-unknown-linux-musl` release binary.
- Debian LLVM packages: `19.1.7-3+b1`, extracted only: `clang-19`, `lld-19`, `llvm-19`, `libclang-cpp19`, `libclang-common-19-dev`, `libclang1-19`, and `libllvm19`.
- Microsoft CRT/SDK: cargo-xwin manifest version `17`, x86_64 desktop variant, `XWIN_CRT_VERSION=14.44.17.14` (package version `14.44.35220`) and `XWIN_SDK_VERSION=10.0.26100` (package version `10.0.26100.18`), into `/tmp/fish-tauri-tools/xwin`. Microsoft can service packages under the same component version, so fresh downloads depend on the current Microsoft manifest; archive the prepared cache for exact reuse. The initial manifests were preserved under `/tmp/fish-tauri-tools/downloads/microsoft-manifests/` before cargo-xwin removed its download directory.

The setup script contains the artifact URLs and SHA-256 values. If a URL or checksum changes, stop and review the pin rather than silently accepting a different tool.

## Isolation rules

- Keep `CARGO_HOME`, `RUSTUP_HOME`, `XWIN_CACHE_DIR`, `CARGO_TARGET_DIR`, and `PATH` scoped to this shell by sourcing `env.sh`.
- Give each concurrent build a distinct `CARGO_TARGET_DIR`; never point it at another agent's target directory.
- Do not run `cargo` in the unfinished application directory while another agent is editing it.
- Do not read service credentials, profiles, or production data. This validation crate has no network or application dependencies.
- Do not claim Windows runtime, installer, signing, or WebView2 validation from this Debian host. Those require a Windows machine; use the generated PE only as a cross-linking check.

Sources: [Tauri Windows installer guide](https://v2.tauri.app/distribute/windows-installer/) and [cargo-xwin README](https://github.com/rust-cross/cargo-xwin/tree/v0.24.2). The cargo-xwin README links the [Microsoft license terms](https://go.microsoft.com/fwlink/?LinkId=2086102) governing the downloaded CRT/SDK.
