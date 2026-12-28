# CodexVault · 凭证管家

![CodexVault 标志](resources/logo.svg)

本地优先的 Codex 多账户凭证、额度与账号切换工具。  
**版本 2.1.0 Fusion（Tauri 2 + Rust）· 开发者 Zaaaki**  
**Windows x64 已构建｜Rust 统一内核 + 桌面一体化工作台｜兼容 v1 保险库**

源码仓库：[github.com/fanhuihong64-tech/CodexVault](https://github.com/fanhuihong64-tech/CodexVault) · [MIT License](LICENSE)

## v2.1.0 Paper：纸面工作台

- **纸面设计系统**：默认主题改为浅色「纸面」——暖灰画布、白色面板、细线分隔、墨色文字与单一青绿强调色，去掉渐变、发光与玻璃模糊；深色主题改为同结构的「纸面·夜」。
- **总览页重构**：页头 + 当前账户与双额度条 + 全部账户表格 + 额度走势与运行状态双栏 + 数据来源行；账户表直接显示 5 小时/每周额度、状态、下次刷新与详情/切换操作。
- **全站统一**：融合分析、账户空间、网络适配、诊断分析、系统设置改用同一套按钮、标签、输入框、开关与图表配色；标题栏倒计时改为单行文字 + 细进度线。
- **运行与构建**：安装器 `dist/CodexVault-Tauri-Setup-2.1.0-x64-20261228.exe`、便携版 `dist/CodexVault-Tauri-Portable-2.1.0-x64-20261228.exe`，校验和见 `dist/CodexVault-Tauri-2.1.0-20261228-SHA256SUMS.txt`。
- **版本**：2.0.0 → 2.1.0。

## v2.0.0 Fusion：Rust 内核 + 桌面一体化工作台

- **融合式架构**：Electron 主进程迁移为 Tauri 2 + 100% Rust 命令层，统一承载凭证保险库、Codex auth.json 切换、额度刷新、进程控制、系统代理探测与用户级环境同步；前端以独立 `ui/` React 19 应用运行在 WebView2 中，与旧 `vault.json` / 隔离空间数据完全兼容。
- **安静的桌面工作台**：去掉渐变、发光、3D 倾斜、玻璃模糊与圆环仪表，统一为不透明面板、低圆角与细边框；总览页采用「当前账户 + 额度」焦点面板、额度走势、右侧状态轨与底部全部账户表格的工作站布局，倒计时改用线性进度条；侧栏导航 + 单行标题栏 + 页面内容区构成固定骨架，在 1120px 窗口宽度下保持两列；支持「深色 / 浅色 / 跟随系统」三套主题。
- **一体化工作台**：融合总览、融合分析、账户空间、网络适配、诊断分析、系统设置六个页面共享同一套状态与快捷操作，不再在多个工具间切换。
- **实时额度监测与事件推送**：Rust 维护调度器以 1 秒心跳运行；Codex 运行期间当前账户走 `liveRefreshSecs` 快车道（默认 60 秒，可设 30s / 1m / 2m / 5m 或关闭），其余账户按常规间隔刷新，失败自动指数退避；同时监听 Codex 日志活跃度，会话进行中按 25 秒去抖节奏即时刷新额度。刷新、令牌续期与自动切换通过 `vault://snapshot` / `vault://monitor` / `vault://auto-switch` / `vault://switch-progress` 推送到 WebView，标题栏遥测环、总览实时监测面板与账户卡片同步显示下次刷新倒计时、刷新耗时与额度 +/- 变化，并基于本地 `logs/quota-history.jsonl` 绘制额度走势、采样时间轴与额度守护建议；用额度快照与 Token 事件校准「每 1% 额度约等于多少 Token」，校准耗尽预测；汇总额度偏低、消耗激增、缓存命中下降、重连与即将耗尽等洞察；解析缓存持久化到 `logs/fusion-cache.json`，重启只重读变化的 rollout；切换账户前先做额度预检并携带 `checkedAt` / `fromId` 乐观校验，状态过期会自动重试一次。
- **Codex 深度适配**：扫描 Store 版 `app.asar` 的 `NODE_USE_ENV_PROXY` 门控与 `codex.exe` 的原生代理能力，恢复 `HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY=1` 注入；通过 `chatgpt-desktop.exe` 应用执行别名启动，既继承代理环境又保留 MSIX 包身份；自动同步用户级代理环境。
- **加密备份与切换前安全网**：设置页支持导出/恢复与 v1 兼容的 `.cvault` 加密备份（scrypt + AES-256-GCM，密码至少 8 位，成功后可用本机安全存储记住密码）；恢复时按账户标识合并，保留本机标签/备注与已保存的登录/2FA 材料，新账户自动分配独立隔离空间。每次切换账户前自动写入一份 DPAPI 加密的本机快照（保留最近 10 份），可在设置页一键恢复。刷新流程同时缓存「重置额度」与订阅状态。
- **系统集成与网络守护**：单实例互斥锁（重复启动会唤起已有窗口，避免两个进程争抢 `auth.json`）；系统托盘（左键显示主窗口、菜单可退出，关闭窗口时按「关闭到托盘」设置隐藏）；开机启动写入用户级 `Run` 项并以 `--autostart` 静默启动；低额度或需重新登录时在工作台顶部提醒（同一账户 30 分钟冷却）；网络守护每 30 秒探测一次，代理正常但 Codex 连续两次处于重连状态时自动带代理环境重启 Codex，代理端口消失时按记录的命令行重新启动代理程序（均有冷却与次数上限，不会结束其他进程）。
- **Codex 原生数据融合**：只读解析 `~/.codex/sessions/**/rollout-*.jsonl` 与 `state_5.sqlite`，把 Codex 每回合写入的 `rate_limits` 快照直接融合进保险库额度（不必等待 API 轮询），并按 `creator_account_id` 归因 Token 消耗；新增「融合分析」页展示 Token/缓存命中、账户/模型/项目分布、最近会话、Codex 配置画像与额度耗尽预测。当 Codex 自行轮换 `auth.json` 时，保险库会自动回写新令牌，避免切换账户时重放已失效的刷新令牌。
- **代理链路修复**：Windows 以系统代理注册表为唯一事实来源，避免 CodexVault 自己写入的用户级变量反向遮蔽系统代理变化；`user-proxy-env.json` 管理记录在注册表已匹配时也会补写，清理流程不再删除仍在使用的代理状态文件。
- **诊断与网络探测**：Rust 侧读取 `%LOCALAPPDATA%\Codex\Logs` 与 `~/.codex/logs_2.sqlite`，聚合错误、折叠 WARN/UI 噪声，区分本地注入失败与上游波动；分层探测系统代理、DNS、经代理后端与 durable WebSocket 重连状态。
- **运行与构建**：`npm run ui:dev`（浏览器预览）、`npm run ui:build`（仅构建前端）、`npm run tauri:dev`（Tauri 开发）、`npm run tauri:build`（NSIS 安装器）。Tauri 产物位于 `src-tauri/target/release/`，安装器复制为 `dist/CodexVault-Tauri-Setup-2.0.0-x64-20261227.exe`。

## v1.6.3 更新：durable WebSocket 代理修复与 Codex 深度适配

- **修复 Store 版 Codex 持续重连（15 秒握手超时）**：v1.6.1 起用 Rust 核心的 `nativeSystemProxy` 能力直接关闭了代理环境变量注入并清理用户级变量；但新版 Codex 的 Electron durable WebSocket（`app.asar → app-server-host.js`）只有在 `NODE_USE_ENV_PROXY=1` 且存在 `HTTPS_PROXY` / `HTTP_PROXY` 时才走代理，否则会直连被污染的 `codex-cloud-backend.chatgpt.com`。现在能力探测拆分「核心原生系统代理」与「桌面 durable WebSocket 需要环境变量代理」，并扫描 `app.asar` 中的 `NODE_USE_ENV_PROXY` 标记；缓存升级为 v2，旧缓存自动失效重扫。
- **代理注入恢复并保持 MSIX 包身份**：所有 Codex 启动（手动打开、账户切换后重启、自动修复）都会注入 `HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY=1` 并保留安全的 `NO_PROXY`；Windows 优先通过 `%LOCALAPPDATA%\Microsoft\WindowsApps\chatgpt-desktop.exe` 应用执行别名启动——既继承注入的环境变量，又保留 Store 包身份（Skydive 等打包组件正常）。用户级代理环境变量恢复同步（`codexGlobalProxyEnv` 默认开启），从开始菜单或 Store 入口启动 Codex 也能带上代理。
- **网络守护归因修正**：修复 `repairCodexNetwork` 结果缺少 `envApplied` 校验导致把「未注入代理的本地直连超时」误判为「上游波动 / Codex 自身问题」并锁死 10 分钟的问题；若重启未带上代理环境变量，不再写入上游窗口、不再显示「已带代理重启」文案，并在下一波重连时继续尝试修复。
- **升级清理与日志来源修正**：彻底清理不再删除代理环境变量，而是同步当前系统代理并确保用户级注入开关开启；`%LOCALAPPDATA%\Codex\Logs` 标记为「Codex 桌面日志」（新版 Store 版实际写入位置），空的 Store 容器路径会提示日志实际去向，不再误报缺失。
- **能力卡片文案**：新版 Codex 适配卡片分别展示「核心原生代理」与「durable WebSocket 需环境变量代理」，明确当前注入策略。

## v1.6.2 更新：报错解析架构与自动无感重新登录

- **规则化报错解析**：在 v1.6.1 的 Store 容器 / 旧桌面路径 / `logs_2.sqlite` 多源日志基础上新增有序规则解析与分组聚合：
  - 规则覆盖模型列表刷新超时、Responses WebSocket 连接失败、MCP 传输关闭、线程存储冲突 / 恢复失败、工具路由失败、远程插件目录刷新失败、模型响应重试、实时语音连接失败、WSL 发行版检测失败、远程连接中断等，并给出中文归因与处理建议；已知规则按规则聚合，未知错误按归一化消息（UUID / 长十六进制 / 长数字掩码）合并，记录次数与首次 / 最近时间。
  - **噪声分组**：`ResizeObserver`、Statsig 遥测、`memories_write` 无变更、线程历史 WARN 及其他未命中规则的 WARN 归入独立噪声分组（保留样本、可展开），不再计入 `codexErrorCount` 与告警徽标，另行统计 `codexNoiseCount`。
  - **Codex 环境探测**：识别桌面版形态与版本（Store MSIX / 独立版 / macOS）、CLI 是否安装与版本，以及各日志源可用性；诊断弹窗展示环境行、分类标签、次数、原因、建议与原始样本，复制报告同步包含解析结果与实时通道状态。
- **自动无感重新登录（修复自动续期无法恢复登录）**：
  - 后台续期调度在访问令牌临近过期时继续静默刷新；当刷新令牌失效（`invalid_grant` 等）、账户已被标记为需重新登录，或没有刷新令牌但访问令牌即将过期时，若账户保存了邮箱 / 密码 / 2FA 登录信息，会自动通过隐藏的登录窗口完成 OAuth PKCE 无感重新登录，换取新的访问令牌与刷新令牌并恢复账户状态。
  - 静默重新登录不弹出窗口、不发送登录进度事件；一旦需要人机验证、登录页报错或等待超时则安静放弃；每账户每小时最多重试 3 次，用户正在手动登录时自动跳过，网络波动等临时失败不会触发登录。
- **兼容性修复**：新版 `state_5.sqlite` 线程 `cwd` 带 `\\?\` 前缀时自动规范化续接指令路径；历史完整性跟踪新增 `sqlite/codex.db`、`turn_metadata_1.sqlite`。

## 新版 Codex 适配（v1.6.0）

新版 Codex（Store 包 `OpenAI.Codex 26.1218.6710.0` + `CodexPrimaryRuntime 26.1221.1159.0`）在架构上有多处变化，本版按能力探测结果分流：

- **能力探测**：启动时读取 Codex 核心程序（`codex.exe`）与桌面 `app.asar` 中的能力标记并缓存到 `logs/codex-capabilities.json`，识别「核心原生读取系统代理」「Electron durable WebSocket 需要环境变量代理」「模型流式走 WebSocket」「实时语音走 WebRTC」「auth.json 含 `auth_mode`」等能力；设置 → 新版 Codex 适配可查看并重新检测。
- **代理注入按能力分流（v1.6.3 修正）**：新版 Codex 的 Rust 核心可自行读取 Windows 系统代理（`ProxyEnable` / `ProxyServer` / `ProxyOverride`，WinHTTP）并支持 `network.proxy_url` / `socks_url`，但 Electron durable WebSocket 仍需 `NODE_USE_ENV_PROXY=1` + `HTTPS_PROXY / HTTP_PROXY`。因此只要 `app.asar` 中检测到 `NODE_USE_ENV_PROXY` 分支，CodexVault 就继续注入代理环境变量并同步用户级变量，保留系统代理的绕过网段（`*.local`、`10.*`、`172.16-31.*`、`192.168.*`），避免打断 Skydive、node_repl、computer-use 与本地执行器的局域网链路。
- **日志多源**：桌面日志同时扫描 Store 包容器 `%LOCALAPPDATA%\Packages\OpenAI.Codex_*\LocalCache\Local\Codex\Logs` 与 `%LOCALAPPDATA%\Codex\Logs`（新版 Store 版实际写入位置，界面显示为「Codex 桌面日志」），并新增读取核心日志数据库 `~/.codex/logs_2.sqlite`（只读、按 `id` 窗口限流）；报错与重连识别覆盖 `responses_websocket.connect` 失败、`stream connection failed`、`tls handshake eof`、`reconnect_attempt` 等新信号，诊断弹窗展示每个来源的可用性。
- **语音与实时通道健康项**：统计语音启动失败与流式通道失败次数，给出建议（WebRTC 媒体走 UDP，HTTP 代理无法承载，需 TUN/全局代理）；网络健康卡片与诊断弹窗同步显示。
- **不打断活跃会话**：检测到 Skydive 等原生应用仍在运行或实时语音会话进行中时，网络守护**暂停自动重启** Codex 与代理核心，只提示不动作。
- **进程识别重做**：识别 `codex-code-mode-host.exe`、`codex-computer-use-swift.exe` 等新子进程（系统沙箱服务仍排除），关闭时按进程树清理；重启判定要求桌面主进程真正出现，避免把残留子进程误判为已启动。
- **凭证写入保留未知字段**：切换账号时以现有 `auth.json` 为基底合并，只改写 `OPENAI_API_KEY` / `tokens` / `last_refresh`，`auth_mode` 等新版字段不再丢失。
- **任务断点兼容新字段**：`state_5.sqlite` 的 `threads` 表存在 `name` / `preview` / `updated_at_ms` / `recency_at_ms` 时优先使用，否则回退旧字段。
- **彻底清理老版本残留**：设置 → 新版 Codex 适配 → 「彻底清理老版本残留」，一键还原用户级代理环境变量、删除 `user-proxy-env.json` / `network-proxy.json` / `network-history.jsonl` / `codex-cleared.json` / `diagnostics.jsonl` 等旧状态与基线，并按能力迁移设置默认值；**不触碰**账户数据（`vault.json`、`spaces/`、`cloud/`）与任何 Codex 文件。
- **打包版启动保留包身份（v1.6.1）**：Store / MSIX 版 Codex 改用开始菜单快捷方式或 `shell:AppsFolder\<AppID>` 激活，不再直接 spawn `WindowsApps\...\app\ChatGPT.exe`。直接启动会让进程失去 MSIX 包身份，Skydive 等打包组件会报「该进程没有程序包标识符」；仅在需要注入代理环境变量的旧版上才回退到直接启动，并在结果中给出警告。
- **深色主题深度定制**：暗色令牌扩展到三层表面（`--surface` / `--surface-2` / `--surface-3`）与 `--overlay`，新增滚动条、选区、焦点环、表单控件、代码块、表格等暗色基础层，并把 `rgba()` 形式的浅色遮罩与深色文字/描边纳入自动覆写（由 `npm run theme:gen` 生成，勿手改生成文件）。

## 核心能力

- **多账户隔离**：每个账户有独立空间编号（如 `SP-38A1`）与目录 `spaces/<spaceId>/`，凭证密文（`credential.enc`）、元数据（`space.json`）、额度缓存、别名备注互不混用。
- **无感切换**：只原子替换 Codex 的 `auth.json`，会话、项目、SQLite 索引与 `config.toml` 原样共享，不调用登出/撤销；切换前 Codex 正在运行时先关闭根进程树，写入并校验新凭证后自动重新打开（兼容 Microsoft Store 版 ChatGPT/Codex）。
- **切换前额度预检**：打开切换弹窗即自动刷新目标额度，并排展示当前/目标账户额度；目标已用尽或偏低时在确认弹窗、阶段结果与结果页给出警告，仍可继续切换。
- **九阶段全流程检测**：`prepare → capture → checkpoint → close → write → verify → runtime → relaunch → resume` + 9 项切换检查 + 切换后运行状态与账户检测。
- **账号登录（邮箱 + 密码 + 2FA）**：保存邮箱、密码与 2FA 密钥并加密在各自隔离空间；在默认隐藏的 OAuth PKCE 登录窗口中自动填入邮箱、密码与本地生成的 TOTP 验证码，回调换取令牌并同步额度；每次登录使用独立内存会话并在结束后清空全部痕迹；详情页内置验证器实时显示验证码与倒计时，可重新登录。
- **批量登录**：添加账户 → 批量导入，每行 `邮箱----密码----2FA密钥`（最多 50 行），顺序自动登录并逐行显示等待 / 进行中 / 已添加 / 失败原因；非法行单独失败，不影响其它行。
- **加密备份与迁移**：设置 → 备份与迁移，导出/导入带备份密码的 `.cvault` 文件，完整保留账户（令牌、登录信息、2FA 密钥、标签与备注、额度与会员缓存）与设置偏好。导出成功后备份密码只保存在本机加密文件 `backup-passphrase.enc`（不落明文、不进入备份），之后导入/恢复可留空密码直接沿用。
- **蓝奏云备份与双向同步（首页）**：首页顶部「蓝奏云备份」卡片直接连接；登录后读取用户名与 UID，扫描或创建 `CodexVault` 文件夹并显示备份数量。登录弹窗支持在「备份到云端 / 从云端拉取」间切换：首次连接既可备份，也可直接「登录并拉取」云端已有备份恢复。每次上传前合并云端最新备份并按账户去重（保留较新凭证），上传成功后把云端独有或更新的账户回写到本机保险库，toast 显示「合并云端 N 个账户 · 同步回本机 N 个账户」。连接会话有效且已保存备份密码时，弹窗不再显示密码输入框；断开蓝奏云后仍保留备份密码（`cloud/passphrase.enc`），重新登录只需输入蓝奏云密码即可直接恢复。
- **备份前 / 后数据检测**：上传前检查账户数量、凭证完整性、登录信息、重复账户、刷新令牌与设置；上传后回读云端 ZIP 校验 SHA-256、可解密性与账户数量，结果随备份结果返回并在 toast 标记「前后校验通过 / 校验未通过」。
- **云端凭证管理与恢复报告**：实时查阅云端最新备份中的凭证列表（标注本机已有 / 仅云端），支持删除云端凭证并选择是否同时从本机移除；本地导入或云端恢复后弹出报告，列出新增凭证信息（名称、邮箱、认证方式、登录信息 / 2FA 标记）与更新数量。
- **Codex 报错详情与一键清理**：捕获主进程与渲染层异常（脱敏 `diagnostics.jsonl`、React 错误边界），扫描 Codex 桌面日志中的 error/fatal/critical 条目；总览报错徽标与设置页「查看详情」打开详情弹窗（时间、级别、文件、消息、原始日志与应用异常堆栈，可复制详情），「一键清理」清空应用异常并记录 Codex 报错基线，之后新报错继续检测。
- **后台无感令牌续期与订阅监测**：后台维护调度器每 10 分钟检查已保存账户，在访问令牌临近过期或超过 7 天未续期时静默刷新并轮换刷新令牌（保留登录信息与额度缓存、不发通知）；同时按小时刷新订阅快照，自动识别生效中 / 已关闭续费 / 扣款异常 / 已失效与下次续费日。设置页可分别开关「后台自动续期令牌」与「自动检测订阅状态」。
- **Codex 网络稳定（系统代理注入与自动修复）**：Codex 的远程 durable WebSocket（`wss://codex-cloud-backend.chatgpt.com`）只有在 `NODE_USE_ENV_PROXY=1` 且设置 `HTTPS_PROXY` 时才会走代理，否则会绕过 VPN 的系统代理直连并反复「正在重新连接」。CodexVault 在打开或重新打开 Codex 时自动读取系统代理（`HTTPS_PROXY` 环境变量或 Windows 系统代理 / macOS `scutil`），向 Codex 子进程注入 `HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY=1` 并保留 `NO_PROXY` 回环地址；即使代理（如 FlClash）尚未启动也会先注入，待代理启动后 Codex 的下一次重试即可恢复。总览显示「Codex 反复重连 N 次」与详情弹窗横幅，可一键「应用代理并重启 Codex」；独立守护按归因自调整（见下一条）：健康时每 60 秒探测一次，异常时每 20 秒探测一次。
- **首页网络健康与 Codex 网络自调整（v1.4.0）**：首页新增「网络健康」卡片，三盏灯分别显示系统代理、Codex 通道（durable 连接与重连次数）和上游（经代理到 Codex 后端）；结论区给出一句话归因（代理未启动 / 代理可达但连不上后端 / DNS 异常 / 代理正常但 Codex 仍在重连 / 上游波动 / 直连可用 / 网络正常）与建议；下方展示最近 60 分钟波动趋势（每分钟一格，含成功率与重连相关次数），并提供「应用代理并重启 Codex」「清理网络残留」「重新打开代理」「复制诊断」四个动作。守护按归因自调整：代理端口不可达或连续两次代理上游失败时自动重启代理核心（设置项「代理异常时自动重新打开代理」，默认开启，10 分钟冷却、每小时最多 3 次）；DNS 异常时刷新缓存；代理链路正常但 Codex 仍在重连时带代理环境重启一次，重启后仍重连则判定为上游波动并停止反复重启。「清理网络残留」= 刷新 DNS 缓存 + 重置本应用网络探测状态 + 重新打开代理核心 + 重新检测（不含系统级 Winsock / TCP-IP 重置），首次点击会先要求二次确认（代理会短暂断开）。可选「为所有 Codex 启动方式写入用户级代理环境变量」（默认开启，仅 Windows）：写入 `HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY=1` 并合并 `NO_PROXY`，让从开始菜单或系统自启动的 Codex 也带代理；系统代理关闭或开关关闭时自动移除。探测历史脱敏写入 `logs/network-history.jsonl`，代理进程信息记录在 `logs/network-proxy.json`。
- **融合式状态中枢与统一设计系统（v1.5.0）**：首页原有的系统条、蓝奏云卡片、网络健康卡片、运行检测条与各类提醒合并为一个「状态中枢」：五块摘要（Codex、网络、额度、云同步、待处理）＋「待处理」列表（Codex 反复重连、Codex 报错、网络归因异常、需重新登录、额度预警，每条直接给动作）＋按需展开的「网络详情」面板，账户表格回到首屏。设计系统统一到令牌（颜色、间距、圆角、阴影、字号、状态色），新增组件只使用令牌；支持浅色 / 深色 / 跟随系统三种外观（设置 → 外观，切换即时生效并缓存，重启无闪烁）。
- **失效账户智能识别**：`needsRelogin` 统一判定 `reauth` 与 `error + auth`（不把网络错误误判为失效）；侧栏、总览、详情、切换确认与状态标签统一显示「需重新登录」，总览提示「需重新登录 N 个账户」并可一键前往处理，详情页对含登录信息的账户直接提供「重新登录」。自动切换始终跳过需重新登录的账户；当当前账户失效且存在健康备用 OAuth 账户时自动切换到额度最高的健康备用。
- **品牌与视觉升级**：新版渐变盾牌卡片 LOGO（同步生成安装包、托盘与界面图标）、Inter Variable / JetBrains Mono 字体特性、lucide 图标线宽与卡片/侧栏/系统条/表格/引导页布局打磨，标题栏新增「凭证管家」标识。
- **自适应框架与异步多轮加载**：自适应引擎根据窗口尺寸、密度与减少动效偏好发布布局令牌；异步资源支持先展示缓存再后台刷新（stale-while-revalidate）；多轮渐进加载器按轮次后台预加载且失败不阻塞；备份加解密与摘要使用 libuv 线程池异步执行。
- **Codex 应用控制与 GPT 网络监测**：总览面板一键「打开 Codex / 关闭 Codex」，并实时显示 GPT 网络状态（正常 / 部分可用 / 不可用）与延迟。
- **重置倒计时能量圈**：总览、详情与侧栏的每个核心额度窗口显示能量圈与秒级倒计时（`HH:MM:SS`，超过 24 小时带天数），圆环弧长随剩余时间收缩。
- **内存占用调优**：禁用硬件加速与 HTTP 磁盘缓存、隐藏到托盘时清缓存、非首屏页面与弹窗懒加载、验证器隐藏时暂停轮询；冒烟实测私有内存 283 MB（源码）/ 285–293 MB（打包 exe）。
- **任务续接与断点蓄力**：切换前只读提取当前 Codex 任务断点，写入持久化续接点；切换后顶部出现「继续任务」，一键复制续接指令并标记已继续。
- **额度预警与失效自动切换**：总览实时给出预警与一键切换；设置中可开启自动切换，当前账户任一额度窗口不超过阈值、或当前账户需要重新登录时，自动切换到额度最高的健康备用账户（`reauth` / 凭证失效账户会被剔除）。
- **手势与快捷键**：详情页左右翻页按钮、触控板双指横滑、`Alt+←/→` 切换查看的账户、`Ctrl/Cmd+1..9` 直达账户。
- **引导式安装器**：NSIS 默认安装目录为 `D:\Program Files (x86)\CodexVault`，安装页可修改。

## 九阶段无感切换与全流程检测

切换由主进程 `VaultService.switchAccount` 执行，进度通过 `vault:switch-progress` 实时送到界面：

| 阶段 | 动作 | 产出 |
| --- | --- | --- |
| 1. 检查目标凭证 `prepare` | 在保险库内刷新/校验目标账户；失效则拒绝切换；按额度判定目标状态（`ok / low / exhausted / unknown`），用尽或偏低时写入阶段提示并在结果页告警 | 最新令牌、额度与 `targetQuota` |
| 2. 备份当前登录 `capture` | 当前 `auth.json` 属于已保存账户时存回其隔离空间；未入库则写入 `backups/auth-*.enc` | 备份类型 `vault / encrypted-file / none` |
| 3. 记录任务断点 `checkpoint` | 只读读取 `state_5.sqlite` 最近未归档线程（标题、工作目录、更新时间）；不可用时回退到最新 `sessions/**/*.jsonl` | `TaskCheckpoint` |
| 4. 关闭 Codex 进程 `close` | 检测运行中的 Codex（Windows `tasklist` + PowerShell CIM 解析父进程树与可执行文件路径，只对主进程根节点执行 `taskkill /PID <pid> /T /F` 并轮询确认全部退出，残留时按进程名 `/IM` 重试；macOS `ps` 检测并先 `SIGTERM` 后 `SIGKILL`）；切换前未运行则跳过；仍有进程无法关闭时立即中止切换并保留原 `auth.json` | `ProcessCloseResult`（实际关闭的根进程数、仍存活数量与主程序路径） |
| 5. 写入登录凭证 `write` | 仅序列化并原子替换 `auth.json`（遇到短暂文件占用自动重试 3 次，每次间隔 180 ms，仍失败则回滚） | 新登录文件 |
| 6. 校验身份与历史 `verify` | 回读账户 ID；比对切换前后 `sessions/`、`archived_sessions/` 数量与 6 个历史/配置文件签名；失败自动回滚 | `SwitchHistoryResult` |
| 7. 检测运行状态 `runtime` | 读取真实 `auth.json`、活动账户、令牌可用性、额度状态、Codex 进程 | `RuntimeDetection` |
| 8. 重新打开 Codex `relaunch` | 仅切换前 Codex 正在运行时执行：优先用关闭时记录的主程序（`ChatGPT.exe` / `Codex.exe`，自动纠正 `resources\codex.exe` 等辅助路径），Windows 依次尝试本地安装目录、Microsoft Store 执行别名与 `Program Files\WindowsApps\OpenAI.Codex_*\app\ChatGPT.exe`、开始菜单快捷方式、`explorer.exe shell:AppsFolder\<AppID>`（如 `OpenAI.Codex_2p2nqsd0c76g0!App`）；每次等待进程真正出现才判定成功，随后再次检测运行状态；失败不中止切换，仅记入结果告警 | `ProcessLaunchResult` |
| 9. 生成续接点 `resume` | 有活动会话时生成并持久化 `ResumePoint`（含续接提示词）；没有则跳过 | `ResumePoint` |

切换完成后弹窗展示 **9 项检测**：目标凭证有效、本机登录身份匹配、访问令牌可用、原登录凭证已备份、聊天记录与项目完整、config.toml 与设置未改动、额度检测、任务断点续接、Codex 运行状态。每项包含 `pass / warn / fail / skip` 与具体结果；结果页同时显示 `x/9 个阶段完成`、目标额度耗尽提示与进程类告警（`warnings`）。任何阶段失败都会在弹窗内标红并支持重试，写入/校验失败自动恢复原 `auth.json`。

### 切换前额度预检

- **自动刷新**：打开切换确认弹窗时后台自动刷新目标账户额度（期间显示「正在检查目标额度」），弹窗两侧分别展示「当前账户」与「切换为」的额度摘要，例如 `5 小时 72% · 每周 54%`。
- **状态判定**（`quotaStatusOf`）：任一核心额度窗口 `limitReached` / 已用百分比 ≥ 100 / 剩余 ≤ 0 → `exhausted`；最低剩余百分比 ≤ 设置中的低额度阈值 → `low`；无额度数据或非 OAuth → `unknown`；其余 `ok`。
- **弹窗警告**：`exhausted` 显示「目标账户额度已用尽（…），切换后可能无法继续使用」；`low` 显示「目标账户额度偏低（…）」；`reauth` 提示需重新登录；`unknown` 提示暂无额度数据、切换时自动检查。警告不阻断切换。
- **后端复核**：`prepare` 阶段再次判定并给出阶段结果；结果页对 `exhausted` 再次提示「目标账户额度已用尽，请注意重置时间。」；`targetQuota` 写入 `SwitchResult`。

### 运行状态与账户检测

- **总览页「运行检测」条**：本机登录是否与当前账户一致、Codex 是否运行、历史会话文件数量、额度状态；存在问题时直接显示。
- 点击「重新检测」会重新读取 `auth.json`、对账活动账户、检查令牌与额度、扫描进程，并刷新历史摘要。
- 应用启动、扫描本机凭证、扫描刷新、手动刷新与切换后均会自动对账；外部改动 `auth.json` 后活动账户标记会自动同步。
- 若切换前 Codex 桌面端正在运行，切换流程会先关闭 Codex 进程，写入并校验新凭证后自动重新打开；若无法关闭运行中的 Codex，切换会取消并保持原登录不变；无法自动重新打开时结果弹窗给出警告，可手动启动。若切换前 Codex 未运行，`close` 与 `relaunch` 标记为跳过，不会主动打开 Codex。

## 额度预警与自动切换

- **总览预警条**：当前 Codex 账户任一核心额度窗口偏低时显示「额度预警」，并给出额度最高的健康备用账户与「切换到 …」按钮。
- **自动切换设置**（设置 → 提醒与后台 → 额度预警自动切换）：
  - 开关默认关闭；阈值 10% / 15% / 20%，默认 15%。
  - 仅在刷新全部账户（启动、定时、手动刷新全部）后评估；单账户刷新不触发。
  - 备用账户条件：OAuth、状态正常、无耗尽窗口、所有核心窗口剩余均高于阈值；按“最低剩余百分比”从高到低选择。
  - 同一低额度签名 5 分钟冷却；无可选备用账户时发出「额度预警」通知并保持当前账户；切换失败不会退出当前登录。
  - 成功后系统通知“额度预警 · 已自动切换”，界面 toast 显示结果，快照中的当前账户、运行检测与续接点同步更新。

## 任务续接与断点蓄力

- `ResumePoint` 持久化在 `vault.json`：包含来源/目标账户、任务标题、工作目录、会话文件数、续接提示词与状态（`pending / resumed / dismissed`）。
- 续接点存在时，标题栏下方常驻「已保留上次任务」横条，展示来源 → 目标账户、会话文件数与工作目录，并提供「继续任务 / 忽略」。
- 点击「继续任务」会通过主进程将续接提示词写入系统剪贴板，并将续接点标记为 `resumed`；在 Codex 中粘贴即可从上次断点继续。不会自动向 Codex 发送消息或修改会话内容。
- 线程标题优先读取 `state_5.sqlite` 的 `threads` 表（只读、不打开写事务）；数据库不可用或为占位文件时回退到最新 rollout 文件；两者都没有则跳过续接点。
- 任务断点只落在 CodexVault 自己的保险库中，不复制、不改写你的聊天记录与项目。

## 账号登录型账户与内置验证器

- **入口**：添加账户 → 账号登录，填写邮箱、密码与 2FA 密钥（可选，支持原始 Base32 或 `otpauth://totp` 链接）；在邮箱输入框粘贴 `邮箱----密码----2FA密钥` 会自动拆分到三个字段。
- **登录窗口**：主进程启动仅用于本次登录的 `BrowserWindow`（无应用 preload、`show:false` + `skipTaskbar` 默认隐藏、单次随机内存 session、拒绝权限请求与下载、导航仅限 OpenAI / ChatGPT 域名与本地回调），加载 `{CODEXVAULT_AUTH_BASE_URL}/oauth/authorize`；默认端点为 `https://auth.openai.com`，使用 PKCE S256 与随机 `state`。
- **自动填入**：轮询登录页可见元素，按步骤填入邮箱、密码、本地生成的 TOTP 验证码并提交；遇到授权同意页自动点击一次。检测到人机验证、登录页错误提示或超时不会重复提交密码，只在此类需要人工处理时自动显示并聚焦登录窗口；手动推进后自动填入继续。
- **无痕匿名登录**：每次账号密码登录创建随机命名的临时内存会话分区（`codex-login-<uuid>`，不以 `persist:` 开头，不写入磁盘、不与主窗口或其它账户共享 cookie / 缓存 / localStorage / IndexedDB / Service Worker）；使用去掉 Electron 标识的桌面 Chrome UA 并统一 `zh-CN` 语言头。登录成功、失败、取消或超时后立即关闭窗口并执行 `clearStorageData / clearCache / clearAuthCache / closeAllConnections / clearData`。蓝奏云登录与分享页校验窗口采用同样的独立会话与清理策略。
- **回调与保存**：本地 `http://localhost:1455/auth/callback` 校验 `state` 后收到授权码，使用 `code_verifier` 调用 `/oauth/token` 换取 `access_token / refresh_token / id_token`；随后保存账户、刷新额度与会员信息。整个过程进度通过 `vault:login-progress` 同步到添加弹窗。
- **加密存储**：令牌与登录信息（邮箱、密码、2FA 密钥与参数）一起加密写入该账户的 `spaces/<spaceId>/credential.enc`；`vault.json` 只保存 `loginEnabled` / `totpEnabled` 标志，不含任何明文。通过 auth.json 或令牌重新导入同一账户、切换账户时把本机 `auth.json` 令牌捕获回保险库，都会保留已保存的登录信息；导出备份时也会以密文中的实际登录信息为准自动修正登录/2FA 标记。
- **内置验证器**：详情页「账号登录」卡片每秒读取该账户的当前 TOTP（默认 30 秒 / 6 位 / SHA-1，也支持 otpauth 指定的 SHA-256 / SHA-512、周期与位数），显示分组验证码与倒计时条；主窗口隐藏时暂停每秒轮询，恢复可见后继续；「重新登录」可留空沿用已保存密码与 2FA 密钥，或填写新密码 / 新密钥后重新走授权流程。
- **不使用第三方在线验证器**：不集成 2fa.fun 或任何需要上传密钥的网站；2FA 密钥只保存在本机系统加密凭证中，验证码由本地 RFC 6238 实现生成。

## 批量登录

- **入口**：添加账户 → 批量导入；每行一个账户，格式为 `邮箱----密码----2FA密钥`（2FA 可省略，只写 `邮箱----密码`）。最多 50 行。
- **执行**：逐行顺序调用同一套无感登录流程（本地 1455 回调端口一次只接受一个流程），每行实时显示当前步骤（打开登录页 / 填入账号 / 填入密码 / 2FA 验证 / 获取凭证）与结果。
- **逐行容错**：缺少分隔符、邮箱格式错误或字段过多的行直接标记为失败并显示原因，不会阻塞其它有效行；登录失败的行同样保留错误原因。可随时「取消批量登录」中止当前窗口与剩余队列。
- **完成**：全部处理完后显示汇总（已完成 x/y、失败 z）与逐行结果，点「完成」应用最新快照并提示新增/更新/失败数量。

## 账户加密备份与无损迁移

- **入口**：设置 → 备份与迁移 → 「导出账户」「导入账户」。导出时设置备份密码（至少 8 位，需二次确认），选择保存位置得到 `.cvault` 文件；导入时选择该文件，留空即可沿用上次成功使用并保存在本机的备份密码（`backup-passphrase.enc`），也可输入其他密码。
- **内容**：备份载荷包含全部账户（令牌、邮箱/密码/2FA 密钥、标签与备注、来源、创建时间、额度 / 会员 / 重置券缓存）以及全部设置偏好。
- **格式**：JSON 信封 `{ format: 'codexvault-backup', version: 1, kdf: { name: 'scrypt', salt, N: 16384, r: 8, p: 1, keyLen: 32 }, cipher: { name: 'aes-256-gcm', iv, tag }, data }`；密钥由备份密码经 scrypt（NFKC 归一化、随机 16 字节盐）派生，AES-256-GCM 带 AAD 校验；文件内不含任何明文令牌、密码、2FA 密钥或会话。
- **恢复**：按 id → 账户 ID → 邮箱合并到现有账户：不存在则新建（尽量沿用备份中的空间编号），已存在则更新；随后刷新 OAuth 账户额度并应用备份中的设置，恢复账号与偏好一并生效。
- **安全**：错误密码、被篡改的文件、非本应用格式或超限文件都会被拒绝；本机只保存最近一次成功使用过的备份密码（经系统安全存储加密、写入磁盘前即为密文，仅用于后续恢复免输），忘记密码仍无法解密备份文件。

## 蓝奏云备份与恢复

- **首页入口**：总览页顶部「蓝奏云备份」卡片。未连接时显示「未连接」与「连接并同步」；已连接时显示「已连接 · 用户名 · UID · CodexVault · N 份备份 · 上次时间」，并提供「立即同步 / 云端恢复 / 断开」。
- **连接与同步**：点击「连接并同步」打开云弹窗，填写蓝奏云账号、蓝奏云密码与备份密码（至少 8 位）。登录在独立的隐藏浏览器窗口内自动填入账号密码提交；出现滑块/验证码或异常时自动显示并聚焦该窗口由你完成，之后流程继续。连接成功后读取用户资料（UID 取自 `ylogin` Cookie，用户名尽力解析个人中心页 `/u/<name>`）、列出根目录寻找 `CodexVault` 文件夹（不存在则自动创建）、生成含全部账户凭证（令牌、登录信息、2FA 密钥）与设置偏好的加密 `.cvault` 备份并上传；文件夹已存在时不重复创建；连接会话有效且已保存备份密码时，弹窗只显示「已保存登录会话与备份密码」与「更换账号或密码」入口，不再要求输入密码。弹窗关闭后首页卡片自动刷新为已连接状态。
- **立即同步**：已连接且已保存备份密码时，点击首页「立即同步」直接复用会话上传新备份（无弹窗，期间按钮显示「同步中」），完成后首页卡片更新备份数量与上次同步时间并 toast「已同步到蓝奏云」；会话失效时回退到云弹窗重新登录。同步同时把云端独有或更新的账户写回本机（不覆盖本机设置、不为回写账户额外请求额度），返回的 `snapshot` 立即刷新界面，toast 追加「同步回本机 N 个账户 / 更新本机 N 个账户」。
- **云端合并与去重**：每次上传前先列出 `CodexVault` 文件夹并读取最新一份云端备份，用当前备份密码解密后与本地账户合并为一个快照再加密上传。去重匹配按 OAuth 账户 ID → 邮箱、API Key 指纹（SHA-256 摘要）→ 账户 id；同一账户保留更新时间较新的凭证（比较 `lastRefreshedAt`、`tokenExpiresAt`、`updatedAt`、`createdAt`），并补齐较新一侧缺失的刷新令牌或登录信息（邮箱/密码/2FA 密钥）；只要登录账户一致，另一台设备仅含令牌的凭证不会覆盖本机或云端已有的登录信息（邮箱/密码/2FA 密钥），恢复云端备份时同样保留本机同账户的登录信息；保留本地账户顺序、id、已填写的标签/备注与本地设置，云端独有账户追加到末尾。上传成功后 toast 会显示「合并云端 N 个账户」或「云端共 N 个账户」。若云端最新备份读取或解密失败，则中止本次上传并提示原因，不会用未合并的本地数据覆盖云端。上传成功后若云端存在本机没有的账户或严格更新的凭证，会按同一合并规则写回本机（`VaultService.mergeCloudAccounts`：只处理云端独有或严格更新的账户，保留本机标签/备注与已有登录信息，不改设置、不逐个刷新；回写失败只标记「本机同步未完成」，不影响已上传的云端备份）。
- **同步稳定性**：蓝奏云请求对网络错误与 5xx 自动重试（最多 2 次退避，单次超时 30 s；上传、创建文件夹与删除文件不盲目重试，上传超时 90 s）；云端备份下载/挑战求解失败自动重试 1 次；校验窗口在加载失败或超时时保留已获 Cookie（超时 12 s）；云端配置 `cloud/lanzou.enc` 原子写入在 Windows 文件锁（EPERM/EACCES/EBUSY）下退避重试最多 6 次，避免恢复/同步收尾阶段因短暂占用失败；备份前检测与合并、加密、上传、校验分阶段上报进度。
- **备份前 / 后数据检测**：上传前 `verifyBackupPayload` 检查账户数量、凭证完整性（缺少访问令牌/API Key/登录信息直接失败）、登录标记与凭证一致性（旧数据残留的不一致标记仅提示，并按加密凭证中的实际登录信息自动修正，不再阻断上传）、重复账户（提示合并去重）、OAuth 刷新令牌与设置偏好；其余失败项会中止上传。上传后回读刚上传的 ZIP：确认云端列表存在该文件、`backup.cvault` 的 SHA-256 与上传内容一致、当前备份密码可解密、账户数量与合并结果一致；结果写入 `precheck / postcheck`，失败时仍保底保存会话并在 toast 显示「校验未通过」。
- **云端凭证查看与删除**：首页云卡片与设置页新增「云端凭证」入口，实时读取最新云端备份并解密列出每个凭证（名称、邮箱、OAuth/API Key、2FA、本机已有/仅云端），可手动刷新。删除时重建不含该账户的加密备份并上传，同时清理旧的云端备份文件，避免被删凭证残留在历史档案中；确认框默认勾选「保留本机账户」，勾选「同时从本机移除该账户」才会联动删除本机凭证（并立即刷新快照）。
- **恢复报告**：本地导入或云端恢复完成后弹出结果弹窗，列出新增凭证的名称、邮箱、认证方式、是否含登录信息 / 2FA，以及更新账户数量与文件名。
- **登录弹窗与直接拉取**：蓝奏云弹窗顶部提供「备份到云端 / 从云端拉取」分段切换，标题、占位符、提交按钮（「登录并备份 / 登录并拉取 / 立即备份 / 从云端拉取」）与底部提示随模式变化；未连接时可从首页「登录并拉取」直接进入拉取模式，登录成功后直接读取 `CodexVault` 文件夹最新备份并恢复，不要求先上传；云端还没有备份时提示并可一键切换为备份模式。会话有效且已保存备份密码时可直接点「立即备份 / 从云端拉取」；连接会话与备份密码均已保存时弹窗默认隐藏全部密码输入框，未连接但已保存备份密码时仅要求输入蓝奏云账号与密码，并在弹窗内说明「登录蓝奏云后将自动沿用，恢复时无需再次输入备份密码」，仍可通过「更换账号或密码 / 使用其他备份密码」展开字段；忙碌时可取消，取消完成后关闭弹窗不再停留；登录验证窗口只在首次显示或提示变化时聚焦，不再随轮询反复抢焦点。
- **自动建夹与保留**：首次备份调用蓝奏云接口（`task=47` 列出文件夹）检查根目录，若无 `CodexVault` 则通过 `task=2` 创建并复用其文件夹 ID；上传走 `html5up.php` multipart（`task=1, vie=2, ve=2, id=WU_FILE_0, folder_id_bb_n, name, upload_file`，与蓝奏云网页版当前上传接口一致），文件名为 `CodexVault-YYYYMMDD-HHmmss.zip`（标准 ZIP：deflate/store、UTF-8 文件名、CRC-32；内含 `backup.cvault` 与 `meta.json`）；上传后仅保留最近 5 份 `CodexVault-*.zip`，其余通过 `task=6` 删除。
- **云端恢复**：点击「云端恢复」列出 `CodexVault` 文件夹中的备份（默认最新，也可指定文件名），通过 `task=22` 获取分享地址与分享密码；解析分享页中的 `isngis` / `kdns` 签名，携带文件 ID 调用 `apifile2.woozooo.com/ajaxfile.php?file=<id>` 获取跳转地址；在隐藏窗口中打开跳转页（`*.lanrar.com`）完成 `acw_sc__v2` JS 校验并收集 Cookie，再请求跳转地址跟随 302 到文件 CDN 下载 ZIP；读取 `backup.cvault` 解密并恢复账户与设置，toast「已从云端恢复」。分享页或跳转页需要校验时，客户端通过隐藏窗口求解后自动重试。
- **会话与备份密码**：登录成功后的 `ylogin`、`phpdisk_info` 等会话 Cookie、用户名、UID、文件夹 ID、备份数量与备份密码保存在本机加密文件 `cloud/lanzou.enc`（DPAPI / 钥匙串）；备份密码另存一份到 `cloud/passphrase.enc`，断开云连接只删除 `lanzou.enc`，因此重新登录后恢复无需再次输入备份密码。**不保存蓝奏云密码**；会话失效时才要求重新输入蓝奏云密码。
- **设置页**：设置 → 备份与迁移保留同一套本地与云端入口，云端状态行同步显示「· N 份备份」。
- **说明**：蓝奏云没有官方开放 API，以上流程基于网页端实际接口整理；仅依赖 HTTPS 接口，不自动下载/执行任何云端文件，只读取自己上传的 ZIP 中的 `backup.cvault`。同步在连接成功、点击「立即同步」或设置页执行备份时触发，不是后台定时同步。蓝奏云网页端改版（旧 `fileup.php`、`ajaxm.php` 已不可用）后，本版已切换为 `html5up.php` 与新版分享下载链路；若后续再次改版，备份/恢复可能失败并提示。

## Codex 应用控制与 GPT 网络监测

- **总览系统条**：账户总览标题下新增一行系统条，左侧「Codex 应用」显示当前状态（运行中 / 未运行），右侧并排「打开 Codex」「关闭 Codex」按钮；按钮执行期间显示「打开中… / 关闭中…」。点击「打开 Codex」会实际启动 Codex 桌面应用并等待进程出现后刷新运行状态；已在运行时提示「Codex 已在运行」。点击「关闭 Codex」结束 Codex 主进程树并再次检测确认；未运行时提示「Codex 未在运行」，仍有残留进程时提示「Codex 未能完全关闭」。操作完成后快照与运行检测条同步更新。
- **切换自动重启修复**：关闭阶段只对主进程根节点调用 `taskkill /T /F`，子进程随进程树退出后不再被误计为「未能关闭」；启动阶段先规范化首选路径（避免启动 `resources\codex.exe` 等辅助程序），再依次尝试本地安装、Store 执行别名、`WindowsApps\OpenAI.Codex_*\app\ChatGPT.exe`、开始菜单快捷方式与 AppsFolder AppID 激活，并等待真实进程出现后判定成功。
- **GPT 网络监测**：系统条右侧「GPT 网络」实时显示状态点、状态与延迟，并显示上次检测时间与手动刷新按钮。主进程 `NetworkMonitor` 先探测 `https://chatgpt.com/cdn-cgi/trace`，失败时回退探测 `https://auth.openai.com/.well-known/openid-configuration`：主探测可达显示「正常 · N ms」；仅回退可达显示「部分可用 · N ms」；均不可达显示「不可用」（悬停提示具体原因、目标主机与检测时间）。
- **轮询策略**：窗口可见时每 10 秒自动探测一次（通过 Electron `net.fetch`，遵循系统代理）；主窗口隐藏到托盘时暂停轮询，重新显示时立即刷新；手动点击刷新按钮可随时重新检测。冒烟/测试可通过 `CODEXVAULT_NETWORK_PRIMARY_URL` 与 `CODEXVAULT_NETWORK_FALLBACK_URL` 指向本地 mock 探针。

## 诊断与报错监测

- **Codex 报错扫描**：主进程读取 `%LOCALAPPDATA%\Codex\Logs` 下最新的 4 个 `*.log`（每个最多末尾 256 KB），仅提取时间戳后级别为 error / fatal / critical / crit 的条目，保留最近 60 条（含原始日志行 `detail`）并自动脱敏 JWT / Bearer / `sk-` 密钥；总览系统条显示可点击的「Codex 报错 N 条」徽标，设置页「诊断与报错」展示汇总与最近 3 条。
- **反复重连识别**：同一次扫描会解析 durable 远程连接日志（`app_server_connection.reconnect_scheduled` / `websocket_error` / `connection_failed_before_ready` 与 `hostId=durable` 的 `next=connected`），汇总重连次数、最近错误与当前是否仍在重连（`codexReconnects`）；清理基线同样作用于重连统计。连续重连 ≥2 次且最新失败晚于最近成功连接时，总览显示「Codex 反复重连 N 次」徽标，弹窗顶部展示横幅、最近错误与「应用代理并重启 Codex」按钮（`codex:repair-network`）。
- **报错详情弹窗**：总览报错徽标、设置页「查看详情」或 `Ctrl/Cmd+Shift+D` 打开 `DiagnosticsModal`，列出 Codex 报错（级别、时间、文件、消息，可展开「原始日志」）与应用异常（范围、时间、消息，可展开详细堆栈）；支持「复制详情」「重新检测」「一键清理」。诊断数据由共享 `AsyncResource` 驱动，弹窗、总览与设置页同步刷新。
- **一键清理**：`clearDiagnostics` 截断 `logs/diagnostics.jsonl` 并把当前时间写入 `logs/codex-cleared.json` 作为 Codex 报错基线；`scanCodexLogs` 只统计时间戳晚于基线的报错，已读报错不再计数也不会进入后续汇总，新报错仍会正常显示。不删除也不修改 Codex 自身日志文件。
- **应用异常记录**：主进程 `uncaughtException`、`unhandledRejection` 与渲染层 `window.onerror`、`unhandledrejection` 统一写入 `<数据目录>/logs/diagnostics.jsonl`（最多保留 80 条，自动脱敏）。
- **界面错误边界**：React 根节点由 `ErrorBoundary` 包裹，渲染异常时上报诊断并显示「重新加载 / 返回」，避免白屏。

## 后台无感令牌续期与订阅监测

- **后台维护调度器**：`BackgroundKeeper` 每 10 分钟运行一次（启动 15 秒后首检），依次执行令牌续期与订阅探测；两次检查重叠时跳过，异常静默不打扰界面；设置页关闭任一开关后立即重启调度，两者都关闭时停止定时器；`CODEXVAULT_NO_AUTO_START=1`（冒烟/测试）时不启动。
- **无声令牌续期**：`VaultService.renewExpiringTokens` 针对 OAuth 账户判断：访问令牌 24 小时内到期（若近 6 小时内刚续期则收紧到 10 分钟）或超过 7 天未刷新时调用 `/oauth/token` 轮换令牌；只更新密文中的令牌与身份元数据，保留登录信息、额度/订阅缓存，不请求额度接口、不触发刷新完成回调与任何通知。刷新前与普通刷新任务互斥，避免刷新令牌并发轮换；授权被撤销时标记需重新登录，网络失败保持原状态静默等待下次。
- **订阅自动检测**：`VaultService.refreshSubscriptionStatuses` 按账号每小时 TTL 静默请求 `/backend-api/accounts/check/v4-2023-04-27`，解析 `subscription.status`、`cancel_at_period_end`、`auto_renew`、`will_renew`、`renews_at`、`cancels_at` 等字段并更新订阅快照；总览会员列、详情会员卡显示「自动续费 · N 天」「已关闭续费 · N 天」「扣款异常」「已失效」，会员卡明确续费状态与到期日；后台失败保留上次快照。
- **设置开关**：「提醒与后台」新增「后台自动续期令牌」「自动检测订阅状态」两个开关，默认开启，随设置持久化并进入加密备份。

## 自适应框架、异步多轮加载与并发架构

- **自适应框架引擎**：`AdaptiveEngine` 监听窗口尺寸、DPI 与 `prefers-reduced-motion`，将 `compact / standard / wide` 布局与 `compact / regular / relaxed` 密度写入 `<html data-layout data-density>` 与 CSS 变量（`--adaptive-sidebar`、`--adaptive-content-max`、`--adaptive-gap`、`--adaptive-columns`），侧栏宽度、页面留白、表格与卡片密度随之调整，无需重新挂载组件。
- **异步数据展示**：`AsyncResource` 实现 stale-while-revalidate——已有缓存时先展示旧数据并标记「刷新中」，后台完成后原地替换；并发加载自动去重，失效后忽略过期响应；云端凭证列表在共享资源中复用，二次打开无闪烁。
- **多轮无感加载**：`ProgressiveLoader` 按轮次顺序执行后台任务（总览进入时第 1 轮刷新云状态、第 2 轮加载诊断摘要），单轮失败只记录错误不阻塞后续轮次，可取消；主界面始终可交互。
- **多线程并发架构**：备份加密/解密的 scrypt 派生与 SHA-256 摘要改为异步执行（libuv 线程池 / WebCrypto），不阻塞 Electron 主线程；本地与云端备份合并、前后校验异步进行。

## 重置倒计时能量圈与实时倒计时

- **总览**：每个账户的核心额度窗口（5 小时 / 每周）以能量圈 + 秒级倒计时并排展示：圆环弧长 = 剩余时间 ÷ 该额度窗口总时长（取 `windowSeconds`），随时间收缩；倒计时格式为 `HH:MM:SS`，超过 24 小时显示 `N 天 HH:MM:SS`；下方为重置时间（今天 / 明天 HH:mm）。
- **详情**：额度卡的每个窗口块与总览一致，显示能量圈、实时倒计时与重置时间，倒计时每秒刷新。
- **侧栏**：每个账户行右侧显示其最近一个核心窗口的能量圈与倒计时。
- **实时刷新**：`useNow(1000)` 每秒驱动重渲染；`resetCountdown(resetsAt, windowSeconds, now)` 为纯函数：重置时间未知时显示「重置时间未知」且不显示比例弧；到达重置时间显示「即将重置」且圆环归零；缺少窗口时长时仅显示底环与倒计时（`fraction` 为 `null`）。
- **配色**：正常为蓝色 / 青色，低额度或耗尽时为警示色（`danger`）。

## 内存占用调优

- **主进程**：`app.disableHardwareAcceleration()` 使用软件合成，避免额外 GPU 进程开销；`disable-http-cache` 不保留 HTTP 磁盘缓存；主窗口隐藏到托盘时调用 `session.clearCache()`，并每 10 分钟对仍隐藏的窗口再清一次（`unref` 定时器，不阻止退出）。
- **渲染层**：`Onboarding / LocalImportPage / SettingsPage / AddAccountModal / EditAccountModal / ConfirmDialog / SwitchConfirmModal / LoginModal` 使用 `React.lazy` + `Suspense` 懒加载，构建产物拆分为首屏 `index-*.js` 与多个按需加载 chunk，首屏不解析设置页与各弹窗代码。
- **验证器**：详情页内置验证器在 `document.visibilityState === 'hidden'` 时暂停每秒 TOTP IPC 轮询，回到可见后恢复。
- **度量口径**：冒烟脚本读取 Electron `app.getAppMetrics()`，以 `privateBytes`（缺失时回退 `workingSetSize`）求和作为私有内存，阈值 < 500 MB；源码冒烟实测 **283 MB**、打包后 exe 冒烟实测 **285–293 MB**（两次复测，均为 4 个进程），同期 `workingSetSize` 直接相加为 624 / 628–634 MB（共享页被重复计入，仅作参考）。

## 交互、手势与按钮图标

- **账户翻页**：详情页返回按钮旁提供上一个/下一个账户按钮。
- **触摸板/触控板横滑**：在详情页用两指左右滑动（`wheel.deltaX` 累计 ≥ 70，500ms 防抖）切换到相邻账户。
- **键盘手势**：`Alt+←/→` 上一/下一账户；`Ctrl/Cmd+1..9` 直接打开第 N 个账户；`Ctrl/Cmd+,` 打开设置；`Ctrl/Cmd+Shift+D` 打开报错详情；`Esc` 关闭弹窗。
- **按钮细节**：统一 34px / 28px 两档；hover 时图标轻移 1px，主按钮出现克制投影；按下缩放 0.97/0.9；禁用 50% 透明；弹窗支持焦点循环与关闭后焦点恢复。
- **动效**：额度条进入时 `scaleX` 生长；切换阶段 running 高亮、done 对勾弹入、failed 淡红提示；续接条下滑进入；所有动效在 `prefers-reduced-motion` 下降级。

## 品牌与视觉升级（v1.2.0）

- **新版 LOGO 与图标**：`resources/logo.svg` 与 `src/renderer/src/assets/logo.svg` 重绘为渐变蓝圆角底 + 斜叠账户卡片 + 渐变钥匙孔的盾牌式标记；`npm run icons` 重新生成 `build/icon.png / icon.ico / icon.icns`、`resources/tray.png` 与 `resources/icons/icon-16..1024.png`。标题栏显示 22px 品牌图标与「凭证管家」标签，引导页 / 设置页关于卡片使用大号带投影 LOGO。
- **字体与图标细节**：Inter Variable / JetBrains Mono 启用 `cv02 / cv03 / cv04 / cv11` 与 optical sizing；全站 lucide 图标统一 1.8 线宽、不收缩；数字与倒计时保持等宽。
- **布局与层次**：卡片圆角 14px、柔和双层阴影，浅色令牌更清晰；标题栏与侧栏使用轻渐变，账户选中态带柔和投影；总览表格表头半隔断、当前行蓝色渐变与左侧指示条；系统条、蓝奏云卡片图标置于渐变圆角底座；引导页与欢迎卡加入径向光晕与新版 LOGO 投影；弹窗圆角 16px 与更深层次阴影。
- **交互细节**：可点击的报错徽标与详情弹窗、订阅卡续费状态、蓝奏云分段切换与取消即关、设置页诊断区「查看详情 / 一键清理 / 重新检测」三个紧凑按钮、快捷键扩展。

## 文案精简

- 已移除卡片、弹窗、设置页、空状态与侧栏中的说明句、脚注和副标题，只保留数据、状态标签、按钮与必要警告（凭证失效、加密不可用、Codex 正在运行、目标额度不足、刷新失败等）。

## 界面预览

| 引导页 | 账户总览（控制条 + 网络监测 + 能量圈） |
| --- | --- |
| ![引导页](docs/screenshots/01-onboarding.png) | ![账户总览](docs/screenshots/05-accounts-overview.png) |

| 切换前确认（额度对比与低额度警告） | 切换检测结果（9 项检测 / 9 阶段） |
| --- | --- |
| ![切换确认](docs/screenshots/06-switch-account.png) | ![切换检测](docs/screenshots/07-switch-checks.png) |

| 切换后：运行检测 + 额度预警 + 续接条 | 自动切换设置 |
| --- | --- |
| ![切换后总览](docs/screenshots/08-accounts-overview-switched.png) | ![设置](docs/screenshots/11-settings.png) |

| 添加账户：账号登录 | 登录型账户详情（内置验证器 + 精简后的隔离空间） |
| --- | --- |
| ![账号登录](docs/screenshots/12-add-account-login.png) | ![登录型账户](docs/screenshots/14-login-account-detail.png) |

| 批量导入（多行格式） | 批量登录结果（逐行状态） |
| --- | --- |
| ![批量导入](docs/screenshots/15-add-account-batch.png) | ![批量结果](docs/screenshots/16-batch-login-result.png) |

| 本地加密导出 | 蓝奏云云端备份 |
| --- | --- |
| ![导出账户](docs/screenshots/18-backup-export.png) | ![云端备份](docs/screenshots/19-cloud-backup.png) |

| 蓝奏云已连接（备份与迁移） | 云端恢复后的登录型账户 |
| --- | --- |
| ![云端连接](docs/screenshots/20-cloud-connected.png) | ![云端恢复](docs/screenshots/21-cloud-restored.png) |

| 首页蓝奏云卡片与系统条（已连接 · 用户信息 · 备份数） | 账户详情（能量圈 + 实时倒计时） |
| --- | --- |
| ![首页蓝奏云](docs/screenshots/22-home-cloud.png) | ![低额度详情](docs/screenshots/10-account-detail-low.png) |

| 云端凭证（实时查看 · 删除） | 恢复报告（新增凭证信息） |
| --- | --- |
| ![云端凭证](docs/screenshots/23-cloud-accounts.png) | ![恢复报告](docs/screenshots/24-restore-report.png) |

| Codex 报错详情（含反复重连修复） | 蓝奏云登录并拉取（免备份密码） |
| --- | --- |
| ![报错详情](docs/screenshots/25-diagnostics-detail.png) | ![登录并拉取](docs/screenshots/26-cloud-login-pull.png) |

| 浅色详情全貌 | 运行检测与预警 |
| --- | --- |
| ![账户详情](docs/screenshots/03-account-detail.png) | ![切换后总览](docs/screenshots/08-accounts-overview-switched.png) |

| 首页网络健康（三盏灯 · 归因 · 60 分钟波动 · 一键修复） |
| --- |
| ![网络健康](docs/screenshots/27-network-health.png) |

| 融合式状态中枢（摘要 · 待处理 · 按需网络详情） | 暗色主题（跟随系统 / 可切换） |
| --- | --- |
| ![状态中枢](docs/screenshots/05-accounts-overview.png) | ![暗色主题](docs/screenshots/28-overview-dark.png) |

> 截图由 `npm run smoke` 在隔离临时目录中自动生成，共 28 张；账户、额度与后端均为本地 mock 夹具。

## 隔离与切换的数据安全

```
%APPDATA%\CodexVault\
├─ vault.json                 # 设置、账户索引、activeAccountId、resumePoint、每个账户的元数据与额度缓存
├─ backups/auth-*.enc         # 未入库本机凭证的加密备份
├─ backup-passphrase.enc      # 最近一次本地导出/导入使用的备份密码（系统安全存储加密）
├─ cloud/lanzou.enc           # 蓝奏云会话 Cookie、用户信息、文件夹 ID、备份数与备份密码（DPAPI / 钥匙串 加密）
├─ cloud/passphrase.enc       # 云端备份密码记忆（断开云连接后保留，恢复免输）
├─ logs/diagnostics.jsonl     # 应用异常日志（脱敏，最多 80 条）
├─ logs/codex-cleared.json    # Codex 报错/重连统计基线
├─ logs/network-history.jsonl # 网络探测历史（归因、代理/上游可达性、重连状态，脱敏）
├─ logs/network-proxy.json    # 最近一次识别到的代理进程（用于自动重新打开代理）
├─ logs/user-proxy-env.json   # CodexVault 写入的用户级代理环境变量记录（用于还原）
└─ spaces/<spaceId>/
   ├─ credential.enc          # 该账户凭证密文（DPAPI / 钥匙串）
   └─ space.json              # 非敏感隔离元数据
```

- `vault.json` 与 `space.json` 不包含任何令牌；凭证密文独立存放在各自空间。
- 共享会话层（`CODEX_HOME`，默认 `~/.codex`）：`sessions/`、`archived_sessions/`、`state_5.sqlite`、`thread_history_1.sqlite`、`session_index.jsonl`、`.codex-global-state*`、`config.toml` 在切换中从不写入。
- 切换时仅原子替换 `auth.json`；运行中的 Codex 在写入前关闭、校验后重新打开。切换失败、写入校验失败或刷新失败时保留/恢复原 `auth.json`；不会调用 logout 或撤销令牌。
- 生产 CSP `connect-src 'none'`、`contextIsolation` + `sandbox`、窄 IPC 白名单、外部链接域名白名单；不记录令牌日志。

## 安装与交付物（Windows x64）

| 产物 | 大小 | SHA-256 |
| --- | --- | --- |
| `dist/CodexVault-Setup-1.5.0-x64.exe`（引导式安装版） | 126,444,857 字节（约 120.6 MB） | `81aa3a921df953c3e77b85cbb35d2583398dc7d93a84e664ed08eea7bfa0f68c` |
| `dist/CodexVault-Portable-1.5.0-x64.exe`（便携版） | 113,866,832 字节（约 108.6 MB） | `07f821caaf19ca1089117f3411495e1c5585cc2c2b0eb2274f67f1e3aba605f3` |
| `dist/win-unpacked/CodexVault.exe`（解包目录） | — | — |

- 安装版默认安装到 `D:\Program Files (x86)\CodexVault`，向导中可改目录；按机器安装并创建桌面/开始菜单快捷方式（NSIS `oneClick:false`、`perMachine:true`、`build/installer.nsh` 的 `preInit` 设定默认目录）。
- 便携版免安装；便携版不写入登录自启项。
- 校验和文件：`dist/SHA256SUMS.txt`。
- 未做商业代码签名；首次运行可能出现 SmartScreen 提示。

## 验证

- `npm run typecheck`：通过。
- `npm test`：**25 个测试文件、165 条用例全部通过**。本轮新增/更新覆盖：分层探测与归因（`network-probe.test.ts`：全部分类的归因、代理归属进程解析、端口提取、注入依赖的完整探测、代理覆盖开关）、网络历史（`network-history.test.ts`：追加/读取/按分钟汇总与成功率）、用户级代理环境变量（`user-proxy-env.test.ts`：注册表解析、写入与还原、不支持平台）、代理进程控制（`proxy-process.test.ts`：命令行分词、自动拉起/原命令行重启/失败分支）、一键清理（`network-cleanup.test.ts`：步骤顺序、测试模式跳过、失败与未配置代理）、自调整守护（`codex-network-guard.test.ts` 重写：健康静默、代理端口不可达自动重启、连续两次上游失败才重启与冷却、DNS 冷却、两次确认修复后判定上游波动、关闭自动修复仅提示、忽略过期/未运行/手动修复前的日志、失败与恢复事件）；既有代理注入、备份密码记忆、重连统计、失效账户、云端回写等用例继续通过。
- `npm run smoke`：真实 Electron + 本地 mock（OpenAI、蓝奏云与网络探针），**162 项断言全部通过**，页面/控制台错误为 0，生成 28 张截图。本轮新增覆盖：
  - 版本与诊断：设置页显示「v1.4.0 · 开发者 Zaaaki」；总览系统条显示「Codex 报错 2 条」与「Codex 反复重连 2 次」，点击打开报错详情弹窗（列出 `websocket closed`、`worker crashed`、文件名，自动脱敏 `sk-` 密钥），顶部展示「Codex 反复重连 2 次」横幅、最近错误 `Client network socket disconnected before secure TLS connection was established` 与「应用代理并重启 Codex」按钮，生成 `25-diagnostics-detail.png`；复制详情 toast；一键清理后弹窗显示「未发现 Codex 报错」、重连横幅与总览两枚徽标同步消失、设置页显示「未发现报错 / 查看详情 / 一键清理」。
  - 后台维护与网络自调整：设置页显示「后台自动续期令牌」「自动检测订阅状态」「代理恢复后自动修复 Codex 连接」「代理异常时自动重新打开代理」「为所有 Codex 启动方式写入用户级代理环境变量」开关；冒烟通过 `CODEXVAULT_NO_AUTO_START=1` 保持后台调度器与网络守护静默，避免干扰 mock 请求计数。
  - 首页网络健康卡片：显示三盏灯（代理 / Codex 通道 / 上游）、归因结论「直连可用」、最近 60 分钟波动趋势与四个动作按钮；「重新检测」触发新的后端探测；「清理网络残留」首次点击先出现「确认清理并重启代理」二次确认，确认后返回逐步结果（DNS 刷新在测试模式下跳过、代理控制禁用、重新检测）；「重新打开代理」在测试模式下为禁用；生成 `27-network-health.png`。冒烟通过 `CODEXVAULT_PROXY_OVERRIDE=none` 与 mock 后端地址运行，不触碰真实代理、用户环境变量与 DNS。
  - 本地免密恢复：导出后本机生成加密的 `backup-passphrase.enc`（不含明文密码）；导入时占位符变为「留空沿用已保存的备份密码」，输入错误密码被拒绝，清空后留空提交即沿用已保存密码恢复成功（`新增 1 个，更新 4 个`）。
  - 蓝奏云免密与双向同步：首次连接需填写备份密码，成功后生成加密的 `cloud/passphrase.enc`；再次打开已连接弹窗直接显示「已保存登录会话与备份密码」且密码输入框计数为 0；云端恢复弹窗同样无输入框并成功恢复；移除本机账户后「立即同步」把云端账户写回本机（toast「合并云端 1 个账户 · 同步回本机 1 个账户 · 前后校验通过」，列表恢复 5 个账户），随后云端恢复为「新增 0 个，更新 5 个」；断开蓝奏云后点击「登录并拉取」，弹窗只要求蓝奏云账号与密码并提示「已保存备份密码 · 恢复时无需再次输入备份密码」（备份密码输入框计数 0），登录后直接拉取恢复（`更新 3 个账户`，生成 `26-cloud-login-pull.png`），不新增上传。
  - 既有云端前后校验、恢复报告、云端凭证删除、合并去重、面板开关 Codex（带系统代理环境注入启动）、自适应 / 异步加载、九阶段切换、能量圈倒计时等继续通过。
  - 融合式状态中枢与暗色主题：首页显示「状态中枢」五块摘要（Codex / 网络 / 额度 / 云同步 / 待处理）与待处理列表（Codex 反复重连 2 次、Codex 报错 2 条），「网络详情」按需展开后网络健康卡片与一键清理继续可用；设置页「外观」可切换深色并回到跟随系统，生成 `28-overview-dark.png`；云同步、打开 / 关闭 Codex、运行检测均改为中枢内操作后继续通过。
  - 内存：私有内存合计 283 MB（4 个进程），断言 < 500 MB；`workingSetSize` 合计 624 MB 仅作参考。
- 对最终打包的 `dist/win-unpacked/CodexVault.exe`（v1.5.0）执行同一套端到端测试：**162 项断言全部通过**，页面/控制台错误为 0，私有内存 285–293 MB（4 个进程，两次复测：285 / 293 MB），`workingSetSize` 合计 628–634 MB；已核对 `app.asar` 版本 1.4.0、作者 Zaaaki，主进程包含 `CodexNetworkGuard / runNetworkProbe / classifyNetwork / restartProxyProcess / applyUserProxyEnv / runNetworkCleanup / mergeCloudAccounts / repairCodexNetwork / BackupPassphraseStore / resolveCodexLaunchConfig`，渲染层包含「网络健康 / 清理网络残留 / 重新打开代理 / 代理异常时自动重新打开代理 / 为所有 Codex 启动方式写入用户级代理环境变量」等文案，并保留 `await import("node:sqlite")` 动态导入。
- ZIP 兼容性：生成的压缩包已通过 Windows 自带 `Expand-Archive` 解压并逐字节比对 `backup.cvault` 与 `meta.json`。
- 蓝奏云无凭据探测：在隐藏 Electron 窗口中打开 `pc.woozooo.com/account.php?action=login` 会跳转至 `accounts.woozooo.com/accounts.php?action=login&ref=pc.woozooo.com` 登录页并渲染出 `#username`、`#password`、`#s3` 表单（登录按钮通过异步请求提交并跳转 `acc.php` 完成会话）。
- 真实蓝奏云账号验证（2026-12-17）：使用隔离数据目录启动应用，在界面完成「连接并同步」→ 隐藏窗口真实登录 → 读取资料与 UID → 扫描已有 `CodexVault` 文件夹 → 上传加密 ZIP → 首页卡片显示已连接与备份数 → 「云端恢复」下载、解密并合并成功（页面/控制台错误为 0）；验证上传的测试备份随后已删除，账号凭据未写入仓库或文档；该验证在源码构建与打包后的 `dist/win-unpacked/CodexVault.exe` 上均通过。
- 真实登录页无凭据探测：`https://auth.openai.com/oauth/authorize` 正常跳转至中文版 `/log-in`，识别到可见邮箱输入框与「继续」按钮，未出现人机验证；密码、2FA 与授权同意步骤未用真实账户验证，由本地 mock 登录页端到端覆盖。
- 真实 Codex 进程验证（2026-12-18）：本机 Microsoft Store 版 `OpenAI.Codex`（26.1212.5555.0，主进程 `app\ChatGPT.exe`）运行中执行账号切换（隔离数据目录 + mock 账户）：关闭阶段返回 `closed: 1, failed: 0`，不再误报子进程失败；随后自动重新启动新实例（进程 ID 全部更换，结果页「Codex 运行状态」显示「Codex 已重新打开」，无进程告警）；面板「打开 Codex / 关闭 Codex」在冒烟与真实环境中均实际启动/关闭该应用。`codex-windows-sandbox-service.exe` 为系统服务辅助进程，不计入应用进程。`test` 中 macOS `ps` / `kill` / `open -a` 分支未实测。
- 真实环境只读探测（2026-12-21）：`runNetworkProbe` 在本机实测返回 `cause=healthy`、`proxy.url=http://127.0.0.1:7890`（source=windows、listening=true）、归属进程 `FlClashCore.exe`（pid 26176，含原命令行）、DNS 正常、经代理访问 Codex 后端返回 HTTP 401（约 3.1 s）；代理路径正常时按设计跳过直连探测。
- 真实 Codex 重连根因与修复验证（2026-12-21）：本机日志 `%LOCALAPPDATA%\Codex\Logs\2026\12\17` 中 `hostKind=durable` 的 `app_server_connection.websocket_error`（ECONNRESET，`Client network socket disconnected before secure TLS connection was established`）与 `reconnect_scheduled` 反复出现；`curl` 直连 `https://codex-cloud-backend.chatgpt.com/` 超时、经系统代理 `127.0.0.1:7890` 返回 HTTP 401；用 Electron 45.8.1 内置 Node 24.24.0 实测 `https.Agent({ proxyEnv: { HTTPS_PROXY } })` 经代理返回 401。随后 `resolveCodexLaunchConfig` 读取本机注册表得到 `http://127.0.0.1:7890`（source=windows、reachable=true、`NODE_USE_ENV_PROXY=1`、`NO_PROXY=localhost,127.0.0.1,::1`），以 `childEnv` 调用 `launchCodexApp` 启动 Store 版 Codex 返回 `method=exe, envApplied=true`；20 秒内新日志出现 1 条 `hostId=durable ... next=connected`，`websocket_error` / `reconnect_scheduled` 为 0 条；最后关闭进程返回 `closed: 1, failed: 0`。
- 真实网络监测：Electron `net.fetch` 探测真实 `https://chatgpt.com/cdn-cgi/trace` 在当前网络下返回「正常 · 932 ms」，并在系统条显示。
- 真实 Codex 日志扫描：`scanCodexLogs` 读取本机 `%LOCALAPPDATA%\Codex\Logs` 最新日志，识别到 8 条 error/fatal 记录（如 `app_server_connection.websocket_error ... ECONNRESET`），并自动脱敏其中的密钥；缺失日志目录返回不可用。
- 已确认打包后的 `app.asar` 保留 `await import("node:sqlite")` 动态导入（只读任务断点不依赖外部 sqlite 包）。
- NSIS 默认目录通过 `build/installer.nsh` 的 `preInit` 写入；未自动点击真实安装向导。

## 项目结构

```
src/main/vault/
├─ service.ts         # 刷新、隔离空间、九阶段 switchAccount、后台续期、订阅探测、一键开关 Codex、代理修复、云端回写合并、失效账户剔除与额度守卫
├─ store.ts           # vault.json、spaces/<id>/、activeAccountId、resumePoint、设置
├─ codex-home.ts      # 共享 CODEX_HOME、历史签名、auth.json 序列化与原子写入
├─ thread-inspector.ts# state_5.sqlite 只读任务断点 + sessions 回退 + 续接提示词
├─ process-detect.ts  # Codex 进程检测、根进程关闭与准确失败统计、Store 版启动回退（exe/别名/AppsFolder）与子进程环境注入（childEnv）
├─ codex-proxy.ts     # 系统代理读取（环境变量 / Windows 注册表 / macOS scutil）、Codex 代理环境构建与端口可达检测
├─ codex-network-guard.ts # 自调整守护：分层探测 → 归因 → 重启代理 / 刷新 DNS / 带代理重启 Codex / 判定上游波动
├─ network-probe.ts    # 分层探测（代理端口与归属进程、DNS、经代理与直连到 Codex 后端）与归因分类
├─ network-history.ts  # 探测历史落盘与最近 60 分钟波动趋势汇总
├─ user-proxy-env.ts   # 用户级代理环境变量读写、还原与 WM_SETTINGCHANGE 广播（Windows）
├─ proxy-process.ts    # 代理进程识别、结束与按原命令行重新打开
├─ network-cleanup.ts  # 一键清理网络残留（DNS 缓存 + 本应用状态 + 代理核心 + 复测）
├─ passphrase-store.ts# 备份密码加密记忆（本地 backup-passphrase.enc / 云端 cloud/passphrase.enc）
├─ network-monitor.ts # GPT 网络实时探测（ChatGPT 主探测 + OpenAI 回退探测、10 秒轮询、隐藏暂停、离线时附带系统代理状态）
├─ login-controller.ts# 账号登录：本地 1455 回调、PKCE、隐藏窗口自动填入、匿名临时会话与清理
├─ lanzou-controller.ts# 蓝奏云连接：隐藏登录窗口、分享页 JS 挑战、独立会话与清理
├─ lanzou-client.ts   # 蓝奏云网盘接口：资料、文件夹、上传、列表、删除、分享与下载解析
├─ cloud-service.ts   # 云端备份/恢复编排：合并去重与回写本机、前后校验、云端凭证列表/删除、免密记忆；登录后直接拉取复用同一恢复链路
├─ background-keeper.ts# 后台维护调度：每 10 分钟静默续期令牌 + 按小时探测订阅状态，开关热更新
├─ backup.ts          # .cvault 异步加解密（scrypt 线程池 + AES-256-GCM）、载荷清洗、合并去重与数据检测
├─ diagnostics.ts     # 应用异常 JSONL（脱敏）、Codex 桌面日志扫描、durable 重连统计、报错基线与一键清理
├─ zip.ts             # ZIP 读写（deflate/store、CRC-32、防目录穿越）
├─ totp.ts            # 本地 RFC 6238 TOTP 生成与 otpauth:// 解析
├─ scanner.ts / paths.ts / credential.ts / jwt.ts / quota.ts / openai-client.ts
└─ electron-crypto.ts # safeStorage（DPAPI / Keychain）
src/main/index.ts      # 窗口、托盘、内存调优、网络监测、BackgroundKeeper、CodexNetworkGuard 与刷新定时器生命周期
src/renderer/src/
├─ App.tsx            # 页面、切换流水线状态、首页云状态、Codex 开关与网络状态订阅、懒加载与 Suspense、续接条、手势与快捷键
├─ components/        # Sidebar（版本署名）、OverviewPage（重连/需重新登录提示）、AccountDetail、QuotaCard、SwitchConfirmModal、CloudModal（免密/展开更换）、CloudAccountsModal、RestoreReportModal、DiagnosticsModal（重连横幅 + 代理修复）、NetworkHealthCard（网络健康三盏灯 + 趋势 + 一键修复）、StatusHub（融合式状态中枢）、ErrorBoundary 等
├─ hooks/useNow.ts    # 秒级时钟（详情 / 总览 / 侧栏倒计时）
├─ hooks/useLoginFlow.ts / useBatchLogin.ts # 单账户登录、批量登录队列与进度
├─ lib/adaptive-engine.ts # 自适应框架引擎（布局/密度/减少动效令牌）
├─ lib/async-data.ts  # AsyncResource（过期数据先展示）+ ProgressiveLoader（多轮渐进加载）
├─ lib/diagnostics-resource.ts # 诊断共享缓存（总览 / 设置 / 详情弹窗 / 一键清理同步）
├─ lib/network-resource.ts # 网络健康共享缓存（探测结果 + 趋势 + 用户环境变量状态）
├─ styles/theme-dark.generated.css # 暗色主题覆盖（由 scripts/gen-dark-theme.mjs 生成，勿手改）
├─ lib/format.ts      # 时间、额度与倒计时纯函数（countdownText / resetCountdown）
├─ lib/login-lines.ts # 批量账号行解析
└─ styles.css         # 浅色视觉系统、能量圈、切换进度、云卡片、动效
```

## 已知限制

- v2.0.0（Tauri/Rust）暂不包含内嵌 OAuth 自动重登与蓝奏云同步：账户失效时会在工作台提醒，可在 Codex 内重新登录后，用账户详情中的「同步本机登录」把新令牌回写保险库。本地加密备份 `.cvault` 与 v1 兼容；v1 对备份密码做 NFKC 归一化，非 ASCII 密码建议在 v2 中重新设置。
- 未使用真实 ChatGPT 账户进行公网联调；账号登录流程使用本地 mock 登录页完成端到端验证。真实 `auth.openai.com` 登录页的字段结构、人机验证与授权同意页可能随 OpenAI 更新：登录窗口会检测并在需要时提示手动完成，回调捕获与令牌交换仍会自动继续。
- 未集成 2fa.fun 等第三方在线验证器；2FA 密钥只保存在本机加密凭证中，验证码由本地 TOTP 实现生成。
- 本地登录回调固定使用 `http://localhost:1455/auth/callback`；端口被占用时会拒绝登录并提示关闭正在进行的 Codex 登录。
- 蓝奏云没有官方开放 API，云端备份/恢复依赖网页端接口（`pc.woozooo.com/doupload.php`、`html5up.php`、`apifile2.woozooo.com/ajaxfile.php` 等）；登录风控（滑块/验证码）会显示登录窗口由你手动完成，接口或分享页改版可能导致备份/恢复失败（失败会提示且不影响本地账户数据，仍可用本地导出备份恢复）。2026-12-17 已用真实账号验证登录、上传与云端恢复；若蓝奏云后续再次改版，接口仍可能失效。
- 蓝奏云登录会话 Cookie、用户名、UID、文件夹 ID 与备份数量保存在 `cloud/lanzou.enc`，备份密码同时保存在 `cloud/passphrase.enc` 与 `lanzou.enc`（均为本机加密文件），蓝奏云密码不保存；忘记备份密码仍无法解密本地或云端备份。云端每次备份后保留最近 5 份 `CodexVault-*.zip`，更早的会被自动删除。
- 备份密码免输依赖本机系统安全存储：首次在新设备或清除系统凭据后首次恢复仍需输入一次备份密码；更换备份密码后旧密码不再可用，可在弹窗「更换账号或密码 / 使用其他备份密码」中手动输入新密码。
- 云端同步在连接成功、点击首页「立即同步」或设置页执行备份时触发，不是后台定时同步；上传成功后的本机回写只更新云端独有或严格更新的账户，不覆盖本机设置、不自动刷新回写账户的额度，若多设备系统时间严重失真仍可能选到较旧凭证。
- 批量登录最多 50 行且顺序执行（本地回调端口一次只能处理一个登录流程），每行耗时约数秒；中途关闭弹窗会取消当前登录并停止剩余队列。
- 进程自动关闭与重新打开仅针对切换前已在运行的 Codex（Windows 匹配 `ChatGPT.exe` / `Codex.exe`，macOS 匹配 Codex 应用）；已在真实 Microsoft Store 版 Codex 上验证关闭与重启，macOS 仍未实测；若 Codex 以管理员权限运行而非提权启动的 CodexVault 可能无法关闭它（会提示未能完全关闭）；未找到程序或启动失败时结果弹窗仅给出警告、不中止切换。
- GPT 网络监测通过主进程探测 ChatGPT 与 OpenAI 登录端点判断当前可达性（遵循系统代理），每 10 秒轮询且窗口隐藏时暂停；离线时会附带系统代理端口状态（例如「系统代理 127.0.0.1:7890 未启动，请启动代理后重试」），显示结果不等同于 Codex 账户额度或登录态有效。
- Codex 系统代理注入仅对 CodexVault 直接启动的 `.exe` 生效（Windows 已实测）；通过快捷方式 / AppsFolder 激活或 macOS `open -a` 启动时环境变量不保证传递。系统代理仅支持 HTTP/HTTPS 代理（`HTTPS_PROXY`/`HTTP_PROXY` 或 Windows 系统代理 / macOS `scutil`），仅 SOCKS 或 PAC 自动配置脚本不会自动注入；用户级 `NO_PROXY` 若包含 OpenAI/ChatGPT 域名，注入时会从子进程 `NO_PROXY` 中移除它们。
- 网络自调整守护执行分层探测（启动 8 秒后首检，健康时每 60 秒、异常时每 20 秒一次）：代理端口不可达时自动重新打开代理核心（10 分钟冷却、每小时最多 3 次，设置「代理异常时自动重新打开代理」可关）；连续两次代理上游失败也会重启代理；DNS 异常时刷新缓存；代理链路正常但 Codex 仍在重连时带代理环境重启一次（5 分钟冷却），重启后 10 分钟内仍重连则判定为上游波动并停止自动重启；`CODEXVAULT_NO_AUTO_START=1` 时守护不启动。
- Codex 反复重连统计来自最近的桌面日志（最新 4 个 `.log` 末尾 256 KB），日志轮转或「一键清理」后旧记录不再计入；不同版本 Codex 的日志字段若变更，重连识别可能失效。
- 云端账户回写合并（`mergeCloudAccounts`）与断开后免密直拉由单元测试与本地 mock 冒烟覆盖；2026-12-21 未使用真实蓝奏云账号复测双向回写与免密直拉（真实账号此前验证了登录、上传与恢复）。
- 云端合并以账户凭证时间戳（`lastRefreshedAt` / `tokenExpiresAt` / `updatedAt` / `createdAt`）判断新旧，若多设备系统时间严重失真可能选到较旧凭证；读取或解密云端最新备份失败时会中止上传而不覆盖云端。本轮合并去重、前后校验、云端凭证查看/删除与恢复报告均由单元测试与本地 mock 端到端覆盖，未用真实蓝奏云账号复测这些新流程（上一轮真实账号验证了登录、上传与下载恢复）。登录标记修复（旧标记自动修正、切换与恢复保留登录信息）通过单元测试与 mock 覆盖，尚未在第二台真实设备上复测。
- 云端凭证删除会重建云端快照并清理旧的云端备份文件（仅保留新档案），避免被删凭证残留在历史备份中；删除全部凭证时清空云端备份文件；本机账户仅在勾选「同时从本机移除该账户」时才会删除。
- 备份后校验会再次从云端下载刚上传的 ZIP 做 SHA-256 与解密核对，因此一次备份包含一次额外下载；校验失败时上传文件仍保留并在 toast 标记「校验未通过」，可重试同步覆盖。
- Codex 报错监测仅扫描最近 4 个桌面日志文件的末尾 256 KB 并统计 error/fatal/critical 级别条目，列表最多展示最近 60 条（计数为全部匹配数），不读取正文中的普通警告；应用异常日志最多保留 80 条且写入前做正则脱敏；诊断信息可能滞后于实时输出。
- 一键清理只截断 CodexVault 的应用异常日志并写入 Codex 报错时间基线（`logs/codex-cleared.json`），不删除、不改写 Codex 自己的日志文件；清理后仅显示时间戳晚于基线的新报错，系统或日志时钟回拨可能导致旧报错重新出现。
- 后台自动续期与订阅检测每 10 分钟运行一次（启动 15 秒后首检），令牌在 24 小时内到期或超过 7 天未续期时静默刷新；网络失败不提示且保留原状态，授权被撤销会标记需重新登录。订阅探测依赖 `/backend-api/accounts/check` 返回的账单字段，字段缺失时状态可能保持「待确认」，且后台探测失败不会覆盖上次快照；`CODEXVAULT_NO_AUTO_START=1` 时禁用后台调度器与代理守护。
- 蓝奏云「登录并拉取」默认恢复最新一份云端备份，暂未提供多份云端备份的选择列表；该流程与登录弹窗新样式由单元测试与本地 mock 端到端覆盖，未在真实蓝奏云账号上复测本次新的直拉入口（上一轮真实账号验证了登录、上传与下载恢复）。
- 自适应布局与异步加载架构目前用于总览系统条、云端凭证列表（跨打开缓存）、诊断共享缓存与详情弹窗；多轮加载失败只记录在内存状态，不提供历史加载报告。
- 未在 macOS 上实际构建或公证；进程检测/关闭/重启、钥匙串读取与窗口样式已按双端编写，macOS 系统代理读取（`scutil --proxy`）与 `open -a` 启动路径未实测且 `open -a` 无法保证传递代理环境变量。
- 切换只更新 `auth.json`；运行中的 Codex 会被关闭并在切换后自动重新打开，历史会话与项目不变。
- 「继续任务」通过复制续接提示词并标记续接点实现，不会代你向 Codex 发送消息。
- 自动切换需要至少一个满足阈值条件的健康备用 OAuth 账户；当前账户需要重新登录时也走同一自动切换开关与 5 分钟冷却，网络错误不会被当作凭证失效。
- 便携版自解压外壳未单独做自动化启动验证；其内部 `win-unpacked` 应用已验证。
- 本次截图与任务断点测试使用占位 `state_5.sqlite`，真实 sqlite 分支由单元测试覆盖。
- 网络自调整的边界：只能自动修复本地原因（代理未启动、端口不通、代理上游失败、DNS 异常、Codex 未带代理环境）；OpenAI 上游故障、Codex 自身缺陷与账号问题只会明确归因并停止自动重启，不会假装修复。
- 自动重启代理会中断正在进行的高速下载或会议；仅在代理端口不可达或连续两次代理上游失败时触发，10 分钟冷却、每小时最多 3 次，可在设置中关闭。代理重启依赖已记录的代理进程信息（logs/network-proxy.json），从未识别到代理进程时只会提示手动启动；代理程序若由其 GUI 托管，会先等待其自动拉起，再按原命令行重启。
- 用户级代理环境变量（默认开启，仅 Windows）会影响该用户新启动的所有 Node / Electron 程序，且需要重启已运行的程序才生效；关闭开关或系统代理关闭时自动移除并还原原 NO_PROXY。macOS / Linux 不支持写入。
- 「清理网络残留」不做系统级 Winsock / TCP-IP 重置（需要管理员权限且要重启电脑），需要时请手动执行；DNS 刷新在非管理员会话下可能失败并如实提示。
- 网络探测每 20 秒包含一次代理端口检测、一次 DNS 查询与 1–2 次到 Codex 后端的 HTTP(S) 请求；探测历史仅保留最近 24 小时内的汇总读取，文件超过 512 KB 自动裁剪。
