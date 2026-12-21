# CodexVault · 视觉与交互规范（第二版）

## 1. 设计方向

- **定位**：给开发者日常使用的多账户凭证与额度管理桌面工具。
- **关键词**：克制、清晰、信息优先、浅色纸面。
- **原则**：去掉营销式大标题、英文眉题、发光渐变、装饰性仪表盘和说明性长文案；每个元素只承担一个明确功能。
- **视觉记忆点**：
  1. 左侧账户栏：每个账户显示「当前」标记与实时的 5 小时 / 每周额度小标签。
  2. 账户总览表：所有账户的额度、会员、状态、隔离空间并排展示，一眼比较。
  3. 隔离空间编号（如 `SP-38A1`）：把“每个账户各有独立凭证与缓存”变成可见的信息。

## 2. 品牌与图标

源文件：`resources/logo.svg`；导出：`resources/icons/icon-{16..1024}.png`、`build/icon.ico`、`build/icon.icns`。

- **背景**：饱和钴蓝 `#2454D6` 圆角方形，平面纯色，无渐变、无高光、无噪点。
- **图形**：两张错位叠放的账户卡片。前卡为白色，中心是钴蓝钥匙孔；后卡为浅蓝色，只露出一角，表示“多个账户在同一处管理”。
- **小尺寸**：16–32px 只保留蓝底、白卡、蓝钥匙孔和浅蓝后卡四个形状，轮廓清楚。
- **旧版淘汰原因**：旧标的黄铜密码盘、刻度、星芒、渐变与复杂描边在 16–32px 下发糊，且与旧界面的“AI 仪表盘”气质绑定。

## 3. 色彩

| 令牌 | 色值 | 用途 |
| --- | --- | --- |
| Fog | `#F4F5F7` | 主内容背景 |
| Surface | `#FFFFFF` | 卡片、表格、弹窗 |
| Sidebar | `#EEF0F4` | 侧边账户栏 |
| Line | `#E3E6EB` / 强 `#D2D7DF` | 分割线、控件描边 |
| Ink | `#171B22` | 主文字、关键数字 |
| Slate | `#4E5866` | 次级文字、按钮文字 |
| Muted | `#7A8494` | 标签、路径、说明 |
| Cobalt | `#2454D6` | 主按钮、当前账户、选中态、5 小时额度 |
| Teal | `#18A38D` | 每周额度 |
| Emerald | `#18805A` / 浅底 `#E7F5EF` | 可用、生效中、切换保留项 |
| Amber | `#A8620B` / 浅底 `#FFF5E5` | 额度告急、已关闭续费、缓存提示 |
| Red | `#C63C3C` / 浅底 `#FDECEC` | 失效、同步异常、移除 |

**用色约束**：主体永远是白、浅灰与墨色；钴蓝只给主操作与当前状态，青绿只给每周额度与健康状态。禁止渐变按钮、发光阴影、彩色光晕。

## 4. 字体

| 角色 | 字体 | 用法 |
| --- | --- | --- |
| 界面与数字 | Inter Variable + 系统中文（Segoe UI / PingFang SC / Microsoft YaHei） | 标题、正文、按钮、额度数字；额度与日期使用 tabular-nums |
| 等宽数据 | JetBrains Mono Variable | 账户 ID、空间编号、路径、文件路径、密文文件名 |

字号：页面标题 20px / 600，卡片标题 14px / 600，正文 13px，辅助 12px，标签 11px；额度主数字 30px / 600，会员日期 23px / 600，表格额度 15px / 600。全部本地打包。

## 5. 布局

```
┌ 标题栏 40px：LOGO CodexVault                 当前 Ops 备用 · 每 5 分钟刷新 ┐
├──────────────┬──────────────────────────────────────────────────────────────┤
│ 侧栏 236px    │ 主内容（浅灰底，白色卡片/表格）                               │
│ 账户     [+]  │ ┌ 页面标题 + 操作按钮 ──────────────────────────────────────┐ │
│ ┌──────────┐ │ │ 账户总览：账户 | 5 小时额度 | 每周额度 | 会员到期 | ...    │ │
│ │ 头像 名称 │ │ │ 行内：剩余% / 进度条 / 重置时间 / 切换 / 详情             │ │
│ │ 邮箱 当前 │ │ └───────────────────────────────────────────────────────────┘ │
│ │ 5时72% 周54%│ │                                                              │
│ └──────────┘ │ 详情页：左列「额度 + 凭证」  右列「会员 + 隔离空间」         │
│ 账户总览      │                                                              │
│ 本机导入      │                                                              │
│ 设置          │                                                              │
│ 加密提示      │                                                              │
└──────────────┴──────────────────────────────────────────────────────────────┘
```

- **窗口**：默认 1440×920，最小 1080×700；不使用窗口内滚动条作为主布局，只有主内容区与账户列表滚动。
- **断点**：≤1300px 详情双列改单列；≤1200px 侧栏缩至 214px 并隐藏总览“隔离空间”列；≤1100px 精简额外额度行。
- **空状态**：不显示侧栏，只保留居中白色卡片：图标、“添加第一个 Codex 账户”与两个按钮。不放示意数据、不放装饰插画、不放说明句。

## 6. 多账户信息架构

- **侧栏账户栏**：每个账户一行，显示头像、名称、邮箱、当前标记、5 小时/每周剩余百分比。账户多时独立滚动。
- **账户总览表**：列 = 账户 / 5 小时额度 / 每周额度 / 会员到期 / 状态 / 隔离空间 / 操作。
  - 行内额度：大号剩余百分比 + 5px 进度条 + 重置时间与倒计时。
  - 会员：日期 + 状态（自动续费 · N 天 / 已关闭续费 · N 天 / 已失效 / Free 套餐）。
  - 当前 Codex 账户行：浅蓝底 + 左侧 3px 钴蓝竖线 + 「当前」标签。
  - 非当前 OAuth 账户：提供「切换」主按钮；API Key 行禁用切换。
- **账户详情**：左列「额度」（双额度块 + 额外限额 + 补充额度/重置券 + 凭证）；右列「会员」与「隔离空间」。
- **隔离空间卡片**：紧凑四项：登录凭证（`credential.enc`）、额度缓存（独立）、别名与备注（独立）、聊天记录与项目（N 个会话文件）；并显示 `SP-xxxx` 与 `spaces/SP-xxxx` 目录。不保留说明句。
- **切换确认弹窗**：显示当前 → 目标与四条数据项（会话文件数量、config.toml 与 MCP、原登录凭证加密备份、任务断点自动记录），不保留说明段落。

## 7. 按钮与控件细节

| 类型 | 规格 |
| --- | --- |
| 主按钮 | 34px 高、8px 圆角、钴蓝实底白字；hover 变深、active 再深、disabled 50% 透明 |
| 次按钮 | 34px 高、白底 1px 灰描边；hover 浅灰底、active 更深 |
| Ghost | 无边框透明底，侧栏「添加」「详情」使用 |
| 危险按钮 | 仅删除确认弹窗用红底白字；详情页删除为 32px 图标按钮，hover 淡红底红字 |
| 小号按钮 | 28px 高、7px 圆角，用于表格行内「切换 / 详情」与设置按钮 |
| 分段控件 | 浅灰轨道 + 白色选中块 + 细阴影；选中项文字加粗，不使用彩色胶囊 |
| 开关 | 36×20px，开启为钴蓝；关闭为灰色 |
| 焦点 | 2px 半透明钴蓝描边；弹窗支持 Esc、遮罩关闭、Tab 循环、关闭后焦点恢复 |

## 8. 文案与动效

- **文案**：中文为主；不出现英文全大写眉题；标题不使用比喻、口号或营销句式；不保留说明句与脚注，只保留数据、状态与必要警告。
- **动效**：仅保留 120–180ms 的 hover/弹窗/Toast 过渡与刷新旋转；无浮动、无旋转光环、无背景网格。尊重 `prefers-reduced-motion`。
- **状态表达**：颜色永远搭配文字或图标（如“额度告急”“已关闭续费”“已保存”），不仅靠颜色区分。

## 10. 第三版交互增补（切换检测、预警与断点续接）

> 注：本节所述的 7 个切换阶段已在第 13 节扩展为九阶段（新增 `close`、`relaunch`，顺序调整），当前实现以第 13 节为准。

- **切换弹窗三态**：确认视图（当前 → 目标、4 条保留承诺）→ 进度视图（7 个阶段：等待 / 进行中 / 完成 / 跳过 / 失败，带图标与简短结果）→ 结果视图（9 项检测列表、通过数量、运行提示与续接点说明）。失败时在弹窗内显示原因并提供「重试」，不直接关闭。
- **运行检测条**：总览页标题下的一行状态条，依次显示状态点、运行检测、本机登录一致性、Codex 进程状态、历史会话数量、额度状态、问题标签与右侧「重新检测」按钮；信息过载时只显示第一条问题，完整问题列表在提示中保留。
- **额度预警条**：暖黄色提示条，左侧警示图标 + 标题/一句说明，右侧直接放置「切换到 {备用账户}」主按钮；开启自动切换时说明会改为“刷新时将自动切换到 …”。
- **续接条**：浅蓝底横条，位于标题栏下方；左侧历史图标，中部任务标题与“来源 → 目标 · 会话文件数 · 工作目录”，右侧「继续任务」主按钮与「忽略」Ghost 按钮。动作完成后横条收起。
- **手势**：详情页标题区返回按钮旁新增由两个 26px 按钮组成的账户翻页器；触控板横滑与 `Alt+←/→` 使用同一套循环逻辑；`Ctrl/Cmd+1..9` 直接打开账户，避免额外可见按钮占用空间。
- **图标与按钮动效**：hover 图标右移 1px，按下缩放；切换阶段完成时对勾以 0.24s 弹出；额度进度条以 0.55s 从左展开；续接条 0.24s 下滑出现；所有动效都有 `prefers-reduced-motion` 降级。
- **文案约束**：新增设置说明、检测详情均限制在一行内；检测结果用“标签 + 右侧结果”的结构，不增加段落。

## 11. 第四版：文案精简与账号登录型账户

> 注：本节所述的固定 `codex-login` 分区已在第 12 节改为每次登录随机命名的纯内存分区，当前实现以第 12、13 节为准。

- **文案精简**：删除隔离空间、凭证、会员、设置、添加账户、切换弹窗、删除确认、本机导入、引导页与侧栏中的所有说明句、副标题与脚注；卡片内仅保留数据行与状态标签，弹窗只保留必需警告与错误。设置页保留分段控件与开关本身，不再附带解释。
- **添加账户 → 账号登录**：新增第三个页签。三个字段：邮箱、密码（可切换显示）、2FA 密钥（可选，支持 Base32 / `otpauth://`）；粘贴 `邮箱----密码----2FA密钥` 自动拆分。提交按钮为「登录并添加」，进行中主体替换为 5 步进度（打开登录页 → 填入账号 → 填入密码 → 2FA 验证 → 获取凭证），底部变为「取消登录」。
- **登录窗口**：独立 520×760 `BrowserWindow`，父窗口为主窗口；无 preload、沙箱、内存 session（固定分区 `codex-login`）、默认拒绝全部权限与下载、`window.open` 全部拦截；主进程导航白名单 = 授权页同源（或 `*.openai.com` / `*.chatgpt.com`）与本地回调 URL。使用桌面 Chrome UA。
- **自动填入状态机**：每 450ms 探测页面可见控件 → 识别邮箱 / 密码 / 验证码（含分格输入）/ 同意页；填入后等待 160ms 再点击 `button[type=submit]`，等待 12 秒未推进则停下并提示手动；出现 `role=alert` 的错误后对该步骤不再自动提交，防止错误密码反复重试。验证码剩余 ≤ 2 秒时等待下一个时间窗再生成。人机验证（Cloudflare / Arkose iframe 或文案）出现时暂停并提示。
- **安全**：登录信息与令牌一起存放在 `credential.enc`（DPAPI / Keychain），`vault.json` 仅保存 `loginEnabled` / `totpEnabled`；IPC 只返回 6 位验证码与倒计时，密码与 2FA 密钥不出主进程、不进日志、不渲染。放弃 2fa.fun 等第三方验证器，改为本地 RFC 6238 实现。
- **账号登录卡片**：详情页左列额度卡下方；显示登录邮箱、2FA 状态、大号等宽验证码（3+3 分组）与倒计时条；底部「重新登录」。重新登录弹窗默认沿用已保存密码与密钥，可填写新密码 / 新 2FA 密钥覆盖，复用同一进度组件。
- **验证**：mock 服务新增 `/oauth/authorize` 多步登录页与 `authorization_code` 换令牌（校验 PKCE S256、redirect_uri、client_id），冒烟测试驱动真实 Electron 登录窗口完成自动填入并断言密文、TOTP 与重新登录。

## 12. 第五版：匿名无痕登录、批量登录与云端备份

- **无感（隐藏）登录窗口**：OpenAI 登录窗口创建时 `show:false` + `skipTaskbar:true`，正常自动登录全程不显示；只有出现人机验证、登录页错误提示、缺少 2FA 密钥或超时等待人工时，才 `setSkipTaskbar(false)` + `show()` + `focus()` 并显示提示条。窗口标题禁止被页面改写（`page-title-updated` 阻止），便于识别与自动化断言。
- **匿名无痕会话（取代固定 `codex-login` 分区）**：每次登录新建随机命名、仅内存的 session 分区（`codex-login-<uuid>`，无 `persist:` 前缀），不落盘、不与主窗口或其它登录共享 Cookie / 缓存 / localStorage / IndexedDB / Service Worker；会话级设置桌面 Chrome UA（去掉 Electron 标识）与 `zh-CN` 语言头；权限全部拒绝、下载阻止、弹窗拦截、导航白名单保持。结算（成功/失败/取消/超时）时关闭窗口后依次执行 `clearStorageData → clearCache → clearAuthCache → closeAllConnections → clearData`，分区对象随即丢弃。蓝奏云登录窗口与分享页挑战窗口使用同样策略。
- **添加账户 → 批量导入**：第四个页签（导入 auth.json / 手动填写令牌 / 账号登录 / 批量导入）。多行文本每行 `邮箱----密码----2FA密钥`（2FA 可省略），最多 50 行；解析器为纯函数 `parseLoginLines`，逐行错误不阻断其它行。`useBatchLogin` 顺序调用 `startLogin`，订阅 `vault:login-progress` 更新当前行步骤；每行状态 `pending / running / done / failed / cancelled`；运行中显示「已完成 x/y · 失败 z」与逐行列表，底部按钮变为「取消批量登录」；结束后显示「完成」，由 App 应用最新快照并 toast 汇总。
- **设置 → 备份与迁移（本地）**：导出/导入弹窗均要求备份密码；导出需二次确认。`.cvault` 为 JSON 信封：`format=codexvault-backup`、`version=1`、`kdf={scrypt,N=16384,r=8,p=1,keyLen=32,salt}`、`cipher={aes-256-gcm,iv,tag}`、`data`（base64 密文，AAD 绑定格式与版本）。载荷包含所有账户的密文材料（tokens + login）与元数据、额度/会员/重置券缓存，以及 `settings`；解密后逐字段清洗（空间编号正则校验、长度截断、状态枚举）再恢复。
- **合并与设置恢复**：恢复按 id → 账户 ID → 邮箱匹配现有账户；存在则更新（保留现有 id/spaceId/createdAt），否则新建（spaceId 占用时重新分配）。随后刷新 OAuth 账户、应用备份中的设置并触发 `onSettingsChanged`（重启调度器、自启与托盘菜单）。IPC 文件对话框在 `CODEXVAULT_BACKUP_SAVE_PATH / CODEXVAULT_BACKUP_OPEN_PATH` 存在时直写/直读，仅用于冒烟测试。
- **蓝奏云客户端**：`LanzouClient`（`pc.woozooo.com`，可被 `CODEXVAULT_LANZOU_BASE_URL` 覆盖）——`task=47` 列出文件夹、`task=2` 新建、`task=5` 分页列文件、multipart `fileup.php`（`task=1,vie=2,ve=2,id=WU_FILE_0,folder_id_bb_n,name,upload_file`）、`task=6` 删除、`task=22` 分享信息、分享页 iframe → sign → `ajaxm.php` → `/file/<url>` 302 → 直链下载；识别 `zt=9 / login not` 为会话失效。
- **蓝奏云登录与匿名**：`LanzouController` 在隐藏窗口打开 `{base}/account.php?action=login`（真实环境会 JS 跳转到 `accounts.woozooo.com` 并执行 `acw_sc__v2` 挑战），探测 `#username / #password / #s3` 后填入并提交；出现校验码/滑块或异常时显示窗口；成功后读取 `ylogin`、`phpdisk_info` 等 Cookie，随后清空并丢弃该临时会话。分享页校验同样在一次性隐藏窗口中完成，读取其 `acw_sc__v2` 等 Cookie 交给 Node 端继续请求。
- **云端编排**：`CloudService` 将 `{username, cookies, passphrase, folderName, folderId, lastBackup}` 加密写入 `cloud/lanzou.enc`（DPAPI / 钥匙串），不保存蓝奏云密码。备份：`ensureFolder('CodexVault')` → `service.createBackup(passphrase)` → ZIP（`backup.cvault` + `meta.json`）→ 上传 `CodexVault-YYYYMMDD-HHmmss.zip` → 列表保留最近 5 份并按数字 id 降序删除其余（尽力而为）。恢复：列出 `CodexVault-*.zip`（默认最新）→ `task=22` → 分享页挑战窗口 → 下载 → 解 ZIP（防穿越、限大小、CRC 校验）→ `service.restoreBackup`。
- **界面**：设置页新增「备份与迁移」卡片（本地：导出账户 / 导入账户；蓝奏云：连接状态、上次备份时间、备份到云端 / 从云端恢复 / 断开）。云弹窗显示进度条（`cloud:progress` 事件），连接成功后账号预填、密码与备份密码占位提示“留空沿用”。
- **验证**：单元测试 10 文件 86 条；冒烟 100 项（含隐藏窗口、无持久化登录分区、批量 2 成功 + 1 失败、本地备份信封与错误密码、云端隐藏登录 / 自动建文件夹 / ZIP 上传 / 会话复用 / 云端恢复与 TOTP）；ZIP 经 Windows `Expand-Archive` 校验。真实蓝奏云与真实 OpenAI 后续登录步骤未用真实账号实测，mock 与无凭据探测覆盖。

## 13. 第六版：切换预检、进程接管、首页云同步、能量圈与内存调优

### 13.1 切换前额度预检与预警

- **打开即检查**：`openSwitch` 在打开确认弹窗时后台调用刷新目标账户额度，期间向弹窗传入 `checkingQuota`，在两侧额度摘要下方显示旋转图标 +「正在检查目标额度」；刷新完成后展示最新额度并重新判定状态。
- **并排对比**：`.switch-card` 当前与目标两侧各增加 `.switch-card__quota`，格式为 `5 小时 72% · 每周 54%`（窗口短标签 + 剩余百分比），颜色随 `ok / low / exhausted / unknown` 变化。
- **状态定义**（`VaultService.quotaStatusOf`）：`exhausted` = `limitReached`，或任一核心窗口 `limitReached` / `usedPercent >= 100` / `remainingPercent <= 0`，或账户非 OAuth 或无额度窗口；`low` = 核心窗口最低剩余 ≤ `lowQuotaThreshold`；`unknown` = 无额度数据；其余 `ok`。
- **提醒层级**：
  - 确认弹窗：`reauth` →「目标凭证已失效，需要重新登录后再切换。」；`exhausted` →「目标账户额度已用尽（…），切换后可能无法继续使用。」；`low` →「目标账户额度偏低（…）。」；`unknown` → 中性提示「目标账户暂无额度数据，切换时会自动检查。」。警告使用 `.notice--warn.switch-warning`（`unknown` 为 `.notice--neutral`），不阻断切换。
  - 流程阶段：`prepare` 完成文案在 `exhausted` / `low` 时分别为「凭证有效，但目标账户额度已用尽」「凭证有效，目标账户额度偏低」。
  - 结果页：`SwitchResult.targetQuota === 'exhausted'` 时再次提示「目标账户额度已用尽，请注意重置时间。」；`warnings` 字段只承载进程类告警。
- **保留承诺**：`keep-list` 由 4 项增为 5 项，新增「Codex 进程 / 运行时自动重启」。结果摘要新增 `x/9 个阶段完成`。

### 13.2 九阶段切换与 Codex 进程接管

- **流水线**：`prepare → capture → checkpoint → close → write → verify → runtime → relaunch → resume`（`buildStageTemplate` 与 `SwitchConfirmModal.INITIAL_STAGES` 同步为 9 项）。只有 `auth.json` 被写入，会话、项目、SQLite 索引与 `config.toml` 不变。
- **进程检测**（`src/main/vault/process-detect.ts`）：
  - Windows：`tasklist /FO CSV /NH` 解析进程名与 PID，匹配 Codex / ChatGPT 相关进程；关闭前用 PowerShell CIM（`Win32_Process` 的 `ExecutablePath`）补全路径。
  - macOS：`ps -axo pid=,comm=` 检测 Codex 应用进程并记录路径。
- **关闭**（`closeCodexProcesses`）：Windows 对有 PID 的进程执行 `taskkill /PID <pid> /T /F`（含子进程树），只有进程名时回退 `taskkill /IM <name> /F`；macOS 先 `SIGTERM` 再 `SIGKILL`；返回 `{ closed, failed, paths }`。关闭成功后等待 350 ms 再写入 `auth.json`。
- **重新打开**（`launchCodexApp`）：仅当切换前检测到 Codex 正在运行时执行，优先使用关闭时记录的可执行文件路径；Windows 候选路径包括 `%LOCALAPPDATA%\Programs\Codex\Codex.exe`、`%LOCALAPPDATA%\Programs\ChatGPT\ChatGPT.exe`、`Programs\Codex\Codex.exe`、WindowsApps、Program Files 与开始菜单 `.lnk`（`cmd /c start`）；macOS 使用 `open -a`（`/Applications/Codex.app` 等）。找不到程序返回 `{ launched: false, error: '未找到 Codex 程序' }`。
- **阶段语义**：切换前 Codex 未运行时，`close` 与 `relaunch` 标记为 `skipped`（detail「Codex 未运行」），不会主动打开 Codex；启动成功后再等待 900 ms 并重新执行一次运行检测刷新缓存，`runtime` 检查以自动重启后的状态为准。关闭/启动失败都只记入 `processControl` 与结果页 `warnings`，不中止切换，写入/校验失败仍回滚原 `auth.json`。`SwitchResult` 新增 `processControl`（`wasRunning / closed / closeFailed / attempted / launched / launchError`）。
- **运行条与结果页**：`runtime` 检查中自动重启成功为 `pass`（detail「Codex 已重新打开」）；无法重启为 `warn`。结果页对「未运行且当前检测到 Codex 在运行」的情况提示「Codex 正在运行，重启后新登录生效。」。
- **可测试性**：`VaultServiceOptions` 注入 `closeProcesses` / `launchCodex`，单测用 `processLog` 断言 close → relaunch 顺序与跳过分支；未在真实 Codex 进程上实测。

### 13.3 蓝奏云上首页与自动同步

- **首页卡片**：`OverviewPage` 顶部新增 `.cloud-card`（位于页面标题与运行检测条之间）。未连接：标题「蓝奏云备份」+ 状态「未连接」+ 主按钮「连接并同步」。已连接：状态行「已连接 · {用户名} · UID {uid} · {CodexVault} · {N} 份备份 · 上次 {相对时间}」，右侧按钮「立即同步 / 云端恢复 / 断开」。
- **状态来源**：`App` 启动与切回总览时调用 `refreshCloudStatus` 读取 `CloudService.getStatus`；`CloudStatus` 新增 `uid / folderId / backupCount`，`CloudBackupResult` 新增 `folderCreated / backupCount / uid`。
- **资料与文件夹**：`LanzouClient.getProfile()` 从 `ylogin` Cookie 取 UID，尽力从 `/mydisk.php?item=profile&action=mypower` 的 `/u/<name>` 解析用户名；`CloudService.ensureCloudFolder()` 先 `listFolders('-1')` 查找根目录的 `CodexVault`，不存在才 `createFolder`，返回 `{ folder, created }` 并写回配置 `folderId / folderName`。
- **连接即同步**：首次连接（云弹窗）或后续备份都会读取资料 → 确保文件夹 → 生成包含全部账户凭证与设置偏好的加密 `.cvault` → 打成 ZIP 上传，成功后更新 `lastBackup / backupCount / displayName / uid`；即「连接并同步」会自动上传首份备份，而不是只建立会话。
- **立即同步**：`handleCloudQuickSync` 在已连接且配置中有备份密码时直接调用 `cloudBackup({})`（无弹窗），否则回退打开云弹窗；完成后刷新首页卡片并 toast「已同步到蓝奏云」。设置页仍保留「备份与迁移」，云端状态行追加「· N 份备份」。
- **断开**：首页 `handleCloudDisconnect` 调用 `cloudDisconnect` 并刷新状态。
- **口径**：同步是连接成功、点击「立即同步」或设置页备份时的一次性上传，不是后台定时同步。

### 13.4 重置倒计时能量圈与实时倒计时

- **纯函数**（`src/renderer/src/lib/format.ts`）：`countdownText(ms)` 输出 `HH:MM:SS` 或 `N 天 HH:MM:SS`；`resetCountdown(resetsAt, windowSeconds, nowMs)` 返回 `{ expired, remainingMs, fraction, text }`，`fraction = clamp(remainingMs / (windowSeconds * 1000), 0, 1)`，重置时间未知时 `fraction: null`，到期时 `expired: true, fraction: 0, text: '即将重置'`；`windowChipLabel` 统一输出 `5 小时 / 每周 / 每月 / 24 小时`。
- **组件**（`ResetRing.tsx`）：SVG 圆环，`stroke-dashoffset = circumference × (1 - fraction)`，从 -90° 开始；`tone` 为 `blue / teal / danger / muted`；`fraction === null` 时仅显示底环。
- **位置**：
  - 总览 `QuotaCell`：每个核心窗口显示能量圈 + 秒级倒计时（`.qcell__countdown`）+ 重置时间；冒烟断言 4 个能量圈。
  - 详情 `QuotaCard` 的 `WindowBlock`：能量圈 + 实时倒计时 + 重置时间；冒烟断言 2 个。
  - 侧栏 `Sidebar`：每个账户行右侧显示最近重置的核心窗口能量圈与倒计时（`.side-account__reset`）；冒烟断言 2 个。
- **实时时钟**：`useNow(1000)` 每秒更新一次 `Date.now()`，驱动总览、详情与侧栏重渲染；冒烟在 1.25 s 内断言倒计时文本发生变化。
- **配色**：正常为蓝色 / 青色，低额度或耗尽使用警示色；圆环与数字同步收缩，不使用持续动画。

### 13.5 内存占用调优

- **主进程开关**（`src/main/index.ts`）：`app.disableHardwareAcceleration()`（软件合成，避免额外 GPU 进程开销）与 `app.commandLine.appendSwitch('disable-http-cache')`。
- **隐藏清缓存**：窗口隐藏到托盘时调用 `session.clearCache()`；启动后创建 10 分钟间隔的 `idleTrim` 定时器（`unref`），仅在主窗口隐藏时再清一次缓存。
- **渲染层懒加载**：`App.tsx` 用 `React.lazy` + `Suspense` 拆分 `Onboarding / LocalImportPage / SettingsPage / AddAccountModal / EditAccountModal / ConfirmDialog / SwitchConfirmModal / LoginModal`，构建产物为首屏 `index-*.js` 加多个按需 chunk；`CloudModal` 保持静态导入。
- **轮询节流**：`LoginCard` 在 `document.visibilityState === 'hidden'` 时跳过每秒 TOTP IPC 轮询，监听 `visibilitychange` 在可见时恢复。
- **度量**：冒烟通过 Electron `app.getAppMetrics()` 计算每个进程的 `privateBytes`（缺失时 `workingSetSize`）之和，阈值 < 500 MB；源码冒烟实测 267 MB / 4 个进程、打包后 exe 冒烟实测 283 MB / 4 个进程（`workingSetSize` 直接相加 558 / 622 MB 仅作参考，包含共享页重复计数）。

### 13.6 验证

- 单元测试 10 个文件 90 条通过（第 14 节新增 3 条蓝奏云用例）；新增九阶段切换与 exhausted 目标额度用例。
- 冒烟 111 项断言通过（源码与最终 `dist/win-unpacked/CodexVault.exe`），页面/控制台错误为 0，22 张截图（新增 `22-home-cloud.png`）；覆盖切换额度对比与低额度警告、9/9 阶段结果、能量圈数量与 1.25 s 实时变化、蓝奏云资料扫描与只建夹一次、首页卡片「立即同步」直接上传、内存 < 500 MB。
- 未在真实 Codex 进程、真实蓝奏云账号与真实 OpenAI 登录后续步骤上实测，详见 README「验证」「已知限制」。

## 14. 蓝奏云真实接口适配修复（2026-12-17）

### 14.1 问题现象与根因

- **现象**：真实蓝奏云账号点击「备份到云端」后提示「蓝奏云返回了无法识别的数据。」（`LanzouError` kind `format`）。
- **根因 1：上传端点已更换**。蓝奏云网页版当前上传脚本（`html5uploader3.js`）配置 `server: '/html5up.php'`、`fileVal: 'upload_file'`、`formData: { task: 1, vie: 2, ve: 2 }`；旧实现请求的 `POST https://pc.woozooo.com/fileup.php` 现在返回 404 HTML，`parseJson` 直接 JSON.parse 失败。
- **根因 2：分享下载页改版**。真实分享页不再使用 `'sign':` 与 `ajaxm.php`，而是内联 `var kdns = 1; var isngis = '<签名>';`，提交到 `https://apifile2.woozooo.com/ajaxfile.php?file=<fileId>`（`action=downprocess&sign&kd&p`）；返回 `{ zt, dom, url }` 后，跳转地址 `dom + '/file/' + url` 在 `*.lanrar.com` 上先返回 `acw_sc__v2` JS 挑战，浏览器求解后才 302 到文件 CDN（实测为 `zip3.webgetstore.com`）。另外跳转请求需带 `Accept: text/html,...` 才会直接 302，否则返回 200 HTML。
- **登录流程核实**：真实登录页 `pc.woozooo.com/account.php?action=login` 由 JS 跳到 `accounts.woozooo.com/accounts.php?action=login&ref=pc.woozooo.com`；`#s3` 的 `onclick="uselogin(1)"` 通过 `$.ajax POST /accounts.php` 登录，成功后跳转 `acc.php?t=...` 再进入 `mydisk.php`。隐藏窗口的探测/填入/点击与 Cookie 采集流程本身可用，无需改动登录交互。

### 14.2 修改内容

- **`LanzouClient`**（`src/main/vault/lanzou-client.ts`）：
  - `uploadFile` 改用 `/html5up.php`（字段不变：`task=1, vie=2, ve=2, id=WU_FILE_0, folder_id_bb_n, name, upload_file`；Referer 改为 `mydisk.php?item=files&action=index`）。
  - `parseJson` 对非 2xx 且非 JSON 的响应抛出「蓝奏云接口请求失败（HTTP xxx）。」；2xx 的 HTML 仍提示「无法识别的数据」。
  - `extractSign` 新增 `var isngis` 格式，新增 `extractKd` 读取 `var kdns`；`looksLikeChallenge` 识别 `acw_sc__v2` 与 `var arg1` 挑战脚本。
  - `downloadFromShare(shareUrl, pwd?, fileId?)`：传入 `fileId` 时调用 `apiFileBaseUrl + '/ajaxfile.php?file=...'` 并提交 `{ action, sign, kd, p }`；未传入时保留旧 `ajaxm.php` 流程。分享页遇到挑战时调用可选 `solvePage(url)` 求解后重试；跳转页以浏览器式 `Accept` 请求，若返回挑战页则调用 `solvePage(jumpUrl)`、合并 Cookie 后重试一次；拿到 3xx 后跟随重定向到 CDN 下载。
  - 新增 `LanzouClientOptions.solvePage`、`apiFileBaseUrl` 与 `normalizeApiFileBaseUrl`：生产默认 `https://apifile2.woozooo.com`；自定义或 mock base 时复用同源（可用 `CODEXVAULT_LANZOU_APIFILE_BASE_URL` 覆盖）。
- **`LanzouController`**（`src/main/vault/lanzou-controller.ts`）：`HOST_SUFFIXES` 增加 `lanrar.com`；`solveSharePage` 同时服务分享页与下载跳转页；校验窗口在导航到非白名单地址（例如最终文件 CDN）时不再丢弃已获 Cookie，而是调用 `doneWith()` 收集后关闭；加载完成后等待由 1600 ms 调整为 1800 ms。
- **`CloudService`**（`src/main/vault/cloud-service.ts`）：新增 `createClient(cookies)`，统一注入 `solvePage: (url) => controller.solveSharePage(url)`；恢复时调用 `downloadFromShare(share.shareUrl, share.pwd, chosen.id)`；下载失败在提示中附带具体原因。
- **mock 与测试**：`scripts/mock-lanzou.mjs` 上传路由改为 `/html5up.php`，分享页改为 `isngis` / `kdns` 内联脚本，新增 `/ajaxfile.php` 并校验 `file`、`sign`、`kd`；`tests/lanzou-client.test.ts` 更新上传端点断言并新增 3 条用例（新版分享/`ajaxfile`/跳转页挑战求解、mock base 同源 `ajaxfile.php`、HTTP 404 非 JSON 错误提示）。

### 14.3 验证

- 单元测试 10 文件 90 条全部通过；`npm run typecheck` 通过。
- 源码构建 + 本地 mock 冒烟 111 项通过（含新版上传、分享与下载链路）。
- 真实账号验证（2026-12-17，隔离数据目录）：应用界面「连接并同步」→ 隐藏窗口真实登录 → 读取资料与 UID → 扫描到已有 `CodexVault` 文件夹 → 上传加密 ZIP → 首页卡片显示已连接与 1 份备份 → 「云端恢复」下载、解密并合并成功（新增 0、更新 1），页面/控制台错误为 0；验证上传的测试备份随后已通过 API 删除，`CodexVault` 文件夹保留为空。
- 打包后的 `dist/win-unpacked/CodexVault.exe` 同样通过本地 mock 冒烟（111 项）与真实账号备份/恢复复测（新增 0、更新 1，0 页面/控制台错误）；最终哈希见 README「安装与交付物」。

## 15. 第六版增强：云端合并去重、进程接管修复、面板控制与 GPT 网络监测

### 15.1 云端备份合并与去重

- **目标**：两台设备分别上传时，云端保存的是账户并集而非最后上传设备的单机快照；同一账户重复出现时更新为较新凭证并去除重复。
- **上传前合并**：`CloudService.backup` 在 `ensureCloudFolder` 之后、打包上传之前，先 `listFiles` 列出 `CodexVault` 下 `CodexVault-*.zip` 并按数字 id 降序取最新一份，复用 `getShareInfo → downloadFromShare → readZip → decryptBackup` 读取云端载荷；本地载荷改由 `VaultService.buildBackupPayload()` 生成明文对象，交给纯函数 `mergeBackupPayloads(local, remote, now)`（`src/main/vault/backup.ts`）合并，再用 `encryptBackup` 加密为新的 `.cvault` 并打成 ZIP 上传。首次备份（云端无文件）跳过下载合并，直接上传本地快照。
- **合并规则**：
  - 身份键：OAuth 使用 `accountId` 与邮箱（小写、按 `authMode` 区分）；API Key 额外按密钥 SHA-256 摘要（取前 24 位十六进制，不落盘原始值）匹配；最后回退到账户 `id`。任一键命中即视为同一账户。
  - 新旧判定：`freshness = max(lastRefreshedAt, tokenExpiresAt, updatedAt, createdAt)`；较新一侧的令牌、额度/会员/重置券缓存与状态字段胜出，时间相同保留本地。
  - 凭证补齐：以较新一侧的 `secret` 为底，保留较旧一侧独有的 `refreshToken / idToken / accountId / apiKey`；`login` 对象逐字段合并（较新优先，较新缺失的 `totpSecret` 等由较旧一侧补齐），`hasRefreshToken / loginEnabled / totpEnabled` 重新计算。
  - 元数据：保留本地 `id` 与本地 `spaceId`（本地无空间编号时沿用云端）；`label` / `note` 优先本地已填写内容；`createdAt` 取较早时间；缺失的 `email/name/accountId/planType/...` 与缓存字段由较旧一侧补齐。
  - 载荷：账户顺序为本地账户在前、云端独有账户追加在后；`settings`、`appVersion` 采用上传方（本地）当前值；`exportedAt` 为本次上传时间。
- **失败语义**：云端最新备份列表读取、下载、解压或解密失败时中止上传并提示原因；若是备份密码不匹配（`decryptBackup` 报「备份密码错误或文件已损坏」）则提示「云端最新备份无法用当前备份密码解密，请使用原备份密码后再同步。」，避免本地快照覆盖尚未合并的云端数据。
- **结果反馈**：`CloudBackupResult.merge = { merged, cloudAccounts, addedFromCloud, updatedFromCloud, total }`；ZIP 内 `meta.json` 追加 `mergedFromCloud` 与 `mergedAccounts`；首页「立即同步」与云弹窗上传成功 toast 追加「合并云端 N 个账户」或「云端共 N 个账户」。上传不会改动本地保险库，合并后的云端快照通过「云端恢复」拉回本地。
- **恢复**：`CloudService.restore` 继续使用 `service.restoreBackup` 按 id → 账户 ID → 邮箱合并到本地；合并去重后的云端载荷天然只含每个账户一份。

### 15.2 切换自动关闭 / 重新打开 Codex 修复

- **现象复现**：本机安装的是 Microsoft Store 版 `OpenAI.Codex`（26.1212.5555.0，主程序 `app\ChatGPT.exe`，另含多个 Chromium 子进程与 `app\resources\codex.exe` 助手，以及不同名的系统服务 `codex-windows-sandbox-service.exe`）。真实运行中切换时，旧实现逐个对 10+ 个进程执行 `taskkill /PID ... /T /F`：主进程被结束时子进程随树退出，后续对已退出 PID 的调用失败，结果误报「有 12 个 Codex 进程未能关闭」；同时首选重启路径可能落在 `resources\codex.exe` 等辅助程序，且 `spawn` 异步错误未被等待。
- **关闭修复**（`process-detect.ts`）：`resolveWindowsProcessTree` 通过一次 PowerShell CIM 查询获取匹配进程的 `ParentProcessId / ExecutablePath`，只选取父进程不在匹配集合内的根进程，按主程序评分排序（`app\ChatGPT.exe` 优先，`resources\*` 最后），对根进程 `taskkill /PID <pid> /T /F`；随后轮询 `detectCodexProcesses`（最长约 2.6 秒）确认全部退出，若仍有残留再按进程名 `/IM ... /T /F` 重试并再次检测。`closed` 只统计成功关闭的根进程数，`failed` 取最终仍存活的进程数（没有则 0），`paths` 仅返回根主程序路径。macOS 分支保留 `SIGTERM → SIGKILL`。
- **启动修复**（`launchCodexApp`）：
  - 首选路径规范化：若传入 `...\resources\codex.exe` 等辅助路径，则回到上级 `app` 目录寻找 `ChatGPT.exe` / `Codex.exe`。
  - Windows 候选顺序：规范化首选 → 本地安装目录（`ChatGPT.exe` / `Codex.exe`）→ 开始菜单快捷方式 → Store 执行别名（扫描 `%LOCALAPPDATA%\Microsoft\WindowsApps\OpenAI.Codex_*\chatgpt-desktop.exe`）→ `C:\Program Files\WindowsApps\OpenAI.Codex_*\app\ChatGPT.exe` / `Codex.exe`（忽略 PrimaryRuntime 包）→ `explorer.exe shell:AppsFolder\<AppID>`（先 `Get-StartApps` 解析，回退已知 `OpenAI.Codex_2p2nqsd0c76g0!App`）。
  - `spawnDetached` 等待 `spawn` / `error` 事件，避免异步失败被吞；每次启动后轮询 `detectCodexProcesses`（约 6.5–7 秒）确认进程真正出现才返回 `launched: true`，否则继续下一个候选。
- **验证**：真实 Store 版 Codex 运行中切换：关闭返回 `{ closed: 1, failed: 0, paths: ["...\app\ChatGPT.exe"] }`，无告警；重启约 1.1 秒后检测到新进程组，结果页显示「Codex 已重新打开」，进程 ID 全部更换；`codex-windows-sandbox-service.exe` 不匹配 `^(codex|chatgpt)(\.exe)?$`，不会被误杀。

### 15.3 面板一键控制与 GPT 网络监测

- **服务层**（`service.ts`）：新增 `openCodexApp()` 与 `closeCodexApp()`，返回 `CodexAppControlResult { action, changed, alreadyRunning?, wasRunning?, launched?, closed?, failed?, path?, message, snapshot }`；内部复用注入的 `detectProcesses / closeProcesses / launchCodex` 以便单测 mock；操作后调用 `detectRuntime()`、更新 `runtimeCache` 并 `emit()` 推送最新快照。已运行再点打开返回 `alreadyRunning: true`；未运行再点关闭返回 `wasRunning: false`；关闭后仍有存活进程会被标为 `failed ≥ 1`。
- **IPC 与预加载**：`codex:open` / `codex:close` 经 `guard` 包装返回 `ApiResult<CodexAppControlResult>`；`network:status` 读取最近一次结果，`network:check` 触发立即探测，主进程通过 `network:updated` 事件推送，preload 暴露 `openCodex / closeCodex / networkStatus / checkNetwork / onNetworkStatus`。
- **网络监测**（`src/main/vault/network-monitor.ts`）：
  - 探测目标：主 `https://chatgpt.com/cdn-cgi/trace`（默认），回退 `https://auth.openai.com/.well-known/openid-configuration`；环境变量 `CODEXVAULT_NETWORK_PRIMARY_URL` / `CODEXVAULT_NETWORK_FALLBACK_URL` 可覆盖（冒烟指向 mock 的 `/cdn-cgi/trace` 与 `/auth-config`）。
  - 判定：HTTP < 500 视为可达（401/403 等同样证明链路可达）；主可达 → `online`（延迟取主探测）；主失败但回退可达 → `degraded`（延迟取回退探测）；均不可达 → `offline`（延迟为 null）；`consecutiveFailures` 连续非 online 递增、online 归零。超时 5 秒（AbortController），`AbortError` 记为「连接超时」。
  - 调度：`start()` 立即检查一次并每 10 秒轮询（`unref`）；`shouldPoll` 在主窗口隐藏时返回 false 跳过轮询，`showMainWindow()` 重新显示时立即 `checkNow()`；`checkNow()` 复用在途 Promise 避免并发重复探测；主进程通过 Electron `net.fetch` 发起请求以遵循系统代理。
- **界面**（`OverviewPage` 系统条 `.system-bar`）：位于标题与蓝奏云卡片之间。左侧「Codex 应用」组显示状态（运行中 · 进程名 / 未运行）与「打开 Codex」「关闭 Codex」按钮；右侧「GPT 网络」组显示 `status-dot`（`is-on / is-warn / is-danger / is-off`）、「正常 · N ms / 部分可用 · N ms / 不可用 / 检测中…」、上次检测时间（`formatClock`）与刷新按钮，`title` 展示详细原因、目标主机与检测时间。App 维护 `network / networkBusy / codexBusy` 状态；操作结果通过 toast 提示（如「已打开 Codex」「Codex 已在运行」「已关闭 Codex」「Codex 未在运行」「Codex 未能完全关闭」）。
- **样式**：`.system-bar` 复用云卡片的 12px 圆角、1px 边框与 30px 图标底座视觉体系；宽度 ≤1080px 时换行堆叠。

### 15.4 验证

- `npm run typecheck` 通过；单元测试 12 个文件 101 条全部通过（新增 `tests/merge.test.ts`、`tests/network-monitor.test.ts`，扩展 `tests/service.test.ts` 控制 API 用例）。
- 源码冒烟 118 项通过：系统条与 mock 探针在线状态/手动刷新、云端合并（删除本地账户后同步提示「合并云端 1 个账户」并保留 4+1 合并结果，恢复提示「新增 1 个，更新 4 个」）、真实 Codex 面板打开/关闭、既有切换/能量圈/蓝奏云流程；页面/控制台错误 0；源码私有内存 277 MB / 4 进程（workingSet 595 MB）。
- 真实环境验证：真实 Store 版 Codex 运行下切换关闭并重启成功（无「未能关闭」误报）；真实 `chatgpt.com/cdn-cgi/trace` 探测显示「正常 · 932 ms」。
- 打包后的 `dist/win-unpacked/CodexVault.exe` 冒烟 118 项通过（两次复测，私有内存 288–291 MB / 4 进程，workingSet 578–601 MB，页面/控制台错误 0）；最终哈希见 README「安装与交付物」。

## 16. 第七版（v1.1.0）：版本署名、云端校验与凭证管理、稳定切换、报错监测、自适应与异步多线程架构

### 16.1 版本号与开发者署名

- `package.json` 版本升至 `1.1.0`、`author` 改为 `Zaaaki`；`electron-builder.yml` 的 `copyright` 与 macOS `NSHumanReadableCopyright` 改为 `Copyright © 2026 Zaaaki`；安装包产物名随版本变为 `CodexVault-Setup-1.1.0-x64.exe` / `CodexVault-Portable-1.1.0-x64.exe`。
- 侧栏底部常驻 `v{appVersion} · Zaaaki`（`Sidebar` 新增 `appVersion` 属性）；设置页关于卡片显示 `v1.1.0 · 开发者 Zaaaki · Windows`；冒烟断言设置页文本包含版本与开发者。

### 16.2 蓝奏云同步稳定性

- `LanzouClient.rawFetch` 对网络异常与 5xx 自动重试（默认 2 次，退避 350/700 ms）；上传请求与写操作（创建文件夹 task=2、删除文件 task=6）关闭盲目重试，上传单次超时提升到 90 秒，避免重复上传或重复建夹；页面抓取、列表、分享下载默认共享重试策略。
- `CloudService.downloadArchiveForFile` 对取分享信息 + 挑战求解 + 下载做 1 次整体重试；隐藏校验窗口 `solveSharePage` 在 `did-fail-load` 与 12 秒 fallback 时保留已获 Cookie（`doneWith()`），不再丢弃挑战结果；旧的 `downloadBackupPayload` 改为异步解密。
- 备份、删除、查看云端凭证共用统一编码/解密路径，所有 Cookie（含解题 Cookie）在操作后写回 `cloud/lanzou.enc`。
- `CloudService.saveConfig` 原子写入增加 Windows 文件锁重试：临时文件名加入时间戳，`rename` 遇 `EPERM/EACCES/EBUSY` 时退避重试最多 6 次，仍失败则先移除目标再替换，避免恢复/同步收尾阶段因杀毒或索引器短暂占用而失败。

### 16.3 备份前 / 后数据检测

- `backup.ts` 新增 `verifyBackupPayload(payload, checkedAt)` → `BackupCheckReport { ok, checkedAt, items }`，检查项：`accounts`（数量）、`credentials`（缺少访问令牌/API Key/登录信息判 fail）、`login`（登录标记与密钥一致性；不一致仅 warn，备份与合并时按加密凭证中的实际登录信息自动修正，不再阻断，见 16.10）、`duplicates`（按身份键检测重复，warn）、`refresh`（OAuth 无刷新令牌 warn）、`settings`（无设置偏好 warn）。
- 备份流程（`CloudService.backup`）顺序：`resolveContext → ensureCloudFolder → precheck → merge（读取最新云端备份并解密合并）→ 异步加密+ZIP → upload → 保留 5 份 → postcheck → saveConfig`。
  - `precheck` 未通过直接中止并列出失败项；通过后发出 `precheck` 进度事件。
  - `postcheck` 重新列出云端文件确认存在刚上传文件，重新下载该 ZIP，校验 `backup.cvault` SHA-256 与上传内容一致（`sha256HexAsync`）、当前备份密码可解密、账户数量与合并结果一致；失败项写入 `CloudBackupResult.postcheck` 且不丢弃已保存的会话配置；toast 成功文案追加「前后校验通过」或改为「校验未通过（info）」。
- `CloudBackupResult` 新增 `precheck / postcheck`；`CloudStatus` 仍保存最近备份信息。

### 16.4 云端凭证实时查看、删减与保留本地选项

- `CloudService.listCloudAccounts`：校验会话后读取最新云端备份并异步解密，返回 `CloudAccountsView { fileName, exportedAt, accounts: CloudAccountSummary[], total, checkedAt }`；每个凭证含 `key`（备份内 id）、名称（label → name → email → id）、邮箱、认证方式、2FA/刷新令牌标记、最近刷新时间、`localMatch` 与 `localLabel`。
- `CloudService.deleteCloudAccount`：读取最新云端备份，按 `key` 定位并校验（缺失报错）；若仍有剩余账户则重加密新快照、ZIP 上传新备份并删除旧云端备份文件（仅保留新档案），若删空则清理全部备份文件；本地按 `id → accountId → email` 匹配，`keepLocal !== false` 时保留本地账户，仅当 `keepLocal === false` 才调用 `service.removeAccount` 并返回最新快照；保存配置与最近备份信息。
- IPC：`cloud:accounts`、`cloud:delete-account`；preload：`cloudAccounts / cloudDeleteAccount`。
- 界面：`CloudAccountsModal` 使用 `AsyncResource` 共享缓存（按蓝奏云用户名分键，二次打开先显示上次列表再后台刷新，切换账号不串缓存），支持刷新、逐项删除与内联确认框；确认框复选框「同时从本机移除该账户（不勾选则保留本机账户信息）」默认未勾选；删除后原地更新列表、应用快照并 toast「已删除云端凭证 · 已保留本机账户 / 已同时移除本机账户」。首页云卡片与设置页均新增「云端凭证」按钮。

### 16.5 恢复报告（新增凭证信息）

- `VaultService.restoreBackup` 在合并时收集 `addedAccounts / updatedAccounts: RestoreAccountSummary[]`（id、label、email、authMode、hasLogin、hasTotp、hasRefreshToken），名称按 label → name → email → id 取值；`CloudRestoreResult` 与 `BackupImportResult` 增加对应字段，IPC import 返回同步透传。
- 新增 `RestoreReportModal`：标题、新增/更新数量汇总、可选文件名、新增凭证列表（名称、邮箱、OAuth/API Key、含登录信息、含 2FA 标签）与已更新账户名称；App（首页云恢复）与 SettingsPage（本地导入 + 设置页云恢复）在成功后打开该弹窗，同时保留原 toast。

### 16.6 切换稳定性

- 关闭阶段若仍有 Codex 进程无法关闭（`closeResult.failed > 0`），发出 `close: failed` 并抛出「无法关闭 Codex 进程，已取消切换。请手动退出 Codex 后重试。」，此时尚未写入 `auth.json`、不调用重启，原登录保持不变（新增单元测试覆盖）。
- 写入 `auth.json` 增加 3 次重试（间隔 180 ms），仍失败则回滚并保留原登录；面板关闭按钮在切换进行中拒绝执行。

### 16.7 Codex 报错监测与诊断

- `src/main/vault/diagnostics.ts`：`appendDiagnostic` 写入 `<dataDir>/logs/diagnostics.jsonl`（最多 80 条、512 KB 上限，脱敏 JWT/Bearer/sk- 密钥，永不抛出）；`readAppErrors` 返回最近 12 条（新→旧）；`scanCodexLogs` 扫描 `%LOCALAPPDATA%\Codex\Logs` 最新 4 个 `*.log`（每个末尾 256 KB），仅接收时间戳后级别为 `error|fatal|critical|crit` 的行，统计总数并返回最近 8 条（脱敏）；`getDiagnosticsSummary` 聚合输出。
- 主进程在 `whenReady` 注册 `uncaughtException / unhandledRejection` 记录；IPC `diagnostics:summary` / `diagnostics:client-error`；preload 暴露 `diagnosticsSummary / reportClientError`。
- 渲染层：`main.tsx` 监听 `window error / unhandledrejection` 上报；`ErrorBoundary` 捕获 React 渲染异常并显示「重新加载 / 返回」；App 的多轮预加载第 2 轮拉取诊断摘要，总览系统条在检测到 Codex 报错时显示「Codex 报错 N 条」（title 为最新报错）；SettingsPage 新增「诊断与报错」卡片（Codex 报错数量、最近 3 条、应用异常数量与最新一条、日志路径、重新检测按钮）。

### 16.8 自适应框架引擎与异步多轮加载 / 多线程

- `src/renderer/src/lib/adaptive-engine.ts`：`computeAdaptiveProfile({width,height,reducedMotion})` 纯函数输出 layout（compact <1080 / standard <1560 / wide）、density（compact / regular / relaxed）、sidebarWidth（204/232/256）、contentMax（0/1240/1380）、gap（10/14/18）、columns（1/2/3）；`AdaptiveEngine` 监听 resize、ResizeObserver 与 prefers-reduced-motion，写入 `<html data-layout data-density data-reduced-motion>` 与 CSS 变量 `--adaptive-sidebar / --adaptive-content-max / --adaptive-gap / --adaptive-columns`；样式据此调整侧栏宽度、紧凑留白与密度内边距。App 启动时 start、卸载时 stop。
- `src/renderer/src/lib/async-data.ts`：`AsyncResource<T>` 保存 `{data, loading, refreshing, error, updatedAt}`，有缓存时先展示旧数据（refreshing=true）再后台刷新；并发 `load` 复用同一 Promise；generation 计数丢弃过期响应；`setData` 直接写入并递增 generation；`getSharedResource(key, loader)` 提供跨组件缓存（云端凭证列表、设置诊断使用）。`ProgressiveLoader` 顺序执行多轮 `{id, run}`，逐轮上报进度，单轮异常只记入 errors 不阻断后续轮次，`cancel()` 通过 generation 中断后续轮次。
- 多线程/并发：`backup.ts` 新增 `deriveKeyAsync`（`crypto.scrypt` 回调，运行在 libuv 线程池）、`encryptBackupAsync / decryptBackupAsync` 与 `sha256HexAsync`（WebCrypto `subtle.digest`）；`VaultService.createBackup/restoreBackup`、`CloudService` 全部改用异步版本，避免备份/恢复阻塞主线程。App 的多轮预加载：第 1 轮刷新云状态、第 2 轮加载诊断摘要，界面不阻塞、失败不弹出阻塞错误。

### 16.9 验证

- `npm run typecheck` 通过；单元测试 16 个文件 114 条通过（新增 `backup-checks / adaptive-engine / async-data / diagnostics`、切换关闭失败中止用例，以及 16.10 登录标记修复与登录信息保留回归用例）。
- 源码冒烟 136 项断言通过、0 页面/控制台错误、24 张截图（新增 `23-cloud-accounts.png`、`24-restore-report.png`）；源码私有内存 280 MB / 4 进程（workingSet 547 MB）。
- 真实环境：Codex 日志扫描在本机日志中识别到若干 error/fatal 条目（含 websocket ECONNRESET 等）；其余云端新功能由 mock 端到端覆盖。
- 打包后的 `dist/win-unpacked/CodexVault.exe`（v1.1.0）冒烟 136 项通过（两次复测，0 页面/控制台错误，私有内存 278–284 MB / 4 进程：284 / 278 MB，workingSet 539–574 MB）；`app.asar` 已核对版本 1.1.0、作者 Zaaaki 与登录标记自动修正代码；最终哈希见 README「安装与交付物」。

### 16.10 登录标记误报阻断修复（2026-12-18）

- 根因：`vault.json` 中的 `loginEnabled / totpEnabled` 只是索引标记，真实登录信息（邮箱/密码/2FA）在 `credential.enc`。切换账户时 `captureLocalIntoAccount` 用本机 `auth.json` 的纯令牌覆盖了 `secretCipher`，却未保留原有 `login`，导致标记为 true 但密文无登录信息；旧版 `buildBackupPayload` 直接采用标记，`verifyBackupPayload` 又将这种不一致判为 fail，于是另一台设备的备份前检测被阻断。
- 修复：
  - `VaultService.buildBackupPayload` 解密后按实际 `secret.login` 重新计算并规范化 `loginEnabled / totpEnabled`（无登录信息时删除属性）。
  - `VaultService.captureLocalIntoAccount` 与 `saveParsedCredential` 始终从已有密文继承 `login`（不再依赖可能陈旧的标记），令牌更新与切换捕获不会抹掉登录信息；`restoreBackup` 在备份条目只有令牌时保留本机同账户的 `login`，恢复摘要按合并后的凭证标记 `hasLogin / hasTotp / hasRefreshToken`。
  - `backup.ts` 新增 `syncBackupLoginFlags`，`cloneBackupAccount` 与 `mergeBackupAccount` 输出前同步标记；`mergeBackupAccount` 始终合并两侧 `secret.login`，较新一侧仅含令牌时保留另一侧登录信息。
  - `verifyBackupPayload` 的 `login` 检查改为 `warn`，文案「N 个账户的登录标记与凭证不一致，将在备份时按实际凭证自动修正」，不再阻断上传。
- 回归测试：`backup-checks.test.ts` 覆盖陈旧标记仅告警、合并后自动剔除标记、较新令牌侧保留另一侧登录信息；`service.test.ts` 覆盖切换捕获保留登录信息、陈旧标记导出自动修正、仅令牌备份恢复保留本机登录信息。

## 17. 第八版（v1.2.0）：报错详情与清理、后台无感续期、订阅自动监测、蓝奏云直拉、视觉与交互升级

### 17.1 版本与范围

- `package.json` / `package-lock.json` 版本升至 `1.2.0`，作者保持 `Zaaaki`；安装包产物名变为 `CodexVault-Setup-1.2.0-x64.exe` / `CodexVault-Portable-1.2.0-x64.exe`。
- 本轮同时包含：Codex 报错详情弹窗与一键清理、后台令牌无感续期、订阅/续费/关闭续费自动检测、蓝奏云登录弹窗与登录后直接拉取、共享诊断资源与后台维护调度架构、LOGO/图标/字体/布局视觉升级、交互细节与稳定性加固。

### 17.2 诊断增强（详情与一键清理）

- `shared/types.ts`：`CodexErrorEntry` 新增 `detail`（脱敏后的原始日志行）；`DiagnosticsSummary` 新增 `codexClearedAt`；`CodexVaultApi` 新增 `diagnosticsClear()`；IPC/常量/preload 新增 `diagnostics:clear`。
- `diagnostics.ts`：`MAX_ERRORS = 60`（列表最多 60 条，计数为全部匹配条数），`MAX_CODEX_SAMPLES = 200`，消息上限 480 字符、`detail` 上限 600 字符；`scanCodexLogs(env, limit, sinceIso?)` 支持按基线时间过滤（`at <= since` 不计数、不入列表）；`readCodexClearedAt` 读取 `<dataDir>/logs/codex-cleared.json`；`clearDiagnostics(dataDir, env, now)` 写入基线、截断 `logs/diagnostics.jsonl` 并返回最新摘要；`getDiagnosticsSummary` 自动应用基线与过滤后的结果。
- `DiagnosticsModal`：展示检测时间 / 上次清理时间、Codex 报错 / 应用异常数量与日志可用状态；按级别（ERROR 黄 / FATAL·CRITICAL 红）列出最近报错（时间、文件、消息、可折叠「原始日志」）与应用异常（scope、时间、消息、可折叠详细堆栈）；底部路径、重新检测、复制详情（`navigator.clipboard` 失败时回退 textarea + execCommand）、一键清理、完成；清理后弹窗与总览徽标同步消失。
- 共享诊断资源：`lib/diagnostics-resource.ts` 提供 `diagnosticsResource`（`getSharedResource('diagnostics', ...)`），App 总览、SettingsPage 与 DiagnosticsModal 共同订阅，清理/刷新调用 `setData` 后全界面同步；App 多轮预加载第 2 轮改用该资源。
- 入口：总览系统条「Codex 报错 N 条」由 span 改为可点击按钮（`system-bar__error--action`），设置页「诊断与报错」头部提供「查看详情 / 一键清理 / 重新检测」，设置页列最近 3 条并显示「查看全部 N 条报错」与上次清理时间；快捷键 `Ctrl/Cmd+Shift+D` 直达详情弹窗。
- 稳定性：复制失败/清理失败以 toast 提示；清理接口不删除也不修改 Codex 自身日志文件，仅记录时间基线并清空应用异常日志。

### 17.3 后台无感令牌续期与订阅自动监测

- 设置字段：`Settings` 新增 `autoRenewTokens`、`autoCheckSubscription`（默认均 true）；`DEFAULT_SETTINGS`、`VaultStore.coerceSettings` 支持持久化与旧数据补全；设置页「提醒与后台」新增两个开关。
- 令牌续期 `VaultService.renewExpiringTokens()`：
  - 仅处理 OAuth 账户；`tokenRenewalDue` 判定：无 access token、access token 24 小时内到期（若近 6 小时内刚续期则收紧到 10 分钟）、或超过 7 天未刷新（`lastRefreshedAt`）；API Key 跳过。
  - 使用 `client.refreshTokens(refreshToken)` 轮换令牌，更新密文中的 access/refresh/id token 与身份元数据（accountId/email/name/userId、`tokenExpiresAt`、`tokenHint`、`hasRefreshToken`、`lastRefreshedAt`），保留 `login` 与额度/订阅缓存；成功后若此前为 reauth/error 则恢复 ok 并清除错误；授权撤销时写入 reauth，网络/未知错误静默保留原状态。
  - 静默：不调用额度/订阅接口，不调用 `onRefreshComplete`，不触发通知，仅在确实续期后 `emit()` 刷新快照。
  - 并发安全：`tokenRenewals` Map 防止同账号重叠续期，`refreshOne` 在普通刷新前等待进行中的续期；2 个 worker 并行处理。
- 订阅探测 `VaultService.refreshSubscriptionStatuses({ force })`：
  - 对 OAuth 账户按 `SUBSCRIPTION_BACKGROUND_TTL_MS = 60 分钟` 跳过新鲜快照；跳过进行中的刷新、即将过期 token 与无法解密的账户；调用 `fetchAccountsCheck` 并用 `parseAccountCheck` 解析；只更新 `subscription`（含 `checkedAt`）与 `planType`，不请求额度、不触发刷新完成回调，失败静默；2 个 worker 并行。
  - `quota.ts` 扩展解析：支持嵌套 `node.subscription`（`status`、`plan_type`、`current_period_start/end`、`renews_at`、`cancels_at`、`cancel_at_period_end`、`auto_renew`、`has_active_subscription`、`is_delinquent` 等）及 entitlement/last_active_subscription 的 `cancel_at`/`canceled_at`/`cancelled_at`、`auto_renew`、`cancel_at_period_end`；状态判定优先级：搁浅/扣款异常 → past_due；停用或已取消且已过期 → inactive；已取消/取消日期且不续费/明确不自动续费 → canceling；活跃/付费 → active；free → inactive。`willRenew` 可由 `cancel_at_period_end` 或 canceled 状态推导。
- 调度器 `BackgroundKeeper`（`src/main/vault/background-keeper.ts`）：`tickMs = 10 分钟`、`startupDelayMs = 15 秒`（timer 均 `unref`）；`tick()` 按当前设置分别调用 `renewExpiringTokens` / `refreshSubscriptionStatuses`，重叠 tick 直接忽略，任何异常吞掉；`restart` 在设置修改后重建定时器，两个开关都关则停止；`CODEXVAULT_NO_AUTO_START=1`（冒烟/测试）时主进程不启动，避免干扰 mock 请求计数。
- 订阅展示：SubscriptionCard 对 canceling 优先使用 `cancelsAt ?? expiresAt ?? renewsAt`，续费事实行在 `willRenew === false` 时显示「续费状态 / 已关闭 · 日期」；总览会员列原本已显示「已关闭续费 · N 天」「扣款异常」「已失效」「自动续费 · N 天」。

### 17.4 蓝奏云登录弹窗与登录后直接拉取

- `CloudModal` 重写：`activeMode` 支持「备份到云端 / 从云端拉取」分段切换（busy 时禁用）；标题、备份密码占位符（加密备份/解密云端备份）、提交按钮（立即备份 / 登录并备份 / 从云端拉取 / 登录并拉取）与底部安全提示（加密上传/加密下载）随模式与已连接状态变化；已连接时展示「已连接 · 用户名 · N 份备份」状态条。
- 未连接时：首页云卡片新增「登录并拉取」（次要按钮）直接以 `restore` 模式打开弹窗；设置页原有「从云端恢复」入口保持。登录成功后直接列出 `CodexVault` 文件夹并恢复最新备份，不要求先上传；若无备份，错误区显示提示并提供「改为备份到云端」按钮原地切换模式。
- 取消/关闭：忙碌时点击取消/关闭设置 `cancelRequestedRef` 并调用 `cloudCancel`，操作返回后直接关闭弹窗（不再停留在错误态）；防重复提交（`busyRef`）。
- `LanzouController` 登录窗口：`reveal` 增加 `lastRevealMessage` 去重，只在首次显示或提示文案变化时 `show/focus/moveTop` 并上报进度；验证码分支用 `verifyRevealed` 只提示一次，修复验证阶段每 450ms 轮询反复抢焦点、重复 emit 的问题；其余隐藏登录窗口/临时会话清理/整体 300 秒超时保持不变。
- 云卡片：连接后仍保留「立即同步 / 云端恢复 / 云端凭证 / 断开」，未连接显示「连接并同步 / 登录并拉取」。

### 17.5 交互与架构升级

- 共享诊断资源与 `BackgroundKeeper` 解耦主进程调度；`VaultService` 续期/订阅探测纳入统一服务与测试夹具。
- 快捷键：`Ctrl/Cmd+,` 打开设置；`Ctrl/Cmd+Shift+D` 打开报错详情；保留 `Alt+←/→`、`Ctrl/Cmd+1..9`、`Esc`。输入框/弹窗打开时不拦截。
- `index.html` `color-scheme` 修正为 `light`（与浅色视觉系统一致）；设置页诊断区头部操作按钮自适应换行；按钮/卡片/弹窗动效克制并保留 `prefers-reduced-motion` 降级。
- 订阅卡与会员列在后台探测后随快照自动更新，无需手动刷新。

### 17.6 品牌、字体与布局视觉升级

- LOGO：`resources/logo.svg` 与 `src/renderer/src/assets/logo.svg` 同步重绘——渐变蓝圆角底（#3C76F6 → #2151DC → #142E88）、径向高光、内描边、斜叠浅蓝账户卡、渐变钥匙孔前卡与底部暗纹；`npm run icons` 以 `resources/logo.svg` 为源重新生成 `build/icon.png / icon.ico / icon.icns`、`resources/tray.png` 与 `resources/icons/icon-16..1024.png`。
- 标题栏：22px 带投影品牌图标 + `CodexVault`（650 字重）+「凭证管家」浅蓝标签；标题栏轻渐变背景；引导页 / 启动页 / 设置页关于卡片 LOGO 放大并加蓝色投影与径向光晕。
- 字体与图标：Inter Variable / JetBrains Mono 启用 `cv02/cv03/cv04/cv11` 特性与 optical sizing，行高 1.55；全局 `svg.lucide` 线宽 1.8、`flex: 0 0 auto`。
- 布局：令牌更新（更浅背景、线色与蓝色主色，卡片圆角 14，双层柔和阴影）；侧栏轻渐变、账号行 10px 圆角与选中投影、底部分隔线；总览页头 21px/650 字重、表格表头 11px 加粗淡底、单元格 14px 内边距、当前行蓝色渐变 + 3px 左侧指示条；卡片 20px 内边距；系统条/云卡片 14px 圆角 + 渐变底与图标渐变底座；弹窗 16px 圆角与更深层次阴影；设置区块头 650 字重。

### 17.7 验证与交付

- `npm run typecheck` 通过；单元测试 17 个文件 120 条通过（新增 `background-keeper.test.ts`、诊断清理与基线用例、令牌续期与订阅后台探测用例、嵌套订阅字段解析用例）。
- 源码冒烟 146 项断言通过、0 页面/控制台错误、26 张截图（新增 `25-diagnostics-detail.png`、`26-cloud-login-pull.png`）；源码私有内存 273 MB / 4 进程（workingSet 555 MB）。
- 打包后的 `dist/win-unpacked/CodexVault.exe`（v1.2.0）冒烟 146 项通过（两次复测，0 页面/控制台错误，私有内存 289–290 MB / 4 进程：289 / 290 MB，workingSet 566–609 MB）；`app.asar` 已核对版本 1.2.0、作者 Zaaaki，以及主进程 `clearDiagnostics / renewExpiringTokens / refreshSubscriptionStatuses / BackgroundKeeper` 与渲染层报错详情、登录并拉取、品牌标签代码；最终哈希见 README「安装与交付物」。
- 本轮新增功能（后台令牌续期、订阅后台探测、报错详情/清理、蓝奏云登录后直接拉取、视觉改版）均由单元测试 + 本地 mock 端到端覆盖；未用真实蓝奏云账号复测新的直拉入口，热更新/真实 OpenAI 账单数据以实际返回字段为准。

## 18. 第九版（v1.3.0）：恢复免密、Codex 系统代理注入与重连自动修复、失效账户剔除、云端双向同步

### 18.1 版本与范围

- `package.json` / `package-lock.json` 版本升至 `1.3.0`，作者保持 `Zaaaki`；安装包产物名变为 `CodexVault-Setup-1.3.0-x64.exe` / `CodexVault-Portable-1.3.0-x64.exe`。
- 四项改造：① 备份密码记忆与恢复免输（本地 `.cvault` 与蓝奏云各自独立记忆，断开云连接仍保留）；② Codex 频繁「正在重新连接」根因定位与修复（系统代理环境注入、重连统计识别、代理守护自动修复、离线时显示系统代理未启动）；③ `needsRelogin` 失效账户识别、自动切换剔除/切离与提示；④ 云端同步回写（双向合并）与同步计数反馈。

### 18.2 恢复免输：备份密码记忆

- 根因：旧版仅把备份密码保存在 `cloud/lanzou.enc`，`CloudService.disconnect()` 删除整个文件导致重新登录后恢复必须再次输入；`CloudModal` 无论是否已保存都显示备份密码输入框；本地导入每次必须输入。
- `passphrase-store.ts`：`BackupPassphraseStore` 用 `VaultStore.encryptText/decryptText`（DPAPI / Keychain）加密保存 `{ version, passphrase, updatedAt }`，原子写入（Windows EPERM/EACCES/EBUSY 重试 6 次），读取时校验至少 8 位，损坏或不可解密返回 `undefined`，明文不落盘。
- 两份独立存储：本地导出/导入使用 `<dataDir>/backup-passphrase.enc`（`main/index.ts` 创建并经 `registerIpc({ backupPassphrases })` 传入）；云端使用 `<dataDir>/cloud/passphrase.enc`（`CloudService` 构造）。断开连接只删除 `cloud/lanzou.enc`，云端密码记忆保留。
- 写入时机：本地导出成功、本地导入成功（含留空沿用）、云端备份/恢复/删除成功。`CloudStatus.hasPassphrase` = 云端配置内密码或 `cloud/passphrase.enc` 任一存在。
- `CloudModal`：`connected && hasPassphrase` 时默认只显示「已保存登录会话与备份密码」说明与「更换账号或密码」；`!connected && hasPassphrase` 时只显示蓝奏云账号/密码与「已保存备份密码 · 登录蓝奏云后将自动沿用，恢复时无需再次输入备份密码」；`hasPassphrase` 时备份密码输入框隐藏，可通过「更换账号或密码 / 使用其他备份密码」展开（兼容更换密码或密码不一致）。
- `BackupModal`（本地导入）：通过新 IPC `vault:backup-passphrase-status` 查询记忆；有记忆时占位符为「留空沿用已保存的备份密码」，留空提交由主进程 `importBackup` 取用记忆密码；仍可手动输入其他密码。
- IPC：`vault:backup-passphrase-status`；`importBackup` 空密码走记忆、成功后回写；`exportBackup` 成功后写入本地记忆。

### 18.3 Codex 反复「正在重新连接」根因与修复

- 现象与证据（2026-12-21，本机）：Codex 桌面日志 `%LOCALAPPDATA%\Codex\Logs\2026\12\17\...` 反复出现 `error [AppServerConnection] app_server_connection.websocket_error ... errorCode=ECONNRESET hostKind=durable message="Client network socket disconnected before secure TLS connection was established"` 与 `app_server_connection.reconnect_scheduled hostId=durable`；系统代理为 `127.0.0.1:7890`（FlClash，WinINET `ProxyEnable=1`），`curl` 直连 `https://codex-cloud-backend.chatgpt.com/` 超时、经代理约 3 秒返回 HTTP 401。
- 根因：Codex 的 durable 主机地址为 `wss://codex-cloud-backend.chatgpt.com/`（Long-lived）。解包 `app.asar` 的 `WebsocketTransport.connect` 可见其仅在 `socksProxyUrl` 存在或 `NODE_USE_ENV_PROXY === "1"` 时给 WebSocket 挂代理（后者使用 `https.Agent({ proxyEnv: process.env })`）；默认启动环境既无 `NODE_USE_ENV_PROXY/HTTPS_PROXY`，用户级 `NO_PROXY` 又令 `shouldDefaultToSystemProxy()` 返回 false，于是 WebSocket 直连被重置或超时，界面持续「正在重新连接」，而 Chromium 侧的 GPT 网络检测因遵循系统代理仍显示正常。
- 机制验证：项目内用 Electron 45.8.1 内置 Node 24.24.0 执行 `https.Agent({ proxyEnv: { HTTPS_PROXY } })` 请求 durable 端点返回 401（直连超时），确认注入 `NODE_USE_ENV_PROXY=1 + HTTPS_PROXY` 有效。
- `codex-proxy.ts`：`normalizeHttpProxyUrl`（仅 http/https，拒绝 socks）；`parseWindowsProxyServer`（单地址或 `http=;https=;socks=` 取 https→http）；`parseWindowsProxyRegistry`（`reg query ... Internet Settings`，仅 `ProxyEnable=0x1`）；`parseScutilProxy`（macOS `scutil --proxy`）；`detectSystemProxy`（环境变量优先，其次系统配置）；`mergeCodexNoProxy`（保留回环，补齐 localhost/127.0.0.1/::1，移除 `*` 与 chatgpt.com/openai.com 排除项以免抵消代理）；`buildCodexLaunchEnv`（写入 `HTTPS_PROXY/https_proxy/HTTP_PROXY/http_proxy` 与 `NODE_USE_ENV_PROXY=1`，不修改原 env）；`checkTcpReachable`；`resolveCodexLaunchConfig`。
- 启动注入：`launchCodexApp` 新增 `childEnv`，`spawnDetached` 透传 `env`；`VaultService.launchCodexDefault` 在「打开 Codex」与九阶段切换 `relaunch` 时先 `resolveCodexLaunchConfig`，有代理则以 `childEnv` 直接启动 `ChatGPT.exe/Codex.exe` 并返回 `envApplied: true`（快捷方式 / AppsFolder 回退不保证注入）。代理端口暂不可达时仍然注入，等 FlClash 启动后下一次重试自动恢复。
- `VaultService.repairCodexNetwork()`：未检测到 HTTP 代理时报错；读取进程 → 运行中则关闭根进程树并等待退出 → 优先用关闭时记录的主程序路径带代理环境重新启动（未运行则打开）→ 返回 `CodexNetworkRepairResult { proxyUrl, proxySource, wasRunning, launched, envApplied, message, snapshot }`；代理未启动时在消息中提示「代理当前未启动，启动后 Codex 将自动恢复连接」。IPC `codex:repair-network` 暴露给诊断弹窗与守护；`onCodexRepaired` 通知守护刷新忽略截止时间。
- 重连统计：`diagnostics.ts` 的 `scanCodexLogs` 同次扫描解析 `reconnect_scheduled` / `websocket_error` / `connection_failed_before_ready` 与 `hostId=durable + next=connected`，`codexReconnects = { count, lastAt?, lastMessage?, lastConnectedAt?, active }`，`count = max(scheduled, websocketError)`，`active = count>0 && (无成功连接 || lastAt > lastConnectedAt)`；清理基线同样过滤重连记录；导出 `readCodexReconnectState` 供守护使用。
- 界面：总览系统条在 `active && count >= 2` 时显示「Codex 反复重连 N 次」徽标（点击打开诊断弹窗）；`DiagnosticsModal` 顶部横幅显示次数、最近错误与时间、「应用代理并重启 Codex」按钮与失败内联错误；复制报告包含重连信息；`codexReconnects` 纳入共享诊断资源，清理后徽标与横幅同步消失。
- 代理守护 `CodexNetworkGuard`（`codex-network-guard.ts`）：默认 15 秒 tick、启动后 8 秒首检、`unref`、防重入；每 tick 调用注入的 `resolveProxy/readReconnects/isCodexRunning/getSettings/repair/onEvent`：
  - 代理未配置 → 重置计数；代理已配置但端口不可达 → 首次或状态变化时发出 `proxy-down`（系统代理未启动），不自动修复；
  - 代理可达 + Codex 运行 + 重连日志 `active` 且最近一次失败距今 ≤5 分钟、晚于忽略截止时间且不在 5 分钟冷却内 → 连续 2 个 tick 确认（约 30 秒，过滤抖动）后：`autoRepairCodexNetwork` 开启则调用 `repair` 并发出 `auto-repaired`，关闭则每次故障只发一次 `needs-repair`；
  - 修复或手动修复后记录 `ignoreBeforeMs`，重启前的旧日志不会造成重复重启；`noteRepair()` 供手动修复同步截止时间。
  - 主进程 `index.ts` 组装：`resolveProxyState` 同时供 `NetworkMonitor.resolveProxy` 与守护；`onEvent` 通过 `codex:network-event` 推送到渲染层（App 弹出 toast 并刷新诊断），并在自动修复时发系统通知与写诊断日志；`CODEXVAULT_NO_AUTO_START=1` 时不启动；`Settings.autoRepairCodexNetwork`（默认 true）与设置页开关「代理恢复后自动修复 Codex 连接」。
- 网络状态：`NetworkMonitor` 探测失败时附加 `proxy: { configured, url?, reachable }`；离线且代理未启动时详情为「系统代理 127.0.0.1:7890 未启动，请启动代理后重试」，代理已启动但仍不可达时为「代理 ... 已启动，但仍无法连接 OpenAI」。
- 真实环境验证（2026-12-21）：`resolveCodexLaunchConfig` 读取注册表返回 `http://127.0.0.1:7890`（source=windows、reachable=true、NODE_USE_ENV_PROXY=1、NO_PROXY 保留回环）；调用 `launchCodexApp` 携带该环境启动 Store 版 Codex：`method=exe, envApplied=true`，20 秒内新日志出现 1 条 `hostId=durable ... next=connected`、0 条 `websocket_error/reconnect_scheduled`，随后关闭 `closed: 1, failed: 0`。

### 18.4 失效账户智能识别与自动切换剔除

- `store.ts` 导出 `accountNeedsRelogin`：OAuth 账户 `status === 'reauth'` 或 `status === 'error' && statusCode === 'auth'`；`AccountView.needsRelogin` 派生字段；网络错误（`error + network`）不视为失效。
- `VaultService.pickBackupAccount` 跳过 `needsRelogin`；`enforceQuotaGuard` 在当前账户 `needsRelogin` 时（即使 `status !== 'ok'` 或额度缓存用尽）也触发，用独立签名 `activeId:reauth` 复用 5 分钟冷却；有健康备用时自动切换到额度最高者，通知文案「账户失效：… 需要重新登录，已自动切换到 …」；无备用时提示「当前账户需要重新登录，且没有满足条件的备用账户」。
- 界面：`accountStatusInfo`、`Sidebar`、`QuotaCard`、`SwitchConfirmModal`、`AccountDetail` 均改用 `needsRelogin`；详情页对 `needsRelogin` 显示红色警示条，含登录信息的账户提供「重新登录」按钮（否则提示重新登录 Codex 后同步）；总览新增「需重新登录 N 个账户」条（账户名 +「去处理」打开首个账户），额度预警的备用账户推荐同样排除失效账户。

### 18.5 云端双向同步（回写）

- `VaultService.mergeCloudAccounts(payload)`：从云端条目按 id → accountId（OAuth）→ email+authMode 查找本机账户；缺失则经 `buildAccountFromBackupEntry` 新建（沿用备份空间编号规则并保留密文登录信息）；已存在时比较 `max(lastRefreshedAt, tokenExpiresAt, updatedAt, createdAt)`，仅云端严格更新才覆盖（云端条目缺登录信息时保留本机登录信息），否则只在云端条目含登录信息而本机缺失时补齐登录密文；不改标签/备注已有值与本地设置，不调用网络刷新；有变更时 `reconcileActiveFromLocal()` 并 `emit()`。
- 复用重构：`restoreBackup` 与 `mergeCloudAccounts` 共用 `findExistingForBackupEntry / buildAccountFromBackupEntry`，保持原有恢复行为不变。
- `CloudService.backup` 在验证通过后保存密码记忆，若有云端最新载荷则调用 `mergeCloudAccounts`，结果写入 `CloudBackupResult.localSync { importedCount, updatedCount, addedAccounts, updatedAccounts } / snapshot / localSyncError`（回写失败只标记错误，不影响已上传备份）；App（首页立即同步与云弹窗）与 SettingsPage 应用返回的 snapshot 并在 toast 追加「同步回本机 N 个账户 / 更新本机 N 个账户」。
- 本地/云端密码存储相互独立（见 18.2）；`CloudBackupResult` 类型与 `saveConfig` 逻辑保持兼容；`sanitizeSettings` 补全后台与代理开关字段的备份清洗。

### 18.6 验证

- `npm run typecheck` 通过；单元测试 20 个文件 143 条全部通过：新增 `codex-proxy.test.ts`（代理地址/注册表/scutil 解析、环境优先、NO_PROXY 清洗、注入、TCP 可达）、`codex-network-guard.test.ts`（代理未启动单次提示、恢复后两次确认自动修复、关闭开关仅提示、忽略已恢复/过期/未运行、冷却与 noteRepair 截止）、`passphrase-store.test.ts`（加密存储、损坏回退、断开保留与云端独立文件），扩展 `diagnostics.test.ts`（重连统计/恢复/清理基线）、`store.test.ts`（needsRelogin 判定）、`service.test.ts`（失效当前账户自动切离、失效备用剔除、mergeCloudAccounts 导入/更新/零网络、repairCodexNetwork 无代理报错/运行中重启/未运行打开）。
- 源码冒烟 152 项断言通过、0 页面/控制台错误、26 张截图（`25-diagnostics-detail.png` 重连横幅、`26-cloud-login-pull.png` 免备份密码直拉），源码私有内存 286 MB / 4 进程（workingSet 568 MB）。新增覆盖：总览「Codex 反复重连 2 次」徽标与诊断横幅、一键清理同步移除；本地备份密码记忆（`backup-passphrase.enc` 无明文）与本地导入留空免密成功；云端密码记忆（`cloud/passphrase.enc`）、已连接弹窗免密（0 输入框）、断开后登录并拉取仅需蓝奏云账号密码；立即同步回写本机账户并刷新列表（「同步回本机 1 个账户」）、随后云端恢复为「新增 0 个，更新 5 个」；设置页新开关与版本「v1.3.0」；带注入环境打开/关闭 Codex 继续通过。
- 打包后的 exe 冒烟：- 打包后的 `dist/win-unpacked/CodexVault.exe`（v1.3.0）冒烟 152 项通过（两次复测，0 页面/控制台错误，私有内存 280–292 MB / 4 进程：280 / 292 MB，workingSet 602–610 MB）；`app.asar` 已核对版本 1.3.0、作者 Zaaaki，主进程包含 `repairCodexNetwork / CodexNetworkGuard / mergeCloudAccounts / BackupPassphraseStore / resolveCodexLaunchConfig`，渲染层包含「Codex 反复重连 / 应用代理并重启 Codex / 已保存登录会话与备份密码 / 无需再次输入备份密码 / 需重新登录 / 代理恢复后自动修复 Codex 连接 / 同步回本机」；保留 `await import("node:sqlite")` 动态导入；最终哈希见 README「安装与交付物」。。
- 真实环境：见 18.3 真实启动验证；本地导入、云端双向回写与断开免密直拉由单元测试与 mock 冒烟覆盖，未用真实蓝奏云账号复测（上一轮真实账号验证了登录、上传与恢复）。

## 19. 第十版（v1.4.0）：首页网络健康、归因与 Codex 网络自调整优化架构

### 19.1 背景与范围

- v1.3.0 解决了「Codex 不走代理」这一层（启动注入 + 代理恢复后自动修复）。v1.4.0 面向「代理已经修了，仍然重连」的场景：先独立验证代理链路本身，再归因到代理 / DNS / Codex 进程 / 上游，并给出可视化与分级修复。
- 范围：分层探测与归因、首页「网络健康」卡片与波动趋势、代理进程自动重启、DNS 刷新、一键清理网络残留、用户级代理环境变量（默认开启）、自调整守护状态机。
- 用户决策：清理范围 = DNS + 本应用状态 + 重启代理核心（不含系统级重置）；代理异常时守护自动重启（可关）；用户级环境变量提供并默认开启；一次性全部实现。

### 19.2 分层探测与归因（network-probe.ts）

- `runNetworkProbe`：系统代理（环境变量 → Windows 注册表 → macOS `scutil`，`proxyOverride` 可强制）→ 端口 TCP 可达 → 端口归属进程（Windows PowerShell `Get-NetTCPConnection + Get-CimInstance`，POSIX `lsof + ps`）→ 并行执行 DNS 查询与「经代理访问 Codex 后端」→ 仅在未配置代理或代理路径失败时再执行直连对照。
- `requestStatus` 使用显式 `https.Agent({ proxyEnv })`（代理路径）或 `proxyEnv: { NO_PROXY: '*', HTTPS_PROXY: '', HTTP_PROXY: '' }`（直连），任何 HTTP 响应即视为可达；实测（Node 24）：显式代理返回 401、直连超时，且即使进程环境含 `NODE_USE_ENV_PROXY=1` 也不会串扰。
- `classifyNetwork` 纯函数归因：`direct-ok` / `no-proxy` / `proxy-down` / `dns` / `proxy-upstream`（直连可用时建议临时关闭代理）/ `codex-reconnect`（代理链路正常但 Codex 仍在重连）/ `healthy`；每种给出 `severity / title / detail / advice`。`upstream-flap` 由守护在「带代理重启后仍重连」时判定。

### 19.3 代理进程控制（proxy-process.ts）

- `toOwnerRecord` 记录进程名、路径与原命令行参数（`tokenizeCommandLine` 处理带引号的 Windows 命令行），落盘 `logs/network-proxy.json`；探测在 2 分钟内复用缓存。
- `restartProxyProcess`：① 进程存活则结束进程树并等待端口停止（3 s）；② 等待代理程序自行拉起（4 s）→ `respawned`；③ 否则按原命令行重新启动并等待端口恢复（12 s）→ `relaunched`；任一步失败返回明确原因。
- 本机实测结构：端口 7890 归属 `D:\Program Files\FlClash\FlClashCore.exe`（由 `FlClashHelperService.exe` 启动，命令行含命名管道参数）。

### 19.4 用户级代理环境变量（user-proxy-env.ts）

- 写入 `HKCU\Environment` 的 `HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY=1 / NO_PROXY`（合并回环并剔除会抵消代理的 OpenAI / 通配排除项），随后通过 PowerShell `SendMessageTimeout(HWND_BROADCAST, WM_SETTINGCHANGE, "Environment")` 广播，使资源管理器启动的新进程继承。
- 状态文件 `logs/user-proxy-env.json` 记录写入值与原始 `NO_PROXY`；关闭开关或系统代理关闭时仅删除 / 还原自己写入的值，不覆盖用户后续的手工修改。
- 仅 Windows 支持；macOS / Linux 视为不支持并在界面提示。冒烟 / 测试通过 `CODEXVAULT_DISABLE_USER_ENV=1` 禁用。

### 19.5 一键清理网络残留（network-cleanup.ts）

- 步骤：刷新 DNS 缓存（Windows `ipconfig /flushdns`；macOS `dscacheutil -flushcache`；Linux `resolvectl flush-caches`）→ 重置 CodexVault 网络状态（`NetworkMonitor.reset()` + 守护缓存）→ 重新打开代理核心（未配置代理或测试模式时跳过）→ 重新探测；返回逐步结果与最新快照，不做系统级 Winsock / TCP-IP 重置。

### 19.6 自调整守护（codex-network-guard.ts）

- 健康时每 60 秒、异常时每 20 秒一次（启动 8 秒后首检），`probe → syncUserEnv（至少间隔 60 秒或开关变化时）→ 按归因分支`：
  - `proxy-down`：`autoRestartProxy` 且冷却 / 频次允许 → 重启代理（事件 `proxy-restarting / proxy-restarted / proxy-restart-failed`），否则每分钟最多一次 `proxy-down` 提示；
  - `proxy-upstream`：连续 2 次确认后重启代理，否则 `proxy-degraded`；
  - `dns`：`autoRepairCodexNetwork` 且 10 分钟冷却 → 刷新 DNS（`dns-flushed`），否则提示手动清理；
  - `codex-reconnect`：Codex 运行中、最近 5 分钟内且晚于忽略截止时间的重连失败连续 2 次确认 → 带代理环境重启（5 分钟冷却）；重启后 10 分钟内仍重连 → `upstream-flap` 并停止自动重启；自动修复关闭时只提示一次 `needs-repair`；
  - `healthy / direct-ok`：从故障恢复时发 `recovered`。
- 代理重启冷却 10 分钟、每小时最多 3 次；`noteRepair()` 让手动修复同步截止时间；`reset()` 供清理后清缓存。
- 事件通过 `codex:network-event` 推送到渲染层（toast + 刷新网络健康与诊断），自动修复 / 代理重启成功时发系统通知并写诊断日志。

### 19.7 首页网络健康卡片（NetworkHealthCard）

- 三盏灯：代理（未配置 / 未启动 / 正常 + 归属进程）、Codex 通道（未运行 / 重连中 N 次 / 连接稳定）、上游（直连或经代理可达 + 延迟 / 不可达 + 错误）。
- 结论区展示归因标题、详情与建议；趋势区按分钟渲染最近 60 分钟的正常 / 警告 / 异常柱与成功率；底部显示用户级环境变量与自动重启代理状态，并提供「应用代理并重启 Codex」「清理网络残留」（首次点击先要求二次确认，6 秒后自动取消）「重新打开代理」（测试模式或未配置代理时禁用）「复制诊断」。
- 数据来自共享 `networkResource`（`network:probe`），动作分别调用 `network:cleanup`、`network:restart-proxy`、`codex:repair-network`，返回的快照直接写回共享缓存；网络守护事件到达时自动刷新。

### 19.8 设置与 IPC

- 设置新增 `autoRestartProxy`（默认 true，「代理异常时自动重新打开代理」）与 `codexGlobalProxyEnv`（默认 true，「为所有 Codex 启动方式写入用户级代理环境变量」），并进入加密备份清洗。
- 新增 IPC：`network:probe`、`network:cleanup`、`network:restart-proxy`；`codex:network-event` 事件类型扩展为 `proxy-down / proxy-degraded / proxy-recovered / proxy-restarting / proxy-restarted / proxy-restart-failed / dns-flushed / needs-repair / auto-repaired / upstream-flap / recovered / user-env-synced`。
- 测试开关：`CODEXVAULT_CODEX_BACKEND_URL`、`CODEXVAULT_PROXY_OVERRIDE`、`CODEXVAULT_DISABLE_PROXY_CONTROL`、`CODEXVAULT_DISABLE_USER_ENV`、`CODEXVAULT_SKIP_DNS_FLUSH`、`CODEXVAULT_NO_AUTO_START`。

### 19.9 验证

- `npm run typecheck` 通过；单元测试 25 个文件 165 条通过（新增 `network-probe` / `network-history` / `user-proxy-env` / `proxy-process` / `network-cleanup` 五个测试文件，守护测试重写为归因驱动）。
- 源码冒烟 158 项通过、0 页面 / 控制台错误、27 张截图（新增 `27-network-health.png`）；私有内存 280 MB / 4 进程（workingSet 619 MB）。冒烟通过 `CODEXVAULT_PROXY_OVERRIDE=none` + mock 后端 + 禁用代理控制 / 用户环境变量 / DNS 刷新，保证不触碰真实代理与系统环境。
- 打包后的 exe 冒烟：打包后的 `dist/win-unpacked/CodexVault.exe`（v1.4.0）冒烟 158 项通过（两次复测，0 页面 / 控制台错误，私有内存 293–296 MB / 4 进程：296 / 293 MB，workingSet 629–633 MB）；`app.asar` 已核对版本 1.4.0、作者 Zaaaki，主进程包含 `CodexNetworkGuard / runNetworkProbe / classifyNetwork / restartProxyProcess / applyUserProxyEnv / runNetworkCleanup / mergeCloudAccounts / repairCodexNetwork / BackupPassphraseStore / resolveCodexLaunchConfig`，渲染层包含「网络健康 / 清理网络残留 / 重新打开代理 / 代理异常时自动重新打开代理 / 为所有 Codex 启动方式写入用户级代理环境变量」；最终哈希见 README「安装与交付物」。首次打包因直连下载签名工具超时失败，改用系统代理（`HTTPS_PROXY=http://127.0.0.1:7890`）后成功。。
- 真实环境：只读探测 `runNetworkProbe` 在本机返回 `cause=healthy`、代理 `http://127.0.0.1:7890`（windows、监听中）、归属进程 `FlClashCore.exe`（含原命令行）、DNS 正常、经代理 HTTP 401（约 3.1 s）、代理正常时跳过直连；端口归属进程识别、显式代理 / 直连探测语义、v1.3.0 的代理注入已在真实 Codex 上验证；v1.4.0 的代理自动重启、用户级环境变量写入与一键清理未在真实故障场景中触发验证（由单元测试与 mock 冒烟覆盖），以避免在开发过程中中断本机网络。

## 20. 第十一版（v1.5.0）：融合式状态中枢、统一设计系统与暗色主题

### 20.1 背景与范围

- 痛点：首页按「一个功能一张卡片」堆叠（系统条、蓝奏云卡片、网络健康卡片、运行检测条、额度预警、需重新登录提醒），在 1440×920 窗口里账户表格被挤到首屏底部。
- 方案：信息架构融合为「状态中枢」＋统一设计系统令牌＋浅色 / 深色 / 跟随系统外观；一次性实现。
- 用户决策：方向 = 融合式状态中枢 + 统一设计系统；节奏 = 一次性全部实现；暗色模式 = 需要，可切换并跟随系统。

### 20.2 状态中枢（StatusHub + OverviewPage）

- `StatusHub` 为纯展示组件：`tiles`（摘要块）、`issues`（待处理列表）、`networkPanel`（按需展开的网络详情）与 `onRecheck`。
- 五块摘要：Codex（运行状态、本机登录一致性、打开 / 关闭 / 重新检测）、网络（GPT 网络状态 + 代理摘要 + 刷新）、额度（当前账户两个窗口的剩余百分比）、云同步（连接状态、备份数、上次时间与全部云操作）、待处理（数量与严重级别）。
- 待处理列表按优先级聚合：网络归因异常（`probe.severity !== 'ok'`，动作：应用代理并重启 Codex / 清理网络残留）、Codex 反复重连（诊断重连统计，动作：应用代理并重启 Codex / 查看报错）、Codex 报错（查看详情）、需重新登录（去处理）、额度预警（一键切换到健康备用）。全部正常时显示「当前没有需要处理的问题」。
- 原 `NetworkHealthCard` 保留为「网络详情」面板内容，首页默认折叠；系统条、云卡片、运行检测条、额度预警与重新登录提醒的独立卡片全部移除。
- 账户表格回到首屏；样式全部使用 CSS 变量（`--surface / --surface-2 / --line / --text / --blue-soft / --amber-soft / --red-soft` 等）。

### 20.3 统一设计系统与暗色主题

- 令牌：现有 `:root` 令牌体系上追加暗色覆盖；新增组件只用令牌，不再写死颜色。
- `scripts/gen-dark-theme.mjs`：解析 `styles.css`，对硬编码颜色按角色重映射并生成 `src/renderer/src/styles/theme-dark.generated.css`（约 140 条规则）：背景按亮度映射到 `--surface / --surface-2 / --line-strong`，浅色带色调的背景映射到对应 `*-soft`，浅色边框映射到 `--line / --line-strong` 或 `*-border`，深色文字映射到 `--text / --text-2 / --text-3`，高饱和强调色映射到状态色令牌，纯色强调（按钮、状态点）保持不变；`@media` 规则保持原样包裹。运行 `npm run theme:gen` 重新生成。
- 外观设置：`Settings.theme = 'system' | 'light' | 'dark'`（默认 `system`），进入 `DEFAULT_SETTINGS`、`coerceSettings`、`updateSettings`、备份清洗与设置页「外观」分段控件；渲染层按设置与 `prefers-color-scheme` 解析后写入 `<html data-theme>` 与 `color-scheme`，并缓存到 `localStorage`，`main.tsx` 在首帧前应用缓存避免闪烁。

### 20.4 验证

- `npm run typecheck` 通过；单元测试 25 个文件 165 条通过（备份夹具补充 `theme`）。
- 源码冒烟 162 项通过、0 页面 / 控制台错误、28 张截图（新增 `28-overview-dark.png`）：状态中枢五块摘要、待处理列表（Codex 反复重连 / Codex 报错 / 额度预警）、按需展开的网络详情、设置页外观切换（深色 → 跟随系统）、云同步与 Codex 开关均改为中枢内操作后继续通过；私有内存 283 MB / 4 进程（workingSet 624 MB）。
- 打包后的 exe 冒烟：打包后的 `dist/win-unpacked/CodexVault.exe`（v1.5.0）冒烟 162 项通过（两次复测，0 页面 / 控制台错误，私有内存 285–293 MB / 4 进程：285 / 293 MB，workingSet 628–634 MB）；`app.asar` 已核对版本 1.5.0、作者 Zaaaki，渲染层包含「状态中枢 / 待处理 / 网络详情 / hub-tile / data-theme / 跟随系统」。打包需经系统代理下载签名工具；代理未运行时会失败并提示。。
- 截图核对：浅色与暗色首页均无溢出或对比度问题，账户表格位于首屏。

