#!/usr/bin/env python3
"""Package a prebuilt Windows client; no publishing or profile access."""
import argparse, hashlib, json, re, shutil, zipfile
from pathlib import Path

parser=argparse.ArgumentParser()
parser.add_argument('--exe', required=True)
parser.add_argument('--metadata', required=True, help='cargo metadata JSON, filtered for Windows')
parser.add_argument('--channel', choices=['preview', 'stable'], default='preview')
parser.add_argument('--guide', help='Optional version-specific user guide to include in the package')
args=parser.parse_args()
root=Path(__file__).resolve().parent
exe=Path(args.exe).resolve()
assert exe.is_file() and exe.read_bytes()[:2]==b'MZ', 'Expected a built Windows PE executable'
version=json.loads((root/'src-tauri/tauri.conf.json').read_text())['version']
out=root/'dist'/version
out.mkdir(parents=True,exist_ok=True)
folder=out/f'Fish-Desktop-WebView2-{version}-win-x64'
assert not folder.exists(), 'Refusing to replace an existing delivery directory'
folder.mkdir()
shutil.copyfile(exe,folder/'Fish Desktop WebView2.exe')
for source,name in [(root/'LICENSE','LICENSE'),(root/'validation/WINDOWS-CHECKLIST.md','WINDOWS-CHECKLIST.md')]:
 shutil.copyfile(source,folder/name)
source_guide=Path(args.guide).read_text() if args.guide else (root/'README.md').read_text()
user_guide=source_guide.split('## 已迁移的范围')[0]
user_guide=re.sub(r'\(\.\./\.\./docs/releases/([^)]+)\.md\)', r'(https://github.com/DuneLemming/dsh-fish-bridge/releases/tag/\1)', user_guide)
user_guide=user_guide.replace('(../../docs/desktop-observation.md)', '(https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.4.0/docs/desktop-observation.md)')
user_guide+='\n## 实机验证与许可\n\n请按 [Windows 实机清单](WINDOWS-CHECKLIST.md) 检查，不把交叉编译当作运行验收。代码 MIT；角色动画与图标为 CC BY-NC-SA 4.0，完整署名见 [LICENSE](LICENSE)。第三方依赖声明见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。本包没有安装器、自动更新或签名，也不附带系统 WebView2 Runtime。\n'
(folder/'README.md').write_text(user_guide)
# Include installed upstream notice/license texts as well as package identities.
metadata=json.loads(Path(args.metadata).read_text())
parts=['# Third-party Rust dependencies\n\nResolved Windows build dependency inventory (includes build-time tools). WebView2 Runtime is distributed separately by Microsoft.\n']
for package in sorted(metadata['packages'],key=lambda p:(p['name'],p['version'])):
 if package.get('source') is None: continue
 parts.append(f"\n## {package['name']} {package['version']}\nLicense expression: {package.get('license') or 'see included license files'}\nRepository: {package.get('repository') or ''}\n")
 base=Path(package['manifest_path']).parent
 license_files=set()
 for pattern in ['LICENSE*','COPYING*','NOTICE*','UNLICENSE*','licenses/*','LICENSES/*']:
  license_files.update(p for p in base.glob(pattern) if p.is_file())
 if package.get('license_file'):
  p=base/package['license_file']
  if p.is_file(): license_files.add(p)
 for p in sorted(license_files):
  text=p.read_text(errors='replace')
  if len(text)>300000: raise SystemExit('Unexpectedly large license file: '+str(p))
  parts.append(f'\n### {p.relative_to(base)}\n\n{text}\n')
(folder/'THIRD-PARTY-NOTICES.txt').write_text('\n'.join(parts))
# User-facing quick start stays independent of source-tree relative links.
channel_note = '按用户授权发布；桌面观察为默认关闭Beta，真实 Windows 采集尚未实测，不代表完整安全、DPAPI、多屏 DPI 和异常恢复验收。' if args.channel == 'stable' else '迁移预览，尚未完成 Windows 实机验收。'
(folder/'START-HERE.txt').write_text('Fish Desktop WebView2 '+version+' — Windows '+args.channel+'\n\n'
 + channel_note + '不是离线 Demo：配置有效时会读取真实桥接，发送会进入真实会话。\n'
 '先退出旧客户端。WebView2升级备份 %APPDATA%\\fish-desktop-tauri；Electron迁移备份 %APPDATA%\\fish-desktop-client，再运行 Fish Desktop WebView2.exe。\n'
 '需要 Microsoft Edge WebView2 Evergreen Runtime；缺少时从微软官方入口安装：\n'
 'https://developer.microsoft.com/microsoft-edge/webview2/\n\n'
 '新数据：%APPDATA%\\fish-desktop-tauri。旧数据只读导入，不覆盖。无法导入密钥时为原地址重新输入Key，保留pending。\n'
 '不要同时运行旧/新客户端，不要删除未知结果的progress，不要重复发送。\n'
 '详见 README.md 与 WINDOWS-CHECKLIST.md。当前便携包未签名，不包含自动更新或安装器。\n')
archive=out/(folder.name+'.zip')
with zipfile.ZipFile(archive,'x',zipfile.ZIP_DEFLATED,compresslevel=9) as z:
 for p in sorted(folder.rglob('*')):
  if p.is_file():z.write(p,folder.name+'/'+p.relative_to(folder).as_posix())
with zipfile.ZipFile(archive) as z:assert z.testzip() is None
result={'version':version,'exeBytes':exe.stat().st_size,'unpackedBytes':sum(p.stat().st_size for p in folder.rglob('*') if p.is_file()),'zipBytes':archive.stat().st_size,'zip':str(archive),'zipSha256':hashlib.sha256(archive.read_bytes()).hexdigest(),'exeSha256':hashlib.sha256(exe.read_bytes()).hexdigest(),'excludesSystemWebView2':True}
(out/'SIZE-AND-HASHES.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
(out/'SHA256SUMS').write_text(result['zipSha256']+'  '+archive.name+'\n')
print(json.dumps(result,ensure_ascii=False,indent=2))
