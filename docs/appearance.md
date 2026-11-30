# 大肥鱼的桌面形象工具（预览）

当前源码预览版本：桥接 **0.3.2-preview.1**、Windows 客户端 **0.1.7-preview.1**。正式下载仍为桥接 0.3.1 / 桌面 0.1.6。本功能尚未部署到生产鱼；安装预览插件并追加工具白名单后才可使用。

## 能做什么

“形象”指桌面人物的内置动作，不是鱼观测台的圆头像，不改变角色身份、人格、记忆或真实工作状态。不会上传／生成新角色，不接受本地路径、URL 或图片内容。

| 编号 | 名称 | 行为 |
|---|---|---|
| `auto` | 自动 | 在线时按真实 busy 显示写代码／东张西望；离线显示小憩 |
| `idle` | 东张西望 | 临时显示空闲动作，不解除真实忙碌和发送限制 |
| `coding` | 写代码 | 临时显示原有写代码动作，不启动任何任务 |
| `thinking` | 在琢磨事情 | 播放同一角色的“工作状态－思考冒泡”动画 |

只允许当前鱼的 **Home 会话**使用两个工具：

```text
fish_get_appearance({})
fish_set_appearance({"pose":"thinking"})
fish_set_appearance({"pose":"coding","duration":120})
fish_set_appearance({"pose":"auto"})
```

- `fish_get_appearance` 返回内置目录（编号、名称、动作说明）与当前服务端声明；目录是文字说明，不是截图，也不代表已经看过桌面实时画面。
- 非 `auto` 的 `duration` 为整数秒，省略时 **300 秒**，允许 **1–1800 秒**。`auto` 不接受 `duration`，立即清除主动选择。
- 回执 `delivery: "server-only"` 明确只确认服务端状态，**不宣称 Windows 已播放**。桌面无需在线才能保存声明；在线桌面通常在下一轮轮询取得状态，网络延迟会影响生效时间。
- 显示顺序：**离线 ＞ 有效主动选择 ＞ auto 下 busy/idle**。标题连接状态、消息提交锁、未知请求恢复、未读计数与动画独立。
- 主动选择是临时内存状态，到期、Home 轮换、桥接重启后回到 `auto`；不写入人格/记忆/偏好。桌面也使用服务端剩余时长和本地单调时钟兜底到期，不依赖两机墙钟一致。
- 不强制鱼每轮调用，不制造额外对话或唤醒，不读取／公开模型私有思维链。想换时才换。

## 预览安装与工具授权

1. 在隔离测试环境安装预览桥接包与桌面包；正式环境更新须先确认无运行／排队／待核实请求，按现有升级流程保留原 Key、桥接 SQLite 和用户数据，不重新初始化鱼。
2. 先使新桥接工具完成注册，再进入 **dsh-fish 的工具白名单设置**，保留全部已有项，只追加：
   - `fish_get_appearance`
   - `fish_set_appearance`
3. 通过鱼自身的设置保存入口保存，利用上游白名单热更新机制；不直接改上游源码、伪造内置工具登记或关闭工具守卫。
4. 核对当前 Home 的工具面和执行能力。历史 Home、普通工程会话、子代理、同 cwd 的其他会话均不能调用；执行时再次核对 Home 租约、agent 对象、身份及目录，避免模型 step 期间轮换导致越权。
5. 让主人安排实际工具验收。测试程序只使用模拟鱼和临时状态，不向真实鱼自动发“测试消息”。

移除两项白名单可撤销能力；停用桥接撤销注册。设置入口与热更新依赖已锁定的 dsh-fish 1.1.3 / DSH 0.2.2-rc.5，不承诺其他版本。

## 兼容协议

原 `/fish/v1/status` 的 `version: 1`、`busy`、`sessionId`、`cursor` 不变，只增加可选字段：

```json
{
  "appearance": {
    "version": 1,
    "pose": "thinking",
    "revision": 1,
    "updatedAt": 1000,
    "expiresAt": 301000,
    "serverTime": 2000
  }
}
```

时间是 Unix 毫秒。初始自动状态 `updatedAt: null`、`expiresAt: null`，主动选择必须有到期时间；修订号标记当前服务实例内的变化，不作为跨重启的全局排序号。桌面将时间换算为剩余时长，保守扣除请求耗时。

**不增加 events 的 kind**：旧桌面仍可解析新服务的事件并忽略新增状态字段；新桌面遇旧服务缺少 `appearance` 时继续原三态。字段存在但格式损坏、未知姿态、额外路径或 URL 会被拒绝，不静默加载任意资源。没有新增可公开调用的“写形象”HTTP 路由；修改只来自经授权的鱼工具。

## 素材与验收

新增素材保持原始字节，来源 `PC2005-cloud/dsh-pet` 的固定提交 `e314a33e09d1ccab5ae9a0186c4919b5e1c686eb`（该仓库包版本 0.4.9）：

- [上游动画](https://github.com/PC2005-cloud/dsh-pet/blob/e314a33e09d1ccab5ae9a0186c4919b5e1c686eb/dsh-pet/assets/webm/工作状态-思考冒泡.webm)
- 408849 字节，SHA-256 `b4a36cfa28ea5d7089e362a01972c6e880297c6dcd0d39f1994efd889a3c1be5`。
- 640×360、VP9-alpha、约 10.042 秒；角色与素材遵循原 **CC BY-NC-SA 4.0**，并非 MIT，详见[桌面许可](../apps/desktop/LICENSE)。

自动测试覆盖协议、授权、到期、轮换、离线优先及真实 busy 不变。已做素材解码和透明边界检查；这不替代 Windows 透明窗口、原生重叠命中区、动画循环／切换和工具白名单的实际验收。

---

## English summary

The preview adds two tools restricted to the fish's current Home: `fish_get_appearance` returns a text catalogue and server-declared pose; `fish_set_appearance` selects `idle`, `coding`, `thinking`, or resets to `auto`. Temporary selections last 300 seconds by default, with an integer range of 1–1800 seconds. `auto` rejects a duration. Offline presentation always wins; visual poses never change real busy state, send locks, personality or memory. Declarations expire and reset on Home rotation or bridge restart.

Install the preview bridge first, then append exactly the two tool names through the fish's existing allow-list settings without removing existing entries or bypassing guards. Tool results confirm server state only, not desktop playback. The bridge adds an optional `appearance` field to status and no new event kinds, retaining compatibility with older clients and servers. Built-in assets only: no paths, URLs, generated skins or remote media. The new thinking animation remains under the existing noncommercial/share-alike character license. Preview installation and real Windows/Home-tool acceptance are separate from offline tests; production deployment and final release wait for preview acceptance.
