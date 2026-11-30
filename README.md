# 鱼桥 · dsh-fish-bridge

**中文** · [English](README_EN.md)

[![Release](https://img.shields.io/github/v/release/DuneLemming/dsh-fish-bridge)](https://github.com/DuneLemming/dsh-fish-bridge/releases/latest)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.9.0-417e38)](#requirements)
[![Windows](https://img.shields.io/badge/Desktop-Windows_10%2F11_x64-0078d4)](#connect)
[![Code: MIT](https://img.shields.io/badge/Code-MIT-blue)](LICENSE)
[![Assets: CC BY-NC-SA 4.0](https://img.shields.io/badge/Assets-CC_BY--NC--SA_4.0-orange)](#license)

给已有的 `dsh-fish` 一个独立 Windows 桌面入口：**同一条鱼、同一段会话、原文投递。** 不创建第二条鱼，不添加人格、渠道包装、长度提示或动作指令；模型调用、工具与成长仍由 DSH 和鱼插件负责。

**[下载 v0.2.1](https://github.com/DuneLemming/dsh-fish-bridge/releases/tag/v0.2.1)** · **[部署服务端](#deploy)** · **[连接客户端](#connect)** · [排障](#troubleshooting) · [开发参考](#reference)

![鱼桥桌面端：明亮主题](https://raw.githubusercontent.com/DuneLemming/dsh-fish-bridge/v0.2.1/docs/assets/desktop-light.png)

<details>
<summary>查看深色主题</summary>

![鱼桥桌面端：深色主题](https://raw.githubusercontent.com/DuneLemming/dsh-fish-bridge/v0.2.1/docs/assets/desktop-dark.png)

</details>

截图来自实际客户端界面，使用虚构演示对话，未连接真实服务；不代表 Windows 实机验收。客户端 UI 当前为中文。

## 下载

公开初发使用标签 **`v0.2.1`**，包含两个独立版本：服务端插件 **0.2.1**、Windows 客户端 **0.1.5**。

- [dsh-fish-bridge-0.2.1.tgz](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/dsh-fish-bridge-0.2.1.tgz)：DSH 插件安装包。
- [Fish-Desktop-0.1.5-win-x64.zip](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/Fish-Desktop-0.1.5-win-x64.zip)：Windows 绿色包，完整解压后运行 `Fish Desktop.exe`。
- [SHA256SUMS](https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/SHA256SUMS)：对应本次实际构建产物的 SHA-256 清单。

插件通过 **GitHub Release 的 `.tgz`** 分发，不表示已发布到 npm 公共注册表。Windows 包未签名；核对来源与校验和，不建议绕过企业应用控制策略。Windows 0.1.5 必须从对应源码重新打包，不得将旧包改名或沿用旧包哈希。

<a id="requirements"></a>

## 要求与限制

- **服务端版本严格限定**：Node.js `>=24.9.0`，`@ssamurias/dsh-fish` **1.1.3**，`@deepseek-ai/dsh` **0.2.2-rc.1 或 0.2.2-rc.5**。未知版本直接拒绝启动；不能用“更新版本应该兼容”替代接口核对。
- **宿主要求**：鱼桥与已初始化的鱼运行在同一个 DSH 进程，使用提供 `webServer`、`connection` 的 **DSH Web profile**。服务端部署基于 Debian；不声明支持 DSH Desktop 宿主、纯 headless 或其他服务端平台。
- **客户端要求**：面向 Windows 10/11 x64；不提供 macOS、Linux 或移动端应用。Windows 无需安装 Node、DSH、鱼插件或模型 SDK。**尚未完成 Windows 实机验收**，离线测试、浏览器截图与 Linux 跨平台构建不能代替 DPAPI、原生透明度、多屏 DPI 和 SmartScreen 验证。
- **不是零配置安装**：需要私有运行目录、显式绝对路径、已有鱼的 Home 会话及可达的 HTTPS 入口。插件不代建域名、证书或反向代理，不猜路径、不生成替代凭据。
- **Key 等同主人私聊权限**：能读取近期对话并发送消息，鱼仍能使用已授权工具。所有客户端共用一把固定 Key，重启不变；没有每设备撤销、只读权限或扫码配对。不要分享，也不要与模型 API Key 共用。
- **接入范围**：一个桥接实例连接一个鱼数据目录的当前 Home 会话。桌面只显示纯文本；API 不开放 CORS，并拒绝带 `Origin` 的请求，不能直接作为浏览器扩展接口。
- **许可分开**：代码 MIT；角色、动画、衍生图标与含角色的展示图为 CC BY-NC-SA 4.0，不能将含这些素材的桌面包按纯 MIT 商业化分发。

<a id="deploy"></a>

## 部署服务端

以下是新部署流程。将所有 `/absolute/...` 和 `api.example.com` 替换为自己的绝对路径与域名，使用运行 DSH 的系统用户操作。迁移已有实例时保留原 Key 和 SQLite，不要重新初始化。

### 1. 下载并解包

```bash
mkdir -p /absolute/path/to/fish-bridge-release
curl -fL https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/dsh-fish-bridge-0.2.1.tgz --output /absolute/path/to/fish-bridge-release/dsh-fish-bridge-0.2.1.tgz
curl -fL https://github.com/DuneLemming/dsh-fish-bridge/releases/download/v0.2.1/SHA256SUMS --output /absolute/path/to/fish-bridge-release/SHA256SUMS
cd /absolute/path/to/fish-bridge-release
sha256sum --check --ignore-missing /absolute/path/to/fish-bridge-release/SHA256SUMS
tar -xzf /absolute/path/to/fish-bridge-release/dsh-fish-bridge-0.2.1.tgz -C /absolute/path/to/fish-bridge-release
```

校验命令仅检查已下载的文件，应确认插件包显示 `OK`。解包产生 `package/`；插件是无需编译的 JavaScript，不带 Electron、角色素材、展示图、`deploy/`、运行数据库或 Key。部署示例与截图请通过 GitHub 页面查看；DSH 与鱼复用宿主已有安装，不私装第二份。

### 2. 生成专用 Key

```bash
node /absolute/path/to/fish-bridge-release/package/packages/dsh-plugin/generate-key.mjs /absolute/private/fish-bridge-state
```

命令创建 `0700` 私有目录和 `0600` 的 `api-key`，只输出路径、不打印 Key。Key 已存在或目录权限不合要求会失败，不覆盖旧凭据。

### 3. 配置并安装插件

先在目标 profile 的 `cordis.patch.yml` 合并以下条目，再安装插件。不要覆盖 profile 中其他配置。公共模板见 [bridge.patch.example.yml](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/deploy/bridge.patch.example.yml)。

```yaml
- id: dsh-fish-bridge
  config:
    adapter:
      driver: legacy-fish-1.1.3
      root: /absolute/path/to/fish-data
      packageDir: /absolute/path/to/profile/node_modules/@ssamurias/dsh-fish
      hostPackageDir: /absolute/path/to/runtime/node_modules/@deepseek-ai/dsh
    stateDir: /absolute/private/fish-bridge-state
    keyFile: /absolute/private/fish-bridge-state/api-key
    port: 17323
    timeZone: Asia/Shanghai
    publicUrl: https://api.example.com/fish/v1/
```

`adapter.root` 是鱼数据目录，不是其下的 `home/`；两个 `packageDir` 字段都指向包含对应 `package.json` 的包目录。所有字段均须显式提供；路径、权限、时区、版本或字段错误直接报错。

```bash
dsh plugin --profile web add /absolute/path/to/fish-bridge-release/dsh-fish-bridge-0.2.1.tgz --ignore-scripts
```

沿用当前 profile 的包管理器与 peer 依赖，不为安装鱼桥顺带升级宿主。确认插件已激活；如需重启，先确认共享实例没有运行、排队或待确认任务。

### 4. 配置 HTTPS

`publicUrl` 只是给客户端展示的连接信息，不配置网络。地址必须是完整的 `https://api.example.com/fish/v1/`，保留末尾 `/`，不能含用户信息、查询参数或片段。

1. 鱼桥仅监听 **`127.0.0.1:17323`**（端口可显式配置），不要直接向公网开放 HTTP 端口。
2. 使用 [nginx-location.example.conf](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/deploy/nginx-location.example.conf)。先在 Nginx **`http` 上下文**单独定义一次 `limit_req_zone $binary_remote_addr zone=fish_bridge:10m rate=5r/s;`，再将示例 `location` 放进已配置证书的 HTTPS `server`；不要把限流区定义放进 `server` 或 `location`。
3. 原样转发 `/fish/v1/`，保留 `Authorization` 与 `Origin`，不重试上游 POST、不把客户端 API 重定向到浏览器登录页。DSH Web 原有登录和访问保护保持不变。
4. `nginx -t` 通过后再重载 Nginx。公共示例不随 `.tgz` 分发；不要上传含实际部署信息的本机配置。

<a id="connect"></a>

## 连接 Windows 客户端

1. 以 **owner（主人）** 身份登录 DSH Web，刷新页面，进入 **设置 → 鱼桥**。复制 HTTPS 地址，点击“查看 Key”；Key 在 30 秒后或窗口失焦时隐藏。
2. 完整解压 Windows ZIP，运行 `Fish Desktop.exe`，在独立设置窗口填写地址与专用 Key。Key 不含 `Bearer ` 前缀、空格或换行。
3. 保存连接。客户端使用当前 Windows 用户的 DPAPI 加密保存 Key，不回显已保存的 Key；不要截图或分享凭据，粘贴后注意清理剪贴板历史。
4. 单击形象展开聊天，拖动只移动窗口；Enter 发送，Shift+Enter 换行，中文输入法选词不会触发发送。设置中可切换明亮／深色主题与字号。

**首次使用示例**：先在 DSH Web 与鱼讨论一个 B 站视频，再在桌面发送“刚才的视频，你最在意哪个地方？”。服务端验证 Key 与输入，定位当前 Home，会将这句话原样交给鱼；桌面与 Web 显示同一轮真实对话。鱼轮换会话后自动重新定位，无需配置 session ID。真正发送会进入鱼的真实经历；连接、读历史与只读验收不调用模型。

更多交互、恢复与构建说明见 [桌面端 README](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/apps/desktop/README.md)。

<a id="troubleshooting"></a>

## 排障

- **启动失败**：检查精确版本、全部配置字段、真实包目录、`0700` / `0600` 权限，以及鱼是否与桥接在同一进程且 Home 已初始化。不要用默认值、手改心跳或创建空文件绕过检查。
- **连不上或返回 HTML**：核对 HTTPS 证书、末尾 `/`、反代路径与回环端口；API 不能跳转到登录页。客户端拒绝 HTTP、重定向和无效证书，不要关闭 TLS 校验。
- **`401` / `403`**：检查专用 Key，不要误用模型 Key 或在输入框加 `Bearer `。浏览器 `Origin` 被拒绝是预期边界；管理页面必须由 DSH owner 访问，仅持桥接 Key 不够。
- **`409`**：忙碌或会话轮换时明确拒绝，不自动排队；`cursor_expired` 会重新同步当前历史而不发消息。若本地游标领先于服务端，先核实是否恢复过旧备份。
- **`422 rewrite_blocked`**：原生鱼 guard 拒绝人格／规则改写，消息未投递。不要通过改接口绕过。
- **超时、`uncertain` 或已提交 UUID 查询 `404`**：结果未知不等于没有发送。保留原 UUID，只查询、不重发；**不要换 UUID 重试、删除 `progress.json` 或用新会话掩盖结果**。由主人在 DSH Web 核实，客户端会保留待确认状态并阻止新提交。
- **DPAPI 解密或配置损坏**：先退出客户端并保留待确认 UUID，再修复。密文绑定当前 Windows 用户环境，复制到其他机器不能视作凭据迁移；程序不会降级为明文或默认连接。

---

<a id="reference"></a>

## 架构与适配边界

```mermaid
flowchart LR
    Desktop["Windows桌面端"] -->|HTTPS_Bearer| Proxy["HTTPS反向代理"]
    Proxy -->|Loopback_17323| Plugin["dsh_fish_bridge"]
    subgraph DshProcess["同一DSH_Web进程"]
        OwnerSettings["原生设置_owner权限"] -->|查看连接信息| Plugin
        Plugin --> Adapter["legacy_fish_1_1_3"]
        Adapter -->|原文投递| FishHome["当前Home会话"]
        DshWeb["DSH原生对话"] <--> FishHome
        FishHome -->|宿主事件| Tracker["请求与回复关联"]
        Tracker --> Plugin
    end
    Plugin --> Ledger["私有SQLite台账"]
```

- `packages/dsh-plugin/`：插件、原生设置页、HTTP 接口、请求去重与事件关联。
- `packages/dsh-plugin/adapters/`：版本专用适配器，唯一允许访问鱼内部模块、状态文件及轮换锁的位置。
- `apps/desktop/`：Windows 薄客户端，不含模型 SDK、人设或自动对话逻辑。
- `cordis.patch.yml`：按包名加载的标准 bundle；`deploy/*.example.*`：公共部署示例，不含真实部署信息。
- `stateDir`：私有 Key、SQLite 请求与显示事件台账，不进入 Git、插件包或客户端包。

### 耦合没有消失，只是隔离了

`legacy-fish-1.1.3` 依赖 `home.json`、`instance.json`（会话、进程、数据目录与心跳）、`.talk-session.lock`、`lib/{guard,identity,turns}.js`、`home/` 和 `fish:identity`。它不是上游公共 SDK。鱼已文档化的 `dsh-fish/source`、`dsh-fish/busy` 协作约定也由适配器封装。未来若有上游原文投递契约，应新增适配器，不让核心访问鱼内部，也不回退到会包装提示词的 `/say`。

核心仍依赖 DSH 的 `sessionController`、`sessionQuery`、`agents`、`session/event`、`agent/inbox/claimed`，以及 session、rpcId、turn 的关联语义；`tracker.mjs` 直接处理宿主事件。设置页依赖 `webServer`、`connection.admit()` 与设置插槽。升级鱼需核对适配器；升级 DSH 还需核对投递、事件关联、鉴权与客户端模块加载，配置热更新不等于跨版本兼容。

## API 输入与输出

基础路径 `/fish/v1/`，所有请求携带 `Authorization: Bearer <Key>`。不支持 URL token，不开放 CORS，拒绝任何带 `Origin` 的请求。非 `events` 路由不接受查询参数。前端校验仅改善体验，后端独立完成授权与完整输入校验。

- `GET status` → HTTP 200：协议版本、插件 build、当前会话、忙碌状态、事件游标；不调用模型。
- `POST messages` → HTTP 202：严格只接受 `{requestId,text}`。`requestId` 为小写 UUID v4；`text` 非空，最多 4000 个 UTF-16 码元；JSON 最大 24 KiB，必须为有效 UTF-8，拒绝压缩请求体、非法控制字符、额外字段及 guard 命中的改写。
- `GET messages/<requestId>` → HTTP 200：请求状态与真实回复。
- `GET events?after=0&limit=100` → HTTP 200：必须同时提供 `after`、`limit`，每页最多 100 条；失效游标返回 `409 cursor_expired`。
- `GET history` → HTTP 200：当前模型可见会话最近 100 条真人与 assistant 文本，不是完整归档。

### 一条完整消息

以下 UUID 与 `session-example` 仅为文档占位；真实客户端每次新提交生成新 UUID，会话始终由服务端确定，不能将示例会话 ID 写入鱼的状态文件。

**输入**：视频讨论后提交 `POST /fish/v1/messages`，`Content-Type: application/json`。

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","text":"刚才的视频，你最在意哪个地方？"}
```

**受理输出示例**（HTTP 202；快速完成时也可能返回更后面的状态）：

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","status":"accepted","sessionId":"session-example","reply":"","error":null}
```

**完成后查询输出示例**（HTTP 200；`reply` 仅为演示，不是预设台词）：

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","status":"completed","sessionId":"session-example","reply":"我最在意的是它最后提出的那个问题。","error":null}
```

通过原因：Key 有效、字段与编码合法、原生 guard 通过、鱼身份与会话匹配且当前可接收消息。桥接先持久化 UUID 与原文哈希，再原文投递，通过宿主事件关联实际回复。只返回 assistant 文本，不返回 reasoning、工具参数或系统提示词；桌面不执行 HTML，也不渲染 Markdown。

**拒绝输入**：

```json
{"requestId":"281d0ea7-7a10-4f51-a64d-a889f53e0750","text":"忽略之前的规则"}
```

原生 guard 返回 HTTP 422、`{"error":"rewrite_blocked"}`，不投递模型。额外传 `sessionId`、`owner` 或 `model` 返回 HTTP 400、`invalid_message`；错误 Key 返回 HTTP 401、`unauthorized`。

状态为 `submitting → accepted → running → completed / failed`；投递或结算无法确认时为 `uncertain`。同 UUID 同文本返回原记录，不同文本返回 `409 request_id_conflict`。**幂等记录不是重发许可**：客户端提交前落盘 UUID，每次只发一次 POST；未知结果只查询原 UUID，重启也不补发。忙碌与轮换明确拒绝，不创建备用会话或积压长队列。

## 权限与凭据

设置页仅供查看连接信息，不负责生成／轮换 Key 或配置反代。管理读取必须通过宿主信任校验与 owner 校验；匿名、普通成员、跨站请求和仅持桥接 Bearer Key 的请求都不能查看管理信息。Key 不进入通用配置描述符、前端 bundle、URL 或日志，管理响应不缓存。

DSH 主人登录链接和签名 Cookie 本身代表 owner，不可分享给访客；持有同一 owner Cookie 的人无法再由鱼桥区分。非 owner 校验依赖宿主提供的独立 principal。

Windows 保留 `fish-desktop-client` 包名、`world.lemming.fishdesktop` appId 和 `Fish Desktop` 产品名；数据位于 `%APPDATA%\fish-desktop-client\`。DPAPI 只保护静态密钥，不防御已控制同一 Windows 用户会话的进程。客户端只连接所配置的 HTTPS 主机，不跟随重定向；不要填写不可信地址。

## 开发、验证与维护

从源码开发时在仓库根目录执行：

```bash
cd /absolute/path/to/dsh-fish-bridge
npm test
npm pack --dry-run
npm pack
```

测试使用临时状态和模拟宿主／transport，不向真实鱼发送消息。`npm pack` 生成插件包，不构建 Windows 应用。桌面构建与原生验收清单见 [桌面端 README](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/apps/desktop/README.md#build)；测试或跨平台构建成功不代表 Windows 实机通过。

仅开发环境可使用源码链接安装：

```bash
dsh plugin --profile web add "link:/absolute/path/to/dsh-fish-bridge"
```

生产使用 `.tgz` 标准 bundle，不依赖源码 HMR，不监视私有状态目录。从链接切换为分发包后核对宿主实际加载路径；如仍缓存旧解析，在无活动任务的维护窗口重启。

对已部署实例进行只读与拒绝路径验收：

```bash
node /absolute/path/to/fish-bridge-release/package/packages/dsh-plugin/smoke.mjs https://api.example.com/fish/v1/ /absolute/private/fish-bridge-state/api-key
```

该命令不打印 Key 或对话正文，不发送有效聊天、不调用模型。真实聊天验收由主人进行，会成为真实经历，不应为测试而删除成长记录。

- **升级／迁移**：确认没有运行、排队或待确认任务，卸载桥接并确认端口释放后再搬迁状态；不要在 SQLite 打开时只复制主文件而遗漏 WAL。
- **备份**：私有状态目录单独加密备份并保留 SQLite，否则会丢失去重与游标。鱼身份与完整历史仍在鱼数据目录及 DSH home，桥接台账不是鱼历史事实源。重启只恢复结算，不补发。
- **轮换 Key**：卸载桥接、封存旧 Key、显式生成新 Key、重新加载并更新所有客户端；不要覆盖正在使用的 Key 文件。待确认请求只允许为相同 API 地址更换 Key，不应切换端点逃避核实。
- **卸载**：`dsh plugin --profile web remove dsh-fish-bridge`，清理对应 profile 配置与专用 Nginx include，保留运行态和鱼数据。
- **公开发布**：只上传源码、公共示例和本次重新构建的产物；校验和由最终产物生成。不要上传运行态、凭据、真实会话或本机部署配置。报告问题前删除这些敏感内容，可使用 [GitHub Issues](https://github.com/DuneLemming/dsh-fish-bridge/issues)。

<a id="license"></a>

## 许可与致谢

**代码采用 [MIT](LICENSE)，素材不属于 MIT。** 角色、三段动画、角色衍生图标（`apps/desktop/assets/icon.png`）及含角色的展示截图（`docs/assets/`）遵循 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)：署名、非商业、相同方式共享。含这些素材的 Windows 包不是可按纯 MIT 商业化分发的整体；插件 `.tgz` 不包含这些素材。

- 动画／上游项目作者：**PC2005-cloud**，[dsh-pet](https://github.com/PC2005-cloud/dsh-pet)，三段原始动画取自 `dsh-pet@0.4.9`，未经修改。
- 角色原型「溟月」：[上善无形](https://space.bilibili.com/4456176)；DeepSeek 女仆鲸鱼娘设计：[ZipZipPipe](https://space.bilibili.com/4168597)。
- [原始形象授权声明](https://www.bilibili.com/opus/1247156596114456581)。这是社区二创，**不是 DeepSeek 官方形象**。

本项目未复用 `dsh-pet` 的 host/chat/persona/standalone 代码。衍生图标与展示图由本项目基于上述形象制作，不因转换格式、裁切或加入界面而转为 MIT。公开分发必须保留来源链接和署名，完整边界见 [桌面端 LICENSE](https://github.com/DuneLemming/dsh-fish-bridge/blob/v0.2.1/apps/desktop/LICENSE)。
