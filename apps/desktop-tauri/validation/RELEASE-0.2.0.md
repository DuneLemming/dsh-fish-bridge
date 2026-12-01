# Desktop 0.2.0 正式发布验证

日期：2026-12-01，Asia/Shanghai。用户已明确“预览已确认，部署并发布”。正式桌面版本 0.2.0，Tag `desktop-v0.2.0`；桥接保留已发布 0.3.3，不重新打包或重部署服务端。

## 版本与产物

- Cargo.toml、Cargo.lock、tauri.conf.json 均为 0.2.0。
- 正式 EXE 重新执行 release 构建，不是将 alpha.1 改名。PE32+、AMD64/0x8664、Windows GUI subsystem，VERSIONINFO 中 FileVersion/ProductVersion 为 0.2.0。
- Tauri2.12.7、Rust1.93.1、MSVC交叉工具链；构建exit0，仍有窗口模块两个unused warning，不声称无警告构建。
- 固定代码、UI与素材保持已确认预览的实现，本轮改动为版本、打包说明和发布文档。

| 内容 | 字节 |
| --- | ---: |
| EXE | 8,021,504 |
| 完整解压目录（含说明与第三方许可） | 10,727,494 |
| ZIP | 5,169,736 |

大小不包含系统 WebView2 Evergreen Runtime；缺少时需要从微软安装，不能将其磁盘/运行成本视为零。

正式 ZIP：`Fish-Desktop-WebView2-0.2.0-win-x64.zip`

```text
ZIP SHA-256: 1254c954ec0e912fd97ca4ae362ae0a9d10d0d3e7b21b5ce6408504b56345c4f
EXE SHA-256: 1436b8a53d4580b1015d603d753b74b953fb8430d827b2f924fd9678adeb1b89
```

ZIP完整性、包内EXE哈希、正式版本资源、6个打包文件均已核对。[Release](https://github.com/DuneLemming/dsh-fish-bridge/releases/tag/desktop-v0.2.0) 中发布 ZIP 和对应 SHA256SUMS，不发布新的桥接 TGZ。

## 正式发布前重跑

| 检查 | 结果 |
| --- | --- |
| npm test | 插件152＋桌面232＝384项通过 |
| fish-core cargo test --locked | 42项通过 |
| fish-store cargo test --locked | 23项通过 |
| geometry rustc --test | 7项通过 |
| Tauri Node桥接 | 8项通过 |
| Windows cargo xwin build --release --locked | exit0 |
| Cargo版本与bridge版本检查 | 桌面0.2.0、桥接0.3.3一致 |
| ZIP与版本资源校验 | 通过 |

预览阶段的Windows测试PE链接、独立审查修复与具体行为证据见[历史迁移验证](REPORT.md)。本次没有重新运行Windows原生测试；没有用用户“预览已确认”代替细分场景测试。

## 用户验收与仍保留的边界

- 已有直接用户预览确认与正式发布授权。
- 尚未取得完整 Windows 安全、DPAPI、多屏 DPI、透明视频、输入法、原生附件对话框和异常恢复的逐项实机记录；[清单](WINDOWS-CHECKLIST.md)不自动勾选。
- 没有量化Windows FPS/CPU/GPU/内存结果，不承诺60/120fps。
- 当前未签名便携ZIP，没有自动更新或已验证安装器。
- 升级先退出旧程序并备份；旧数据只读导入新目录。无法解密时重新输入原地址的Key，保留pending UUID，未知结果只查询不重发。
- 源码保留Electron历史对照；不触碰暂停的Chrome实验归档，不扩展macOS/移动方向。

[桌面使用与迁移指南](../README.md) · [双语发布说明](../../../docs/releases/desktop-v0.2.0.md)
