#!/usr/bin/env bash
# Run after smoke.sh has completed the cargo-xwin SDK cache.
set -euo pipefail
script_dir="$(dirname -- "$(realpath -- "${BASH_SOURCE[0]}")")"
source "$script_dir/env.sh"
resource_dir="$FISH_TAURI_TOOLS/resource-smoke"
mkdir -p "$resource_dir"
python3 - "$resource_dir" <<'PY'
from pathlib import Path
import sys
root = Path(sys.argv[1])
(root / 'version.rc').write_text('''#include <windows.h>
1 VERSIONINFO
FILEVERSION 0,0,0,1
PRODUCTVERSION 0,0,0,1
FILEFLAGSMASK VS_FFI_FILEFLAGSMASK
FILEFLAGS 0
FILEOS VOS_NT_WINDOWS32
FILETYPE VFT_APP
FILESUBTYPE 0
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904b0"
    BEGIN
      VALUE "FileDescription", "fish toolchain resource smoke"
    END
  END
END
''')
(root / 'main.c').write_text('''#include <windows.h>
int main(void) { return GetCurrentProcessId() == 0; }
''')
PY
sdk_root="$XWIN_CACHE_DIR/xwin"
test -f "$sdk_root/DONE"
include_args=("-I$sdk_root/crt/include" "-I$sdk_root/sdk/include/ucrt" "-I$sdk_root/sdk/include/um" "-I$sdk_root/sdk/include/shared")
llvm-rc "${include_args[@]}" /FO "$resource_dir/version.res" "$resource_dir/version.rc"
llvm-cvtres /MACHINE:X64 "/OUT:$resource_dir/version.obj" "$resource_dir/version.res"
clang-cl --target=x86_64-pc-windows-msvc "${include_args[@]}" /c /MT "/Fo$resource_dir/main.obj" "$resource_dir/main.c"
lld-link /MACHINE:X64 /SUBSYSTEM:CONSOLE "/OUT:$resource_dir/resource-smoke.exe" "$resource_dir/main.obj" "$resource_dir/version.obj" "/LIBPATH:$sdk_root/crt/lib/x86_64" "/LIBPATH:$sdk_root/sdk/lib/ucrt/x86_64" "/LIBPATH:$sdk_root/sdk/lib/um/x86_64" kernel32.lib
llvm-readobj --file-headers --coff-resources "$resource_dir/resource-smoke.exe"
sha256sum "$resource_dir/resource-smoke.exe"
printf '%s\n' 'Windows resource/C compilation and PE linking validated; no Windows runtime execution.'
