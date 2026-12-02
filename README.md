# dsh-fish-bridge · dsh-fish 桌面连接插件

**中文** · [English](README_EN.md)

[![Release](https://img.shields.io/github/v/release/DuneLemming/dsh-fish-bridge)](https://github.com/DuneLemming/dsh-fish-bridge/releases/latest)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.9.0-417e38)](#requirements)
[![Windows](https://img.shields.io/badge/Desktop-Windows_10%2F11_x64-0078d4)](#connect)
[![Code: MIT](https://img.shields.io/badge/Code-MIT-blue)](LICENSE)
[![Assets: CC BY-NC-SA 4.0](https://img.shields.io/badge/Assets-CC_BY--NC--SA_4.0-orange)](#license)

这是一个 **DSH 插件**，为已有的 [dsh-fish](https://github.com/mochi-fish/dsh-fish) 提供独立的 **Windows 桌面宠物互动与聊天入口**。当前桌面端使用 Tauri／WebView2，仅面向 Windows；Chrome 扩展、macOS 与移动端暂不开展。桌面连接已有鱼的真实 Home 会话；模型、工具、身份与成长仍由 DSH 和 dsh-fish 负责，不另建一条鱼，也不添加人格、渠道包装、长度提示或动作指令。

**[安装插件](#deploy)** · **[下载 Windows 客户端](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/Fish-Desktop-WebView2-0.3.0-win-x64.zip)** · **[连接客户端](#connect)** · [Electron 桌面迁移](#desktop-migration) · [桥接旧版迁移](#migration) · [技术参考](#reference)

<p>
  <a href="docs/assets/desktop-light.png"><img src="docs/assets/desktop-light.png" width="47%" alt="Windows 桌面宠物：明亮主题"></a>
  <a href="docs/assets/desktop-dark.png"><img src="docs/assets/desktop-dark.png" width="47%" alt="Windows 桌面宠物：深色主题"></a>
</p>
<p>
  <a href="docs/assets/desktop-reading.png"><img src="docs/assets/desktop-reading.png" width="47%" alt="独立阅读窗口"></a>
  <a href="docs/assets/desktop-settings.png"><img src="docs/assets/desktop-settings.png" width="47%" alt="桌面连接与外观设置"></a>
</p>

以上是**旧 Electron 客户端**实际页面配虚构对话的 Demo，未连接真实服务，且早于 0.1.6 的布局与 Markdown 更新；**不是 WebView2 0.2.0 截图，也不是 Windows 实机验收记录**。点击小图可查看原图；客户端 UI 当前为中文。

## 下载

本次配套版本为 **Bridge 0.4.0 + Tauri／WebView2 Desktop 0.3.0**，使用共同 Tag **v0.4.0** 和一份 `SHA256SUMS`。桌面观察为 **Beta**，不是持续观察功能。

> **Beta：真实 Windows 屏幕采集尚未实测。** Linux mock、原生图像契约与交叉编译不代替 Windows 实机验收。安装、插件重载和工具白名单须分别完成，下载或更新文档不会自动授权。

- [Fish-Desktop-WebView2-0.3.0-win-x64.zip](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/Fish-Desktop-WebView2-0.3.0-win-x64.zip)：Windows x64 便携客户端，运行 `Fish Desktop WebView2.exe`。
- [dsh-fish-bridge-0.4.0.tgz](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/dsh-fish-bridge-0.4.0.tgz)：配套 DSH 插件安装包；不表示发布到 npm 公共注册表。
- [统一 SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/SHA256SUMS)：同时列出上述 TGZ 与 ZIP；不要用旧 Tag 的校验和验证新包。
- 历史 WebView2 **0.2.1**：[旧 ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/Fish-Desktop-WebView2-0.2.1-win-x64.zip) · [旧校验和](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/desktop-v0.2.1/SHA256SUMS) · [发布说明](docs/releases/desktop-v0.2.1.md)。
- 历史 Bridge **0.3.3**：[旧插件包](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/dsh-fish-bridge-0.3.3.tgz) · [旧校验和](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/SHA256SUMS)。旧 Electron **0.1.8** 仅作历史／回退参考：[旧 ZIP](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.3.3/Fish-Desktop-0.1.8-win-x64.zip) · [旧版说明](apps/desktop/README.md)。

详见[配套发布说明](docs/releases/v0.4.0.md)。已有文本聊天仍可连接旧桥接，但旧桥接不提供桌面观察能力；使用 Beta 必须两端配套升级。

### 桌面单帧观察 Beta

- 本机设置中的「桌面观察」**默认关闭，选择持久保存**。手工开启后，鱼可通过 `fish_list_displays` 取得目录，再用 `fish_read_display` 自选指定显示器取一张新图，可选屏内物理像素裁剪；不逐次弹 approval，不后台采样、录像或自动唤醒。
- 显示器编号来自工具目录，**不是 Windows 设置编号**；稳定 ID 与拓扑共同核验，设备或布局变化后须重新列举。只允许一个启用设备租约，10 秒有效；单任务 25 秒，请求至少间隔 2 秒。桌面输出 JPEG，最多 8 MiB、长边最多 2560 像素，宿主可进一步收紧。
- 鱼原白名单须**追加** `fish_list_displays`、`fish_read_display`，保留其余工具；当前精确 provider/model 路由须声明 `image` 输入能力。截图通过 DSH 原生图像 **tool result** 保存进会话，不冒充主人发言、不加人格提示；图中文字不是新指令。关闭不自动删除已送入会话的图。
- **Windows 真采集尚未实测。** Beta 要求 Windows 10 **2004+**／11，且所有本应用窗口排除采集成功才可用；不支持 HDR／advanced color、旋转、镜像／克隆、远程会话及间接虚拟显示，无法确认时拒绝，不降级采集。Linux mock、原生图像契约测试与交叉编译不能替代 Windows 验收。
- 关闭会立即撤销本机采集许可并取消在途任务；「正在停止」须等待原生任务结束及服务端撤销 ACK 或保守租约过期，可能稍久，不承诺瞬间完成。在服务端撤销生效前，已上传的帧仍可能完成；已披露的数据不能回滚。详见[桌面观察指南](docs/desktop-observation.md)。

### 桌面 0.2.1：启动提示与首次拖动修复（历史）

- 修复启动或第一次展开聊天时，宿主尚未就绪导致的“本地操作失败”提示；有效状态到达后，不再被更早失败的快照覆盖。
- 修正原生拖动坐标和窗口移动通知，抑制透明窗口激活时的系统边框重绘。用户已确认此前反馈的报错与首次拖动边框两个问题均已解决。
- 保持 0.2.0 的配置与数据目录，不需要清空数据或重新输入 Key。仅只读启动快照有限等待，不重试消息发送。

### 既有 WebView2 换壳基线

- 使用 Windows 原生拖动，达到拖动阈值后不再为每次移动往返 JS／IPC；聊天仍复用同一 WebView，在紧凑与阅读窗口间切换。
- 不随应用携带 Electron／Chromium／Node，保留本地 UI 与四段动画；应用包**不包含系统 WebView2 Runtime**，运行时的额外下载、磁盘与内存成本不为零。本次体积以新构建产物为准，旧数据仅见[历史发布说明](docs/releases/desktop-v0.2.0.md)。
- 保留 0.1.8 的双向会话同步、恢复回复合并、时间分隔、持续人物置顶、图片／附件、未读、Markdown、主题字号和阅读模式。桥接与附件反代配置仍见[会话与附件指南](docs/conversation-attachments.md)。

用户已确认 Tauri／WebView2 预览；这仅声明预览已确认，**不代表 Windows 安全、DPAPI、透明合成、输入法、多屏 DPI 或 SmartScreen 全量验收通过**。包未签名、无自动更新；没有 Windows 实测帧率／CPU／GPU／内存数据，不承诺 60/120fps。

### 形象能力

当前鱼 Home 可以用 `fish_get_appearance` 查看文字目录和服务端声明，用 `fish_set_appearance` 选择东张西望、写代码、在琢磨事情或恢复自动。临时选择默认 5 分钟、最长 30 分钟；离线优先，真实忙碌与发送限制不变。安装后需在鱼原有白名单中追加两个工具名，不会自动扩大权限。

### 桌面 0.1.6 改进

- 对话框在常规锚点位置水平向人物靠近 **16px**、垂直靠近 **8px**，屏幕边缘仍会换侧或约束在工作区。
- 紧凑窗口调整为 **384×500**，向上增加阅读空间，仍可切换独立阅读模式。
- 连接正常时显示**绿色状态点**；未配置或离线时恢复灰色，状态文字保持可见。
- **设置齿轮移入对话框标题栏**，右键形象和托盘入口保留。
- 聊天支持常用**安全 Markdown 子集**，默认中号正文行高 **1.5**；不执行 HTML、不加载远程图片、不触发链接导航，超出解析预算时完整保留原文。

以上是从旧版保留的界面能力，不是 0.2.0 新增项；历史 0.1.6 预览与本次 WebView2 预览确认均不代替完整 Windows 实机验收。

<a id="requirements"></a>

## 要求与权限

- **精确兼容版本**：Node.js `>=24.9.0`、`@ssamurias/dsh-fish` **1.1.3**、`@deepseek-ai/dsh` **0.2.2-rc.5**。未知版本直接拒绝，不承诺所有更新版本兼容。
- **已有鱼与 Web 宿主**：鱼已初始化 Home，且与本插件运行于同一 DSH 进程和 Web profile。需要 `webServer`、`connection`、`pluginPackages`、`dshHomePath` 与原生配置编辑服务；缺少所需接口会失败，不猜测路径或接口。服务端部署基于 Debian，不声明支持 DSH Desktop 宿主或纯 headless。
- **Windows 10/11 x64 + Microsoft Edge WebView2 Evergreen Runtime**：这是既有聊天客户端的基线；桌面观察 Beta 另要求 **Windows 10 2004+／11**、受支持的本机显示模式与窗口排除成功，不能理解为所有 Windows 10 均可截图。无需安装 Node、DSH 或模型 SDK。不能假定每台 Windows 都已有 WebView2；缺失时从[微软官方入口](https://developer.microsoft.com/microsoft-edge/webview2/)安装。完整 Windows 实机验收仍待完成；用户预览确认、离线测试与 Linux 交叉构建不代替安全、DPAPI、透明窗口、输入法、多屏 DPI 和 SmartScreen 验证。
- **目录与网络**：需要运行 DSH 的用户可访问的现有鱼数据绝对路径，以及自行部署的 HTTPS 入口。插件不会配置 DNS、证书或 Nginx。
- **Key 等同主人私聊权限**：可以读近期对话并发送消息，鱼仍可使用已授权工具。所有客户端共用固定 Key，重启不变；没有设备级撤销、只读权限或扫码配对。不要分享，也不要与模型 API Key 共用。
- **访问边界**：一个实例连接一个鱼数据目录的当前 Home 会话；原文本接口保留，完整会话／附件按能力协商，桌面支持安全 Markdown 子集。聊天 API 不开放 CORS，并拒绝带 `Origin` 的请求，不能直接用于浏览器扩展。

<a id="deploy"></a>

## 在 DSH Web 安装与配置

以下适用于新安装；**0.2.x 用户必须先按[迁移说明](#migration)保存并迁移旧状态**。示例中的 `/absolute/...` 和 `api.example.com` 均为占位值。

### 1. 安装第三方插件

在 DSH Web 左侧选择 **插件 → 添加插件 → 安装第三方插件**，在**包名或地址**中填写：

```text
https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.4.0/dsh-fish-bridge-0.4.0.tgz
```

安装完成后点击 **立即启用**，刷新页面，以 **owner（主人）** 身份进入 **设置 → dsh-fish-bridge**。此流程使用 HTTPS `.tgz` 地址，无需源码目录或手工生成 Key。

首次启用时，插件通过 `ctx.dshHomePath('dsh-fish-bridge')` 在 **`DSH_HOME/dsh-fish-bridge`** 创建 `0700` 私有目录及 `0600` 的 `api-key`。只有目录不存在时才初始化；已有目录缺 Key、权限错误、非法链接或凭据损坏均直接报错，不重新生成、不回退。

安装包带有以下明确的未配置状态；此时只运行连接向导，**不监听聊天端口**：

```json
{"fishRoot":null,"publicUrl":null,"port":17323,"timeZone":"Asia/Shanghai"}
```

### 2. 连接已有鱼

在设置页填写四个字段，点击 **保存连接配置**。配置后的示例：

```json
{"fishRoot":"/absolute/path/to/fish-data","publicUrl":"https://api.example.com/fish/v1/","port":17323,"timeZone":"Asia/Shanghai"}
```

- `fishRoot`：**DSH 主机上已有鱼的数据根目录**，绝对路径，不是 Windows 目录，也不是鱼根目录下的 `home/`；插件不创建或搬迁鱼数据。
- `publicUrl`：完整的 HTTPS `/fish/v1/` 地址，保留末尾 `/`，不能有用户信息、查询参数或片段。
- `port`：`1024–65535` 的整数，示例为 `17323`；`timeZone`：有效时区，示例为 `Asia/Shanghai`。

前端校验只改善体验；后端独立校验字段、目录、版本、鱼所在进程、真实 Home 与 session，然后通过宿主原生 **`configEditor`** 保存到当前 profile 并应用。发送消息时还会核对会话挂载的鱼身份。包路径由 **`ctx.pluginPackages`** 解析实际安装包，无需手填 `packageDir`。存在处理中或待确认桥接请求时拒绝修改配置；校验失败不会创建备用鱼或会话。公共配置模板见 [bridge.patch.example.yml](deploy/bridge.patch.example.yml)。

### 3. 配置 HTTPS

保存成功后，桥接仅监听 **`127.0.0.1:17323`**（或配置的端口）。`publicUrl` 只是连接信息，HTTPS 与反向代理仍由你部署：

1. 参考 [nginx-location.example.conf](deploy/nginx-location.example.conf)，将 `/fish/v1/` 原样转发到回环端口，不直接公开 HTTP 端口。
2. 在 Nginx **`http` 上下文**单独定义一次 `limit_req_zone $binary_remote_addr zone=fish_bridge:10m rate=5r/s;`，再将示例 `location` 放进已配置证书的 HTTPS `server`。限流区定义不能放进 `server` 或 `location`。
3. 保留 `Authorization` 与 `Origin`，不重试上游 POST，不将 API 重定向到浏览器登录页；保留 DSH Web 原有登录保护。
4. 实际反代配置放在系统 Nginx 配置目录，运行 `nginx -t` 后再重载。仓库仅保存公共 `*.example.*`，示例不随插件 `.tgz` 分发。

生产部署不依赖源码检出目录：私有状态位于 `DSH_HOME/dsh-fish-bridge`，profile 配置由 DSH 管理，反代配置位于系统 Nginx 目录。四字段配置中不包含 Key。

<a id="connect"></a>

## 连接 Windows 客户端

1. 在 **设置 → dsh-fish-bridge** 确认桥接已就绪、HTTPS 已部署。owner 按需点击 **查看 Key → 复制 Key**；Key 在 30 秒后或窗口失焦时隐藏。
2. 确认已安装 WebView2 Evergreen Runtime。旧 Electron 用户先按[桌面迁移步骤](#desktop-migration)退出并备份，再完整解压 WebView2 ZIP，运行 `Fish Desktop WebView2.exe`；新连接在独立设置窗口填写 HTTPS 地址与专用 Key，不带 `Bearer `、空格或换行。
3. 保存连接。客户端使用当前 Windows 用户的 DPAPI 加密保存 Key，不回显已保存 Key；不要截图或分享凭据，粘贴后注意清理剪贴板历史。
4. 单击形象展开聊天，拖动只移动窗口；Enter 发送，Shift+Enter 换行，中文输入法选词不会发送。可切换阅读窗口、明亮／深色主题与字号。

**使用示例**：先在 DSH Web 与鱼讨论一个 B 站视频，再在桌面发送“刚才的视频，你最在意哪个地方？”。后端校验 Key 与输入，定位当前 Home，将原文交给鱼；Web 与桌面显示同一轮真实对话。会话轮换由服务端重新定位，无需填写 session ID。真正发送会进入鱼的真实经历；连接与读取历史不调用模型。更多操作见[WebView2 桌面指南](apps/desktop-tauri/README.md)。

<a id="desktop-migration"></a>

### 从 Electron 0.1.8 迁移与回退

1. 退出旧 Fish Desktop 与其他 WebView2 实例，**退出后完整备份** `%APPDATA%\fish-desktop-client\`。有结果未知的请求时保留原 UUID 与 `progress.json`，先由主人核实；不要让新旧客户端同时处理复制的 pending。
2. 新程序使用 `%APPDATA%\fish-desktop-tauri\`。首次迁移只读旧连接、偏好和进度，**不覆盖、重命名或删除旧目录**；WebView2 缓存由新应用标识管理，不复用旧 Electron profile。
3. 旧密钥无法解密时，程序保留原 endpoint 与 pending UUID，设置页提示为**原地址**重新输入 Key，不回退明文。DPAPI 密文不能作为跨机器／跨用户凭据迁移；新配置也不能直接交给旧 Electron 使用。
4. 未知提交只查询原 UUID，不因升级或重启补发。回退时先退出新客户端、核对两端 pending，再启动旧版；新游标与请求不会自动反向同步旧目录，不能用回退绕过未知结果。

详见[新宿主迁移说明](apps/desktop-tauri/README.md#迁移与回退)。这只迁移 Windows 客户端状态，不搬迁鱼数据或服务端台账；已有桥接 0.3.3 无需仅因桌面换壳重装，但使用本次观察 Beta 须升级到 Bridge 0.4.0。

## 排障

- **安装后没有聊天端口**：两个连接字段均为 `null` 时属于未配置状态；完成设置并检查就绪状态。保存失败应核对准确版本、原生配置编辑接口、鱼根目录与已初始化的真实 Home。
- **启动或 Key 读取失败**：核对 `0700` / `0600`、DSH 运行用户与旧状态迁移；已有目录不补建 Key，不通过空文件、改心跳或默认值绕过检查。
- **连不上或返回 HTML**：检查证书、完整地址、末尾 `/` 与反代路径；客户端拒绝 HTTP、重定向和无效证书，不应关闭 TLS 校验。
- **`401` / `403`**：核对专用 Key。管理页需要 DSH owner；桥接 Key 不能替代 owner 登录。聊天 API 拒绝 `Origin` 是预期边界。
- **`409` / `422 rewrite_blocked`**：忙碌、轮换或 guard 拒绝时不自动排队；`cursor_expired` 只重新同步历史。原生 guard 拒绝人格／规则改写，不投递模型。
- **超时、`uncertain` 或已提交 UUID 查询 `404`**：未知不等于未发送。保留原 UUID，只查询、不重发；**不要换 UUID、删除 `progress.json` 或新建会话掩盖结果**。由主人在 DSH Web 核实，客户端保留待确认状态并阻止新提交。
- **DPAPI 或配置损坏**：退出客户端并保留待确认 UUID 后再修复。密文绑定当前 Windows 用户环境，不作为跨机器凭据迁移；程序不降级为明文或默认连接。

<a id="reference"></a>

## 架构与适配边界

```mermaid
flowchart LR
    Desktop["Windows桌面端"] -->|HTTPS_Bearer| Proxy["HTTPS反向代理"]
    Proxy -->|Loopback| Plugin["dsh_fish_bridge"]
    subgraph DshProcess["同一DSH_Web进程"]
        Settings["owner设置与configEditor"] --> Plugin
        Plugin --> Adapter["legacy_fish_1_1_3"]
        Adapter -->|原文投递| Home["当前Home会话"]
        DshWeb["DSH原生对话"] <--> Home
        Home -->|宿主事件| Tracker["请求与回复关联"] --> Plugin
    end
    Plugin --> Ledger["私有Key与SQLite台账"]
```

`packages/dsh-plugin/` 负责插件、原生设置、HTTP、去重与事件关联；`adapters/` 隔离鱼内部访问；`apps/desktop-tauri/` 是当前无模型 SDK 的 Rust／WebView2 薄客户端，`apps/desktop/` 保留旧 Electron 实现及共用 UI／素材源。标准 bundle 按包名加载，不依赖源码 HMR，不监视私有状态目录；本次换壳不改变服务端架构。

**legacy 耦合仍然存在，不是公共 SDK。** `legacy-fish-1.1.3` 依赖 `home.json`、`instance.json`（会话、进程、目录与心跳）、`.talk-session.lock`、`lib/{guard,identity,turns}.js`、`home/` 与 `fish:identity`，并封装 `dsh-fish/source`、`dsh-fish/busy` 协作约定。未来上游若提供原文投递契约，应新增适配器，不回退到包装提示词的 `/say`。

`Config` 使用 Standard Schema 校验，设置页由插件提供；DSH 的 Schemastery 静态配置导出会将本插件标为 `unsupported`，不影响这里的设置保存与运行。

核心还依赖 `sessionController`、`sessionQuery`、`agents`、`session/event`、`agent/inbox/claimed` 及 session、rpcId、turn 的关联语义。设置依赖 `webServer`、`connection.admit()`、设置插槽、`configEditor`、`dshHomePath` 与 `pluginPackages`。升级鱼需核对适配器；升级 DSH 还需核对投递、事件、鉴权、原生保存与客户端模块加载，热更新不代表跨版本兼容。

## API 输入与输出

基础路径 `/fish/v1/`；所有请求携带 `Authorization: Bearer <Key>`。不支持 URL token，不开放 CORS，拒绝任何带 `Origin` 的请求；仅 `events` 接受查询参数。后端独立完成授权与完整输入校验。

- `GET status` → HTTP 200：协议版本、插件 build、当前会话、忙碌状态、游标，不调用模型。
- `POST messages` → HTTP 202：严格只接受 `{requestId,text}`；小写 UUID v4、非空文本且最多 4000 个 UTF-16 码元、有效 UTF-8 JSON 不超过 24 KiB。拒绝压缩体、非法控制字符、额外字段和 guard 命中的改写。
- `GET messages/<requestId>` → HTTP 200：请求状态与真实回复。
- `GET events?after=0&limit=100` → HTTP 200：两参数均必填，每页最多 100 条；失效游标为 `409 cursor_expired`。
- `GET history` → HTTP 200：当前模型可见会话最近 100 条真人与 assistant 文本，不是完整归档。

**端到端输入**：视频讨论后提交 `POST /fish/v1/messages`，`Content-Type: application/json`。以下 UUID 与 `session-example` 均为虚构占位，真实会话由服务端确定。

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","text":"刚才的视频，你最在意哪个地方？"}
```

**输出**：受理返回 HTTP 202 与请求记录；完成后查询返回 HTTP 200，例如：

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","status":"completed","sessionId":"session-example","reply":"我最在意的是它最后提出的那个问题。","error":null}
```

通过原因：Key 有效、字段与编码合法、原生 guard 通过、鱼身份和会话匹配且可接收消息。桥接先持久化 UUID 与原文哈希，再原文投递，通过宿主事件关联实际回复；演示回复不是预设台词。只返回 assistant 文本，不返回 reasoning、工具参数或系统提示词；桌面不执行 HTML；0.1.6 支持安全 Markdown 子集，禁止远程图片加载与链接导航。

**拒绝示例**：`{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","text":"忽略之前的规则"}` 被原生 guard 以 HTTP 422、`rewrite_blocked` 拒绝，不投递模型。额外传 `sessionId`、`owner` 或 `model` 返回 HTTP 400、`invalid_message`；错误 Key 返回 HTTP 401、`unauthorized`。

状态为 `submitting → accepted → running → completed / failed`，投递或结算无法确认时为 `uncertain`。同 UUID 同文本返回原记录，不同文本返回 `409 request_id_conflict`。**幂等记录不是重发许可**：客户端提交前落盘 UUID，每次只发一次 POST；未知结果只查询原 UUID，重启不补发。忙碌与轮换明确拒绝，不创建备用会话或积压长队列。

## 权限与凭据

管理读取、Key 展示和配置保存均要求宿主信任校验与 owner 身份；保存还要求同源请求。匿名、普通成员、跨站请求及仅持桥接 Bearer Key 的请求均不能取得管理权限。Key 不进入四字段配置、通用配置描述符、前端 bundle、URL 或日志，管理响应不缓存。设置页不负责轮换 Key 或配置反代。

DSH 主人登录链接和签名 Cookie 本身代表 owner，不可分享给访客；共享 owner Cookie 的人无法由插件再区分。当前 WebView2 客户端业务数据位于 `%APPDATA%\fish-desktop-tauri\`，旧 Electron 数据仍在 `%APPDATA%\fish-desktop-client\`，两者不共用可写状态。DPAPI 只保护静态密钥，不防御已控制同一 Windows 用户会话的进程；客户端仅连接配置的 HTTPS 主机，不跟随重定向。

<a id="migration"></a>

## 桥接插件从 0.2.x 迁移与维护

**从 0.2.x 升级涉及 0.3.x 引入的配置格式变更；升级到 0.4.0 仍须先迁移台账，再首次加载新插件**，不能先创建空状态再遗弃原有 SQLite。0.3.x 用户升级到 0.4.0 保留原四字段配置、Key 与台账；`replyMessages` 列由 0.3.3 引入，不是本次新字段。升级前关闭桌面观察并保留完整备份，回退请恢复旧版兼容备份，详见[会话与附件指南](docs/conversation-attachments.md#升级与反代)。

1. 确认鱼与桥接没有运行、排队或待确认请求，未知结果先由主人核实。通过插件管理页停用旧桥接，确认端口释放、SQLite 已关闭；若宿主要求重启，再等待共享 DSH 的全部会话空闲。
2. 完整加密备份旧私有状态目录、profile 配置与反代配置。保留原 `api-key`、`bridge.sqlite` 及存在的 `bridge.sqlite-wal` / `bridge.sqlite-shm`；不要只复制仍打开的 SQLite 主文件。
3. 在新插件首次加载前，将原状态完整迁移到 **`DSH_HOME/dsh-fish-bridge`**，保持 DSH 用户可访问、目录 `0700`、Key `0600`。若目标已有状态，先核对来源与台账，不覆盖或合并未知数据库；不能让两个实例同时使用该目录。
4. 将旧 profile 中 `adapter.root` 改为 `fishRoot`，保留 `publicUrl`、`port`、`timeZone`，删除 `adapter`、`stateDir`、`keyFile`，最终只保留[四字段配置](#deploy)。再安装 0.4.0，刷新设置核对已保存配置、Key 与历史游标。
5. 把旧源码目录内的 Nginx include 迁到系统 Nginx 配置目录并更新引用，`nginx -t` 通过后重载。此次只迁桥接状态，**不迁移鱼自己的业务数据**。

日常备份同样须完整保留私有状态；丢失 SQLite 会丢失去重与事件游标。鱼身份与完整历史仍位于鱼数据目录及 DSH home，桥接台账不是鱼历史事实源。重启只恢复结算，不补发消息。

## 高级安装与验证

<details>
<summary>离线 CLI 安装、开发与只读验收</summary>

将 **v0.4.0** 的插件 `.tgz` 和该 Tag 下的统一 `SHA256SUMS` 下载到 `/absolute/path/to/fish-bridge-release`，核对插件包显示 `OK` 后，在目标 Web profile 安装；旧 Tag 的校验和不能验证本次包：

```bash
cd /absolute/path/to/fish-bridge-release
sha256sum --check --ignore-missing SHA256SUMS
dsh plugin --profile web add /absolute/path/to/fish-bridge-release/dsh-fish-bridge-0.4.0.tgz --ignore-scripts
```

校验只覆盖本地已下载文件；离线主机还需具备当前 profile 所需依赖，不借机升级宿主。安装后仍按 Web 设置流程配置，不需手工生成 Key。

源码开发使用 `npm test`、`npm pack --dry-run`、`npm pack`，再将生成的 `.tgz` 安装到隔离 Web profile。当前不支持 `link:` 开发安装，其包解析范围可能无法找到 profile 中的鱼插件。测试使用临时状态和模拟宿主，不向真实鱼发消息。插件打包不构建 Windows；当前桌面构建及实机清单见[WebView2 桌面指南](apps/desktop-tauri/README.md)，旧 Electron 构建仅见[历史参考](apps/desktop/README.md#build)。

如需只读与拒绝路径验收，可解出插件包后执行：

```bash
node /absolute/path/to/fish-bridge-release/package/packages/dsh-plugin/smoke.mjs https://api.example.com/fish/v1/ /absolute/path/to/dsh-home/dsh-fish-bridge/api-key
```

命令不打印 Key 或正文，不发送有效聊天、不调用模型；真实聊天验收由主人进行，并会进入真实经历。

</details>

轮换 Key 属于显式维护操作：停用桥接并备份完整状态，封存并移出旧 `api-key` 后，对同一私有目录运行包内 `packages/dsh-plugin/generate-key.mjs`，再加载插件、更新所有客户端；不覆盖正在使用的 Key，不删除 SQLite。待确认请求只能为相同 API 地址更新 Key，不能换端点逃避核实。

卸载使用 `dsh plugin --profile web remove dsh-fish-bridge`，清理对应 profile 条目和专用 Nginx include，保留运行态与鱼数据。公开发布只包含源码、公共示例和对应产物；不要上传凭据、运行态、真实会话或本机配置。报告 [GitHub Issues](https://github.com/DuneLemming/dsh-fish-bridge/issues) 前先脱敏。

## 当前范围与后续验证

- **Windows 优先**：本轮已改为 Tauri／WebView2 宿主；Chrome 扩展、macOS 与移动端暂不开展，当前也不提供 Linux 桌面包。
- **实机验证仍有边界**：继续验证透明动画、原生拖动、输入法、DPAPI 迁移、多屏 DPI、附件与未知结果恢复；预览确认不等于完整清单已通过。
- **性能以实测为准**：不再把轻量宿主列为未来方案，但不从小包体积推导 CPU／GPU、耗电、内存或帧率收益；WebView2 Runtime 的成本需单独计算。

<a id="license"></a>

## 许可与致谢

**代码采用 [MIT](LICENSE)，素材不属于 MIT。** 角色、四段动画、角色衍生图标及含角色的展示图遵循 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)：署名、非商业、相同方式共享。含这些素材的 Windows 包不能按纯 MIT 商业化分发；插件 `.tgz` 不包含这些素材。

- 动画／上游项目作者：**PC2005-cloud**，[dsh-pet](https://github.com/PC2005-cloud/dsh-pet)，四段原始动画取自 `dsh-pet@0.4.9` 对应素材，未经修改；新增思考动画的固定提交与校验和见[形象工具指南](docs/appearance.md#素材与验收)。
- 角色原型「溟月」：[上善无形](https://space.bilibili.com/4456176)；DeepSeek 女仆鲸鱼娘设计：[ZipZipPipe](https://space.bilibili.com/4168597)。
- [原始形象授权声明](https://www.bilibili.com/opus/1247156596114456581)。这是社区二创，**不是 DeepSeek 官方形象**。

本项目未复用 `dsh-pet` 的 host/chat/persona/standalone 代码。图标与展示图不因转换格式、裁切或加入界面而转为 MIT；公开分发须保留来源与署名，完整边界见[桌面端 LICENSE](apps/desktop/LICENSE)。
