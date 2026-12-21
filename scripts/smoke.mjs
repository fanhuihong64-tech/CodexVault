import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import electronPath from 'electron';
import { _electron as electron } from 'playwright-core';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockOpenAI } from './mock-openai.mjs';
import { startMockLanzou } from './mock-lanzou.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotsDir = join(root, 'docs', 'screenshots');
const artifactsDir = join(root, 'artifacts');
await rm(shotsDir, { recursive: true, force: true });
await mkdir(shotsDir, { recursive: true });
await mkdir(artifactsDir, { recursive: true });

const HISTORY_FILES = [
  'sessions/2026/12/17/rollout-a.jsonl',
  'sessions/2026/12/17/rollout-b.jsonl',
  'archived_sessions/rollout-old.jsonl',
  'state_5.sqlite',
  'thread_history_1.sqlite',
  'session_index.jsonl',
  '.codex-global-state.json',
  'config.toml'
];

const runRoot = await mkdtemp(join(tmpdir(), 'codexvault-smoke-'));
const fakeHome = join(runRoot, 'home');
const codexHome = join(fakeHome, '.codex');
const dataDir = join(runRoot, 'data');
await mkdir(join(codexHome, 'sessions', '2026', '12', '17'), { recursive: true });
await mkdir(join(codexHome, 'archived_sessions'), { recursive: true });
await mkdir(join(fakeHome, 'AppData', 'Roaming'), { recursive: true });
await mkdir(join(fakeHome, 'AppData', 'Local'), { recursive: true });
await mkdir(dataDir, { recursive: true });

await writeFile(join(codexHome, 'sessions', '2026', '12', '17', 'rollout-a.jsonl'), '{"type":"session_meta","id":"a"}\n', 'utf8');
await writeFile(join(codexHome, 'sessions', '2026', '12', '17', 'rollout-b.jsonl'), '{"type":"user_message"}\n', 'utf8');
await writeFile(join(codexHome, 'archived_sessions', 'rollout-old.jsonl'), '{"archived":true}\n', 'utf8');
await writeFile(join(codexHome, 'state_5.sqlite'), 'fake-thread-index', 'utf8');
await writeFile(join(codexHome, 'thread_history_1.sqlite'), 'fake-thread-history', 'utf8');
await writeFile(join(codexHome, 'session_index.jsonl'), '{"id":"a"}\n', 'utf8');
await writeFile(join(codexHome, '.codex-global-state.json'), '{"projects":2}\n', 'utf8');
await writeFile(join(codexHome, 'config.toml'), 'model = "gpt-5-codex"\n', 'utf8');
const codexLogDir = join(fakeHome, 'AppData', 'Local', 'Codex', 'Logs');
await mkdir(codexLogDir, { recursive: true });
const codexSmokeLog = join(codexLogDir, 'codex-desktop-smoke.log');
await writeFile(
  codexSmokeLog,
  [
    '2026-12-17T08:00:00.500Z info [AppServerConnection] app_server_connection.state_changed cause=post_initialize_connection_state hostId=durable next=connected previous=connecting',
    '2026-12-17T08:00:01.000Z info [App] started',
    '2026-12-17T08:00:01.600Z warning [AppServerConnection] app_server_connection.connection_failed_before_ready hostId=durable errorMessage="Client network socket disconnected before secure TLS connection was established"',
    '2026-12-17T08:00:01.700Z info [AppServerConnection] app_server_connection.reconnect_scheduled hostId=durable reconnectAttempt=1',
    '2026-12-17T08:00:02.000Z error [AppServer] websocket closed code=1006 token=sk-smoke-secret-1234567890',
    '2026-12-17T08:00:03.000Z fatal [Runtime] worker crashed unexpectedly',
    '2026-12-17T08:00:03.500Z info [AppServerConnection] app_server_connection.reconnect_scheduled hostId=durable reconnectAttempt=2',
    '2026-12-17T08:00:04.000Z warn [App] slow response'
  ].join('\n') + '\n',
  'utf8'
);

async function readHistory() {
  const entries = await Promise.all(HISTORY_FILES.map(async (file) => [file, await readFile(join(codexHome, file), 'utf8')]));
  return Object.fromEntries(entries);
}

const mock = await startMockOpenAI();
const mockLanzou = await startMockLanzou();
const backupDir = join(runRoot, 'backup');
const backupExportPath = join(backupDir, 'CodexVault-backup.cvault');
await mkdir(backupDir, { recursive: true });
await writeFile(join(codexHome, 'auth.json'), mock.fixtures.localAuthJson, 'utf8');

const env = {
  ...process.env,
  USERPROFILE: fakeHome,
  HOME: fakeHome,
  APPDATA: join(fakeHome, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(fakeHome, 'AppData', 'Local'),
  CODEX_HOME: codexHome,
  CODEXVAULT_DATA_DIR: dataDir,
  CODEXVAULT_CHATGPT_BASE_URL: mock.baseUrl,
  CODEXVAULT_AUTH_BASE_URL: mock.baseUrl,
  CODEXVAULT_DISABLE_NOTIFY: '1',
  CODEXVAULT_DISABLE_AUTOSTART: '1',
  CODEXVAULT_NO_AUTO_START: '1',
  CODEXVAULT_WINDOW_WIDTH: '1440',
  CODEXVAULT_WINDOW_HEIGHT: '920',
  CODEXVAULT_LANZOU_BASE_URL: mockLanzou.baseUrl,
  CODEXVAULT_NETWORK_PRIMARY_URL: mock.baseUrl + '/cdn-cgi/trace',
  CODEXVAULT_NETWORK_FALLBACK_URL: mock.baseUrl + '/auth-config',
  CODEXVAULT_BACKUP_SAVE_PATH: backupExportPath,
  CODEXVAULT_BACKUP_OPEN_PATH: backupExportPath,
  // Network health probe runs against the local mock and never touches the real proxy or user environment.
  CODEXVAULT_CODEX_BACKEND_URL: mock.baseUrl + '/backend-probe',
  CODEXVAULT_PROXY_OVERRIDE: 'none',
  CODEXVAULT_DISABLE_PROXY_CONTROL: '1',
  CODEXVAULT_DISABLE_USER_ENV: '1',
  CODEXVAULT_SKIP_DNS_FLUSH: '1'
};

const exeOverride = process.env.CODEXVAULT_SMOKE_EXE?.trim();
let electronApp = null;
const screenshots = [];
const consoleErrors = [];
const pageErrors = [];
const checks = [];
let memoryMb = 0;
let memoryExtra = null;

function check(name, condition) {
  assert.ok(condition, 'Check failed: ' + name);
  checks.push(name);
}

async function shot(page, fileName) {
  await page.screenshot({ path: join(shotsDir, fileName), animations: 'disabled' });
  screenshots.push('docs/screenshots/' + fileName);
}

async function dismissToasts(page) {
  const buttons = page.locator('.toast__close');
  const count = await buttons.count();
  for (let i = count - 1; i >= 0; i -= 1) {
    await buttons.nth(i).click({ timeout: 1500 }).catch(() => undefined);
  }
}

async function closeReport(page, expected = [], shotName = null) {
  await page.waitForSelector('#restore-report-title', { timeout: 15_000 });
  const reportText = (await page.locator('.modal--report').innerText()).replace(/\s+/g, ' ');
  for (const part of expected) check('restore report includes ' + part, reportText.includes(part));
  if (shotName) {
    await page.waitForTimeout(150);
    await shot(page, shotName);
  }
  await page.locator('.modal--report .dialog__actions .btn--primary').click();
  await page.waitForSelector('#restore-report-title', { state: 'detached', timeout: 10_000 });
  return reportText;
}

async function heading(page) {
  return (await page.locator('.account-head__title h1').innerText()).trim();
}

function base32Decode(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of secret.toUpperCase().replace(/=+$/, '')) {
    const index = alphabet.indexOf(ch);
    if (index < 0) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totpFor(secret, nowMs) {
  const counter = Math.floor(nowMs / 1000 / 30);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', base32Decode(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) | ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

try {
  electronApp = await electron.launch({
    executablePath: exeOverride || electronPath,
    args: exeOverride ? [] : [root],
    cwd: root,
    env,
    timeout: 60_000
  });
  const page = await electronApp.firstWindow({ timeout: 60_000 });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  page.setDefaultTimeout(20_000);

  // 1. Onboarding
  await page.waitForSelector('.welcome', { timeout: 30_000 });
  const onboardingText = await page.locator('.onboarding').innerText();
  check('onboarding headline', onboardingText.includes('添加第一个 Codex 账户'));
  check('onboarding actions', onboardingText.includes('扫描本机 Codex') && onboardingText.includes('手动添加'));
  check('sidebar hidden on onboarding', (await page.locator('.sidebar').count()) === 0);
  await shot(page, '01-onboarding.png');

  // 2. Local import
  await page.locator('.welcome__actions button', { hasText: '扫描本机 Codex' }).click();
  await page.waitForSelector('.candidate-row');
  const importText = await page.locator('.page-scroll').innerText();
  check('local candidate discovered', importText.includes('lin.yue@studio.dev') && importText.includes('新发现'));
  check('scan path listed', importText.includes('auth.json'));
  await shot(page, '02-local-import.png');

  await page.locator('.candidate-row .btn--primary', { hasText: '导入' }).click();
  await page.waitForSelector('.detail-page');
  await page.waitForFunction(() => {
    const values = Array.from(document.querySelectorAll('.qw__pct')).map((node) => node.textContent?.trim());
    return values.length === 2 && values[0] === '72%' && values[1] === '54%';
  });
  await dismissToasts(page);
  await page.waitForTimeout(250);
  const detailText = await page.locator('.detail-page').innerText();
  check('detail identity', detailText.includes('Lin Yue') && detailText.includes('lin.yue@studio.dev'));
  check('detail shows quota blocks', detailText.includes('5 小时额度') && detailText.includes('每周额度'));
  const membershipExpiry = new Date(mock.local?.sub?.expiresAt ?? Date.now() + 22 * 86_400_000 + 3 * 3_600_000);
  const membershipDate = `${membershipExpiry.getFullYear()}年${membershipExpiry.getMonth() + 1}月${membershipExpiry.getDate()}日`;
  check('detail shows membership', detailText.includes(membershipDate) && (detailText.includes('生效中') || detailText.includes('自动续费')));
  check('detail shows isolation space', detailText.includes('隔离空间') && detailText.includes('3 个会话文件') && detailText.includes('credential.enc'));
  check('detail explanations removed', !detailText.includes('独立保存，不与其他账户混用') && !detailText.includes('切换账户只替换') && !detailText.includes('已保存的令牌不会再次显示'));
  check('sidebar lists local account as current', (await page.locator('.side-account .side-account__tag').innerText()).trim() === '当前');
  check('oauth refresh executed', mock.counts.refresh >= 1);
  await shot(page, '03-account-detail.png');

  // 3. Add second account through manual form
  await page.locator('.sidebar__head button', { hasText: '添加' }).click();
  await page.waitForSelector('.modal--add');
  await page.locator('.tab', { hasText: '手动填写令牌' }).click();
  const addModal = page.locator('.modal--add');
  await addModal.getByPlaceholder('工作账号').fill('Ops 备用');
  await addModal.getByPlaceholder('团队共享 · 月度续费').fill('团队共享 · 月度续费');
  await addModal.getByPlaceholder('eyJhbGciOi…').fill(mock.fixtures.manualAccess);
  await addModal.getByPlaceholder('refresh_token').fill(mock.fixtures.manualRefresh);
  await addModal.getByPlaceholder('id_token').fill(mock.fixtures.manualIdToken);
  await page.waitForTimeout(200);
  const masked = await addModal.getByPlaceholder('eyJhbGciOi…').evaluate((el) => getComputedStyle(el).webkitTextSecurity);
  check('token input masked by default', masked === 'disc');
  await shot(page, '04-add-account-modal.png');

  await page.locator('.modal--add button[type="submit"]').click();
  await page.waitForSelector('.modal--add', { state: 'detached' });
  await page.waitForSelector('.overview-table');
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 2);
  await page.waitForFunction(() => {
    const row = Array.from(document.querySelectorAll('.overview-row')).find((node) => node.textContent?.includes('Ops 备用'));
    const values = Array.from(row?.querySelectorAll('.qcell__pct') ?? []).map((node) => node.textContent?.trim());
    return values.length === 2 && values[0] === '14%' && values[1] === '37%';
  });
  await dismissToasts(page);
  await page.waitForTimeout(250);

  // 4. Runtime detection strip + overview table
  const hubText = (await page.locator('.hub').innerText()).replace(/\s+/g, ' ');
  check('status hub rendered with tiles', hubText.includes('状态中枢') && hubText.includes('Codex') && hubText.includes('网络') && hubText.includes('额度') && hubText.includes('云同步') && hubText.includes('待处理'));
  check('status hub shows runtime summary', hubText.includes('本机登录一致') && hubText.includes('历史 3 个会话'));
  check('status hub shows Codex process state', hubText.includes('Codex 未运行') || hubText.includes('Codex 运行中'));
  const overviewText = await page.locator('.page-scroll').innerText();
  check('overview shows both accounts', overviewText.includes('Lin Yue') && overviewText.includes('Ops 备用'));
  check('overview shows all quota columns', overviewText.includes('5 小时额度') && overviewText.includes('每周额度') && overviewText.includes('会员到期') && overviewText.includes('隔离空间'));
  check('overview marks current account', (await page.locator('.overview-row.is-current').innerText()).includes('Lin Yue'));
  check('ops low quota visible', overviewText.includes('额度告急') && overviewText.includes('14%'));
  check('ops canceling membership visible', overviewText.includes('已关闭续费'));
  const spaceCodes = await page.locator('.space-cell code').allInnerTexts();
  check('each account has unique space id', spaceCodes.length === 2 && spaceCodes[0] !== spaceCodes[1] && spaceCodes.every((code) => /^SP-[0-9A-F]{4}$/.test(code)));
  check('overview renders a reset energy ring for every quota window', (await page.locator('.overview-table .energy-ring').count()) === 4);
  check('sidebar renders a live reset ring per account', (await page.locator('.sidebar .side-account__reset').count()) === 2);
  const countdownFirst = (await page.locator('.overview-table .qcell__countdown').first().innerText()).trim();
  await page.waitForTimeout(1250);
  const countdownSecond = (await page.locator('.overview-table .qcell__countdown').first().innerText()).trim();
  check('reset countdown ticks in real time', /^(?:\d+ 天 )?\d{2}:\d{2}:\d{2}$/.test(countdownFirst) && countdownFirst !== countdownSecond);
  await page.waitForFunction(() => /^正常 · \d+ ms$/.test(document.querySelector('.hub-tile--network .hub-tile__value')?.textContent?.trim() ?? ''), undefined, { timeout: 15_000 });
  const networkTileText = (await page.locator('.hub-tile--network').innerText()).replace(/\s+/g, ' ');
  check('network tile shows GPT network status and proxy summary', /正常 · \d+ ms/.test(networkTileText) && networkTileText.includes('刷新网络'));
  check('network tile shows the online dot', (await page.locator('.hub-tile--network .status-dot.is-on').count()) === 1);
  const networkProbesBefore = mock.log.filter((entry) => entry.path === '/cdn-cgi/trace' && entry.ok).length;
  await page.locator('.hub-tile--network button', { hasText: '刷新网络' }).click();
  await page.waitForTimeout(600);
  check('network monitor manual refresh re-probes the GPT endpoint', mock.log.filter((entry) => entry.path === '/cdn-cgi/trace' && entry.ok).length > networkProbesBefore);
  const adaptive = await page.evaluate(() => ({
    layout: document.documentElement.dataset.layout ?? '',
    density: document.documentElement.dataset.density ?? '',
    sidebar: getComputedStyle(document.documentElement).getPropertyValue('--adaptive-sidebar').trim()
  }));
  check(
    'adaptive frame engine publishes layout tokens',
    ['compact', 'standard', 'wide'].includes(adaptive.layout) && ['compact', 'regular', 'relaxed'].includes(adaptive.density) && adaptive.sidebar.endsWith('px')
  );
  await shot(page, '05-accounts-overview.png');

  // 4a. Network detail panel inside the status hub: attribution lights, fluctuation trend and one-click actions
  await page.locator('.hub__panel-toggle').click();
  await page.waitForSelector('.hub__panel .network-card .network-lights', { timeout: 30_000 });
  const networkCardText = (await page.locator('.network-card').innerText()).replace(/\s+/g, ' ');
  check(
    'home network health card shows attribution, lights and trend',
    networkCardText.includes('网络健康') &&
      networkCardText.includes('代理') &&
      networkCardText.includes('Codex 通道') &&
      networkCardText.includes('上游') &&
      networkCardText.includes('直连可用') &&
      networkCardText.includes('最近 60 分钟波动')
  );
  check(
    'network health card offers repair, cleanup, proxy restart and copy actions',
    networkCardText.includes('应用代理并重启 Codex') &&
      networkCardText.includes('清理网络残留') &&
      networkCardText.includes('重新打开代理') &&
      networkCardText.includes('复制诊断')
  );
  check('proxy restart is disabled in test mode', await page.locator('.network-card button', { hasText: '重新打开代理' }).isDisabled());
  const backendProbesBefore = mock.log.filter((entry) => entry.path === '/backend-probe').length;
  await page.locator('.network-card button', { hasText: '重新检测' }).click();
  await page.waitForTimeout(1500);
  check('network recheck runs a fresh backend probe', mock.log.filter((entry) => entry.path === '/backend-probe').length > backendProbesBefore);
  await page.locator('.network-card button', { hasText: '清理网络残留' }).click();
  check(
    'network cleanup asks for confirmation before restarting the proxy',
    (await page.locator('.network-card button', { hasText: '确认清理并重启代理' }).count()) === 1
  );
  await page.locator('.network-card button', { hasText: '确认清理并重启代理' }).click();
  const cleanupToast = page.locator('.toast--success', { hasText: '已清理网络残留' });
  await cleanupToast.waitFor({ timeout: 30_000 });
  check('one-click network cleanup reports its steps', (await cleanupToast.innerText()).includes('刷新 DNS 缓存'));
  await dismissToasts(page);
  await page.waitForTimeout(200);
  await shot(page, '27-network-health.png');

  // 4b. Codex error details + one-click cleanup (shared diagnostics resource)
  await page.waitForSelector('.hub-issue', { timeout: 15_000 });
  const hubIssueText = (await page.locator('.hub__issues').innerText()).replace(/\s+/g, ' ');
  check('status hub surfaces Codex error count from Codex logs', hubIssueText.includes('Codex 报错 2 条'));
  check('status hub surfaces repeated Codex reconnect loop', hubIssueText.includes('Codex 反复重连 2 次'));
  await page.locator('.hub-issue', { hasText: 'Codex 报错' }).locator('button', { hasText: '查看详情' }).click();
  await page.waitForSelector('#diagnostics-modal-title');
  const diagModalText = (await page.locator('.modal--diagnostics').innerText()).replace(/\s+/g, ' ');
  check(
    'diagnostics modal lists Codex error details',
    diagModalText.includes('Codex 报错详情') &&
      diagModalText.includes('websocket closed') &&
      diagModalText.includes('worker crashed') &&
      diagModalText.includes('codex-desktop-smoke.log')
  );
  check(
    'diagnostics modal shows reconnect loop banner with proxy repair action',
    diagModalText.includes('Codex 反复重连 2 次') &&
      diagModalText.includes('Client network socket disconnected before secure TLS connection was established') &&
      diagModalText.includes('应用代理并重启 Codex')
  );
  check('diagnostics modal redacts sensitive tokens', !diagModalText.includes('sk-smoke-secret-1234567890'));
  await page.waitForTimeout(150);
  await shot(page, '25-diagnostics-detail.png');
  await page.locator('.modal--diagnostics button', { hasText: '复制详情' }).click();
  await page.locator('.toast--success', { hasText: '已复制报错详情' }).waitFor({ timeout: 10_000 });
  await dismissToasts(page);
  await page.locator('.modal--diagnostics button', { hasText: '一键清理' }).click();
  await page.locator('.toast--success', { hasText: '已清理报错信息' }).waitFor({ timeout: 10_000 });
  await page.waitForFunction(
    () => document.querySelector('.modal--diagnostics .diag-modal__body')?.textContent?.includes('未发现 Codex 报错'),
    undefined,
    { timeout: 10_000 }
  );
  const clearedModalText = (await page.locator('.modal--diagnostics').innerText()).replace(/\s+/g, ' ');
  check(
    'one-click clear removes Codex errors, reconnect banner and app errors',
    clearedModalText.includes('未发现 Codex 报错') &&
      !clearedModalText.includes('worker crashed') &&
      !clearedModalText.includes('Codex 反复重连') &&
      !clearedModalText.includes('应用代理并重启 Codex')
  );
  await page.locator('.modal--diagnostics button', { hasText: '完成' }).click();
  await page.waitForSelector('#diagnostics-modal-title', { state: 'detached' });
  check('cleared diagnostics remove the hub error issues', (await page.locator('.hub-issue', { hasText: 'Codex 报错' }).count()) === 0 && (await page.locator('.hub-issue', { hasText: '反复重连' }).count()) === 0);
  await dismissToasts(page);

  // 5. Switch through confirm -> seven-stage pipeline -> result checks
  const localBefore = await readFile(join(codexHome, 'auth.json'), 'utf8');
  const historyBefore = await readHistory();
  await page.locator('.overview-row', { hasText: 'Ops 备用' }).locator('button', { hasText: '切换' }).click();
  await page.waitForSelector('.modal--switch');
  await page.waitForFunction(() => !document.querySelector('.switch-checking'), undefined, { timeout: 10_000 });
  const switchText = await page.locator('.modal--switch').innerText();
  check('switch dialog compares current and target quota', switchText.includes('5 小时 72% · 每周 54%') && switchText.includes('5 小时 14% · 每周 37%'));
  check('switch dialog warns about low target quota', switchText.includes('目标账户额度偏低'));
  check('switch dialog counts preserved sessions', switchText.includes('3 个会话文件'));
  check('switch dialog mentions resume checkpoint', switchText.includes('任务断点') && switchText.includes('自动记录'));
  check('switch dialog primary action', switchText.includes('切换并检测'));
  check('switch dialog explanations removed', !switchText.includes('只替换 Codex 的登录凭证') && !switchText.includes('切换过程将执行凭证校验'));
  await shot(page, '06-switch-account.png');

  await page.locator('.modal--switch .dialog__actions .btn--primary').click();
  await page.waitForSelector('.modal--result', { timeout: 20_000 });
  const resultText = await page.locator('.modal--result').innerText();
  check('switch result title', resultText.includes('已切换到 Ops 备用'));
  check('switch result checks rendered', (await page.locator('.modal--result .check-row').count()) === 9);
  check('switch result has no failed check', (await page.locator('.modal--result .check-row--fail').count()) === 0);
  check('switch result preserves history', resultText.includes('3 个会话文件') && resultText.includes('聊天记录与项目完整'));
  check('switch result mentions resume point', resultText.includes('任务断点续接') && resultText.includes('已保存'));
  check('switch result completes all nine stages', resultText.includes('9/9 个阶段完成') && resultText.includes('未检测到运行中的 Codex'));
  await shot(page, '07-switch-checks.png');

  // 6. Finish modal -> resume bar + runtime + quota warning
  await page.locator('.modal--result .dialog__actions .btn--primary').click();
  await page.waitForSelector('.modal--result', { state: 'detached' });
  await page.locator('.toast--success', { hasText: '已切换到 Ops 备用' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.overview-row.is-current')?.textContent?.includes('Ops 备用'));
  await dismissToasts(page);
  await page.waitForTimeout(250);

  const localAfter = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'));
  check('auth.json now holds target access token', localAfter.tokens.access_token === mock.fixtures.manualAccess);
  check('auth.json now holds target account id', localAfter.tokens.account_id === mock.ops.accountId);
  check('auth.json preserves id token', localAfter.tokens.id_token === mock.fixtures.manualIdToken);
  check('auth.json changed from previous account', localBefore !== JSON.stringify(localAfter, null, 2));
  const historyAfter = await readHistory();
  check('chat history files unchanged', HISTORY_FILES.every((file) => historyBefore[file] === historyAfter[file]));
  check('config.toml unchanged after switch', (await readFile(join(codexHome, 'config.toml'), 'utf8')) === 'model = "gpt-5-codex"\n');
  const spaceDirs = await readdir(join(dataDir, 'spaces'));
  check('space folders created per account', spaceDirs.length === 2 && spaceDirs.every((name) => /^SP-[0-9A-F]{4}$/.test(name)));
  const resumeBarText = await page.locator('.resume-bar').innerText();
  check('resume bar visible after switch', resumeBarText.includes('已保留上次任务') && resumeBarText.includes('Lin Yue → Ops 备用') && resumeBarText.includes('3 个会话文件'));
  const hubAfter = (await page.locator('.hub').innerText()).replace(/\s+/g, ' ');
  check('status hub matches switched account', hubAfter.includes('本机登录一致') && hubAfter.includes('历史 3 个会话'));
  const quotaIssue = page.locator('.hub-issue', { hasText: '额度预警' });
  const quotaAlertText = (await quotaIssue.innerText()).replace(/\s+/g, ' ');
  check('quota issue suggests backup', quotaAlertText.includes('额度预警') && quotaAlertText.includes('Ops 备用') && quotaAlertText.includes('建议切换到 Lin Yue'));
  check('quota issue has quick switch button', (await quotaIssue.locator('button').innerText()).includes('切换到 Lin Yue'));
  check('sidebar now marks Ops as current', (await page.locator('.side-account.is-current').innerText()).includes('Ops 备用'));
  check('titlebar reflects current account', (await page.locator('.titlebar').innerText()).includes('当前 Ops 备用'));
  await shot(page, '08-accounts-overview-switched.png');

  // 7. Runtime re-detection
  await page.locator('.hub-tile--codex button', { hasText: '重新检测' }).click();
  await page.locator('.toast', { hasText: '检测完成' }).waitFor();
  await dismissToasts(page);
  check('runtime detection triggered by button', true);

  // 8. Resume task copies continuation prompt
  await page.locator('.resume-bar .btn--primary', { hasText: '继续任务' }).click();
  await page.waitForSelector('.resume-bar', { state: 'detached' });
  await page.locator('.toast--success', { hasText: '已复制续接指令' }).waitFor();
  const clipboardText = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
  check('resume prompt copied to clipboard', clipboardText.includes('继续上一个任务') && clipboardText.includes('Ops 备用') && clipboardText.includes('原账户：Lin Yue'));
  await dismissToasts(page);
  check('resume bar hidden after continue', (await page.locator('.resume-bar').count()) === 0);
  await shot(page, '09-resumed-overview.png');

  // 9. Detail page: pager buttons, keyboard and trackpad swipe gestures
  await page.locator('.overview-row', { hasText: 'Ops 备用' }).locator('button', { hasText: '详情' }).click();
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === 'Ops 备用');
  await page.waitForFunction(() => {
    const values = Array.from(document.querySelectorAll('.qw__pct')).map((node) => node.textContent?.trim());
    return values.length === 2 && values[0] === '14%' && values[1] === '37%';
  });
  check('account pager has two buttons', (await page.locator('.account-pager button').count()) === 2);
  const detailCountdown = (await page.locator('.qw__countdown').first().innerText()).trim();
  check('detail quota cards show reset rings and live countdown', (await page.locator('.qw .energy-ring').count()) === 2 && /^(?:\d+ 天 )?\d{2}:\d{2}:\d{2}$/.test(detailCountdown));
  await page.waitForTimeout(250);
  await shot(page, '10-account-detail-low.png');

  await page.locator('.account-pager button[aria-label="上一个账户"]').click();
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === 'Lin Yue');
  await page.locator('.account-pager button[aria-label="下一个账户"]').click();
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === 'Ops 备用');
  check('pager buttons cycle viewed account', true);

  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === 'Lin Yue');
  await page.keyboard.press('Alt+ArrowRight');
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === 'Ops 备用');
  check('keyboard shortcuts cycle viewed account', true);

  await page.waitForTimeout(600);
  await page.mouse.move(780, 520);
  await page.mouse.wheel(120, 0);
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === 'Lin Yue');
  await page.waitForTimeout(600);
  await page.mouse.wheel(-120, 0);
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === 'Ops 备用');
  check('horizontal trackpad swipe cycles viewed account', true);

  const usageBefore = mock.counts.usage;
  await page.locator('.page-head--account .page-actions button', { hasText: '刷新' }).click();
  await page.locator('.toast--success', { hasText: '额度已更新' }).waitFor();
  check('manual refresh calls usage endpoint', mock.counts.usage === usageBefore + 1);
  await dismissToasts(page);

  // 10. Settings: auto-switch toggle + threshold
  await page.locator('.sidebar .nav-item', { hasText: '设置' }).click();
  await page.waitForSelector('.settings-section');
  const settingsText = await page.locator('.page-scroll').innerText();
  check('settings shows sections', settingsText.includes('自动刷新') && settingsText.includes('提醒与后台') && settingsText.includes('数据与位置'));
  check('settings has quota auto-switch', settingsText.includes('额度预警自动切换'));
  check('settings encryption available', settingsText.includes('系统安全存储可用'));
  check('settings copy is concise', settingsText.length < 1500 && !settingsText.includes('后台按此间隔刷新') && !settingsText.includes('仅选择高于阈值的备用账户'));
  await page.getByRole('switch', { name: '额度预警自动切换' }).click();
  await page.waitForSelector('.setting-row--sub:has-text("切换阈值")');
  await page.locator('.setting-row--sub', { hasText: '切换阈值' }).locator('.segmented__item', { hasText: /^20%$/ }).click();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.setting-row--sub')).some(
      (row) =>
        row.textContent?.includes('切换阈值') &&
        row.querySelector('.segmented__item.is-active')?.textContent?.trim() === '20%'
    )
  );
  check('auto-switch threshold selectable', true);
  await page.waitForTimeout(200);
  await shot(page, '11-settings.png');
  await page.getByRole('switch', { name: '额度预警自动切换' }).click();
  await page.waitForTimeout(250);
  await dismissToasts(page);

  // 11. Rescan after switch sees Ops as the already-saved local account
  await page.locator('.sidebar .nav-item', { hasText: '本机导入' }).click();
  await page.waitForSelector('.candidate-row');
  const rescanText = await page.locator('.page-scroll').innerText();
  check('rescan reflects switched local account', rescanText.includes('ops@studio.dev') && rescanText.includes('已保存') && rescanText.includes('同步更新'));
  check('rescan only shows isolated fixture', (await page.locator('.candidate-row').count()) === 1);

  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForSelector('.overview-table');
  check('overview keeps active account', (await page.locator('.overview-row.is-current').innerText()).includes('Ops 备用'));

  // 12. Login-type account: email + password + local TOTP auto-fill through the OAuth login window
  await page.locator('.sidebar__head button', { hasText: '添加' }).click();
  await page.waitForSelector('.modal--add');
  await page.locator('.modal--add .tab', { hasText: '账号登录' }).click();
  const loginModal = page.locator('.modal--add');
  const bundle = mock.loginCredentials.email + '----' + mock.loginCredentials.password + '----' + mock.loginCredentials.totpSecret;
  await loginModal.getByPlaceholder('name@example.com').fill(bundle);
  check(
    'login bundle splits into email/password/totp',
    (await loginModal.getByPlaceholder('name@example.com').inputValue()) === mock.loginCredentials.email &&
      (await loginModal.locator('input[type="password"]').inputValue()) === mock.loginCredentials.password &&
      (await loginModal.getByPlaceholder('Base32 密钥或 otpauth:// 链接').inputValue()) === mock.loginCredentials.totpSecret
  );
  await loginModal.getByPlaceholder('工作账号').fill('登录号');
  await page.waitForTimeout(200);
  await shot(page, '12-add-account-login.png');

  const captureLoginWindow = async (promise) => {
    const win = await promise;
    let url = '';
    try {
      await win.waitForURL(/\/oauth\/authorize/, { timeout: 15_000 });
      url = win.url();
    } catch {
      url = win.isClosed() ? '' : win.url();
    }
    return { win, url };
  };

  const loginWindowPromise = electronApp.waitForEvent('window', { timeout: 20_000 });
  await loginModal.locator('button[type="submit"]').click();
  await page.waitForSelector('.modal--add .login-steps');
  check('login progress steps rendered', (await page.locator('.modal--add .login-steps .stage-row').count()) === 5);
  const loginWindowSeen = await captureLoginWindow(loginWindowPromise);
  check('login window opens on the auth page', loginWindowSeen.url.includes('/oauth/authorize'));
  const loginWindowsDuring = await electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((win) => ({ title: win.getTitle(), visible: win.isVisible() }))
  );
  check('login window stays hidden during automatic sign-in', loginWindowsDuring.some((win) => win.title === 'Codex 登录' && win.visible === false));
  await page.waitForSelector('.modal--add', { state: 'detached', timeout: 40_000 });
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 3, undefined, { timeout: 30_000 });
  await page.locator('.toast--success', { hasText: '账户已添加' }).waitFor({ timeout: 15_000 });
  await dismissToasts(page);
  check('login flow exchanged the authorization code', mock.counts.exchange === 1 && mock.counts.authorize === 1);
  const windowsAfterLogin = await electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((win) => ({ title: win.getTitle(), visible: win.isVisible() }))
  );
  const partitionEntries = await readdir(join(dataDir, 'Partitions')).catch(() => []);
  check(
    'anonymous login closes its window and leaves no persisted session partition',
    !windowsAfterLogin.some((win) => win.title === 'Codex 登录') && partitionEntries.every((name) => !String(name).includes('codex-login'))
  );
  await page.waitForFunction(
    () => {
      const row = Array.from(document.querySelectorAll('.overview-row')).find((node) => node.textContent?.includes('登录号'));
      const values = Array.from(row?.querySelectorAll('.qcell__pct') ?? []).map((node) => node.textContent?.trim());
      return values.length === 2 && values[0] === '45%' && values[1] === '60%';
    },
    undefined,
    { timeout: 20_000 }
  );
  check('login account appears with synced quota', (await page.locator('.overview-row', { hasText: '登录号' }).innerText()).includes(mock.login.email));
  await page.waitForTimeout(200);
  await shot(page, '13-accounts-overview-login.png');

  const vaultAfterLogin = await readFile(join(dataDir, 'vault.json'), 'utf8');
  check(
    'login secrets are not stored in plaintext',
    !vaultAfterLogin.includes(mock.loginCredentials.password) &&
      !vaultAfterLogin.includes(mock.loginCredentials.totpSecret) &&
      vaultAfterLogin.includes('"loginEnabled": true') &&
      vaultAfterLogin.includes('"totpEnabled": true')
  );
  const loginSpaces = await readdir(join(dataDir, 'spaces'));
  const spaceCiphertexts = await Promise.all(loginSpaces.map((space) => readFile(join(dataDir, 'spaces', space, 'credential.enc'), 'utf8')));
  check(
    'each account keeps its own encrypted credential file',
    loginSpaces.length === 3 && spaceCiphertexts.every((text) => !text.includes(mock.loginCredentials.password) && !text.includes(mock.loginCredentials.totpSecret))
  );

  await page.locator('.overview-row', { hasText: '登录号' }).locator('button', { hasText: '详情' }).click();
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === '登录号');
  await page.waitForSelector('.login-card .totp-code');
  await page.waitForFunction(() => /^\d{3} \d{3}$/.test(document.querySelector('.login-card .totp-code')?.textContent?.trim() ?? ''), undefined, { timeout: 15_000 });
  const shownTotp = (await page.locator('.login-card .totp-code').innerText()).replace(/\s+/g, '');
  const nowMs = Date.now();
  const validTotp = [nowMs - 30_000, nowMs, nowMs + 30_000].map((t) => totpFor(mock.loginCredentials.totpSecret, t));
  check('built-in authenticator shows the current TOTP', validTotp.includes(shownTotp));
  const loginDetailText = await page.locator('.detail-page').innerText();
  check('login detail shows account login card', loginDetailText.includes('账号登录') && loginDetailText.includes(mock.login.email) && loginDetailText.includes('已保存'));
  check('login detail has no explanatory footers', (await page.locator('.iso-note').count()) === 0 && !loginDetailText.includes('切换账户只替换 auth.json'));
  await shot(page, '14-login-account-detail.png');

  // 13. Re-login with saved credentials (second authorization-code exchange)
  const reloginWindowPromise = electronApp.waitForEvent('window', { timeout: 20_000 });
  await page.locator('.login-card button', { hasText: '重新登录' }).click();
  await page.waitForSelector('.modal--small');
  await page.locator('.modal--small button[type="submit"]').click();
  await page.waitForSelector('.modal--small .login-steps');
  const reloginWindowSeen = await captureLoginWindow(reloginWindowPromise);
  check('relogin window opens', reloginWindowSeen.url.includes('/oauth/authorize'));
  await page.waitForSelector('.modal--small', { state: 'detached', timeout: 40_000 });
  await page.locator('.toast--success', { hasText: '已重新登录' }).waitFor({ timeout: 15_000 });
  check('relogin exchanged a second authorization code', mock.counts.exchange === 2 && mock.counts.authorize === 2);
  await dismissToasts(page);
  check('global explanations removed', (await page.locator('.sidebar__foot').count()) === 0 && (await page.locator('.iso-note').count()) === 0);

  // 14. Batch import: two valid accounts + one malformed line (per-row failure)
  await page.locator('.sidebar__head button', { hasText: '添加' }).click();
  await page.waitForSelector('.modal--add');
  await page.locator('.modal--add .tab', { hasText: '批量导入' }).click();
  const batchModal = page.locator('.modal--add');
  const batchLines = [
    ...mock.batchCredentials.map((item) => item.email + '----' + item.password + '----' + item.totpSecret),
    'broken-line-without-separator'
  ].join('\n');
  await batchModal.locator('.batch-input').fill(batchLines);
  await page.waitForTimeout(200);
  await shot(page, '15-add-account-batch.png');
  await batchModal.locator('button[type="submit"]').click();
  await page.waitForSelector('.modal--add .batch-list');
  await page.waitForFunction(
    () => {
      const rows = Array.from(document.querySelectorAll('.modal--add .batch-row'));
      if (rows.length !== 3) return false;
      const done = rows.filter((row) => row.classList.contains('batch-row--done')).length;
      const failed = rows.filter((row) => row.classList.contains('batch-row--failed')).length;
      return done === 2 && failed === 1;
    },
    undefined,
    { timeout: 60_000 }
  );
  const batchResultText = await batchModal.innerText();
  check(
    'batch logs in valid lines and reports the malformed row',
    batchResultText.includes(mock.batchCredentials[0].email) &&
      batchResultText.includes(mock.batchCredentials[1].email) &&
      batchResultText.includes('格式应为 邮箱----密码----2FA密钥') &&
      batchResultText.includes('失败 1')
  );
  check('batch login exchanged two more authorization codes', mock.counts.exchange === 4 && mock.counts.authorize === 4);
  await shot(page, '16-batch-login-result.png');
  await batchModal.locator('.modal__actions .btn--primary', { hasText: '完成' }).click();
  await page.waitForSelector('.modal--add', { state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 5, undefined, { timeout: 20_000 });
  await page.locator('.toast', { hasText: '批量登录完成' }).waitFor();
  await dismissToasts(page);
  await page.waitForFunction(
    () => {
      const rows = Array.from(document.querySelectorAll('.overview-row'));
      const one = rows.find((row) => row.textContent?.includes('batch.one@studio.dev'));
      const two = rows.find((row) => row.textContent?.includes('batch.two@studio.dev'));
      const valuesOf = (row) => Array.from(row?.querySelectorAll('.qcell__pct') ?? []).map((node) => node.textContent?.trim());
      return JSON.stringify(valuesOf(one)) === JSON.stringify(['70%', '75%']) && JSON.stringify(valuesOf(two)) === JSON.stringify(['90%', '80%']);
    },
    undefined,
    { timeout: 20_000 }
  );
  check('batch accounts appear with synced quota', true);
  await page.waitForTimeout(200);
  await shot(page, '17-accounts-overview-five.png');

  // 15. Local encrypted backup: export, change a setting, remove account, wrong passphrase, restore
  await page.locator('.sidebar .nav-item', { hasText: '设置' }).click();
  await page.waitForSelector('.settings-section');
  const backupCard = page.locator('.settings-section', { hasText: '备份与迁移' });
  await backupCard.scrollIntoViewIfNeeded();
  await backupCard.locator('button', { hasText: '导出账户' }).click();
  await page.waitForSelector('#backup-modal-title');
  const exportModal = page.locator('.modal--small');
  await exportModal.getByPlaceholder('至少 8 位').fill('vault-backup-2026');
  await exportModal.getByPlaceholder('再次输入').fill('vault-backup-2026');
  await page.waitForTimeout(150);
  await shot(page, '18-backup-export.png');
  await exportModal.locator('button[type="submit"]').click();
  await page.waitForSelector('#backup-modal-title', { state: 'detached' });
  await page.locator('.toast--success', { hasText: '已导出账户备份' }).waitFor();
  await dismissToasts(page);
  const backupRaw = await readFile(backupExportPath, 'utf8');
  const backupEnvelope = JSON.parse(backupRaw);
  check(
    'local backup is an encrypted envelope',
    backupEnvelope.format === 'codexvault-backup' && backupEnvelope.kdf?.name === 'scrypt' && backupEnvelope.cipher?.name === 'aes-256-gcm'
  );
  check(
    'local backup never contains plaintext secrets',
    !backupRaw.includes(mock.loginCredentials.password) &&
      !backupRaw.includes(mock.loginCredentials.totpSecret) &&
      !backupRaw.includes(mock.batchCredentials[0].password) &&
      !backupRaw.includes('manual-access-token')
  );
  const localPassRaw = await readFile(join(dataDir, 'backup-passphrase.enc'), 'utf8').catch(() => '');
  check('local backup passphrase is remembered encrypted', localPassRaw.length > 0 && !localPassRaw.includes('vault-backup-2026'));

  const autoSwitch = page.getByRole('switch', { name: '额度预警自动切换' });
  if ((await autoSwitch.getAttribute('aria-checked')) !== 'true') await autoSwitch.click();
  await page.waitForFunction(
    () => document.querySelector('[role="switch"][aria-label="额度预警自动切换"]')?.getAttribute('aria-checked') === 'true'
  );
  check('setting changed before restore', true);

  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForSelector('.overview-table');
  await page.locator('.overview-row', { hasText: '登录号' }).locator('button', { hasText: '详情' }).click();
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === '登录号');
  await page.locator('.page-head--account .icon-btn--danger').click();
  await page.waitForSelector('#confirm-dialog-title');
  await page.locator('.modal--small .btn--danger').click();
  await page.waitForSelector('#confirm-dialog-title', { state: 'detached' });
  await page.locator('.toast--success', { hasText: '已移除账户' }).waitFor();
  await dismissToasts(page);
  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 4, undefined, { timeout: 15_000 });
  check('account removed before restore', true);

  await page.locator('.sidebar .nav-item', { hasText: '设置' }).click();
  await page.waitForSelector('.settings-section');
  const settingsPageText = (await page.locator('.page-scroll').innerText()).replace(/\s+/g, ' ');
  check('settings shows version 1.5.0 and developer Zaaaki', settingsPageText.includes('v1.5.0') && settingsPageText.includes('开发者 Zaaaki'));
  const appearanceSection = page.locator('.settings-section', { hasText: '外观' });
  check('settings exposes the theme switch', (await appearanceSection.innerText()).includes('跟随系统') && (await appearanceSection.innerText()).includes('深色'));
  await appearanceSection.locator('button', { hasText: '深色' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', undefined, { timeout: 10_000 });
  check('dark theme applies to the document', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForSelector('.hub');
  await page.waitForTimeout(300);
  await shot(page, '28-overview-dark.png');
  await page.locator('.sidebar .nav-item', { hasText: '设置' }).click();
  await page.waitForSelector('.settings-section');
  await page.locator('.settings-section', { hasText: '外观' }).locator('button', { hasText: '跟随系统' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', undefined, { timeout: 10_000 });
  check('theme follows the system again', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light');
  check(
    'settings shows diagnostics section',
    settingsPageText.includes('诊断与报错') &&
      settingsPageText.includes('Codex 报错') &&
      settingsPageText.includes('未发现报错') &&
      settingsPageText.includes('查看详情') &&
      settingsPageText.includes('一键清理')
  );
  check(
    'settings exposes background token renewal, subscription detection and network self-adjust toggles',
    settingsPageText.includes('后台自动续期令牌') &&
      settingsPageText.includes('自动检测订阅状态') &&
      settingsPageText.includes('代理恢复后自动修复 Codex 连接') &&
      settingsPageText.includes('代理异常时自动重新打开代理') &&
      settingsPageText.includes('为所有 Codex 启动方式写入用户级代理环境变量')
  );
  const importCard = page.locator('.settings-section', { hasText: '备份与迁移' });
  await importCard.scrollIntoViewIfNeeded();
  await importCard.locator('button', { hasText: '导入账户' }).click();
  await page.waitForSelector('#backup-modal-title');
  const importModal = page.locator('.modal--small');
  await importModal.getByPlaceholder('留空沿用已保存的备份密码').waitFor({ timeout: 10_000 });
  const importPassInput = importModal.locator('input[type="password"]').first();
  await importPassInput.fill('wrong-pass-999');
  await importModal.locator('button[type="submit"]').click();
  await page.locator('.modal--small .form-error').waitFor();
  check(
    'wrong backup passphrase is rejected',
    (await page.locator('.modal--small .form-error').innerText()).includes('备份密码错误或文件已损坏')
  );
  await importPassInput.fill('');
  await importModal.locator('button[type="submit"]').click();
  await page.waitForSelector('#backup-modal-title', { state: 'detached', timeout: 20_000 });
  await page.locator('.toast--success', { hasText: '已导入账户备份' }).waitFor({ timeout: 15_000 });
  check(
    'import reports created and updated counts',
    (await page.locator('.toast--success', { hasText: '已导入账户备份' }).innerText()).includes('新增 1 个，更新 4 个')
  );
  await closeReport(page, ['新增 1 个凭证', '更新 4 个账户', '登录号', '含 2FA']);
  await dismissToasts(page);
  await page.waitForFunction(
    () => document.querySelector('[role="switch"][aria-label="额度预警自动切换"]')?.getAttribute('aria-checked') === 'false',
    undefined,
    { timeout: 10_000 }
  );
  check('settings restored from backup', true);

  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 5, undefined, { timeout: 15_000 });
  await page.locator('.overview-row', { hasText: '登录号' }).locator('button', { hasText: '详情' }).click();
  await page.waitForSelector('.login-card .totp-code');
  await page.waitForFunction(() => /^\d{3} \d{3}$/.test(document.querySelector('.login-card .totp-code')?.textContent?.trim() ?? ''), undefined, { timeout: 15_000 });
  const restoredTotp = (await page.locator('.login-card .totp-code').innerText()).replace(/\s+/g, '');
  const restoreNow = Date.now();
  check(
    'restored account keeps label, login secret and current TOTP',
    (await heading(page)) === '登录号' &&
      [restoreNow - 30_000, restoreNow, restoreNow + 30_000].map((t) => totpFor(mock.loginCredentials.totpSecret, t)).includes(restoredTotp)
  );
  check('restored account is not current Codex login', (await page.locator('.account-head__title .badge--current').count()) === 0);

  // 16. Lanzou Cloud backup: hidden login, auto-created CodexVault folder, encrypted zip, session reuse, restore
  await page.locator('.sidebar .nav-item', { hasText: '设置' }).click();
  await page.waitForSelector('.settings-section');
  const cloudCard = page.locator('.settings-section', { hasText: '备份与迁移' });
  await cloudCard.scrollIntoViewIfNeeded();
  check('cloud panel starts disconnected', (await cloudCard.locator('.cloud-state').innerText()).trim() === '未连接');
  await cloudCard.locator('button', { hasText: '备份到云端' }).click();
  await page.waitForSelector('#cloud-modal-title');
  const cloudModal = page.locator('.modal--small');
  await cloudModal.getByPlaceholder('用户名 / 账号').fill(mockLanzou.username);
  await cloudModal.getByPlaceholder('蓝奏云登录密码').fill(mockLanzou.password);
  await cloudModal.getByPlaceholder('至少 8 位，用于加密备份').fill('cloud-pass-2026');
  await page.waitForTimeout(150);
  await shot(page, '19-cloud-backup.png');

  const lanzouWinPromise = electronApp.waitForEvent('window', { timeout: 25_000 });
  await cloudModal.locator('button[type="submit"]').click();
  const lanzouWin = await lanzouWinPromise.catch(() => null);
  let lanzouHidden = false;
  if (lanzouWin) {
    await lanzouWin.waitForURL(/\/account\.php/, { timeout: 15_000 }).catch(() => undefined);
    const windows = await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((win) => ({ title: win.getTitle(), visible: win.isVisible() }))
    );
    lanzouHidden = windows.some((win) => win.title === '蓝奏云登录' && win.visible === false);
  }
  check('lanzou login window opens hidden', lanzouHidden);
  await page.waitForSelector('#cloud-modal-title', { state: 'detached', timeout: 45_000 });
  await page.locator('.toast--success', { hasText: '已备份到蓝奏云' }).waitFor({ timeout: 15_000 });
  await dismissToasts(page);
  const cloudFolder = mockLanzou.folders.find((item) => item.name === 'CodexVault');
  check('CodexVault folder auto-created on Lanzou', Boolean(cloudFolder) && mockLanzou.counts.folder === 1 && mockLanzou.counts.login === 1);
  check('lanzou profile scanned after login', mockLanzou.counts.profile >= 1);
  const uploaded = mockLanzou.files[0];
  check(
    'encrypted zip uploaded to the cloud folder',
    mockLanzou.files.length === 1 &&
      /^CodexVault-\d{8}-\d{6}\.zip$/.test(uploaded?.name ?? '') &&
      uploaded?.data.subarray(0, 2).toString('utf8') === 'PK' &&
      String(uploaded?.folderId) === String(cloudFolder?.id) &&
      mockLanzou.counts.upload === 1
  );
  check(
    'cloud archive leaks no plaintext secrets',
    Boolean(uploaded) &&
      !uploaded.data.includes(Buffer.from(mock.loginCredentials.password)) &&
      !uploaded.data.includes(Buffer.from(mock.loginCredentials.totpSecret)) &&
      !uploaded.data.includes(Buffer.from('manual-access-token'))
  );
  await page.waitForFunction(
    () => document.querySelector('.cloud-state')?.textContent?.includes('已连接 · vaultdemo'),
    undefined,
    { timeout: 10_000 }
  );
  check(
    'cloud panel shows connected account and last backup',
    (await page.locator('.settings-section', { hasText: '备份与迁移' }).innerText()).includes('上次备份')
  );
  await page.locator('.settings-section', { hasText: '备份与迁移' }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await shot(page, '20-cloud-connected.png');
  const cloudConfigRaw = await readFile(join(dataDir, 'cloud', 'lanzou.enc'), 'utf8').catch(() => '');
  check(
    'lanzou session and passphrase are stored encrypted',
    cloudConfigRaw.length > 0 && !cloudConfigRaw.includes(mockLanzou.password) && !cloudConfigRaw.includes('cloud-pass-2026')
  );
  const cloudPassRaw = await readFile(join(dataDir, 'cloud', 'passphrase.enc'), 'utf8').catch(() => '');
  check(
    'cloud backup passphrase is remembered in an encrypted cloud-side store',
    cloudPassRaw.length > 0 && !cloudPassRaw.includes('cloud-pass-2026') && !cloudPassRaw.includes(mockLanzou.password)
  );

  await cloudCard.locator('button', { hasText: '备份到云端' }).click();
  await page.waitForSelector('#cloud-modal-title');
  const secondCloudText = (await page.locator('.modal--cloud').innerText()).replace(/\s+/g, ' ');
  check(
    'connected cloud modal reuses the saved session and passphrase without password fields',
    secondCloudText.includes('已保存登录会话与备份密码') &&
      secondCloudText.includes('无需再次输入密码') &&
      (await page.locator('.modal--cloud input').count()) === 0
  );
  await page.locator('.modal--small button[type="submit"]').click();
  await page.waitForSelector('#cloud-modal-title', { state: 'detached', timeout: 45_000 });
  await page.locator('.toast--success', { hasText: '已备份到蓝奏云' }).waitFor({ timeout: 15_000 });
  await dismissToasts(page);
  check(
    'second cloud backup reuses the saved session and existing folder',
    mockLanzou.counts.login === 1 && mockLanzou.files.length === 2 && mockLanzou.counts.upload === 2 && mockLanzou.counts.folder === 1
  );

  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 5, undefined, { timeout: 10_000 });
  await page.locator('.overview-row', { hasText: '登录号' }).locator('button', { hasText: '详情' }).click();
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === '登录号');
  await page.locator('.page-head--account .icon-btn--danger').click();
  await page.waitForSelector('#confirm-dialog-title');
  await page.locator('.modal--small .btn--danger').click();
  await page.waitForSelector('#confirm-dialog-title', { state: 'detached' });
  await page.locator('.toast--success', { hasText: '已移除账户' }).waitFor();
  await dismissToasts(page);
  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 4, undefined, { timeout: 10_000 });

  await page.locator('.sidebar .nav-item', { hasText: '设置' }).click();
  await page.waitForSelector('.settings-section');
  const cloudRestoreCard = page.locator('.settings-section', { hasText: '备份与迁移' });
  await cloudRestoreCard.scrollIntoViewIfNeeded();
  await cloudRestoreCard.locator('button', { hasText: '从云端恢复' }).click();
  await page.waitForSelector('#cloud-modal-title');
  const restoreCloudModal = page.locator('.modal--small');
  const restoreModalText = (await restoreCloudModal.innerText()).replace(/\s+/g, ' ');
  check(
    'cloud restore modal reuses the saved session and passphrase without password prompts',
    restoreModalText.includes('已保存登录会话与备份密码') &&
      restoreModalText.includes('无需再次输入密码') &&
      (await restoreCloudModal.locator('input').count()) === 0 &&
      (await restoreCloudModal.locator('button[type="submit"]').innerText()).includes('从云端拉取')
  );
  await restoreCloudModal.locator('button[type="submit"]').click();
  const restoreToast = page.locator('.toast--success', { hasText: '已从云端恢复' });
  await restoreToast.waitFor({ timeout: 45_000 });
  await page.waitForSelector('#cloud-modal-title', { state: 'detached', timeout: 10_000 }).catch(() => undefined);
  check(
    'cloud restore reports created and updated counts',
    (await page.locator('.toast--success', { hasText: '已从云端恢复' }).innerText()).includes('新增 1 个，更新 4 个')
  );
  await closeReport(page, ['新增 1 个凭证', '登录号', '含 2FA'], '24-restore-report.png');
  await dismissToasts(page);
  check(
    'cloud restore downloaded the newest archive using the saved session',
    mockLanzou.counts.download === 4 && mockLanzou.counts.share >= 4 && mockLanzou.counts.login === 1
  );

  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 5, undefined, { timeout: 15_000 });
  await page.locator('.overview-row', { hasText: '登录号' }).locator('button', { hasText: '详情' }).click();
  await page.waitForSelector('.login-card .totp-code');
  await page.waitForFunction(() => /^\d{3} \d{3}$/.test(document.querySelector('.login-card .totp-code')?.textContent?.trim() ?? ''), undefined, { timeout: 15_000 });
  const cloudRestoredTotp = (await page.locator('.login-card .totp-code').innerText()).replace(/\s+/g, '');
  const cloudNow = Date.now();
  check(
    'cloud restore recovers the login account with a live TOTP',
    (await heading(page)) === '登录号' &&
      [cloudNow - 30_000, cloudNow, cloudNow + 30_000].map((t) => totpFor(mock.loginCredentials.totpSecret, t)).includes(cloudRestoredTotp)
  );
  await page.waitForTimeout(200);
  await shot(page, '21-cloud-restored.png');

  // 17. Home cloud card: connected account info, folder scan and one-click sync
  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForSelector('.overview-table');
  await page.waitForFunction(() => document.querySelector('.hub-tile--cloud')?.textContent?.includes('已连接 · vaultdemo'), undefined, { timeout: 10_000 });
  const homeCloud = await page.locator('.hub-tile--cloud').innerText();
  check('home cloud tile shows connected Lanzou account and backup count', homeCloud.includes('云同步') && homeCloud.includes('已连接 · vaultdemo') && homeCloud.includes('2 份备份'));
  await page.waitForTimeout(200);
  await shot(page, '22-home-cloud.png');
  await page.locator('.hub-tile--cloud button', { hasText: '立即同步' }).click();
  await page.locator('.toast--success', { hasText: '已同步到蓝奏云' }).waitFor({ timeout: 45_000 });
  check(
    'backup pre-check and post-check pass and are reported',
    (await page.locator('.toast--success', { hasText: '已同步到蓝奏云' }).innerText()).includes('前后校验通过')
  );
  await dismissToasts(page);
  check(
    'home quick sync uploads a third archive with the saved session',
    mockLanzou.files.length === 3 && mockLanzou.counts.upload === 3 && mockLanzou.counts.login === 1 && mockLanzou.counts.profile >= 2
  );
  await page.waitForFunction(() => document.querySelector('.hub-tile--cloud')?.textContent?.includes('3 份备份'), undefined, { timeout: 10_000 });

  // 17b. Two-device merge: local removed an account, next upload merges the cloud copy back in (dedupe + union)
  await page.locator('.overview-row', { hasText: '登录号' }).locator('button', { hasText: '详情' }).click();
  await page.waitForFunction(() => document.querySelector('.account-head__title h1')?.textContent?.trim() === '登录号');
  await page.locator('.page-head--account .icon-btn--danger').click();
  await page.waitForSelector('#confirm-dialog-title');
  await page.locator('.modal--small .btn--danger').click();
  await page.waitForSelector('#confirm-dialog-title', { state: 'detached' });
  await page.locator('.toast--success', { hasText: '已移除账户' }).waitFor();
  await dismissToasts(page);
  await page.locator('.sidebar .nav-item', { hasText: '账户总览' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 4, undefined, { timeout: 10_000 });
  await page.waitForFunction(() => document.querySelector('.hub-tile--cloud')?.textContent?.includes('已连接'), undefined, { timeout: 10_000 });
  await page.locator('.hub-tile--cloud button', { hasText: '立即同步' }).click();
  await page.locator('.toast--success', { hasText: '已同步到蓝奏云' }).waitFor({ timeout: 60_000 });
  const mergeToast = (await page.locator('.toast--success', { hasText: '已同步到蓝奏云' }).innerText()).replace(/\s+/g, ' ');
  check(
    'cloud upload merges cloud-only accounts and syncs them back into the vault',
    mergeToast.includes('合并云端 1 个账户') &&
      mergeToast.includes('同步回本机 1 个账户') &&
      mergeToast.includes('前后校验通过') &&
      mockLanzou.files.length === 4 &&
      mockLanzou.counts.upload === 4 &&
      mockLanzou.counts.download === 8
  );
  await dismissToasts(page);
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 5, undefined, { timeout: 15_000 });
  check('cloud sync imports the account missing locally', (await page.locator('.overview-row').count()) === 5);
  await page.waitForFunction(() => document.querySelector('.hub-tile--cloud')?.textContent?.includes('4 份备份'), undefined, { timeout: 10_000 });
  await page.locator('.hub-tile--cloud button', { hasText: '云端恢复' }).click();
  await page.waitForSelector('#cloud-modal-title');
  await page.locator('.modal--small button[type="submit"]').click();
  const mergeRestoreOutcome = await Promise.race([
    page.locator('.toast--success', { hasText: '已从云端恢复' }).waitFor({ timeout: 60_000 }).then(() => 'ok').catch(() => 'timeout'),
    page.locator('.modal--small .form-error').waitFor({ timeout: 60_000 }).then(() => 'error').catch(() => 'timeout')
  ]);
  if (mergeRestoreOutcome !== 'ok') {
    const errText = await page.locator('.modal--small .form-error').innerText().catch(() => '');
    const progressText = await page.locator('.cloud-progress').innerText().catch(() => '');
    throw new Error('merged cloud restore issue: ' + mergeRestoreOutcome + ' err=' + errText.replace(/\s+/g, ' ') + ' progress=' + progressText.replace(/\s+/g, ' '));
  }
  await page.waitForSelector('#cloud-modal-title', { state: 'detached', timeout: 10_000 }).catch(() => undefined);
  const mergedRestoreToast = (await page.locator('.toast--success', { hasText: '已从云端恢复' }).innerText()).replace(/\s+/g, ' ');
  check(
    'merged cloud backup restores the account from the other device without duplicates',
    mergedRestoreToast.includes('新增 0 个，更新 5 个') && mockLanzou.counts.download === 9 && mockLanzou.counts.login === 1
  );
  await closeReport(page, ['新增 0 个凭证', '更新 5 个账户']);
  await dismissToasts(page);
  await page.waitForFunction(() => document.querySelectorAll('.overview-row').length === 5, undefined, { timeout: 15_000 });

  // 17c. Real-time cloud credentials viewer: delete from cloud, choosing whether to keep the local account
  await page.locator('.hub-tile--cloud button', { hasText: '云端凭证' }).click();
  await page.waitForSelector('#cloud-accounts-title');
  await page.waitForFunction(() => document.querySelectorAll('.modal--cloud-accounts .cloud-account').length === 5, undefined, { timeout: 30_000 });
  const cloudListText = (await page.locator('.modal--cloud-accounts').innerText()).replace(/\s+/g, ' ');
  check(
    'cloud credentials view lists accounts in real time',
    cloudListText.includes('共 5 个凭证') && cloudListText.includes('Batch Two') && cloudListText.includes('登录号') && cloudListText.includes('本机已有')
  );
  await page.waitForTimeout(200);
  await shot(page, '23-cloud-accounts.png');
  await page.locator('.modal--cloud-accounts .cloud-account', { hasText: 'Batch Two' }).locator('button', { hasText: '删除' }).click();
  await page.waitForSelector('.cloud-confirm');
  check('delete confirmation keeps local account by default', !(await page.locator('.cloud-confirm input[type="checkbox"]').isChecked()));
  await page.locator('.cloud-confirm button', { hasText: '确认删除' }).click();
  await page.locator('.toast--success', { hasText: '已删除云端凭证' }).waitFor({ timeout: 45_000 });
  await page.waitForFunction(() => document.querySelectorAll('.modal--cloud-accounts .cloud-account').length === 4, undefined, { timeout: 15_000 });
  check(
    'cloud credential delete with keepLocal keeps local account',
    (await page.locator('.overview-row').count()) === 5 &&
      (await page.locator('.toast--success', { hasText: '已删除云端凭证' }).innerText()).includes('已保留本机账户') &&
      mockLanzou.files.length === 1 && mockLanzou.counts.upload === 5
  );
  await dismissToasts(page);
  await page.locator('.modal--cloud-accounts .cloud-account', { hasText: 'Batch One' }).locator('button', { hasText: '删除' }).click();
  await page.waitForSelector('.cloud-confirm');
  await page.locator('.cloud-confirm input[type="checkbox"]').check();
  await page.locator('.cloud-confirm button', { hasText: '确认删除' }).click();
  await page.locator('.toast--success', { hasText: '已删除云端凭证' }).waitFor({ timeout: 45_000 });
  await page.waitForFunction(() => document.querySelectorAll('.modal--cloud-accounts .cloud-account').length === 3, undefined, { timeout: 15_000 });
  check(
    'cloud credential delete can remove the matching local account',
    (await page.locator('.overview-row').count()) === 4 &&
      (await page.locator('.toast--success', { hasText: '已删除云端凭证' }).innerText()).includes('已同时移除本机账户') &&
      mockLanzou.files.length === 1 && mockLanzou.counts.upload === 6
  );
  await dismissToasts(page);
  await page.locator('.modal--cloud-accounts .dialog__actions .btn--secondary').click();
  await page.waitForSelector('#cloud-accounts-title', { state: 'detached', timeout: 10_000 });

  // 17d. Fresh Lanzou login can pull the cloud backup directly instead of only backing up.
  await page.locator('.hub-tile--cloud button', { hasText: '断开' }).click();
  await page.waitForFunction(() => document.querySelector('.hub-tile--cloud')?.textContent?.includes('未连接'), undefined, { timeout: 15_000 });
  await dismissToasts(page);
  check('disconnected home card offers login-and-pull entry', (await page.locator('.hub-tile--cloud button', { hasText: '登录并拉取' }).count()) === 1);
  await page.locator('.hub-tile--cloud button', { hasText: '登录并拉取' }).click();
  await page.waitForSelector('#cloud-modal-title');
  const pullModal = page.locator('.modal--cloud');
  check(
    'login modal opens directly in pull mode with both mode tabs',
    (await pullModal.locator('.cloud-mode-tabs .segmented__item.is-active').innerText()).includes('从云端拉取') &&
      (await pullModal.locator('.cloud-mode-tabs .segmented__item', { hasText: '备份到云端' }).count()) === 1 &&
      (await pullModal.locator('button[type="submit"]').innerText()).includes('登录并拉取')
  );
  const pullModalText = (await pullModal.innerText()).replace(/\s+/g, ' ');
  check(
    'login-and-pull modal keeps the saved backup passphrase and asks only for Lanzou login',
    pullModalText.includes('已保存备份密码') &&
      pullModalText.includes('无需再次输入备份密码') &&
      (await pullModal.getByPlaceholder('至少 8 位，用于解密云端备份').count()) === 0
  );
  await pullModal.getByPlaceholder('用户名 / 账号').fill(mockLanzou.username);
  await pullModal.getByPlaceholder('蓝奏云登录密码').fill(mockLanzou.password);
  await page.waitForTimeout(150);
  await shot(page, '26-cloud-login-pull.png');
  const pullLoginCountBefore = mockLanzou.counts.login;
  await pullModal.locator('button[type="submit"]').click();
  await page.locator('.toast--success', { hasText: '已从云端恢复' }).waitFor({ timeout: 45_000 });
  await page.waitForSelector('#cloud-modal-title', { state: 'detached', timeout: 15_000 });
  await closeReport(page, ['更新 3 个账户']);
  await dismissToasts(page);
  await page.waitForFunction(() => document.querySelector('.hub-tile--cloud')?.textContent?.includes('已连接 · vaultdemo'), undefined, { timeout: 15_000 });
  check(
    'fresh login pulls the existing cloud backup without uploading a new one',
    mockLanzou.counts.login === pullLoginCountBefore + 1 && mockLanzou.files.length === 1 && mockLanzou.counts.upload === 6
  );

  // 18. Panel one-click controls: open then close the real Codex desktop app
  const openToast = page.locator('.toast--success', { hasText: '已打开 Codex' }).waitFor({ timeout: 35_000 });
  await page.locator('.hub button', { hasText: '打开 Codex' }).click();
  await openToast;
  await page.waitForFunction(() => document.querySelector('.hub-tile--codex .hub-tile__value')?.textContent?.includes('运行中'), undefined, { timeout: 15_000 });
  check('panel open control launches the Codex desktop app', (await page.locator('.hub-tile--codex .hub-tile__value').innerText()).includes('运行中'));
  await dismissToasts(page);
  const closeToast = page.locator('.toast--success', { hasText: '已关闭 Codex' }).waitFor({ timeout: 35_000 });
  await page.locator('.hub button', { hasText: '关闭 Codex' }).click();
  await closeToast;
  await page.waitForFunction(() => document.querySelector('.hub-tile--codex .hub-tile__value')?.textContent?.includes('未运行'), undefined, { timeout: 15_000 });
  check('panel close control stops the Codex desktop app', (await page.locator('.hub-tile--codex .hub-tile__value').innerText()).includes('未运行'));
  await dismissToasts(page);

  const memory = await electronApp.evaluate(({ app }) => {
    const metrics = app.getAppMetrics();
    const privateOf = (metric) => (metric.memory && (metric.memory.privateBytes ?? metric.memory.workingSetSize)) || 0;
    return {
      processes: metrics.length,
      privateMb: Math.round(metrics.reduce((total, metric) => total + privateOf(metric), 0) / 1024),
      workingMb: Math.round(metrics.reduce((total, metric) => total + ((metric.memory && metric.memory.workingSetSize) || 0), 0) / 1024)
    };
  });
  memoryMb = memory.privateMb;
  memoryExtra = { workingMb: memory.workingMb, processes: memory.processes };
  check('total process memory stays within the tuned budget', memoryMb > 0 && memoryMb < 500);

  check('no page errors', pageErrors.length === 0);
  check('no console errors', consoleErrors.length === 0);

  const summary = {
    ok: true,
    checks: checks.length,
    screenshots,
    mockCounts: mock.counts,
    mockRequests: mock.log.length,
    historyFiles: HISTORY_FILES.length,
    memoryMb,
    memoryWorkingMb: memoryExtra ? memoryExtra.workingMb : null,
    memoryProcesses: memoryExtra ? memoryExtra.processes : null,
    pageErrors,
    consoleErrors
  };
  await writeFile(join(artifactsDir, 'smoke-result.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(JSON.stringify(summary, null, 2));
} catch (error) {
  const summary = {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
    checks,
    screenshots,
    pageErrors,
    consoleErrors,
    mockCounts: { ...mock.counts },
    mockLog: mock.log
  };
  await writeFile(join(artifactsDir, 'smoke-result.json'), JSON.stringify(summary, null, 2), 'utf8').catch(() => undefined);
  console.error(JSON.stringify(summary, null, 2));
  process.exitCode = 1;
} finally {
  if (electronApp) {
    try {
      await Promise.race([
        electronApp.close(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('close timeout')), 6000))
      ]);
    } catch {
      try {
        electronApp.process().kill();
      } catch {
        // ignore
      }
    }
  }
  await mock.close().catch(() => undefined);
  await mockLanzou.close().catch(() => undefined);
  await rm(runRoot, { recursive: true, force: true }).catch(() => undefined);
}
