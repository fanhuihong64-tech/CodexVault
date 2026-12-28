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
      meta: { appVersion: '2.5.0', dataDir: 'fixture', encryptionAvailable: true },
      settings: { theme: 'light', lowQuotaThreshold: 20 },
      accounts: [],
    };
    window.__TAURI__ = {
      core: {
        async invoke(command) {
          if (command === 'get_snapshot') return base;
          if (command === 'monitor_status') return { accounts: [], enabled: false };
          if (command === 'fusion_overview') return { timeline: [], totals: { tokens: 0, sessions: 0 } };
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
        quota: { primary: { label: '5 小时窗口', remainingPercent: 0 }, additional: [] },
      }));
      handlers['vault://snapshot']({
        payload: { ...base, revision, accounts, activeAccountId: accounts[0]?.id },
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
  await page.getByRole('button', { name: '账户库', exact: true }).click();
  assert.equal(await page.locator('.account').count(), 150);
  await page.getByLabel('搜索账户').fill('account-149@');
  await page.waitForFunction(() => document.querySelectorAll('.account').length === 1);
  assert.equal(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
  assert.deepEqual(errors, []);
  console.log('150 accounts, zero quota, long names, search and late snapshot passed');
} finally {
  await browser.close();
  await server.close();
}
