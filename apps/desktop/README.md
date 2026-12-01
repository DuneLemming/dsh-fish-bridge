# Fish Desktop · 旧 Electron 客户端参考

[返回项目首页](../../README.md) · [English guide](../../README_EN.md) · [当前 WebView2 客户端](../desktop-tauri/README.md) · [旧 Electron Release](https://github.com/DuneLemming/dsh-fish-bridge/releases/tag/v0.3.3)

> **默认桌面下载已切换为 Tauri／WebView2 0.2.1。** 本目录保留 Electron 源码作为对照与回退，并继续提供共用 UI／素材源；下方 Electron 安装、构建与安全实现只说明历史 **0.1.8**，不能套用于新宿主。

## 当前默认下载与迁移

- 下载 [Fish-Desktop-WebView2-0.2.1-win-x64.zip](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/Fish-Desktop-WebView2-0.2.1-win-x64.zip)，使用 **desktop-v0.2.1** 下的 [SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/SHA256SUMS) 校验；完整解压后运行 `Fish Desktop WebView2.exe`，不是旧版的 `Fish Desktop.exe`。
- 需要 **Windows 10/11 x64 + Microsoft Edge WebView2 Evergreen Runtime**；缺失时从[微软官方入口](https://developer.microsoft.com/microsoft-edge/webview2/)安装。新包不附带 Chromium／Node，也不包含系统 WebView2 Runtime；运行时的下载、磁盘与内存成本不为零。
- 桥接保持 **0.3.3**，沿用 [v0.3.3](https://github.com/DuneLemming/dsh-fish-bridge/releases/tag/v0.3.3) 已发布的 TGZ；本次不重发插件。**v0.3.3 的 SHA256SUMS** 校验旧插件／Electron 包，**desktop-v0.2.1 的 SHA256SUMS** 只校验新 WebView2 包，不可混用。
- 新宿主使用 Windows 原生拖动，保留 0.1.8 的会话同步、Markdown、紧凑／阅读模式、四段动画、未读、主题字号与图片／附件能力。详见[新宿主指南](../desktop-tauri/README.md)与[双语发布说明](../../docs/releases/desktop-v0.2.1.md)。
- **迁移前退出旧、新客户端并备份** `%APPDATA%\fish-desktop-client\`。新业务数据位于 `%APPDATA%\fish-desktop-tauri\`；旧目录仅只读导入，不覆盖、不重命名、不删除。导入包含偏好、连接与进度；旧密钥无法解密时保留原地址和 pending UUID，按设置提示为原地址重新输入 Key，不降级明文。
- 未知结果仍只查询原 UUID，禁止重发或删除 `progress.json`；不要让新旧客户端同时处理复制的 pending。回退前退出新客户端并核对两端待确认状态，新进度不会反向同步旧目录。
- 用户已确认 WebView2 预览；**这不代表完整 Windows 安全、DPAPI、透明合成、输入法、多屏 DPI 或 SmartScreen 验收完成**。包未签名、没有自动更新，不建议绕过企业策略；不宣称 60/120fps 或实测 CPU/GPU／内存改善。当前仅 Windows，Chrome 扩展、macOS 与移动端暂不开展。

## 旧 Electron 0.1.8 说明

旧客户端通过 dsh-fish-bridge 连接已有的 [dsh-fish](https://github.com/mochi-fish/dsh-fish)，以桌面宠物形象显示真实会话、工作状态与本地透明动画。没有模型 SDK、提示词、人设引擎、预设台词、自动对话、语音或本地监听端口。

**0.1.8** 配合桥接 **0.3.3** 提供形象工具、“在琢磨事情”动画、实时人类消息、时间分隔、图片与文件附件，以及持续人物置顶；恢复回复直接合并到聊天。见[形象工具指南](../../docs/appearance.md)与[会话与附件指南](../../docs/conversation-attachments.md)。以下均为旧版参考，不是新 WebView2 的安装说明。

## 旧版下载与要求

- 历史客户端 **0.1.8** 与桥接共同发布于 [v0.3.3](https://github.com/DuneLemming/dsh-fish-bridge/releases/tag/v0.3.3)，配合插件 **0.3.3** 使用；该历史 Release 同时提供桥接安装包与 Electron 桌面包。
- 下载 [Fish-Desktop-0.1.8-win-x64.zip](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/Fish-Desktop-0.1.8-win-x64.zip)，使用同一 Tag 下的 [SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/SHA256SUMS) 校验。此 Release 同时包含桥接 TGZ、Windows ZIP 与统一校验和。
- 面向 **Windows 10/11 x64**，UI 当前为中文；不提供 macOS、Linux 或移动端。桌面无需安装 Node、DSH、鱼插件或模型 SDK。
- 需要主人已部署鱼桥 HTTPS 服务；精确宿主版本、Web profile 与部署要求见[服务端指南](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.3.3/README.md#requirements)。
- 包未签名；**自动测试与集成验证通过，完整 Windows 实机验收仍待完成**。预览、离线测试与 Linux 跨平台构建不代表完整安全、DPAPI、原生透明度、多屏 DPI 或 SmartScreen 已验证。核对可信来源，不建议绕过企业应用控制策略。
- Key 代表主人私聊权限，能读近期对话、发送消息并间接使用鱼已授权的工具。全部客户端共用一把固定 Key，没有设备级撤销；不要分享或使用模型 Key 代替。

<p>
  <a href="../../docs/assets/desktop-light.png"><img src="../../docs/assets/desktop-light.png" width="47%" alt="明亮主题"></a>
  <a href="../../docs/assets/desktop-dark.png"><img src="../../docs/assets/desktop-dark.png" width="47%" alt="深色主题"></a>
</p>
<p>
  <a href="../../docs/assets/desktop-reading.png"><img src="../../docs/assets/desktop-reading.png" width="47%" alt="展开阅读"></a>
  <a href="../../docs/assets/desktop-settings.png"><img src="../../docs/assets/desktop-settings.png" width="47%" alt="独立设置"></a>
</p>

截图来自旧 Electron 的实际 UI，使用虚构演示对话，未连接真实服务；早于 0.1.6 的布局与 Markdown 更新。它们不是 WebView2 0.2.0 截图，也不是 Windows 实机验收记录。

## 首次连接

1. **完整解压** ZIP 后运行 `Fish Desktop.exe`，不要只复制 EXE。首次未配置时打开独立设置窗口；已有连接时不自动展开聊天。
2. 主人先按[安装指引](../../README.md#deploy)在 DSH Web 添加并启用插件，进入 **设置 → dsh-fish-bridge** 保存鱼目录与 HTTPS 配置，再查看连接地址及自动生成的固定 Key。普通成员或仅持桥接 Key 的请求不能读取管理信息；不要分享 DSH owner 登录链接或 Cookie。
3. 在客户端填写完整地址，例如 `https://api.example.com/fish/v1/`。必须为 HTTPS 并以 `/` 结尾，不允许用户名／密码、查询参数、片段、空白或反斜杠；该地址只是占位示例，程序不会自动连接。
4. 在密码框粘贴专用 Key，不带 `Bearer `、空格或换行。主进程独立校验 16–4096 个合法 Bearer 字符，服务端继续验证实际 `fish_` Key。不要截图或在聊天中发送 Key，粘贴后注意清理剪贴板历史。
5. 点击“保存连接”。输入框发起 IPC 后立即清空，失败或关闭设置也不保留输入；已保存 Key 不回传页面。主进程通过 Electron `safeStorage` 使用当前 Windows 用户的 DPAPI 加密保存，不写明文日志。输入期间明文会短暂经过 renderer 和 IPC，清空不等于保证物理擦除内存。

旧 Electron 系列升级保留 `fish-desktop-client` 包名、`world.lemming.fishdesktop` appId、`Fish Desktop` 产品名与既有 `connection.json` 格式。**此约定不适用于 WebView2 0.2.0**：新宿主使用不同产品名、应用标识与业务数据目录，必须按本文开头的只读迁移说明操作。

## 日常操作

- **形象切换**：由当前鱼 Home 的 `fish_get_appearance` / `fish_set_appearance` 读取目录或选择东张西望、写代码、在琢磨事情、自动。主动选择默认 5 分钟、最长 30 分钟；到期／Home 轮换／桥接重启恢复自动。离线最高优先，形象不改变真实忙碌或发送限制；工具回执仅确认服务端保存，不代表桌面已播放。旧桥接自动使用原三态。

- **聊天与移动**：单击形象展开／收起，拖动只移动位置。设置齿轮位于对话框标题栏，右键形象或托盘也能打开对话、设置或退出。关闭窗口只隐藏，保留草稿与待确认请求；退出客户端不终止服务端的鱼。
- **发送**：连接正常且无进行中请求时，Enter 或发送图标提交，Shift+Enter 换行；中文输入法选词时 Enter 不发送。单条最多 4000 个 UTF-16 码元，后端独立验证。正文可选择复制，支持常用 Markdown 子集：标题、强调、删除线、列表、只读任务项、引用、代码块和表格。不执行 HTML，不加载远程图片；链接与图片显示说明及可复制地址，不触发导航。复杂或超出解析预算的内容按原文显示，不截断；断线恢复回复合并到正常聊天，不再重复展示“请求查询原文”。
- **紧凑与阅读模式**：紧凑聊天为 384×500，向上增加阅读空间；常规锚点位置较此前水平向人物靠近 16px、垂直靠近 8px，空间不足时换侧或限制在工作区。人物始终置顶，打开设置时也不降低人物层级；紧凑聊天在设置打开时暂时取消置顶，阅读模式不置顶。失焦不会收起，单击形象、收起按钮或聊天内 Esc 才隐藏。展开后为可移动、可调整大小的阅读窗口，显示任务栏入口；两种模式复用同一页面，不重载、不重发、不丢草稿与阅读位置。
- **图片／附件**：选择、粘贴或拖放添加，每条最多 5 个、合计 25 MiB；图片另受 DSH 原生限额约束。支持纯附件发送、取消上传、点击历史图片预览与主动保存；失败保留草稿，未知结果锁定原 UUID，不重发。
- **时间分隔**：第一条已知时间、跨日期或相隔至少 5 分钟时显示轻量时间标记，未知时间不编造。
- **未读**：新的真实 assistant 消息在人物左上显示不含正文的主题色气泡，不抢焦点。首次历史与旧事件重放不计未读；聊天可见、聚焦且读到末尾才清除当前版本的未读。阅读旧消息或在其他应用工作时保留，未读状态仅在本次运行内存中保存。
- **外观**：首次初始化为明亮主题／中号字；设置可切换明亮／深色，不跟随系统。小／中／大正文分别为 12／14／16px，行高为 1.45／1.5／1.55，作用于正文、用户气泡、恢复回复和输入框，不缩放标题按钮。偏好立即原子保存，重启保留。
- **状态与动画**：连接正常时，对话框状态文字左侧的小点为绿色；未配置或断线恢复灰色，并保留状态文字。服务端空闲播放“东张西望”，忙碌播放“写代码”，未配置或断线播放“原地小憩沉眠”。动画不是鱼发言，断线显示状态未知，不能视为空闲。长回复不在 UI 裁切；单个 HTTP 响应超过 32 MiB 会明确报错，不假装完整展示。

## 排障与未知请求

- **无法连接**：检查完整 HTTPS 地址、证书、尾部 `/` 与反代；客户端不允许重定向、不跳过证书校验，也不把 Key 转交重定向目标。不要配置不可信主机。
- **凭据被拒绝**：从 DSH owner 设置页重新核对 Key，只能为相同 API 地址轮换待确认请求所用的 Key。客户端不会将已保存的 Key 显示出来。
- **明确拒绝**：POST 返回 `409` 视为未提交，保留输入，不自动排队；其他明确的 4xx 拒绝也保留输入。服务端 guard 拒绝规则／人格改写时不会调用模型。
- **结果未知**：超时、网络错误或未知响应不自动重发，只查询原 UUID。`uncertain` 或查询已提交 UUID 返回 `404` 时保留 UUID、阻止新提交，并要求主人在 DSH Web 核实。**没有“强制重发”按钮；不要换 UUID 重试或删除 `progress.json`。** 待确认时不能切换到其他端点。
- **历史重同步**：游标过期明确提示并重新读取当前历史与游标，服务端会话切换也重新同步；不发送任何模型请求。近期历史之外无法恢复。本地游标领先服务端时先调查是否还原了旧备份。
- **解密／配置失败**：先退出并保留待确认 UUID，再修复配置。程序明确报错，不回退明文或默认连接；仅完全没有 `connection.json` 才进入首次设置。DPAPI 密文复制到其他机器或用户环境不能作为凭据迁移。

## 请求与恢复流程

1. 首次读取 `GET status` 与 `GET history`，从 `status.cursor` 后获取事件；已有本地游标则继续，不在重连时跳到最新游标遗漏事件。
2. 正常每轮完成后间隔 2 秒读取一页 `GET events?after=<cursor>&limit=100`，再查询待确认请求与状态，串行执行。失败按 4、8、16、30 秒退避，单次 HTTP 超时 12 秒。
3. 事件按服务器数值 ID 应用，忽略已消费 ID；`messageId` 与历史消息去重。缺少可选 `messageId` 时使用事件 ID，无法与缺少对应标识的历史消息合并。
4. 每次新提交由主进程生成 UUID，**先落盘 UUID，再且仅发送一次 POST**。重启后仍查询同一 UUID，不补发。新版请求详情包含规范消息 ID；缺失回复合并到聊天并去重，底层未知请求查询仍然保留。

**端到端示例**：在当前鱼会话输入“请检查当前任务是否已完成”。主进程持久化 UUID，发送一次 `POST messages`；有效 Key、合法文本、正确鱼身份与空闲会话通过后返回 `accepted`。服务端 `busy=true` 时显示工作动画，事件携带真实回复，查询到 `completed` 后解除待确认锁。若 POST 后断线，只查询原 UUID。全空格、超过 4000 个 UTF-16 码元的文本会被本地主进程拒绝；`http://...` 或带 `?key=...` 的地址也被拒绝。这些体验检查不替代服务端完整校验。API 字段与输入输出例子见[协议说明](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.3.3/README.md#api-输入与输出)。

## 本地数据、轮换与备份

数据位于 Electron `app.getPath('userData')`，Windows 默认 `%APPDATA%\fish-desktop-client\`：

- `connection.json`：版本、HTTPS 基础地址、DPAPI 密文 `keyCiphertext`，不含明文 Key。
- `progress.json`：API 地址、当前会话 ID、事件游标、待确认 UUID，不含输入或回复；原子写入的 `.tmp` 也不含明文 Key。
- `preferences.json`：`{"version":2,"theme":"light","fontSize":"medium"}`。首次无文件才初始化；合法 v1 如 `{"version":1,"theme":"dark"}` 迁移为 `{"version":2,"theme":"dark","fontSize":"medium"}`。非法版本、字段、取值直接启动失败，不覆盖、不静默回退；写入／重命名失败保留旧文件。字号只接受 `small` / `medium` / `large`，不接受 `14px`。降级到仅支持 v1 的旧客户端时，退出后恢复升级前的偏好备份，不要删除连接与待确认文件。
- 聊天只存在内存，不建立长期会话数据库；renderer 不用 localStorage 或 IndexedDB 保存聊天。Electron 可能创建一般运行缓存。

退出应用后再备份运行状态。UUID 与游标有恢复价值，但不是服务端会话备份；不要将 `%APPDATA%` 数据加入仓库。跨机器应重新输入经授权的 Key，不要让两个客户端处理同一复制出来的 pending 状态。DPAPI 仅保护静态存储，不隔离本机管理员或已控制同一 Windows 用户会话的恶意进程。

轮换须按服务端流程，在维护窗口卸载桥接、封存旧 Key、生成新 Key并重新加载，再为相同 URL 更新所有客户端。不要在聊天中发送 Key，也不要覆盖正在使用的服务端 Key 文件。

<a id="build"></a>

## 构建与验证

桌面独立开发需要 Node.js `>=22.22.3`、npm；整个仓库及插件测试需要 Node.js `>=24.9.0`，建议统一使用满足要求的 Node 24。实际运行验收需要 Windows x64。直接依赖固定为 Electron 45.5.0、electron-builder 26.18.0，`package-lock.json` 固定依赖树，构建工具 minimatch 定向锁定为 11.0.9。没有运行时 npm 依赖，不安装 `dsh-pet`。

在 Windows PowerShell 中，将绝对占位路径替换为实际目录：

```powershell
Set-Location 'C:\absolute\path\to\dsh-fish-bridge\apps\desktop'
npm ci
npm test
npm start
npm run dist:win
Compress-Archive -Path 'C:\absolute\path\to\dsh-fish-bridge\apps\desktop\dist\win-unpacked\*' -DestinationPath 'C:\absolute\path\to\dsh-fish-bridge\apps\desktop\dist\Fish-Desktop-0.1.8-win-x64.zip'
Get-FileHash -Algorithm SHA256 'C:\absolute\path\to\dsh-fish-bridge\apps\desktop\dist\Fish-Desktop-0.1.8-win-x64.zip'
```

`dist:win` 生成 `dist/win-unpacked/`，必须整体分发。也可用 `npm run pack:win` 直接生成 ZIP；上传文件名统一为 `Fish-Desktop-0.1.8-win-x64.zip`。**发布 0.1.8 必须核对版本并重新构建**，核对包内版本信息，再从最终 ZIP 生成 `SHA256SUMS`，不能改名复用旧包或旧哈希。

Linux 可跨平台构建 Windows 包，无需 Wine。electron-builder 用跨平台资源编辑器嵌入 `assets/icon.png` 并更新版本；`signExecutable:false` 只禁用签名，不禁用图标编辑。512px 透明角色衍生图标用于 EXE、窗口和托盘，不改变动画原始字节。构建成功不代表 Windows 运行验收。

`npm test` 使用 `node:test` 与模拟 transport，不访问真实服务、不发送真实聊天。覆盖 HTTPS／Key／文本校验、禁止重定向、错误脱敏、事件去重、409 重同步、未知提交不重发、UUID 重启恢复、长回复、密文存储失败、renderer 边界、偏好迁移和窗口编排。静态边界测试不是完整 Electron 渗透测试。

**Windows 实机验收仍待完成**，至少覆盖：启动与 Key 保存／解密、透明动画、跨屏 DPI／拖动／拔屏归位、点击与拖动区分、阅读模式往返与滚动锚点、失焦不收起、中文输入法、未读消除、主题与字号重启保留、长回复滚动、断线后同 UUID 恢复、退出重启、Key 轮换，以及未签名包的系统提示。真实聊天验收由主人决定，发送后会进入鱼的真实经历。

## 窗口与安全实现

`main.cjs` 创建宠物和设置 `BrowserWindow`、固定尺寸透明聊天 `BaseWindow`、可调整大小的不透明阅读 `BaseWindow`。唯一的 `WebContentsView` 在后两者之间重挂载，避免透明可调整窗口出现原生方底，退出时显式关闭其 `webContents`。`src/layout.cjs` 按人物 136×166 可见区域定位；`buildChatShape` 限定聊天命中区，`buildPetShape` 扣除交集，防止透明区域截获点击。人物被完全遮盖时暂时隐藏，移开或收起后无抢焦点恢复；`setShape([])` 的含义是恢复完整矩形，不是空命中区域。

阅读切换在 IPC 前保存文本字符锚点与跟底意图，等目标模式和 viewport 一致后恢复，并抑制切换期间的未读确认。未主动滚动时仍恢复原阅读行；主动滚动或点击“回到最新”后采用新位置。

全部网络请求由主进程发送 Bearer。旧文本路径保留，新版通过 `status.capabilities` 协商 `conversation/*` 会话与 `attachments/*` 二进制接口；附件上传成功为 201、消息提交为 202，图片／文件下载返回原始字节，其余接口返回 JSON。兼容 `submitting | accepted | running | completed | failed | uncertain` 和状态事件的 `idle`。远端错误正文不透传，仅显示固定本地错误代码。

各窗口启用 `nodeIntegration:false`、`contextIsolation:true`、`sandbox:true`，禁用 webview 和开发工具。只加载本地打包页面，CSP 禁止 renderer 网络、内联脚本与远程资源，只允许主进程返回的图片 data URL；阻断导航、新窗口、自动下载和权限请求。附件保存仅由用户手势与主进程原生保存对话框触发。IPC 每次校验主 frame、窗口身份、URL 与输入。renderer 无通用 HTTP、文件、进程或已保存 Key 读取能力；唯一的连接配置 IPC 接收密码输入，提交／关闭后清空，禁用自动填充。

## 素材来源、署名与许可

**客户端代码为 [MIT](LICENSE)，角色素材不是 MIT。** 上游 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 的代码为 MIT，但本项目没有复用其 host/chat/persona/standalone 代码，只从 `dsh-pet@0.4.9` 选择性采用四段未经修改的 640×360 VP9-alpha WebM：

- `assets/webm/东张西望.webm`
- `assets/webm/写代码.webm`
- `assets/webm/原地小憩沉眠.webm`
- `assets/webm/工作状态-思考冒泡.webm`（新增；固定上游提交 `e314a33e09d1ccab5ae9a0186c4919b5e1c686eb`，SHA-256 `b4a36cfa28ea5d7089e362a01972c6e880297c6dcd0d39f1994efd889a3c1be5`）

动画／上游项目作者：**PC2005-cloud**，公开分发必须保留[原项目地址](https://github.com/PC2005-cloud/dsh-pet)。角色原型「溟月」来自[上善无形](https://space.bilibili.com/4456176)，DeepSeek 女仆鲸鱼娘设计来自 [ZipZipPipe](https://space.bilibili.com/4168597)。这是社区二创，**不是 DeepSeek 官方形象**。

角色、动画、角色衍生图标 `assets/icon.png`，以及仓库 `docs/assets/` 下含角色的展示截图，遵循 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)：署名、非商业、相同方式共享。参见[原始形象授权声明](https://www.bilibili.com/opus/1247156596114456581)。图标与展示图由本项目基于该形象制作，裁切、透明化、格式转换或放入界面不使其转为 MIT。

**MIT 代码许可不覆盖上述角色与衍生物，不能将含这些素材的绿色包按纯 MIT 商业化分发。** 修改／衍生和公开页面须保留署名、上游链接及相同方式共享要求；完整声明见 [LICENSE](LICENSE)。
