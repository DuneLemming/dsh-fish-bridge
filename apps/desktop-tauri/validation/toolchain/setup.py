#!/usr/bin/env python3
"""Download verified, pinned tools under /tmp; never install system packages."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import os
from pathlib import Path
import subprocess
import tarfile

ROOT = Path('/tmp/fish-tauri-tools')
DOWNLOADS = ROOT / 'downloads'
LLVM = ROOT / 'llvm'
RUST_VERSION = '1.93.1'
RUSTUP_VERSION = '1.28.2'
XWIN_VERSION = '0.24.2'
DEBIAN_VERSION = '19.1.7-3+b1'
DEBIAN_BASE = 'https://deb.debian.org/debian/pool/main/l/llvm-toolchain-19/'
DEBIAN_SHA256 = {
    'clang-19': 'bbb74458d782b7792b61b0eed92746df5e6d033778c045cf8c2b3835b7c4efc4',
    'lld-19': '756a805e8811d527dd2b5417f016c9342b8631fa9c1ddcd56265c13ae33bf3a4',
    'llvm-19': '0b1b7263f4f45e261099240fdbf00fc14b42b88410fd829e041bf83ea45866cb',
    'libclang-cpp19': 'a7d2b6df51050834f6ea5c0d5e34869c2298b0bcdaa91eff17ba3db2cd545c47',
    'libclang-common-19-dev': '4018e40e2d4144fe38c45822e68cca63c1bf6c7872c3073ebb262ad4b2f9b8bc',
    'libclang1-19': '4e7e2a5fe236e280d32fb529350b3c1cfd9410a964629a57ea079a314c45d7a3',
    'libllvm19': 'db0d614d61345ca710fb73e75105f1ec6e38898fa7b3aa99fa7eb7d8b0a11d57',
}

def download(item):
    url, name, expected = item
    target = DOWNLOADS / name
    if not target.exists() or hashlib.sha256(target.read_bytes()).hexdigest() != expected:
        print(f'Downloading {name}', flush=True)
        subprocess.run(['curl', '--fail', '--location', '--retry', '3', '--silent',
                        '--show-error', '--output', str(target), url], check=True)
    actual = hashlib.sha256(target.read_bytes()).hexdigest()
    if actual != expected:
        raise RuntimeError(f'SHA256 mismatch for {name}: {actual}')
    print(f'Verified {name}: {actual}', flush=True)
    return target


def main():
    if os.uname().machine != 'x86_64':
        raise RuntimeError('This pinned setup targets an x86_64 Debian 13 host.')
    ROOT.mkdir(exist_ok=True)
    if ROOT.resolve() != ROOT:
        raise RuntimeError('Refusing an unexpected symlink at the toolchain root.')
    for directory in [DOWNLOADS, LLVM, ROOT / 'bin', ROOT / 'cargo', ROOT / 'rustup', ROOT / 'xwin']:
        directory.mkdir(exist_ok=True)
    xwin_name = f'cargo-xwin-v{XWIN_VERSION}.x86_64-unknown-linux-musl.tar.gz'
    items = [
        (f'https://static.rust-lang.org/rustup/archive/{RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init',
         'rustup-init', '20a06e644b0d9bd2fbdbfd52d42540bdde820ea7df86e92e533c073da0cdd43c'),
        (f'https://github.com/rust-cross/cargo-xwin/releases/download/v{XWIN_VERSION}/{xwin_name}',
         xwin_name, 'b17075336a26dbbb11e6ad02c91b198da175f2fab7e252ca60cce532ab61337d'),
        (f'https://static.rust-lang.org/dist/channel-rust-{RUST_VERSION}.toml',
         f'channel-rust-{RUST_VERSION}.toml', '4812a3c610bacc74eed12c89c312e540722dccccd867bd55096402da13b3a516'),
    ]
    for package, digest in DEBIAN_SHA256.items():
        name = f'{package}_{DEBIAN_VERSION}_amd64.deb'
        items.append((DEBIAN_BASE + name, name, digest))
    with ThreadPoolExecutor(max_workers=4) as executor:
        downloaded = list(executor.map(download, items))
    # dpkg-deb only extracts files; it does not run maintainer scripts or change dpkg state.
    for package in downloaded:
        if package.suffix == '.deb':
            subprocess.run(['dpkg-deb', '--extract', str(package), str(LLVM)], check=True)
    # Debian's clang package omits the clang-cl alias; the executable chooses its
    # MSVC-compatible driver mode from argv[0]. Keep this alias inside /tmp.
    clang_cl = ROOT / 'bin/clang-cl'
    if not clang_cl.exists():
        clang_cl.symlink_to(LLVM / 'usr/lib/llvm-19/bin/clang')
    with tarfile.open(DOWNLOADS / xwin_name) as archive:
        archive.extractall(ROOT / 'bin', filter='data')
    installer = DOWNLOADS / 'rustup-init'
    installer.chmod(0o755)
    env = os.environ.copy()
    env.update(CARGO_HOME=str(ROOT / 'cargo'), RUSTUP_HOME=str(ROOT / 'rustup'))
    env['PATH'] = str(ROOT / 'cargo/bin') + ':' + env['PATH']
    subprocess.run([str(installer), '-y', '--no-modify-path', '--profile', 'minimal',
                    '--default-toolchain', RUST_VERSION, '--target', 'x86_64-pc-windows-msvc',
                    '--component', 'llvm-tools', '--component', 'rustfmt'], env=env, check=True)
    print('Tool downloads and Rust installation complete. Source env.sh, then run smoke.sh.', flush=True)


if __name__ == '__main__':
    main()
