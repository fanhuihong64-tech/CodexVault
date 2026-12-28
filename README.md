<img src="resources/logo.svg" alt="" width="64">

# CodexVault 2.5.3

Windows x64 上的 Codex 账户与额度管理工具。打开总览即可查看当前账户、各时间窗口的剩余额度、下次重置时间和最近的 Token 用量。

![浅色总览，演示数据](docs/screenshots/overview.png)

[极光主题与任务断点](docs/screenshots/aurora.png) · [深色总览](docs/screenshots/dark.png) · [账户详情](docs/screenshots/drawer.png) · [用量分析](docs/screenshots/analytics.png) · [单账户用量](docs/screenshots/account-usage.png) · [深色指标卡](docs/screenshots/metrics-dark.png) · [网络监测](docs/screenshots/network.png) · [Codex 实时查询](docs/screenshots/live.png)

## 2.5.3 更新

- 总览、账户库、账户详情和 Codex 实时查询显示每个额度窗口的重置倒计时。5 小时窗口显示时分秒，周窗口超过一天时另显示天数。总览圆环表示剩余时间，横条表示剩余额度。悬停查看重置日期和时间。可在「设置 → 外观」选用极光主题。
- 倒计时使用服务端给出的重置时间，页面恢复可见时重新校时。到点后先显示「等待更新」，不会自行补满额度。已启用自动同步的账户会在重置后安排一次刷新，仍遵循最短刷新间隔和失败退避。手动模式请点击刷新。
- 在「设置 → 额度」按需开启「低额度时自动切换」和「切换后尝试打开原会话」。两项默认关闭。自动切换需启用自动刷新。程序优先选择额度读数新、各窗口最低剩余比例高的备用账户，最多核对三个候选。超过 90 秒或已过重置点的额度需要重新核实。自动切换成功后，本次运行内冷却 5 分钟。
- 切换后重新启动 Codex 时，程序核对本机登录、[Codex App Server](https://developers.openai.com/codex/app-server/) 返回的身份与最近的非归档主会话。打开请求不会发送消息，也不能保证跨账户访问。无法确认时可在总览手动打开会话或复制续接指令。
- 如果自动打开时确认最新一轮因额度耗尽而失败，总览会在切换后一小时内提供「只读续接」。**确认后会使用目标账户发送原会话上下文并消耗 Token**。请先确认访问权限。程序会再次检查账户、项目路径和中断轮次，再通过内置 CLI 请求一轮只读分析。只读沙箱用于限制命令写入，续接本身会新增会话记录。若 CLI 不兼容、超时或无法确认完成，请打开原会话核对，程序不会自动重发。
- 任务活动检测依赖近期本地日志。长时间无日志或在其他客户端运行的任务仍可能受重启影响。如果正在处理不能中断的任务，请关闭自动切换和自动重启。

## Windows 图标与升级

- Windows 安装包、卸载程序、窗口、任务栏和托盘使用同一个 V 形标志。安装程序为每个版本提供独立的图标路径，避免桌面沿用旧的图标缓存。
- 安装结束及安装版启动时检查当前用户的桌面、开始菜单和已有的同名任务栏快捷方式。只更新指向本安装目录的 CodexVault 链接，保留启动参数和自定义图标。已删除的链接不会由修复流程重新创建。便携版不接管安装版的快捷方式。
- 这项迁移随安装或启动运行，不在后台下载更新。安装后若 Windows 仍显示旧的固定图标，可取消固定该项，再从开始菜单固定 CodexVault。

## 用量与网络

- 在「用量分析」选择账户或点击分布列表的账户名，可以按 1 小时、24 小时、7 天、30 天查看消耗。点击总量、输入、输出、推理或缓存命中卡片切换主图。各张小图独立缩放，悬停数字查看完整数值。缓存计入输入，推理计入输出。
- 前台用量页在本地日志变化时更新，约每 5 秒检查一次，另有 30 秒定时刷新。总览、状态灯和网络连线遵循系统的动态效果设置。连线表示相邻节点的最近检测结果，不能用于衡量流量。
- 「网络」前台每 30 秒刷新一次，可查看最近 60 分钟的中位延迟、P95 和连续失败次数。HTTP 429 或 5xx 会单独提示上游异常。自动修复有重启冷却时间，检测到任务活动时会推迟重启 Codex。

## 安装与升级

1. 已经在使用 CodexVault 时，先从旧版导出加密备份，另存备份文件和口令。右键系统托盘图标并选择「退出 CodexVault」。关闭窗口可能只会隐藏到托盘。
2. 运行 `CodexVault-Tauri-Setup-2.5.3-x64.exe` 安装到当前 Windows 用户，或直接运行 `CodexVault-Tauri-Portable-2.5.3-x64.exe`。两者使用同一份本机数据，需要 Microsoft Edge WebView2 运行时。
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
- 用量来自最近 64 个本地会话文件，每个文件读取开头的会话信息和尾部最多 2 MiB，结合缓存与最近 400 个线程。按会话创建身份归属，无法区分的记录在全部账户中列为「未归属账户」。跨账户续接、日志截断和旧格式估算都可能产生偏差，实际用量以服务端为准。
- 1 小时视图按分钟统计。其他周期若所有账户都缺少时段内的用量记录，可参考近期更新线程的累计值，页面标注「线程累计估算」。累计值可能包含更早的消耗。
- 手动刷新、自动维护、联网探测和实时查询可能访问网络。网络修复可能调整当前用户的代理环境并重启 Codex。请先核对诊断结果。
- 「Codex → 协议」根据已安装客户端的 CLI 生成可搜索的协议清单。能发现的方法取决于本机版本。进入「实时」并点击「查询当前登录」时，后端通过 [Codex App Server](https://developers.openai.com/codex/app-server/) 请求模型、额度、实验特性和权限配置。该入口仅执行这四项只读查询。缺少兼容的内置 CLI 时，仍可查看能读取到的本地配置。

## 开发与验证

使用 Windows x64、Node.js 24、npm、Rust 1.97+ MSVC、Visual Studio C++ 生成工具、Windows SDK 和 WebView2。浏览器回归使用本机 Edge。开发桌面应用前请先退出其他 CodexVault 实例。

~~~powershell
npm ci
npm run ui:dev
~~~

`ui:dev` 在浏览器中运行演示界面。要连接本机服务，先停止前端开发服务器，再执行 `npm run dev`。桌面开发模式会使用当前用户的真实数据。

~~~powershell
npm test
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
npm run smoke
npm run ui:build
node scripts/check-production.mjs
~~~

可选的集成测试使用本机 Codex 安装和当前登录，可能联网。最后一条命令生成安装版、便携版和 SHA-256 校验清单，输出到 `dist`。

~~~powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml -- --ignored --nocapture
npm run dist:win
~~~

Windows 打包会逐一比对安装包与便携版在 16 至 256 像素下的图标，另检查安装目录的版本化资源。调整版本后运行 `npm run icons` 即可同步快捷方式的图标路径。已有当前版本的构建产物时，运行 `npm run verify:win` 可以重新复制发布文件、生成校验清单并检查图标。

## 代码结构

- `src-tauri/src` 提供 Rust 服务。`store`、`backup` 和 `switching` 负责凭证持久化、恢复与切换，`integration` 和 `app_server` 分别负责本地配置与实时协议，`fusion` 汇总本地用量。
- `ui/src` 使用 React 和 TypeScript。`hooks` 管理快照与异步请求，`pages` 按任务划分页面，`components` 提供导航、图表、弹窗与账户详情。`preview.ts` 只供开发预览。
- `resources/logo.svg` 是应用标志源文件。`npm run icons` 生成 Windows 图标和 PNG 资源。

由 Zaaaki 开发，采用 [MIT 许可](LICENSE)。本项目为独立工具，与 OpenAI 无隶属关系。
