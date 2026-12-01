# Desktop 0.2.1 正式发布验证

日期：2026-12-01，Asia/Shanghai。用户在使用0.2.1-rc.1候选包后明确反馈“提到的问题都已解决，部署并发布”。确认范围为启动／首次展开聊天的本地错误提示，以及首次拖动人物时的边框；不推定其他场景全部验收。

正式版0.2.1、Tag `desktop-v0.2.1`，前版 `desktop-v0.2.0` / c7094b8。桥接插件保持0.3.3，无服务端部署/重启或协议变更。

## 产物与版本

Cargo.toml、Cargo.lock、tauri.conf.json均为0.2.1；重新执行Windows x64 release构建，不直接重命名候选包。正式包：

| 内容 | 字节 |
| --- | ---: |
| EXE | 8,022,016 |
| 完整解压（含许可与说明） | 10,728,456 |
| ZIP | 5,170,804 |

不包含系统WebView2 Runtime。仍为未签名便携ZIP，无自动更新或安装器。

```text
ZIP SHA-256: ef30bcba2d1cfe918b60524ef47c7d9d26292397814761418e4266ce756e0224
EXE SHA-256: c6b444254d22f7e2bc4c4eb22a856884a219b162ccc11c0d8131b8cb058f743d
```

## 本次真实执行的检查

- 现有Node回归：插件152＋桌面233＝385项通过。
- Tauri桥接Node：11项通过，覆盖启动有限等待、不重放副作用、并发快照去重、旧失败不覆盖新状态。
- 纯Rust窗口消息策略：2项通过，覆盖signed-16正负屏幕坐标与透明NC激活参数。
- 纯Rust geometry：7项通过。
- fish-core：42项通过；fish-store：23项通过。
- Windows x86_64-pc-windows-msvc release构建exit0；PE版本资源、ZIP完整性、包内EXE及ZIP哈希核验。
- 两项问题由用户确认解决；本机仍为Linux交叉构建，没有新增Windows安全、DPAPI、多屏DPI或性能测量证据。

## 修复边界

1. 宿主未注册Runtime时显式返回HOST_STARTING，只有只读快照有限等待。通用IPC失败和具体窗口操作采用固定错误码；不暴露原生异常、路径、Key。
2. 有效live状态已经到达时，不再接受旧快照失败作为UI警告。
3. 原生拖动传递打包坐标值而非栈地址；保留主键交换、负屏幕坐标和原生拖动。
4. WM_MOVING修改RECT后继续WebView2通知链；透明人物/紧凑窗口激活仅抑制非客户区绘制，不吞焦点事件、不关闭DWM。
5. 数据目录和格式与0.2.0一致，无需重输Key或删除progress；消息提交不添加任何重试。

[候选分析记录](FIX-0.2.1-rc.1.md) · [双语发布说明](../../../docs/releases/desktop-v0.2.1.md) · [使用与迁移](../README.md)
