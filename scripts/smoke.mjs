import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const server = await createServer({
  configFile: 'ui/vite.config.mts',
  server: { port: 0, strictPort: false, open: false },
});
await server.listen();
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || 'msedge',
  headless: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 820 },
    reducedMotion: 'reduce',
  });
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
      .locator(
        'main, .card, .modal, .page, .feature, .rail, .account-drawer, .continuation, .quota, .balance',
      )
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
  const digits = page.locator('.hero-clock .clock-digits');
  const initial = await digits.allTextContents();
  assert.equal(initial.length, 2);
  await page.waitForFunction(
    (before) =>
      Array.from(document.querySelectorAll('.hero-clock .clock-digits')).every(
        (el, i) => el.textContent !== before[i],
      ),
    initial,
  );
  assert.equal(await page.locator('.hero-clock .clock-day').count(), 1);
  const animations = () =>
    page.evaluate(() =>
      document
        .getAnimations()
        .filter((a) => a.playState === 'running')
        .map((a) => a.animationName),
    );
  assert.deepEqual(await animations(), []);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const effect of ['swell', 'drift', 'signal']) assert.ok((await animations()).includes(effect), effect);
  await shot('motion');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await click('7 天');
  await page.locator('.plot').waitFor();
  await click('切换深色');
  await page.locator('html[data-theme=dark]').waitFor();
  await shot('dark');
  await click('切换浅色');
  await page.locator('html[data-theme=light]').waitFor();
  await click('当前账户详情');
  await shot('drawer');
  await click('导出凭证');
  await shot('export');
  await page.getByLabel('导出密码', { exact: true }).fill('fixture-pass');
  await page.getByLabel('确认导出密码').fill('fixture-pass2');
  assert.ok(await button('选择保存位置').isDisabled());
  await page.getByLabel('确认导出密码').fill('fixture-pass');
  await click('选择保存位置');
  await page.getByText('加密凭证已保存').waitFor();
  await click('配置 2FA');
  await page.getByLabel('2FA 密钥', { exact: true }).fill('JBSWY3DPEHPK3PXP');
  await click('保存密钥');
  await click('管理 2FA');
  await click('移除密钥');
  await click('确认移除');
  await button('配置 2FA').waitFor();
  await esc();
  await click('添加账户');
  await shot('add');
  await click('批量添加');
  await shot('batch');
  await page.getByLabel('邮箱列表').fill('user@example.test\nUSER@example.test\nsecond@example.test');
  await click('建立队列');
  assert.equal(await page.locator('.batch-list > div').count(), 2);
  await click('开始逐个授权');
  await page.getByText('已完成 2 / 2').waitFor();
  await click('重新选择');
  await page
    .getByLabel('批量选择凭证文件')
    .setInputFiles(
      ['one', 'two'].map((name) => ({
        name: name + '.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{"accessToken":"sample"}'),
      })),
    );
  await page.getByText('已完成 0 / 2').waitFor();
  await click('登录添加');
  await page.locator('.local-code summary').click();
  await page.getByLabel('临时 2FA 密钥').fill('JBSWY3DPEHPK3PXP');
  await click('生成');
  await page.locator('.local-code [role=status]').waitFor();
  await click('打开浏览器登录');
  await page.getByRole('dialog', { name: '添加 Codex 账户' }).waitFor({ state: 'detached' });
  await click('添加账户');
  await click('本机扫描');
  await page.locator('.candidate-card').first().waitFor();
  await click('导入 JSON');
  await page.getByLabel('选择凭证文件').setInputFiles({
    name: 'sample.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"accessToken":"sample"}'),
  });
  await page.waitForFunction(() => document.querySelector('.secret-text')?.value.includes('sample'));
  await shot('import');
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
  await click('5 小时启动');
  await click('全选');
  const all = await page.locator('.window-list input:checked').count();
  assert.ok(all >= 2);
  await click('仅选非当前账户');
  assert.equal(await page.locator('.window-list input:checked').count(), all - 1);
  await shot('window-accounts');
  await click('取消');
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
  assert.equal(await page.locator('.sparkline').count(), 5);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.ok((await animations()).includes('roll-digit'));
  for (const metric of ['input', 'output', 'reasoning', 'cached', 'total']) {
    const target = page.locator('.metric-grid [data-metric=' + metric + ']');
    await target.click();
    assert.equal(await target.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.metric-series').getAttribute('data-metric'), metric);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.metric-grid button[data-metric=cached]').click();
  await page.getByLabel('统计账户').selectOption('a3');
  await page.getByRole('button', { name: '1 小时', exact: true }).click();
  await page.locator('.plot[aria-valuemax="60"]').waitFor();
  assert.equal(await page.locator('.metric-series').getAttribute('data-metric'), 'cached');
  assert.equal(await page.locator('.plot').getAttribute('aria-valuemax'), '60');
  await shot('account-usage');
  await click('切换深色');
  await shot('metrics-dark');
  await click('切换浅色');
  await click('清除筛选');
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
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.equal((await animations()).filter((name) => name === 'transmit').length, 3);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await click('修复并重启');
  await click('取消');
  await nav('诊断');
  await shot('diagnostics');
  await nav('设置');
  await shot('settings');
  await click('极光');
  await page.locator('html[data-aurora]').waitFor();
  await nav('总览');
  await shot('aurora');
  await page.setViewportSize({ width: 940, height: 640 });
  await shot('aurora-compact');
  await page.setViewportSize({ width: 1280, height: 820 });
  await click('只读续接');
  await shot('continue');
  await click('取消');
  await click('只读续接');
  await click('确认续接一次');
  await page.getByText('已完成一轮只读分析 · ', { exact: false }).first().waitFor();
  assert.equal(await button('只读续接').count(), 0);
  await click('忽略续接');
  await page.locator('.continuation').waitFor({ state: 'detached' });
  await nav('设置');
  await click('浅色');
  await page.locator('html[data-theme=light]').waitFor();
  await click('额度');
  const windowStart = page.getByRole('switch', { name: '自动启动 5 小时窗口' });
  await windowStart.click();
  await shot('window');
  await click('取消');
  assert.equal(await windowStart.isChecked(), false);
  await windowStart.click();
  assert.ok(await button('允许并开启').isDisabled());
  await page.locator('.window-list input:enabled').last().check();
  await click('允许并开启');
  await page.locator('.window-start[data-on=true]').waitFor();
  await click('管理账户与状态');
  assert.equal(await page.locator('.window-list input:checked').count(), 1);
  await click('全选');
  await click('保存选择');
  await click('管理账户与状态');
  await click('只看已选');
  assert.ok((await page.locator('.window-detail[data-tone=live]').count()) > 0);
  await page.locator('.window-detail small').filter({ hasText: '后检查' }).first().waitFor();
  await page.locator('.window-reset b').first().waitFor();
  await page.locator('.window-source[data-live=true]').waitFor();
  await shot('window-live');
  await click('取消');
  await windowStart.click();
  await page.locator('.window-start[data-on=false]').waitFor();
  await page.getByText('已完成一轮只读分析', { exact: true }).waitFor({ state: 'hidden', timeout: 7000 });
  await page.evaluate(() => document.querySelector('main')?.scrollTo(0, 0));
  await shot('limits');
  await page.setViewportSize({ width: 940, height: 640 });
  await shot('limits-compact');
  for (const label of ['自动启动 5 小时窗口', '无人值守续接']) {
    const rect = await page.getByRole('switch', { name: label }).boundingBox();
    assert.ok(rect && rect.y >= 0 && rect.y + rect.height < 640);
  }
  await page.setViewportSize({ width: 1280, height: 820 });
  const unattended = page.getByRole('switch', { name: '无人值守续接' });
  await unattended.click();
  assert.equal(await button('授权并开启').isDisabled(), true);
  await click('选择项目文件夹');
  await page.locator('.auto-list input:enabled').first().check();
  await shot('authorize');
  await click('授权并开启');
  await page.locator('.autopilot[data-on=true]').waitFor();
  await shot('armed');
  await unattended.click();
  await page.locator('.autopilot:not(.window-start)[data-on=false]').waitFor();
  await click('自动维护');
  await shot('maintenance');
  await click('备份与恢复');
  await shot('backups');
  await page.setViewportSize({ width: 940, height: 640 });
  for (const [i, label] of ['总览', '账户库', '用量分析', 'Codex', '网络', '诊断', '设置'].entries()) {
    await nav(label);
    await shot('compact-' + i);
    if (label === '用量分析') {
      const clearance = await page
        .locator('.metric-grid button[data-metric=cached]')
        .first()
        .evaluate(
          (el) =>
            el.querySelector('strong').getBoundingClientRect().top -
            el.querySelector('small').getBoundingClientRect().bottom,
        );
      assert.ok(clearance > 0, 'Cache percentage overlaps value');
    }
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
