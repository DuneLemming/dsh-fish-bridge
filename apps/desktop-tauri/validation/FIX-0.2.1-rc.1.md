# Fish Desktop 0.2.1-rc.1 · 本地错误与首次拖动修复验证包

> 后续确认（2026-12-01）：用户已反馈“提到的问题都已解决”，并授权部署发布。正式版为 0.2.1；以下保留候选阶段的分析与验证边界，原候选 ZIP 不改写。

这是针对 0.2.0 两项用户反馈的候选修复，**尚未发布到 GitHub，也未替换正式下载**。用于验证报错提示与首次拖动边框，不是离线 Demo；有效配置仍会连接真实桥接，发送会进入真实会话。

## 使用

1. 退出正在运行的 Fish Desktop WebView2，不要新旧同时运行。
2. 退出后备份 `%APPDATA%\fish-desktop-tauri`；不要删除 progress 或改变待确认 UUID。
3. 解压本包，运行 `Fish Desktop WebView2.exe`。沿用 0.2.0 数据格式和目录，无需清空或迁移已有数据；桥接继续使用 0.3.3。
4. 需要系统 WebView2 Runtime，包仍未签名。

## 反馈与证据区分

### “本地操作失败，请重试或检查客户端状态”

已确认代码存在以下路径：在 `DesktopWindows::create` 内构建WebView时，页面脚本可能早于 `Runtime` 注册请求快照；原 `State<Runtime>` 命令参数会被Tauri直接拒绝，前端统一转换为LOCAL_ERROR。即使新状态先到，旧快照失败仍可让UI留下错误。

修正：命令显式区分HOST_STARTING；仅只读快照在启动期间有限等待（最多40次、每次50ms），其他操作不自动重试；已收到有效状态后不显示更旧的快照失败。真正IPC失败、打开聊天、阅读切换、设置、主题等分别返回固定错误码，不暴露原生异常、路径或Key。

**用户已补充触发时机：启动后或第一次展开聊天。** 这与上述启动竞态吻合，但尚无原始错误码或修复包的Windows复测结果，因此不声称它是所有通用错误的唯一原因。若仍提示，请提供完整固定错误码及触发动作，不提供Key或真实聊天正文。

### 首次拖动时人物窗口边框短暂出现

核对固定版本Tao 0.37.3源码发现 `WM_NCLBUTTONDOWN` 的lParam传入栈上POINTS地址，而Win32要求打包屏幕坐标值；本项目的WM_MOVING约束分支还提前返回，跳过Wry的父窗口移动通知。

修正：用Win32原生PostMessage启动拖动，打包signed-16屏幕坐标，支持负坐标副屏与主键交换；松手后过期请求不启动拖动。WM_MOVING修改RECT后继续调用一次subclass链，让WebView2收到移动通知。

对于边框，只在人物/紧凑两个透明无框窗口、非最小化时把WM_NCACTIVATE的lParam改为-1，沿完整subclass链处理激活但禁止系统NC重绘。不吞WM_NCPAINT、不关闭DWM、不删窗口style、不恢复每帧IPC移动。

**视觉根因仍待Windows确认**：保留WS_CAPTION的透明无框窗口在激活/拖动中暴露NC绘制是当前中等置信假设，未声称本机已复现。该补丁还需验证透明、焦点和拖后点击行为。

## 建议只测这几步

- 冷启动后第一次展开聊天，是否还出现错误；若出现，抄固定错误码并说明在人物/聊天/设置哪个窗口。
- 第一次长按拖人物、松手，再拖第二次；分别在聊天收起和展开时比较边框。
- 拖完立即单击人物、齿轮和阅读按钮，确认没有卡在按下态或吞首次点击。
- 极短拖动/取消拖动；如使用交换鼠标键或负坐标副屏，也验证一次。
- 阅读展开/收起是否保留草稿与旧消息行；若出现布局错误，记录是否为WINDOW_READING_LAYOUT_TIMEOUT及Windows缩放比例。

本轮不改网络提交/凭据格式，不新增发送重试、不读取真实数据进行测试、不发布远端。

## 实现依据

- [WM_NCLBUTTONDOWN 坐标契约](https://learn.microsoft.com/en-us/windows/win32/inputdev/wm-nclbuttondown)
- [WM_NCACTIVATE 的 lParam=-1](https://learn.microsoft.com/en-us/windows/win32/winmsg/wm-ncactivate)
- [GetAsyncKeyState 与主键交换](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getasynckeystate)

验证结果：现有插件152项＋桌面233项＝385项通过；新壳桥接11项通过；原生坐标打包与透明NC参数纯Rust测试2项通过；Windows x64 release交叉构建exit0。涵盖有限启动重试、不重放副作用、旧失败不覆盖新状态。没有Windows实机运行结果，不能据此保证边框视觉已消除。
