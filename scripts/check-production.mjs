// Run against built assets with an isolated IPC fixture. Never touches a real vault.
import { preview } from 'vite';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';

const assets = 'ui/dist/assets/';
for (const file of await readdir(assets)) {
  if (file.endsWith('.js'))
    assert.doesNotMatch(
      await readFile(assets + file, 'utf8'),
      /studio\.dev|candidate-local-1|AtlasDemo|mockInvoke/,
    );
}
const server = await preview({
  configFile: 'ui/vite.config.mts',
  preview: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
});
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width: 940, height: 640 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  const url = server.resolvedUrls.local[0];
  await page.goto(url);
  await page.getByText('桌面服务未连接', { exact: false }).waitFor();
  console.log('No bridge: no simulated vault in production');
  await page.addInitScript(() => {
    const handlers = {};
    const base = {
      revision: 1,
      meta: { appVersion: '2.9.1', dataDir: 'fixture', encryptionAvailable: true },
      settings: { theme: 'light', lowQuotaThreshold: 20 },
      accounts: [],
    };
    let tokenCount = 123;
    window.updateUsage = (next) => {
      tokenCount = next;
      handlers['vault://usage']({ payload: null });
    };
    window.__TAURI__ = {
      core: {
        async invoke(command, args) {
          if (command === 'get_snapshot') return base;
          if (command === 'update_settings') {
            window.patches.push(args.patch);
            return window.checkpoint(46, true, 5000, 'uncertain');
          }
          if (command === 'browser_login') {
            window.started = args.request;
            return new Promise((resolve) => {
              window.finishLogin = resolve;
            });
          }
          if (command === 'cancel_browser_login') {
            window.cancelled = args.request;
            return;
          }
          if (command === 'resume_action') {
            window.sent.push(args);
            return { snapshot: window.checkpoint(44, true, 5000, 'unconfirmed') };
          }
          if (command === 'monitor_status') return { accounts: [], enabled: false };
          if (command === 'fusion_overview') {
            const tokens = args.accountId === 'a1' ? tokenCount : 0;
            const now = new Date().toISOString();
            const sample = {
              start: now,
              input: tokens,
              output: 0,
              cached: tokens,
              reasoning: 0,
              total: tokens,
            };
            return {
              generatedAt: now,
              accounts: [],
              models: [],
              projects: [],
              sessions: [],
              sources: { lastHourTokens: tokens, rolloutFiles: 1, usageEvents: tokens ? 1 : 0 },
              timeline: [sample, sample],
              totals: { ...sample, tokens, cacheHitRate: tokens ? 1 : 0, sessions: 0 },
            };
          }
          if (command === 'network_probe') {
            return {
              probe: {
                title: '上游服务暂不可用',
                cause: 'upstream-busy',
                severity: 'warn',
                checkedAt: new Date().toISOString(),
                proxy: { configured: true, listening: true },
                dns: { ok: true },
                viaProxy: { ok: true, status: 429, latencyMs: 321 },
                codex: { running: true, reconnectActive: false },
              },
              history: {
                windowMinutes: 60,
                total: 1,
                okRate: 0,
                buckets: [],
                latencyP50Ms: 321,
                latencyP95Ms: 321,
              },
              userEnv: { applied: false },
            };
          }
          if (command === 'codex_capabilities') return { detected: false };
          if (command === 'report_client_error') return;
          throw new Error(command);
        },
      },
      event: {
        async listen(event, handle) {
          handlers[event] = handle;
          return () => delete handlers[event];
        },
      },
    };
    window.sent = [];
    window.patches = [];
    window.checkpoint = (revision, matches, age = 5000, status = 'opened') => ({
      ...base,
      revision,
      settings:
        status === 'executing'
          ? {
              ...base.settings,
              unattended: { accounts: ['a0', 'a1'], project: 'fixture' },
              autoSwitchOnLowQuota: true,
            }
          : base.settings,
      activeAccountId: 'a0',
      accounts: [{ id: 'a0', authMode: 'oauth', label: 'Fixture', status: 'ok', spaceId: 's' }],
      runtime: { authMatchesActive: matches, tokenUsable: true },
      resumePoint: {
        id: 'checkpoint-' + revision,
        createdAt: new Date(Date.now() - age).toISOString(),
        status,
        holdReason: status === 'held' ? '会话目录或写入权限超出授权范围' : undefined,
        interruptedTurn: status === 'opened' ? 'interrupted' : undefined,
        toAccountId: 'a0',
        toAccountName: 'Fixture',
        task: { title: '任务' + revision, threadId: 'fixture-thread' },
      },
    });
    window.emitFixture = () =>
      handlers['vault://monitor']({
        payload: {
          enabled: true,
          accounts: [
            { id: 'a0', queuePosition: 2 },
            { id: 'a1' },
            { id: 'a2', windowStatus: '结果不明，不补发', windowPhase: 'uncertain' },
            { id: 'a3', inFlight: true },
            { id: 'a4', windowStatus: '窗口计时中', windowPhase: 'active' },
          ],
        },
      });
    window.adjustClock = (offsetMs) =>
      handlers['vault://monitor']({
        payload: {
          accounts: [],
          enabled: false,
          quotaClock: {
            sampledMs: Date.now() - 1000,
            expiresMs: Date.now() + 900000,
            offsetMs,
            samples: 2,
            rttMs: 20,
          },
        },
      });
    window.showCheckpoint = (...args) =>
      handlers['vault://snapshot']({ payload: window.checkpoint(...args) });
    window.injectFixture = (count, revision) => {
      const accounts = Array.from({ length: count }, (_, i) => ({
        id: 'a' + i,
        authMode: 'oauth',
        label: '研发测试组' + i + '-' + 'A'.repeat(72),
        email: 'account-' + i + '@example.invalid',
        spaceId: 'SP-' + i,
        planType: 'enterprise',
        status: i === 1 ? 'reauth' : 'ok',
        needsRelogin: i === 1,
        quota: {
          primary: {
            label: '5 小时窗口',
            remainingPercent: 0,
            windowSeconds: 18000,
            resetsAt: new Date(Date.now() + 18000000).toISOString(),
          },
          secondary: {
            label: '每周窗口',
            remainingPercent: 30,
            windowSeconds: 604800,
            resetsAt: i === 1 ? undefined : new Date(Date.now() + 604800000).toISOString(),
          },
          additional: [],
        },
      }));
      handlers['vault://snapshot']({
        payload: {
          ...base,
          revision,
          accounts,
          activeAccountId: accounts[0]?.id,
          settings: {
            ...base.settings,
            startFiveHour: true,
            windowAccounts: ['a0', 'a1', 'a2', 'a3', 'a4'],
          },
        },
      });
    };
  });
  await page.reload();
  await page.getByText('扫描本机登录', { exact: true }).waitFor();
  await mkdir('artifacts/screens', { recursive: true });
  await page.screenshot({ path: 'artifacts/screens/empty.png' });
  console.log('Empty state rendered');
  await page.getByText('已有加密备份？前往设置恢复').click();
  await page.getByRole('button', { name: '导出加密备份' }).waitFor();
  await page.getByRole('button', { name: '总览', exact: true }).click();
  await page.evaluate(() => window.injectFixture(150, 20));
  await page.locator('.balances').waitFor();
  await page.evaluate(() => window.injectFixture(0, 19));
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.ledger-row:not(.labels)').count(), 6);
  assert.match(await page.locator('.balances').innerText(), /0%/);
  await page.screenshot({ path: 'artifacts/screens/stress.png' });
  assert.ok(
    await page
      .locator('.ledger-row .pill')
      .evaluateAll((items) =>
        items.every(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            el.getBoundingClientRect().right <= el.nextElementSibling.getBoundingClientRect().left,
        ),
      ),
  );
  await page.evaluate(() => window.adjustClock(60000));
  await page.waitForFunction(
    () =>
      document.querySelector('.balances .clock-digits')?.textContent?.startsWith('04:58:') ||
      document.querySelector('.balances .clock-digits')?.textContent === '04:59:00',
  );
  await page.evaluate(() => window.adjustClock(-60000));
  await page.waitForFunction(
    () =>
      document.querySelector('.balances .clock-digits')?.textContent?.startsWith('05:00:') ||
      document.querySelector('.balances .clock-digits')?.textContent === '05:01:00',
  );
  await page.evaluate(() => window.adjustClock(0));
  console.log('Positive and negative server clock adjustments reached the hero timer');
  // Simulate sleep through the first deadline without waiting five hours or calling the network.
  await page.evaluate(() => {
    window.realNow = Date.now;
    Date.now = () => window.realNow() + 18_001_000;
    window.dispatchEvent(new Event('pageshow'));
  });
  await page.locator('.balances .waiting').waitFor();
  assert.equal(await page.locator('.balances .clock-day').textContent(), '6天');
  assert.match(await page.locator('.balances').innerText(), /0%/);
  await page.evaluate(() => {
    Date.now = window.realNow;
    window.dispatchEvent(new Event('pageshow'));
  });
  await page.waitForFunction(() => document.querySelectorAll('.balances .clock-digits').length === 2);
  console.log('Clock resamples on wake, expired quota stays pending, weekly timer continues');
  await page.getByRole('button', { name: '账户库', exact: true }).click();
  await page.locator('.account .reset-clock.unknown').first().waitFor();
  assert.equal(await page.locator('.account').count(), 150);
  await page.evaluate(() => window.emitFixture());
  await page.getByRole('button', { name: /5 小时启动/ }).click();
  const list = page.locator('.window-list');
  assert.equal(await list.locator('input').count(), 150);
  await page.getByRole('button', { name: '只看已选' }).click();
  assert.equal(await list.locator('input').count(), 5);
  for (const label of ['排队第 2 位', '需重新授权', '结果不明，不补发', '同步额度中', '窗口计时中']) {
    assert.ok((await list.innerText()).includes(label));
  }
  assert.ok(await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.equal(await page.locator('.window-source').innerText(), '本机时间');
  await page.getByPlaceholder('搜索账户或邮箱').fill('account-2@');
  assert.equal(await list.locator('input').count(), 1);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await page.evaluate(() => window.patches.length), 0);
  console.log(
    '150-account selector, queue, login, ambiguous result, in-flight, local fallback and cancel passed',
  );
  await page.getByLabel('搜索账户').fill('account-149@');
  await page.waitForFunction(() => document.querySelectorAll('.account').length === 1);
  assert.equal(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
  await page.getByRole('button', { name: '用量分析', exact: true }).click();
  const total = page.locator('button[data-metric=total] strong');
  const waitForAmount = (value) =>
    page.waitForFunction(
      (amount) => document.querySelector('button[data-metric=total] strong')?.textContent === amount,
      value,
    );
  await waitForAmount('0');
  await page.getByLabel('统计账户').selectOption('a1');
  await waitForAmount('123');
  assert.equal(await page.locator('.metric-label small').innerText(), '100%');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await total.evaluate(async (el) => {
    window.beforeDigits = Array.from(el.children);
    await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished));
  });
  await page.evaluate(() => window.updateUsage(124));
  await waitForAmount('124');
  assert.deepEqual(
    await total.evaluate((el) =>
      Array.from(el.children).map((n, i) => [
        n === window.beforeDigits[i],
        n.getAnimations().some((a) => a.animationName === 'roll-digit'),
      ]),
    ),
    [
      [true, true],
      [true, true],
      [false, true],
    ],
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => window.updateUsage(999_999_999_999));
  await waitForAmount('1000.00B');
  assert.ok(await total.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await page.getByLabel('统计账户').selectOption('a2');
  await waitForAmount('0');
  assert.equal(await page.locator('.sparkline').count(), 0);
  console.log('Account-scoped usage, live event, changed digit only, large totals, empty chart passed');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByRole('button', { name: '网络', exact: true }).click();
  await page.getByText('HTTP 429', { exact: true }).waitFor();
  assert.equal(await page.locator('.route .warn').count(), 1);
  const liveLinks = () =>
    page
      .locator('.route')
      .evaluate(
        (el) =>
          el
            .getAnimations({ subtree: true })
            .filter((a) => a.animationName === 'transmit' && a.playState === 'running').length,
      );
  assert.equal(await liveLinks(), 1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await liveLinks(), 0);
  console.log('HTTP 429 stops both adjacent links, reduced motion stops all links');
  await page.getByRole('button', { name: '总览', exact: true }).click();
  const proceed = page.getByRole('button', { name: '只读续接', exact: true });
  for (const [revision, match, age] of [
    [41, false, 5000],
    [42, true, 3605000],
  ]) {
    await page.evaluate((params) => window.showCheckpoint(...params), [revision, match, age]);
    await page.getByText('任务' + revision, { exact: true }).waitFor();
    assert.equal(await proceed.count(), 0);
  }
  await page.evaluate(() => window.showCheckpoint(43, true));
  await proceed.click();
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  await page.getByRole('button', { name: '确认续接一次', exact: true }).click();
  await page
    .locator('.resume-caption')
    .getByText(/结果待核对/)
    .waitFor();
  assert.deepEqual(await page.evaluate(() => window.sent), [{ id: 'checkpoint-43', action: 'continue' }]);
  assert.equal(await proceed.count(), 0);
  console.log('Mismatched login and expired checkpoints blocked, no implicit send or retry');
  await page.evaluate(() => window.showCheckpoint(45, true, 5000, 'executing'));
  await page.getByRole('button', { name: '停止值守', exact: true }).click();
  await page.getByText('任务46', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.patches), [
    { unattended: null, autoSwitchOnLowQuota: false },
  ]);
  assert.equal(await page.evaluate(() => window.sent.length), 1);
  await page.getByRole('button', { name: '添加账户', exact: true }).first().click();
  await page.getByRole('button', { name: '打开浏览器登录' }).click();
  await page.getByText('正在等待浏览器授权').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !!window.started && window.started === window.cancelled);
  await page.evaluate(() =>
    window.finishLogin({ accountId: 'a0', action: 'updated', snapshot: window.checkpoint(47, true) }),
  );
  await page.waitForTimeout(200);
  assert.equal(await page.getByText('任务46', { exact: true }).count(), 1);
  console.log(
    'Emergency stop disables handoff and switching, closing the login cancels its request and ignores late results',
  );
  const retry = page.getByRole('button', { name: '核验并续接' });
  for (const [rev, status, match, age, allowed] of [
    [48, 'held', true, 5000, true],
    [49, 'uncertain', true, 5000, false],
    [50, 'held', true, 3610000, false],
    [51, 'held', false, 5000, false],
  ]) {
    await page.evaluate((args) => window.showCheckpoint(...args), [rev, match, age, status]);
    await page.getByText('任务' + rev, { exact: true }).waitFor();
    assert.equal(await retry.count(), allowed ? 1 : 0);
    if (allowed) await page.getByText(/会话目录或写入权限超出授权范围/).waitFor();
  }
  assert.equal(await page.evaluate(() => window.sent.length), 1);
  console.log('Held checkpoint explains the cause, stale, unconfirmed and mismatched rechecks blocked');
  assert.deepEqual(errors, []);
  console.log('150 accounts, zero quota, long names, search and late snapshot passed');
} finally {
  await browser.close();
  await server.close();
}
