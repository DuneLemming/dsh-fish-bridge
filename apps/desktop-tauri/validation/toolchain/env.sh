# Source this file; no system installation or shell profile changes are needed.
export FISH_TAURI_TOOLS=/tmp/fish-tauri-tools
export CARGO_HOME="$FISH_TAURI_TOOLS/cargo"
export RUSTUP_HOME="$FISH_TAURI_TOOLS/rustup"
export RUSTUP_TOOLCHAIN=1.93.1
export XWIN_CACHE_DIR="$FISH_TAURI_TOOLS/xwin"
export XWIN_ARCH=x86_64
export XWIN_VARIANT=desktop
export XWIN_VERSION=17
export XWIN_CRT_VERSION=14.44.17.14
export XWIN_SDK_VERSION=10.0.26100
export PATH="$FISH_TAURI_TOOLS/bin:$CARGO_HOME/bin:$FISH_TAURI_TOOLS/llvm/usr/lib/llvm-19/bin:$PATH"
export LD_LIBRARY_PATH="$FISH_TAURI_TOOLS/llvm/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
# Every caller must choose a distinct CARGO_TARGET_DIR. This avoids sharing build
# output with another agent or with the project's normal build directory.
