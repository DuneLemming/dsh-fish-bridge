# DSH Web 下载上限配置

独立配置包，不修改鱼桥插件、桌面客户端或 DSH 安装目录中的源码。

- 面向 DSH 0.2.2-rc.5 Web profile。
- 仅覆盖内置 `workspace-files` 条目的 `maxFileBytes` 为 `268435456`（256 MiB）。
- 其他设置沿用内置默认值：分页／字节窗口 2 MiB，最多 5000 行；不改鉴权和文件访问权限。
- 此限制也适用于其他完整二进制文件读取，并非只对 ZIP 或当前会话生效。
- 现有下载先在服务端和浏览器缓冲完整文件，峰值内存可能高于文件大小；不是流式落盘下载。
- 使用标准插件管理器安装此本地目录并启用。停用／移除此包可恢复未被其他层覆盖的原配置。
- 本地安装链接此目录；启用期间请保留它。正式迁移前可以打包后安装。

源问题：155279781 字节的桌面 ZIP 超过默认 33554432 字节上限；`present` 只声明文件，不保证下载容量。

Verification: the installed file-service implementation can be exercised separately with both caps. Browser download completion still requires a user-side check.
