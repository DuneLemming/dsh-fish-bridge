# 完整会话与附件

版本：桥接 **0.3.3**、桌面 **0.1.8**。两端需配套升级；附件上传还需更新对应反代配置。发布经过自动测试、原生 DSH 附件服务隔离测试及两端 HTTP 联调；Windows 实机验收仍待完成。

## 用户可见变化

- 在 DSH Web 发出的真实人类消息也进入桌面实时消息流，包含纯图片／附件消息。按消息 ID 去重，桌面本地回显在服务端确认后替换为规范消息，不重复显示。
- 移除“请求查询原文”折叠区。底层 UUID 查询仍用于断线恢复；缺失回复按规范消息 ID 合并回聊天，保留原顺序，不重复展示完整回答。
- 第一条有时间的消息、跨本地日期、相邻消息间隔至少 5 分钟时显示时间分隔。当天标注“今天”并显示时间，昨天标注“昨天”，其他日期显示日期与时间。旧消息没有时间则不编造。
- 人物始终保持置顶，不再因打开设置而取消。设置仅临时降低紧凑聊天层级；阅读窗口保持普通窗口。操作系统安全桌面、独占全屏或其他更高层级窗口仍需 Windows 实机验证。
- 可通过选择按钮、粘贴图片或拖放文件添加附件；发送前可移除，纯附件允许发送。草稿显示文件名／大小，图片有可用缩略图；历史图片点击时才读取，图片与文件均可主动保存。

## 与 DSH 原生发送一致的部分

桥接复用 DSH 的 `fileUploads.uploadStream` / `uploadImageStream`、原生 receipt 和 `sessionController.prompt`：

- 图片由宿主检查、归一化、保存，进入模型图片输入；PNG/JPEG/WebP/GIF 及图片限制由宿主决定。
- 其他文件保留原始字节，通过 DSH 原生文件引用进入同一 Home 会话，模型按需用文件工具读取。
- 不把文件内容拼进聊天文本，不上传到外部图床，不提供任意服务器路径或附件 ID 的读取。
- 文件是否能被理解仍取决于模型能力和鱼已授权工具。它不会自动赋予 PDF/Office 解析工具；不支持图片的模型会明确拒绝图片消息。

## 传输和安全边界

桌面桥接每次最多 **5 个附件、原始字节合计 25 MiB**，单文件也不超过 25 MiB。图片还受宿主的单图、图片数量和总字节上限约束。这是桥接传输的限制，不宣称与 DSH 普通文件的无限额上传完全等同。

文件只在用户选取／粘贴／拖入后读取；main process 保留字节和文件身份，renderer 没有通用文件路径读取接口。上传流有取消与超时，失败或明确拒绝保留草稿并尽力丢弃未提交 token；未知结果锁住原请求 UUID，不自动重发，也不释放可能已绑定的附件。查询确认原请求已被接收后，会清掉该批已发送附件及未编辑的文字草稿。

上传 token 属于当前 Home 和精确原生 Session/Agent 对象，临时保留 30 分钟。只把 bridge token 返回客户端，原生 receipt/ref 不外泄。活 token 配额可回收；最近 1000 个失效 token 用有界 LRU 记录。仍被记录的旧 UUID 返回 410；淘汰后相同 UUID 再次 POST 必须完成一次新上传，直接提交旧 token 仍拒绝。已入账 requestId 的持久幂等结果始终优先，不因此重复消息。

下载只能通过当前 Home 可见消息 ID 和附件序号定位。宿主先完成完整性校验再返回；桥接下载上限 25 MiB，历史大附件可显示卡片，但需回 DSH 读取。保存路径只来自原生保存对话框，先写临时文件再原子替换。取消保存不记为成功。

DSH 原生附件存储当前没有自动垃圾回收；已保存后取消的内容也可能留在宿主只读附件存储中。本功能不自行删除这些可能被其他消息共享的对象。renderer 不获得 Key，网络仍只由主进程发起；CSP 仅为本地图片预览增加 `img-src data:`。

## 协议与旧端兼容

保留原 `/fish/v1/status`、`history`、`events`、`messages`。`status.capabilities` 宣告 `conversation: 2` 与附件限制。新版桌面先协商能力，再使用：

- `GET /fish/v1/conversation/history`
- `GET /fish/v1/conversation/events?after=…&limit=…`
- `POST /fish/v1/conversation/messages`：`{requestId,sessionId,text,attachments:[uploadId]}`
- `GET /fish/v1/conversation/messages/<requestId>`：原请求状态和规范回复消息。
- `POST /fish/v1/attachments/<uploadId>`：原始字节、绑定会话和编码后的 basename。
- `DELETE /fish/v1/attachments/<uploadId>`：仅丢弃当前 Home 未绑定上传，不删除宿主永久对象。
- `GET /fish/v1/conversation/messages/<messageId>/attachments/<index>`：经授权读取附件。

新旧事件使用同一游标，旧接口隐藏不认识的 user／纯附件事件，但游标仍推进至本批最后扫描项，避免旧端卡住。新消息带 `time`、附件元数据以及有明确关联时的 `requestId`。不对正文做猜测式关联。

旧桥接没有能力标记时，新桌面继续原文本协议并禁用附件；旧桥接原有人类消息实时同步缺陷仍需升级桥接才可修复。重配连接会重新握手和读取历史，避免短暂使用旧事件接口跳过人类消息。

## 升级与反代

1. 保留 Key、SQLite 和客户端数据；无进行中或结果未知请求时升级桥接。
2. SQLite 新增 `replyMessages` 列，保留已有行和请求 ID；不要删除台账。降级前应使用停机备份，不用旧版对已扩展的数据库重新初始化。
3. 反代必须为附件子路径放宽限制，见 [Nginx 示例](../deploy/nginx-location.example.conf)：`/fish/v1/attachments/` 使用 `client_max_body_size 25m`、`proxy_request_buffering off` 及 65–70 秒超时，其余 JSON 接口继续 24 KiB。否则大于 24 KiB 的图片会在网关返回 413。
4. 先 `nginx -t` 再按维护流程重载，保留原站点和其他路径配置。现有鱼工具白名单无需因发送附件增加新工具名，但读取文件内容所需工具仍由鱼原权限控制。
5. 替换完整桌面包，在 Windows 验证选择／粘贴／拖放、文件保存、置顶和不同 DPI。真实聊天会进入鱼的真实经历，应由主人进行验收。

## 验证范围

自动测试覆盖双向同步、消息去重、恢复排序、同端点重配、Home 轮换、未知结果不重发、取消／配额回收、原生 DSH receipt 生命周期和合成图片归一化。两端真实 HTTP 联调仅使用临时会话、临时存储和合成内容，不访问生产鱼或模型。时间展示参考常见聊天软件的按日和间隔分组方式，兼顾聊天滚动和阅读锚点；没有运行虚构页面作为现场视觉验收。

## English summary

Bridge 0.3.3 and desktop 0.1.8 synchronize real DSH user messages, merges recovered replies into normal history, adds date/five-minute separators, keeps the pet topmost, and supports image/file selection, paste, drop, cancellation and explicit saving. Attachments use the installed DSH FileUploads/AttachmentStore and prompt receipt pipeline. The bridge is limited to five attachments and 25 MiB of source bytes per submission, with additional native image limits; generic files reach the model through its normal read-on-demand file handles. It does not grant new tools or model modalities.

The old protocol remains available; new clients negotiate capabilities and use the conversation subroutes. Upload tokens belong to the exact current Home Session and Agent, expire after 30 minutes, and use a bounded recent tombstone LRU; persisted request-id deduplication remains authoritative. Unknown submissions are queried, never automatically resent. Configure the attachment-only Nginx location before testing large uploads. Native Windows UI acceptance remains outstanding; automated and isolated integration tests do not replace it.
