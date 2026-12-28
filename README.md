<img src="resources/logo.svg" alt="" width="64">

# CodexVault 2.5.0

Windows x64 上的 Codex 账户与额度管理工具。打开总览即可查看当前账户、各时间窗口的剩余额度、下次重置时间和最近的 Token 用量。

![浅色总览，演示数据](docs/screenshots/overview.png)

[深色总览](docs/screenshots/dark.png) · [账户详情](docs/screenshots/drawer.png) · [用量分析](docs/screenshots/analytics.png) · [Codex 实时查询](docs/screenshots/live.png)

## 安装与升级

1. 已经在使用 CodexVault 时，先从旧版导出加密备份，另存备份文件和口令。右键系统托盘图标并选择「退出 CodexVault」。关闭窗口可能只会隐藏到托盘。
2. 运行 `CodexVault-Tauri-Setup-2.5.0-x64.exe` 安装到当前 Windows 用户，或直接运行 `CodexVault-Tauri-Portable-2.5.0-x64.exe`。两者使用同一份本机数据，需要 Microsoft Edge WebView2 运行时。
3. 第一次使用时，选择「扫描本机登录」并核对要导入的账户。换机时在「设置 → 备份与恢复」导入 `.cvault` 文件。便携版只免去安装步骤，凭证仍留在 Windows 用户目录。
4. 先在「账户库」检查登录状态和额度，再确认切换。切换可能关闭并重新启动 Codex，请提前保存正在进行的工作。

## 常用操作

| 入口 | 用途 |
| --- | --- |
| 总览 | 比较短期和长期额度，点击账户查看额外额度池、重置时间与历史 |
| 账户库 | 搜索和筛选账户、刷新额度、处理过期登录、确认切换 |
| 用量分析 | 切换统计周期，查看趋势和最近会话 |
| Codex | 查看本机模型、配置、插件、MCP、技能和协议，按需查询当前登录 |
| 网络与诊断 | 检查连接路径、搜索问题、查看事件详情，确认后执行修复 |
| 设置 | 管理外观、额度阈值、自动维护、备份与恢复 |

`Ctrl+K` 查找账户、页面和操作，`Ctrl+B` 折叠侧栏，`Ctrl+,` 打开设置，`Esc` 收起当前面板。图表支持键盘浏览。截图来自开发预览，正式包不包含演示账户。

## 数据与兼容性

- 账户库保存在 `%APPDATA%\CodexVault`，包含 `vault.json`、账户空间和 `backups` 目录。凭证使用 Windows DPAPI 保护。跨设备迁移请用口令加密备份，妥善保管口令。
- CodexVault 优先使用 `CODEX_HOME`，默认使用 `%USERPROFILE%\.codex`。切换会改写共享目录的 `auth.json`，所有账户沿用同一份本地会话目录。若 Codex 使用系统密钥环或临时凭证存储，文件变更可能无法改变实际登录。请在 Codex 内核对身份。
- 用量趋势来自本地会话采样。每次最多读取 24 个近期会话文件，每个文件尾部最多 2 MiB，并参考本地线程索引。数据可能缺失或跨账户，实际用量以服务端为准。
- 手动刷新、自动维护、联网探测和实时查询可能访问网络。网络修复可能调整当前用户的代理环境并重启 Codex。请先核对诊断结果。
- 「Codex → 协议」根据已安装客户端的 CLI 生成可搜索的协议清单。能发现的方法取决于本机版本。进入「实时」并点击「查询当前登录」时，后端通过 [Codex App Server](https://developers.openai.com/codex/app-server/) 请求模型、额度、实验特性和权限配置。该入口仅执行这四项只读查询。缺少兼容的内置 CLI 时，仍可查看能读取到的本地配置。

## 开发与验证

使用 Windows x64、Node.js 24、npm、Rust stable MSVC、Visual Studio C++ 生成工具、Windows SDK 和 WebView2。浏览器回归使用本机 Edge。开发桌面应用前请先退出其他 CodexVault 实例。

~~~powershell
npm ci
npm run ui:dev
~~~

`ui:dev` 在浏览器中运行演示界面。要连接本机服务，先停止前端开发服务器，再执行 `npm run dev`。桌面开发模式会使用当前用户的真实数据。

~~~powershell
npm test
npm run smoke
npm run ui:build
node scripts/check-production.mjs
~~~

可选的集成测试使用本机 Codex 安装和当前登录，可能联网。最后一条命令生成安装版、便携版和 SHA-256 校验清单，输出到 `dist`。

~~~powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml -- --ignored --nocapture
npm run dist:win
~~~

## 代码结构

- `src-tauri/src` 提供 Rust 服务。`store`、`backup` 和 `switching` 负责凭证持久化、恢复与切换，`integration` 和 `app_server` 分别负责本地配置与实时协议，`fusion` 汇总本地用量。
- `ui/src` 使用 React 和 TypeScript。`hooks` 管理快照与异步请求，`pages` 按任务划分页面，`components` 提供导航、图表、弹窗与账户详情。`preview.ts` 只供开发预览。
- `resources/logo.svg` 是应用标志源文件。`npm run icons` 生成 Windows 图标和 PNG 资源。

由 Zaaaki 开发，采用 [MIT 许可](LICENSE)。本项目为独立工具，与 OpenAI 无隶属关系。
