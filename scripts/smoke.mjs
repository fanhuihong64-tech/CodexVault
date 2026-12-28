import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const server = await createServer({
  configFile: 'ui/vite.config.mts',
  server: { port: 0, strictPort: false, open: false },
});
await server.listen();
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (err) => {
    console.error(err);
    errors.push(err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(msg.text().slice(0, 250));
  });
  page.setDefaultTimeout(6000);
  const button = (name) => page.getByRole('button', { name, exact: true }).first();
  const click = async (name) => button(name).click();
  const nav = async (name) => {
    await click(name);
    await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
  };
  const esc = () => page.keyboard.press('Escape');
  const shots = process.env.DOCS ? 'docs/screenshots' : 'artifacts/screens';
  await mkdir(shots, { recursive: true });
  async function shot(name) {
    await page.waitForTimeout(380);
    const overflow = await page
      .locator('main, .card, .modal, .page, .feature, .rail, .account-drawer')
      .evaluateAll((nodes) =>
        nodes
          .filter((x) => x.scrollWidth > x.clientWidth + 2)
          .map((x) => [x.className, x.scrollWidth - x.clientWidth]),
      );
    if (overflow.length) errors.push([name, overflow]);
    await page.screenshot({ path: shots + '/' + name + '.png' });
    console.log(name, overflow);
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.plot').waitFor();
  await shot('overview');
  await click('7 天');
  await page.locator('.plot').waitFor();
  await click('切换深色');
  await page.locator('html[data-theme=dark]').waitFor();
  await shot('dark');
  await click('切换浅色');
  await page.locator('html[data-theme=light]').waitFor();
  await click('当前账户详情');
  await shot('drawer');
  await esc();
  await click('添加账户');
  await shot('add');
  await click('手动令牌');
  await shot('manual');
  await esc();
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('搜索账户、页面和操作').fill('Research');
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: '账户详情' }).waitFor();
  await esc();
  await nav('账户库');
  await shot('accounts');
  await click('低额度');
  assert.equal(await page.locator('.account').count(), 1);
  await click('全部');
  await click('切换');
  await click('取消');
  await click('切换');
  await click('确认切换');
  await page.getByRole('heading', { name: '已切换账户' }).waitFor();
  await shot('switch');
  await click('完成');
  await nav('用量分析');
  await shot('analytics');
  await click('30 天');
  await click('最近会话');
  await shot('sessions');
  await nav('Codex');
  await shot('codex');
  await click('协议');
  await shot('protocol');
  await click('实时');
  await click('查询当前登录');
  await page.getByText('可见模型', { exact: false }).waitFor();
  await shot('live');
  await nav('网络');
  await shot('network');
  await click('修复并重启');
  await click('取消');
  await nav('诊断');
  await shot('diagnostics');
  await nav('设置');
  await shot('settings');
  await click('额度');
  await shot('limits');
  await click('自动维护');
  await shot('maintenance');
  await click('备份与恢复');
  await shot('backups');
  await page.setViewportSize({ width: 940, height: 640 });
  for (const [i, label] of ['总览', '账户库', '用量分析', 'Codex', '网络', '诊断', '设置'].entries()) {
    await nav(label);
    await shot('compact-' + i);
  }
  await nav('总览');
  await page.keyboard.press('Control+b');
  await shot('mini');
  await page.getByRole('button', { name: '添加账户' }).click();
  await shot('compact-add');
  assert.deepEqual(errors, []);
  console.log('Desktop smoke passed.');
} finally {
  await browser.close();
  await server.close();
}
