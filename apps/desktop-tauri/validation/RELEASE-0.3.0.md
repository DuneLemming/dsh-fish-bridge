# Desktop 0.3.0 / Bridge 0.4.0 单帧观察 Beta 验证与部署

日期：2026-12-02，Asia/Shanghai。用户授权去除持续观察管理，实施并直接部署推送。基线：desktop-v0.2.1 / 55d2f1d。共同发布Tag v0.4.0。

## 实现与权限

- 仅fish_list_displays与fish_read_display；没有持续观察、背景图片采样、录像、自动唤醒或伪造主人消息。
- 本机总开关首次默认false，开/关持久；开启后鱼在当前Home内按目录编号选择单帧，可物理crop。部署不自动开启Windows开关。
- 单客户端/instance租约10s、任务25s、最少2s、8MiB JPEG、长边2560；原生WGC首个新帧，不缓存旧图。
- 屏幕稳定标识/topology/任务token/精确agent/session/modelimage能力均检查。关闭即时撤权并保存off，完成需native+网络drain与远端off ACK或保守租约过期；撤销tombstone防迟到enabled恢复旧lease。
- 图像原生tool result在附件存储持久保存；停用不能撤回已披露内容。存图期间取消可能留未引用blob，不返回取消引用。

## 真实执行测试

| 套件 | 结果 |
| --- | --- |
| npm test插件 | 189通过（含37桌面专项、真实rc.5 registry/native image + localhostHTTP） |
| npm test旧桌面/UI | 235通过 |
| Tauri桥接Node | 11通过 |
| fish-core Linux | 44通过 |
| fish-store Linux | 25通过 |
| fish-capture Linux合成策略/编码 | 17通过 |
| 生产协调器Linux harness | 21通过（含8policy，不重复计数） |
| Windows xwin release | exit0，0.3.0 PE32+/AMD64 |
| Windows host test --no-run | exit0，两个测试PE链接成功，不代表执行 |
| capture专属Windows check/no-run | 通过，见capture VALIDATION |
| 独立审查 | model-save race、持久off排序、远端撤权完成窗口均修复并读回复核 |

测试只用合成图、内存mock与localhost隔离会话；没有调用真实鱼模型、截图工具或读取真实屏幕。

## 部署核验

- 部署前线上bridge0.3.3 busy=false，私有ignored release目录备份Key、SQLite一致性快照与profile配置，不把备份提交。
- plugin_manager安装0.4.0 TGZ，application=applied，线上localhost和公网HTTPS status均build0.4.0、desktopObservation=1。
- 原Key字节与备份相同；未删除/重建台账。
- 通过一次性本地维护bundle调用已安装dsh-fish1.1.3的settings.updateConfig和refreshToolRestrict，只追加两工具，保留原3项额外工具、restrict不变。回执live=true/applied=1/deferred=0。临时bundle已停用并移除，不在公开包。
- 公网desktop/poll非法输入400；32KiB非法桌面图上传由desktop validator拒400而非普通JSON反代413，证明已有附件反代段生效；无有效任务，无图保存。
- 安装日志存在profile peer dependency警告（宿主包由安装目录供给）；实际激活与status成功，不因此额外升级宿主。

## 产物

| 内容 | 字节 |
| --- | ---: |
| Bridge TGZ | 77,068 |
| Desktop EXE | 8,182,272 |
| Desktop解压含说明/许可 | 10,929,397 |
| Desktop ZIP | 5,251,750 |

不包含系统WebView2 Runtime。

```text
dsh-fish-bridge-0.4.0.tgz
SHA256 4bbbcc8cf575886fa345ab59d79d46d6b35825eb2427a1d01cefb20a0a92e09d
Fish-Desktop-WebView2-0.3.0-win-x64.zip
SHA256 27eecb94a2731afc503491d59bc4bedc51cfa598853e934fc83f3c857dd30086
Desktop EXE SHA256 7ae44d3241e80470bbc0c7e5b2a8c7883c62110519e1cacfbbf5edde8cfc9ed7
```

## 未验证与不支持

真实Windows显示器枚举、WGC图像、自窗口排除、锁屏/UAC、热插拔、GPU异常和实际资源开销未实测。Beta仅支持Windows10 2004+/11的本机受支持SDR非旋转显示模式；HDR/advancedcolor、旋转、克隆/镜像、remote/间接显示失败关闭，不使用其他API回退。所有窗口的capture affinity必须设置并读回成功，不能据此当成全系统保密保证。

原生OS/driver同步RPC不可安全强杀，8秒是应用等待/处理预算不是强制墙钟截止。断网撤销完成的租约兜底依赖有界处理假设；已传到服务端的帧在off ACK/过期前可能完成。仍无签名、自动更新或安装器。

[完整使用指南](../../../docs/desktop-observation.md) · [发布说明](../../../docs/releases/v0.4.0.md) · [Windows清单](WINDOWS-CHECKLIST.md)
