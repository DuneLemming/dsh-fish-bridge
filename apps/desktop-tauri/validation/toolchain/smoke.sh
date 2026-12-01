#!/usr/bin/env bash
set -euo pipefail
script_dir="$(dirname -- "$(realpath -- "${BASH_SOURCE[0]}")")"
source "$script_dir/env.sh"
smoke_dir="$FISH_TAURI_TOOLS/smoke"
export CARGO_TARGET_DIR="$FISH_TAURI_TOOLS/smoke-target"
mkdir -p "$smoke_dir/src"
# This generated crate is isolated from all application source and target paths.
python3 - "$smoke_dir" <<'PY'
from pathlib import Path
import sys
root = Path(sys.argv[1])
(root / 'Cargo.toml').write_text('''[package]
name = "fish-windows-toolchain-smoke"
version = "0.0.0"
edition = "2021"

[workspace]
''')
(root / 'src/main.rs').write_text('fn main() { println!("fish Windows toolchain smoke"); }\n')
PY
rustc --version
cargo --version
cargo xwin --version
clang-cl --version
lld-link --version
cargo xwin build --release --target x86_64-pc-windows-msvc --manifest-path "$smoke_dir/Cargo.toml"
exe="$CARGO_TARGET_DIR/x86_64-pc-windows-msvc/release/fish-windows-toolchain-smoke.exe"
llvm-readobj --file-headers "$exe"
sha256sum "$exe"
printf '%s\n' 'PE artifact built and inspected on Linux. It has not been executed on Windows.'
