[中文](#中文) | [English](#english)

## 中文

Fish Desktop 0.2.0 将默认 Windows 客户端从 Electron 换为 **Tauri／WebView2**：拖动交给 Windows 原生窗口处理，应用不再携带整套 Chromium／Node，同时保留 0.1.8 的聊天、附件、窗口与动画能力。桥接插件继续使用已经发布的 **0.3.3**，本次不重新发布插件。

### 体验优化

- **原生拖动**：人物达到拖动阈值后交给 Windows 原生移动，不再为每次移动往返 JS／IPC；合并窗口位置更新，隐藏聊天时不做无用布局。单击仍展开／收起聊天，拖动不发送消息。
- **小体积便携包**：本地界面与四段动画嵌入新宿主，不再随应用分发 Electron、Chromium 或 Node。包体积不含系统 WebView2 Runtime；缺失时仍须另外下载安装，运行时的磁盘和内存成本不为零。不是通过删除聊天、附件或动画缩小应用。
- **保留 0.1.8 功能**：同一 Home 的双向会话同步、消息去重、恢复回复合并、时间分隔、人物持续置顶、图片／文件选择与粘贴／拖放、上传取消、预览与主动保存、未读提示、Markdown、主题和字号继续保留。紧凑与阅读模式复用同一聊天 WebView，不因切换重载页面或补发消息。
- **独立数据与只读迁移**：新客户端使用自己的数据目录，读取旧 Electron 的连接、偏好及进度，不改写旧目录；旧密钥不能解密时明确要求重新输入，不悄悄丢弃待确认 UUID，也不降级明文。

### 下载与要求

- 发布 Tag：**desktop-v0.2.0**。
- Windows x64 便携包：[Fish-Desktop-WebView2-0.2.0-win-x64.zip](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.0/Fish-Desktop-WebView2-0.2.0-win-x64.zip)。完整解压后运行 **`Fish Desktop WebView2.exe`**，不要继续启动旧版 `Fish Desktop.exe`。
- 校验和：[SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.0/SHA256SUMS)。只使用同一 Tag 下的校验和验证最终 ZIP，不使用预览包的哈希。
- 需要 **Windows 10/11 x64** 和 **Microsoft Edge WebView2 Evergreen Runtime**。许多机器已有该运行时，但不能假定全部都有；缺失时使用[微软官方下载入口](https://developer.microsoft.com/microsoft-edge/webview2/)。桌面不需要安装 Node、DSH 或模型 SDK。
- 连接已有的 Bridge **0.3.3** HTTPS 服务，服务端精确兼容版本与部署方式不变。已有 0.3.3 不必为桌面换壳重装；新安装仍取用 [v0.3.3 的插件 TGZ](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/dsh-fish-bridge-0.3.3.tgz)。

**两个 Tag 的校验和不可混用。** [v0.3.3 的 SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/SHA256SUMS) 对应桥接 0.3.3 TGZ 和旧 Electron 0.1.8 ZIP；desktop-v0.2.0 的 SHA256SUMS 只对应本次 WebView2 ZIP。虽然文件同名，但不覆盖相同资产，本次没有新的桥接 TGZ。

正式 0.2.0 产物体积（MB 按十进制计，**不包含系统 WebView2 Runtime**）：

| 产物 | 字节 | 约 MB |
| --- | ---: | ---: |
| 便携 ZIP | 5,169,736 | 5.17 |
| EXE | 8,021,504 | 8.02 |
| 完整解压（含许可） | 10,727,494 | 10.73 |

### 从 Electron 0.1.8 升级

1. **先退出所有旧、新客户端，再备份** `%APPDATA%\fish-desktop-client\`。不要同时运行两个客户端处理同一份复制出来的 pending 状态；不要在结果未知时删除 `progress.json`。
2. 完整解压新 ZIP 并运行 `Fish Desktop WebView2.exe`。新业务数据目录为 **`%APPDATA%\fish-desktop-tauri\`**；WebView2 缓存使用新应用标识，不与旧 Electron profile 共用。
3. 首次迁移只读导入旧连接、v1／v2 偏好和 v1 进度，包括 endpoint、session、cursor 与 pending UUID。旧目录**不覆盖、不重命名、不删除**。
4. 旧密钥按 Electron 45.5.0 的实际密文格式处理，只读取固定旧目录及已知 Local State 候选位置。若无法解密，保留原地址和 pending UUID，在设置中为**同一地址**重新输入 Key。新密钥由当前 Windows 用户 DPAPI 保护；新格式不能直接被旧 Electron 使用，密文也不适合作为跨机器／跨用户迁移方式。
5. 核对连接、窗口与既有历史，再决定是否发送。客户端连接真实桥接，**发送会进入鱼的真实经历，不是离线 Demo**。图片／附件沿用桥接 0.3.3 的能力协商与反代要求，见[会话与附件指南](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.0/docs/conversation-attachments.md)。

**未知结果不重发。** 每条消息仍先持久化 UUID，再发送一次 POST；超时、断线、`uncertain` 或已提交 UUID 查询 `404` 时，只查询原 UUID 并由主人核实，不换 UUID、不删除进度、不切换端点来绕过待确认状态。升级、重启或回退均不构成重发许可。

**回退不是反向同步。** 旧 Electron [0.1.8 ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/Fish-Desktop-0.1.8-win-x64.zip) 和源码继续保留作为历史／回退参考。回退前必须退出新客户端并核对两端 pending；新客户端运行后的游标和请求不会自动写回旧目录。不要直接把新数据复制给旧版，也不要为了回退重发未知消息。

### 重要说明

- **用户已确认 Tauri／WebView2 预览。** 这仅声明预览确认事实，不等于全量 Windows 安全、DPAPI、透明视频合成、输入法、多屏 DPI、附件原生对话框或 SmartScreen 验收已完成。预览阶段的 Linux 自动测试与 Windows 交叉编译也不能替代这些实机验证；0.2.0-alpha.1 的历史产物大小及哈希不用于正式包。
- **未签名、无自动更新。** 本次提供便携 ZIP，不声称已提供或验证 NSIS／MSI 安装器。请核对可信来源与同 Tag 校验和；不建议绕过企业应用控制策略。
- **不作未经实测的性能承诺。** 尚无 Windows 实机 CPU／GPU、内存、耗电或帧率数据，不承诺 60/120fps；原生拖动不会增加动画素材本身的帧数。
- **窗口兼容性仍有风险。** Tauri 2.12.7 的 child-WebView／重挂载接口使用 `unstable` 能力；原生重挂载失败时会尝试恢复，但不能保证底层视图损坏后无损恢复，需要继续进行 Windows 实机验证。
- **当前仅 Windows。** Chrome 扩展、macOS 和移动端暂不开展，也不提供 Linux 桌面包。服务端仍是原有 DSH Web 桥接架构；不改变鱼的模型、工具权限、身份或 Home，不增加本地模型 SDK。
- **凭据与素材许可边界不变。** Key 仍代表主人私聊权限；DPAPI 不防御已控制同一 Windows 用户会话的进程。代码为 MIT，角色、四段动画、图标与含角色展示图为 CC BY-NC-SA 4.0；含素材的包不能按纯 MIT 商业分发。保留[完整许可与署名](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.0/apps/desktop-tauri/LICENSE)。

[当前桌面指南](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.0/apps/desktop-tauri/README.md) · [服务端部署指南](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.0/README.md#deploy)

## English

Fish Desktop 0.2.0 changes the default Windows client from Electron to **Tauri/WebView2**. Windows handles native dragging, and the application no longer ships a complete Chromium/Node runtime, while retaining the chat, attachments, windows, and animations from 0.1.8. The bridge stays on the already released **0.3.3**; this release does not republish the plugin.

### Improvements

- **Native dragging**: after the movement threshold, Windows takes over the pet window instead of sending every movement through JS/IPC. Window updates are coalesced, and hidden chat windows avoid unnecessary layout. Clicking still opens/closes chat; dragging does not send a message.
- **Small portable package**: the local UI and four animations are embedded in the new host, without bundling Electron, Chromium, or Node. Package size excludes the system WebView2 Runtime, which must be downloaded and installed separately if missing. Its disk and memory costs are not zero. The smaller application does not remove chat, attachments, or animations.
- **Retained 0.1.8 features**: two-way synchronization with the same Home, message deduplication, merged recovery replies, time separators, persistent pet topmost behavior, image/file selection, paste/drop, upload cancellation, preview and explicit saving, unread indicators, Markdown, themes, and font sizes. Compact and reading modes share one chat WebView without reloading it or resending messages on a mode change.
- **Separate data and read-only migration**: the new client uses its own data directory and reads the old Electron connection, preferences, and progress without changing the old directory. If the old Key cannot be decrypted, it explicitly requests re-entry instead of silently discarding a pending UUID or falling back to plaintext.

### Downloads and requirements

- Release tag: **desktop-v0.2.0**.
- Windows x64 portable package: [Fish-Desktop-WebView2-0.2.0-win-x64.zip](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.0/Fish-Desktop-WebView2-0.2.0-win-x64.zip). Extract the entire ZIP and run **`Fish Desktop WebView2.exe`**, not the old `Fish Desktop.exe`.
- Checksums: [SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.0/SHA256SUMS). Verify the final ZIP using the file from the same tag, not a preview hash.
- Requires **Windows 10/11 x64** and **Microsoft Edge WebView2 Evergreen Runtime**. Many machines already have it, but not all; use [Microsoft's official download](https://developer.microsoft.com/microsoft-edge/webview2/) if it is missing. No local Node, DSH, or model SDK installation is required.
- Connects to an existing Bridge **0.3.3** HTTPS service; exact server compatibility and deployment requirements are unchanged. Existing 0.3.3 installations need no reinstall for the host change. New installations still use [the plugin TGZ from v0.3.3](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/dsh-fish-bridge-0.3.3.tgz).

**Do not mix checksum files from the two tags.** [The v0.3.3 SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/SHA256SUMS) verifies the bridge 0.3.3 TGZ and old Electron 0.1.8 ZIP. The desktop-v0.2.0 file verifies only this WebView2 ZIP. Their filenames match, but their assets do not; there is no new bridge TGZ in this release.

Final 0.2.0 artifact sizes (decimal MB; **excludes the system WebView2 Runtime**):

| Artifact | Bytes | Approx. MB |
| --- | ---: | ---: |
| Portable ZIP | 5,169,736 | 5.17 |
| EXE | 8,021,504 | 8.02 |
| Complete unpacked package, including licenses | 10,727,494 | 10.73 |

### Upgrading from Electron 0.1.8

1. **Exit all old and new clients, then back up** `%APPDATA%\fish-desktop-client\`. Never run two clients against the same copied pending state. Do not delete `progress.json` when a request's outcome is unknown.
2. Extract the new ZIP completely and run `Fish Desktop WebView2.exe`. The new application data directory is **`%APPDATA%\fish-desktop-tauri\`**. WebView2 caches use the new application identity, not the Electron profile.
3. Initial migration reads the old connection, v1/v2 preferences, and v1 progress, including the endpoint, session, cursor, and pending UUID. The old directory is **not overwritten, renamed, or deleted**.
4. Old credentials are handled using Electron 45.5.0's actual ciphertext format, reading only fixed legacy directories and known Local State candidates. If decryption fails, the original address and pending UUID remain, and Settings requests a Key for **the same address**. New credentials are protected with the current Windows user's DPAPI. The new format is not directly readable by old Electron, and ciphertext is not a cross-machine/user migration method.
5. Check the connection, windows, and existing history before deciding to send. The client connects to the real bridge: **sending becomes part of the fish's real experience, not an offline demo**. Images/files retain bridge 0.3.3 capability negotiation and proxy requirements; see the [conversation and attachments guide](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.0/docs/conversation-attachments.md#english-summary).

**Unknown outcomes are never resent.** Each message still persists its UUID before a single POST. After a timeout, disconnect, `uncertain`, or `404` for a submitted UUID, query that original UUID and have the owner verify it. Do not replace the UUID, delete progress, or switch endpoints to bypass pending state. An upgrade, restart, or rollback is not permission to resend.

**Rollback is not reverse synchronization.** The old Electron [0.1.8 ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/Fish-Desktop-0.1.8-win-x64.zip) and source remain for historical reference and rollback. Exit the new client and reconcile pending state on both sides first. New cursors and requests are not automatically written back to the old directory. Do not copy the new data directly into the old client or resend an unknown message to facilitate rollback.

### Important notes

- **The user has confirmed the Tauri/WebView2 preview.** This states preview confirmation only, not complete Windows security, DPAPI, transparent video composition, IME, multi-monitor DPI, native attachment dialogs, or SmartScreen acceptance. Preview-stage Linux automated tests and Windows cross-compilation do not replace native validation. Historical 0.2.0-alpha.1 sizes and hashes do not apply to the final package.
- **Unsigned, with no automatic updates.** This is a portable ZIP; no tested NSIS/MSI installer is claimed. Check the trusted source and same-tag checksums; bypassing enterprise application-control policy is not recommended.
- **No unmeasured performance claims.** There are no native Windows CPU/GPU, memory, power, or frame-rate measurements and no 60/120fps promise. Native dragging does not add frames to the animation assets.
- **Window compatibility still carries risk.** Tauri 2.12.7's child-WebView/reparenting API uses `unstable` functionality. Native reparenting failures trigger recovery attempts, but lossless recovery is not guaranteed if the underlying view is damaged. Further native Windows testing is required.
- **Windows only for now.** Chrome extensions, macOS, and mobile clients are on hold, and no Linux desktop package is provided. The existing DSH Web bridge architecture is unchanged; the fish's model, tool permissions, identity, and Home remain intact, with no local model SDK added.
- **Credential and asset-license boundaries are unchanged.** The Key still grants owner-level private-chat access. DPAPI does not protect against a process controlling the same Windows user session. Code is MIT; the character, four animations, icon, and character-containing screenshots are CC BY-NC-SA 4.0. Packages containing these assets cannot be commercially distributed as entirely MIT. Preserve the [full license and credits](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.0/apps/desktop-tauri/LICENSE).

[Current desktop guide](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.0/apps/desktop-tauri/README.md) · [Server deployment guide](https://github.com/DuneLemming/dsh-fish-bridge/blob/desktop-v0.2.0/README_EN.md#deploy)

Full Changelog: https://github.com/DuneLemming/dsh-fish-bridge/compare/v0.3.3...desktop-v0.2.0
