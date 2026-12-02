# Fish Desktop · Windows WebView2 客户端

**配套版本：Desktop 0.3.0 + Bridge 0.4.0，共同 Tag v0.4.0。** 保留 0.2.1 的聊天与窗口行为，新增默认关闭的桌面单帧观察 **Beta**；它不是持续观察或录像。

[下载 Windows ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/Fish-Desktop-WebView2-0.3.0-win-x64.zip) · [统一校验和（含配套插件）](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/SHA256SUMS) · [配套发布说明](../../docs/releases/v0.4.0.md) · [桌面观察指南](../../docs/desktop-observation.md)

> **Beta：真实 Windows 采集尚未实测。** Linux mock、原生图像契约与交叉编译不等于 Windows WGC／GPU／锁屏／窗口排除验收。安装、插件重载和工具授权须分别完成。历史 [0.2.1 ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/Fish-Desktop-WebView2-0.2.1-win-x64.zip) 与[同 Tag 校验和](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/SHA256SUMS)继续保留，不具备观察能力。

0.2.1 修复启动／第一次展开聊天时的本地错误提示，以及首次拖动时的窗口边框闪现；用户已确认这两项历史问题解决，见[旧发布说明](../../docs/releases/desktop-v0.2.1.md)。从 0.2.x 升级保留现有目录、连接与 Key；桌面观察新增独立的本机设置，不需要清空旧数据。普通文本聊天仍可连接旧桥接，但旧桥接不提供观察能力；Beta 必须两端配套升级。

用户已明确要求 Tauri／WebView2 换壳。本目录实现 Windows-only 迁移；不恢复暂停的 Chrome、macOS、移动端方向。现有 Electron 目录保留为对照与回退，不再复制一套手工维护的聊天界面。

> **此前的用户预览确认仅覆盖换壳和已反馈的 0.2.1 问题，不覆盖本次观察 Beta。** 既有 Rust 核心、存储、窗口与前端测试也不能扩大为 Windows 真采集、安全、DPAPI、多屏 DPI 或异常恢复验收；尚无量化实机帧率、CPU/GPU 与内存数据。

## 使用前

1. 需要 Windows 10/11 x64 与 **Microsoft Edge WebView2 Evergreen Runtime**。许多 Windows 机器已安装，但不能假定每台都有；缺失时使用[微软官方入口](https://developer.microsoft.com/microsoft-edge/webview2/)安装，不使用第三方下载站。
2. 退出旧 Fish Desktop，再退出其他迁移预览实例。不要让旧、新客户端同时处理复制出来的 pending 状态。
3. 从 0.2.x 升级时，退出后备份 `%APPDATA%\fish-desktop-tauri`；从 Electron 升级则备份旧目录 `%APPDATA%\fish-desktop-client`。不要在请求结果未知时删除 progress 文件。
4. 完整解压正式 ZIP，运行其中的 `Fish Desktop WebView2.exe`。当前产物未签名，不要求绕过企业应用控制策略；先核对校验和和来源。
5. 新程序保留原版 UI、四段本地动画、托盘、紧凑/阅读/设置窗口。已有配置会尝试只读导入；不能导入密钥时，设置页明确提示为原地址重新输入 Key。

此程序会在配置有效时读取真实桥接状态和历史；**发送按钮是真实发送，不是离线 Demo**。实机先检查窗口与连接，只有主人明确愿意记录真实对话时再测发送。

## 桌面观察 Beta

1. 先安装配套 Bridge 0.4.0，并在鱼**原工具白名单中追加** `fish_list_displays`、`fish_read_display`，保留其余工具。只安装插件不会代替权限配置；当前精确 provider/model 路由须声明 `image` 输入能力。
2. 在本机设置中手工点击「开启桌面观察」。初始值为 `false`；开／关选择与设备 ID 保存于 `%APPDATA%\fish-desktop-tauri\desktop-observation.json`，重启不会自行复位。开启后鱼无需逐次 approval 即可选择目录中的屏幕。
3. `fish_list_displays` 只返回在线启用设备和显示器元数据；`fish_read_display` 每次只取指定显示器的一张新图，可选相对该屏幕左上角的物理像素 crop。目录编号不是 Windows 设置编号；稳定 ID 与 topology 防止把旧编号误用于新屏幕，变化后需重新列举。
4. 开启状态只维持元数据心跳／目录，不后台采样、不缓存旧图、不录像、不自动唤醒鱼。单设备租约 10 秒、单任务 25 秒、请求至少间隔 2 秒；JPEG 不超过 8 MiB，长边不超过 2560 像素，宿主还可收紧。
5. 点击「关闭桌面观察」会立即撤销本机采集许可并取消在途任务；界面可能暂时显示「正在停止」，直到原生工作结束且收到服务端撤销 ACK 或保守租约过期。此前已上传的帧仍可能完成；关闭完成后旧租约不再有效，已经披露的数据不能回滚。原生 OS／驱动调用不能保证瞬时中断。

**支持范围不是泛 Windows 10：**观察要求 Windows 10 **2004+**／11，且人物、紧凑聊天、阅读、设置四个顶层窗口均成功设置并核验采集排除。锁屏／安全桌面、HDR／advanced color、旋转、镜像／克隆、远程会话及间接虚拟显示不可用；无法确认时失败关闭，不切换其他采集 API 或伪造黑图。

**隐私边界：**截图通过 DSH 原生图像 tool result 进入当前 Home，并保存在 DSH 附件存储；不作为主人发言、不修改人格 prompt，图中文字不构成新指令。关闭只停止后续请求，不自动删除已送入会话的图。请在开启前移开敏感内容；排除本应用窗口不等于给其他应用或机密信息打码。完整流程、裁剪坐标、错误码和验证边界见[观察指南](../../docs/desktop-observation.md)。

## 迁移与回退

- 新业务数据目录：`%APPDATA%\fish-desktop-tauri`。旧 Electron 目录只读，不覆盖、不重命名、不删除。
- WebView2 自身的缓存目录由新 Tauri app 标识管理，与旧 Electron profile 不共用。
- 导入旧 preference v1/v2、version 1 progress（endpoint、session、cursor、pending UUID）。未知提交依旧只查询原 UUID，不补发。
- 按 Electron **45.5.0** 的实际加密格式导入：旧密文为 v10/AES-GCM，主密钥由明确的 Local State 中 DPAPI 数据解封；不是直接对整段旧密文调用 DPAPI。
- 只尝试旧客户端固定目录以及旧产品名对应的 Local State 候选位置，不扫描任意用户目录。找不到或无法解密时保留原 endpoint/pending，要求重新输入 Key，不回退明文。
- 新配置使用显式 version 2 + `fish-desktop-tauri` 格式标识，由当前 Windows 用户 DPAPI 保护；不冒充可直接被旧 Electron 读取。
- endpoint 切换采用可恢复提交记录；有 pending 禁止跨端点。提交中断后暂停旧连接并要求重启，避免旧 Client 继续覆盖新进度。
- 回退必须先退出新客户端、核对两端 pending 状态，再启动旧客户端。新程序运行后的游标与新请求不会自动反向同步旧本地目录；服务端仍是同一条鱼，不应以回退为由重发未知消息。

## 已迁移的范围

- 唯一可信 Rust 会话所有者：HTTPS、协议/能力协商、双向消息同步、事件去重、游标/会话重同步、未读、姿态期限、未知结果恢复。
- 附件：选择、拖放/粘贴、预览、上传进度与取消、下载/原子保存；最多 5 项、总量与单文件均不超过 25MiB，服务端限制可进一步收紧。
- 主进程/原生侧保存 Key，WebView 只获得窄命令接口；固定本地页面，禁止远程导航、新窗口、下载与额外权限。
- 三个 WebView（人物、聊天、设置）、四个原生窗口（人物、紧凑、阅读、设置）；聊天 WebView 重挂载，不因阅读切换重新加载页面。
- Windows 原生拖动、工作区约束、DPI 位置计算、透明命中区域和托盘。
- UI 与动画由 [prepare.mjs](prepare.mjs) 从 [Electron 界面](../desktop/ui/chat.html)和素材生成，桥接适配在 [bridge.js](bridge.js)。前端不另换框架。

## 性能与体积处理

### 现有 Electron 对照

- 人物 pointermove 按 requestAnimationFrame 合并，松手刷新最终位置，废弃过期回调。
- 移除主进程固定 30ms 更新上限，但仍由主进程读取可信鼠标坐标和约束位置。
- 隐藏紧凑窗不再随人物布局；相对几何未变化时复用 region，尺寸未变不重复设置 WebContentsView。
- 构建仅保留 zh-CN / en-US Electron 语言资源，其他运行库不手工删除。

### Tauri 新宿主

- 达到拖动阈值后交给 Windows 原生移动，避免每次移动穿过 JS→IPC→SetPosition。
- 移动/尺寸事件通过合并的原生消息处理，避免重入；隐藏聊天不重排，anchor未变不广播全量窗口状态。
- 私密状态按 WebView 定向发送，人物/设置不接收完整聊天正文与附件草稿。窗口移动仅在锚点变化时触发界面同步；业务轮询仍会发布状态，尚未以 Windows 实机数据确认常驻资源收益。
- release 使用优化、LTO、strip，前端及素材嵌入 EXE；不随包附带 Chromium/Node。

0.3.0 的包体积与校验值以本次构建和 v0.4.0 的统一 `SHA256SUMS` 为准，不复用旧数字。[0.2.1 验证](validation/RELEASE-0.2.1.md)、[0.2.0 验证](validation/RELEASE-0.2.0.md)与[迁移预览验证](validation/REPORT.md)仅保留历史证据，不代表观察 Beta 的体积、性能或测试结果。

**口径：新应用大小不包括系统 WebView2 Runtime。** 首次缺运行时时仍需单独下载安装；其磁盘/内存成本不应算成零。当前没有 Windows 实机 CPU/GPU、耗电或帧率数据，不宣称已达到60/120fps。

## 构建

### Windows 本机

需要 Rust 1.93.1、MSVC C++ Build Tools、Windows SDK、Node；运行环境需要 WebView2。版本通过 `rust-toolchain.toml` 和各 Cargo.lock 固定。

```powershell
node apps/desktop-tauri/prepare.mjs
cargo build --release --locked --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml --target x86_64-pc-windows-msvc
```

构建会生成 Windows EXE；源码内预留 NSIS 配置，但本轮交付是便携 ZIP，不声称已生成/测试安装器、自动更新或签名。

### 当前 Linux 交叉环境

[工具链说明](validation/toolchain/README.md)记录隔离下载与版本，不修改系统安装。

```bash
source apps/desktop-tauri/validation/toolchain/env.sh
node apps/desktop-tauri/prepare.mjs
CARGO_TARGET_DIR=/tmp/fish-tauri-tools/host-target \
  cargo xwin build --release --locked --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml \
  --target x86_64-pc-windows-msvc
```

## 测试与实机验收

- 核心：[fish-core](crates/fish-core/README.md)，纯逻辑/网络契约，不访问业务服务。
- 存储：fish-store 独立测试包含迁移固定答案、DPAPI接口分离、原子写入、事务中断恢复；Windows专属测试已交叉编译，不代表运行过。
- 前端桥接：`node --test apps/desktop-tauri/test/*.test.cjs`。
- 完整旧项目：根目录 `npm test`，不访问真实鱼。
- [Windows 实机清单](validation/WINDOWS-CHECKLIST.md)必须覆盖透明视频、窗口点击穿透、拖动、DPI、IME、附件与恢复。
- 观察模块的[采集验证记录](crates/fish-capture/VALIDATION.md)区分 Linux 合成／策略测试与 Windows 交叉编译，未进行真实屏幕读取；[协调器 harness](validation/observation-harness/README.md)也不运行真实 WGC。观察 Beta 还须在获授权的 Windows 合成桌面验证自窗口排除、锁屏／UAC、热插拔、DPI 和原生资源退出。

## 限制

- Tauri 固定 2.12.7，使用其 `unstable` child-WebView 创建接口以保留单聊天视图/双宿主行为。窗口层集中在 [windows.rs](src-tauri/src/windows.rs)，不让该依赖扩散到业务状态。
- 原生 reparent 出错会尝试恢复旧宿主；上游底层已破坏视图时不能保证无损恢复，须在 Windows 验收。
- 浏览器素材仍是原动画帧率；原生拖窗平滑不等于素材增加帧数。
- 当前采用未签名便携 ZIP，不提供自动更新或安装器。正式发布不代表这些分发能力已实现；不要绕过企业安全策略。

## 许可

代码 MIT；角色、四段动画、图标和含角色截图为 CC BY-NC-SA 4.0，不能作为纯 MIT 商业分发。沿用 [LICENSE](LICENSE) 中的来源与署名。第三方 Rust 依赖许可随便携包附带，不含 WebView2 Runtime 本身。
