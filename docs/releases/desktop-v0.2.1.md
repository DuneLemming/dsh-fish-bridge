[中文](#中文) | [English](#english)

## 中文

修复 Windows WebView2 客户端启动／第一次展开聊天时的“本地操作失败”提示，以及首次拖动时人物窗口边框短暂出现的问题。用户已确认候选包中的两项问题均已解决，本次转为正式桌面补丁；桥接插件保持 **0.3.3**，不重装、不重启服务端。

### 问题修复

- **启动状态竞态**：页面早于宿主就绪时，只有只读快照有限等待；有效状态到达后，不再被更早失败的快照留下错误提示。发送消息、配置等有副作用的操作不会自动重试。
- **首次拖动边框**：修正原生拖动的屏幕坐标传参，保留负坐标副屏和交换鼠标主键支持，补回 WebView2 的父窗口移动通知；透明人物／紧凑窗口激活时避免系统非客户区重绘，同时保留原生焦点处理。仍使用 Windows 原生拖动，不恢复逐帧 IPC 移动。
- **明确错误提示**：IPC、聊天窗口、阅读切换、设置和主题操作分别显示固定错误代码，便于定位；不展示原生异常、密钥或私人路径。

### 下载与升级

- [Windows x64 ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/Fish-Desktop-WebView2-0.2.1-win-x64.zip) · [同 Tag SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/SHA256SUMS)。不要使用 0.2.0 或候选包的哈希验证本包。
- 从 **0.2.0** 升级：退出旧程序，备份 `%APPDATA%\fish-desktop-tauri`，解压新包运行 `Fish Desktop WebView2.exe`。配置格式和数据目录不变，**不需要清空数据或重新输入 Key**。
- 从 Electron 升级仍按[迁移指南](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.1/apps/desktop-tauri/README.md#迁移与回退)，旧目录只读导入。不要让新旧实例同时运行，也不要删除待确认进度或更换 UUID 重发。
- 继续要求 Windows 10/11 x64 与 Microsoft Edge WebView2 Evergreen Runtime。包不包含系统运行时，缺少时从[微软官方入口](https://developer.microsoft.com/microsoft-edge/webview2/)安装。

### 验证与边界

用户确认覆盖本次两个反馈；发布前重新执行现有插件／桌面回归、桥接适配与窗口消息策略测试，并重新构建正式 0.2.1 Windows EXE。完整 Windows 安全、DPAPI、多屏 DPI、IME 与性能指标不由这两项确认自动推定。当前仍为未签名便携 ZIP，无自动更新或安装器；桥接与素材许可边界不变。

## English

Fixes the generic local-operation error during startup or the first chat opening, and the temporary pet-window frame visible during the first drag. The user confirmed that both reported issues are resolved in the candidate build. This is a desktop-only patch; the bridge remains **0.3.3**, with no server reinstall or restart.

### Bug fixes

- **Startup state race**: only read-only snapshots wait briefly for host readiness. An older failed snapshot can no longer leave an error after a healthy live state arrives. Message submission, configuration, and other side effects are never automatically retried.
- **First-drag frame**: corrects screen-coordinate arguments for native dragging, retains negative-monitor coordinates and swapped primary mouse buttons, and forwards parent-window movement notifications to WebView2. Transparent pet/compact windows avoid system nonclient repaint on activation while preserving native focus processing. Dragging remains native rather than returning to per-frame IPC movement.
- **Specific error notices**: IPC, chat windows, reading transitions, settings, and theme operations use fixed diagnostic codes without exposing native exceptions, credentials, or private paths.

### Downloads and upgrade

- [Windows x64 ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/Fish-Desktop-WebView2-0.2.1-win-x64.zip) · [Same-tag SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/SHA256SUMS). Do not verify this package with 0.2.0 or candidate hashes.
- From **0.2.0**: exit the old process, back up `%APPDATA%\fish-desktop-tauri`, extract the new package, and run `Fish Desktop WebView2.exe`. The configuration format and data directory are unchanged: **no data reset or Key re-entry is required**.
- Electron users should follow the [migration guide](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.1/apps/desktop-tauri/README.md#迁移与回退). The old directory is imported read-only. Do not run old and new instances together, delete pending progress, or replace a UUID to resend an unknown request.
- Requires Windows 10/11 x64 and Microsoft Edge WebView2 Evergreen Runtime. The package excludes the system runtime; install it from [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/) if missing.

### Validation and limits

User confirmation covers the two reported issues. Existing plugin/desktop regression suites, adapter tests, and window-message policy tests were rerun before rebuilding the final 0.2.1 Windows executable. This does not imply complete Windows security, DPAPI, multi-monitor DPI, IME, or measured performance validation. The package remains an unsigned portable ZIP without an updater or installer. Bridge behavior and asset licensing are unchanged.

Full Changelog: https://github.com/DuneLemming/dsh-fish-bridge/compare/desktop-v0.2.0...desktop-v0.2.1
