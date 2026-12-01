# Windows Tauri／WebView2 迁移验证记录

日期：2026-12-01。业务基线：`9655546`（Bridge 0.3.3 / Electron Desktop 0.1.8）。迁移预览：0.2.0-alpha.1。

## 结论与边界

已实现新宿主、生成 Windows x64 PE 与便携 ZIP，完成代码层和交叉编译验收。**没有 Windows 运行环境，因此不能宣称 WebView2 实机效果、实际FPS、DPAPI、输入法和多屏验收完成。** 本交付是供 Windows 验收的迁移预览；未创建Git提交、Tag或远端Release，没有连接真实业务服务或读取真实用户profile。

现有 Electron 目录保留，窗口拖动/布局和语言资源优化已实现；Chrome PiP 归档不再修改。

## 真实执行的测试

| 检查 | 结果 | 性质 |
| --- | --- | --- |
| 根目录 npm test | 152 插件 + 232 桌面 = **384 通过** | 现有测试＋新增按帧拖动、最终落点、隐藏窗口和region缓存回归；无真实服务 |
| Rust fish-core | **42 通过**（31核心＋11网络） | Linux执行；mock transport/临时文件；协议/会话/恢复/上传/响应边界 |
| Rust fish-store | **23 通过**（3unit＋3reader＋17integration） | Linux执行；模拟cipher/固定密文答案/事务故障注入；不等于Windows DPAPI执行 |
| Rust geometry | **7 通过** | Linux直接rustc测试；物理像素/负屏幕坐标/多DPI/遮挡区域 |
| Node Tauri bridge | **8 通过** | 方法兼容、文件编码、拖动顺序、快照乱序、定向状态隔离、迁移提示、能力与资源边界 |
| Windows core check | 通过 | x86_64-pc-windows-msvc，所有targets |
| Windows store test --no-run | 通过，3个测试PE真实链接 | 未运行 |
| Windows host release | 通过，PE32+ AMD64，Windows GUI subsystem | Rust1.93.1 + MSVC CRT/SDK + LLVM交叉编译 |
| Windows host test --no-run | 通过，2个测试PE真实链接 | 含native窗口模块及缩略图代码编译，不声称执行Windows单元测试 |
| Electron语言资源对照构建 | 通过 | 独立performance-baseline输出，不覆盖发布包 |
| git diff --check / bridge JS syntax | 通过 | 工作区格式与语法 |
| 独立代码审查 | 1项P1＋3项P2均修正并复核 | 见下文 |

所有本轮相关构建/测试后台任务均收集结果；临时工具chain位于 /tmp，不加入交付包。复现命令见[客户端说明](../README.md)与[工具链记录](toolchain/README.md)。

## 审查修复

1. **状态串台（P1）**：Tauri全局Any事件监听不能隔离WebView。改为对指定WebView投递序列化快照；人物/设置不收完整正文或附件草稿；只保留不含私密数据的窗口事件。测试含引号、反斜线、U2028/U2029和HTML样式字符串，无代码执行。
2. **跨endpoint配置／进度非事务（P2）**：加入可恢复提交记录；各Store入口先恢复，禁止旧owner写回旧endpoint；提交错误时宿主移除旧Client并提示重启，不继续旧连接。
3. **慢下载阻塞同步（P2）**：捕获可信只读下载上下文后释放主Client锁；完成后复核私有owner代次、endpoint、session和附件descriptor，避免最长120秒下载阻断poll。
4. **POST后落盘错误导致重复草稿（P2）**：首次持久化失败仍禁止POST；POST后保存失败返回真实请求状态和独立storageWarning，让UI正常清理或关联草稿。unknown仍保留原UUID，不重发。

## 体积（十进制字节）

| 产物 | 字节 | 约MB |
| --- | ---: | ---: |
| 已发布0.1.8 Electron win-unpacked | 376,990,906 | 376.99 |
| 本轮裁剪语言的Electron对照 | 326,990,986 | 326.99 |
| Tauri/WebView2 EXE | 8,021,504 | 8.02 |
| 新便携包解压（含许可/说明） | 10,726,855 | 10.73 |
| 新便携ZIP | 5,169,762 | 5.17 |

Electron对照仅保留zh-CN/en-US，解包减少49,999,920B（约13.3%），运行库未手工删除。新包不含系统WebView2 Runtime；缺失时需要安装，**不能把该运行时或其运行内存计为零**。新包绝非以删动画、删聊天或删附件实现小体积。

### 最终产物校验

EXE SHA-256：

```text
9c1b9bd8937b96e37b10f4b9df80976d761d14e6fca126e9d0cf28337f267fcc
```

[ZIP](../dist/Fish-Desktop-WebView2-0.2.0-alpha.1-win-x64.zip) SHA-256：

```text
4c1f283fb47b7eb35122ad68bdeed054295fc8bb01a10f2bd06b4bb5f9665558
```

[机器可读体积与哈希](../dist/SIZE-AND-HASHES.json) · [SHA256SUMS](../dist/SHA256SUMS)。PE头核查为AMD64/0x8664、PE32+/0x20B、GUI subsystem，包含图标/版本资源；导入为Windows系统DLL，没有携带Electron/Node。

## 维护结构

- `apps/desktop/ui`仍是界面和素材源；prepare脚本生成新壳内嵌资源，不手工维护第二份UI。
- `fish-core`只含可信协议和状态；`fish-store`负责Windows存储/迁移和安全文件读取；`windows.rs`集中原生窗口/DPI/region。
- 主宿主校验每个命令的WebView身份、固定本地URL、操作白名单和参数；Key只留可信侧。
- 固定Tauri2.12.7、相关build/plugin兼容版本和Cargo.lock；Windows Rust工具链1.93.1。child-WebView使用unstable接口这一依赖风险明确保留。

## 尚未完成的验收

[Windows 实机清单](WINDOWS-CHECKLIST.md)包含：透明VP9-alpha、点击穿透、原生拖动与高刷跟手、100/125/150%DPI、多屏/拔屏、reparent后的IME与焦点、真实DPAPI迁移/保存、附件native对话框、窗口占用与实测CPU/GPU/内存。

另未做：真实服务发送联调、SmartScreen/签名、NSIS/MSI安装器、自动更新。没有依据把这些标为通过，也不以交叉编译或包大小推断性能。
