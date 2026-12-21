import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { normalizeUsageResponse } from '../src/main/vault/quota';
import { VaultStore, VaultValidationError, type StoredAccount } from '../src/main/vault/store';
import { FakeCrypto, makeTempDir, NOW_ISO, NOW_MS, removeDir, usagePayload } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

async function makeStore(fileName = 'vault.json', crypto = new FakeCrypto()) {
  const dir = await makeTempDir();
  dirs.push(dir);
  const filePath = join(dir, fileName);
  const store = new VaultStore({ filePath, crypto, now: () => new Date(NOW_MS) });
  await store.load();
  return { dir, filePath, store, crypto };
}

function accountOf(store: VaultStore, overrides: Partial<StoredAccount> = {}): StoredAccount {
  return {
    id: 'acc-1',
    label: '主号',
    note: '个人',
    source: 'manual',
    authMode: 'oauth',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    email: 'lin@example.com',
    accountId: 'acct-1',
    planType: 'plus',
    tokenHint: '1234',
    hasRefreshToken: true,
    secretCipher: store.encryptSecret({ accessToken: 'super-secret-token', refreshToken: 'refresh-secret', accountId: 'acct-1' }),
    status: 'ok',
    ...overrides
  };
}

describe('VaultStore', () => {
  it('starts from defaults when no vault file exists', async () => {
    const { store, filePath } = await makeStore();
    expect(store.listAccounts()).toEqual([]);
    expect(store.getSettings()).toEqual(DEFAULT_SETTINGS);
    expect(existsSync(filePath)).toBe(false);
  });

  it('encrypts secrets at rest, reloads them, and never exposes ciphertext in views', async () => {
    const { store, filePath, dir } = await makeStore();
    const quota = normalizeUsageResponse(usagePayload({ primary: 90 }), NOW_ISO);
    const saved = await store.saveAccount(accountOf(store, { quota }));
    expect(saved.updatedAt).toBe(NOW_ISO);

    const rawFile = await readFile(filePath, 'utf8');
    expect(rawFile).not.toContain('super-secret-token');
    expect(rawFile).not.toContain('refresh-secret');
    expect(rawFile).not.toContain('secretCipher');
    expect(rawFile).toContain('spaceId');
    expect(saved.spaceId).toMatch(/^SP-[0-9A-F]{4}$/);

    const credFile = await readFile(join(dir, 'spaces', saved.spaceId as string, 'credential.enc'), 'utf8');
    expect(credFile).toBe(saved.secretCipher);
    expect(credFile).not.toContain('super-secret-token');
    const spaceMeta = JSON.parse(await readFile(join(dir, 'spaces', saved.spaceId as string, 'space.json'), 'utf8'));
    expect(spaceMeta).toMatchObject({ spaceId: saved.spaceId, email: 'lin@example.com', isolation: { credential: 'encrypted-per-space', history: 'shared' } });
    expect(JSON.stringify(spaceMeta)).not.toContain('super-secret-token');

    const reloaded = new VaultStore({ filePath, crypto: new FakeCrypto(), now: () => new Date(NOW_MS) });
    await reloaded.load();
    const loaded = reloaded.getAccount('acc-1');
    expect(loaded).toBeTruthy();
    expect(reloaded.decryptSecret(loaded!)).toMatchObject({
      accessToken: 'super-secret-token',
      refreshToken: 'refresh-secret',
      accountId: 'acct-1'
    });

    const view = reloaded.toView(loaded!, 20);
    expect(view.lowQuota).toBe(true);
    expect(view.hasRefreshToken).toBe(true);
    expect(view.stale).toBe(false);
    expect(view.needsRelogin).toBe(false);
    expect(JSON.stringify(view)).not.toContain('secretCipher');
    expect(JSON.stringify(view)).not.toContain('super-secret-token');
  });

  it('marks stale views when a sync error still has cached data', async () => {
    const { store } = await makeStore();
    const quota = normalizeUsageResponse(usagePayload(), NOW_ISO);
    const account = await store.saveAccount(
      accountOf(store, { status: 'reauth', statusCode: 'auth', statusMessage: '凭证失效', quota })
    );
    const view = store.toView(account, 20);
    expect(view.stale).toBe(true);
    expect(view.status).toBe('reauth');
    expect(view.needsRelogin).toBe(true);
    const noCache = store.toView({ ...account, quota: undefined }, 20);
    expect(noCache.stale).toBe(false);
    expect(noCache.needsRelogin).toBe(true);
    const authError = store.toView({ ...account, status: 'error', statusCode: 'auth' }, 20);
    expect(authError.needsRelogin).toBe(true);
    const networkError = store.toView({ ...account, status: 'error', statusCode: 'network' }, 20);
    expect(networkError.needsRelogin).toBe(false);
  });

  it('refuses to persist when system encryption is unavailable', async () => {
    const crypto = new FakeCrypto();
    crypto.available = false;
    const { store } = await makeStore('vault.json', crypto);
    expect(() => accountOf(store)).toThrow(/安全存储当前不可用/);
  });

  it('detects undecryptable ciphertext as a friendly crypto error', async () => {
    const { store } = await makeStore();
    const account = accountOf(store, { secretCipher: Buffer.from('garbage').toString('base64') });
    expect(() => store.decryptSecret(account)).toThrow(/无法解密本机凭证|密文格式异常/);
  });

  it('validates and clamps settings', async () => {
    const { store, filePath } = await makeStore();
    const next = await store.updateSettings({ refreshIntervalMin: 15, lowQuotaThreshold: 99, lowQuotaNotify: false });
    expect(next.refreshIntervalMin).toBe(15);
    expect(next.lowQuotaThreshold).toBe(50);
    expect(next.lowQuotaNotify).toBe(false);
    const low = await store.updateSettings({ lowQuotaThreshold: 1, autoSwitchOnLowQuota: true, autoSwitchThreshold: 99 });
    expect(low.lowQuotaThreshold).toBe(5);
    expect(low.autoSwitchOnLowQuota).toBe(true);
    expect(low.autoSwitchThreshold).toBe(30);
    await expect(store.updateSettings({ autoSwitchOnLowQuota: 'yes' as never })).rejects.toBeInstanceOf(VaultValidationError);
    await expect(store.updateSettings({ autoSwitchThreshold: Number.NaN })).rejects.toBeInstanceOf(VaultValidationError);
    await expect(store.updateSettings({ refreshIntervalMin: 7 as never })).rejects.toBeInstanceOf(VaultValidationError);
    await expect(store.updateSettings({ closeToTray: 'yes' as never })).rejects.toBeInstanceOf(VaultValidationError);
    await expect(store.updateSettings({ lowQuotaThreshold: Number.NaN })).rejects.toBeInstanceOf(VaultValidationError);

    const reloaded = new VaultStore({ filePath, crypto: new FakeCrypto() });
    await reloaded.load();
    expect(reloaded.getSettings().refreshIntervalMin).toBe(15);
    expect(reloaded.getSettings().lowQuotaThreshold).toBe(5);
  });

  it('updates, removes and rejects unknown accounts', async () => {
    const { store } = await makeStore();
    await store.saveAccount(accountOf(store));
    const updated = await store.updateAccount('acc-1', { label: '工作号', note: '团队共享' });
    expect(updated.label).toBe('工作号');
    expect(updated.note).toBe('团队共享');
    await expect(store.updateAccount('missing', { label: 'x' })).rejects.toBeInstanceOf(VaultValidationError);
    expect(await store.removeAccount('acc-1')).toBe(true);
    expect(await store.removeAccount('acc-1')).toBe(false);
    expect(store.listAccounts()).toEqual([]);
  });

  it('backs up corrupt vault files and starts with a warning instead of crashing', async () => {
    const { dir, filePath, store } = await makeStore();
    await writeFile(filePath, '{ this is not valid json', 'utf8');
    await store.load();
    expect(store.listAccounts()).toEqual([]);
    expect(store.loadWarning).toContain('数据文件损坏');
    expect(store.loadWarning).toContain('.corrupt-');
    const files = await import('node:fs/promises').then((fs) => fs.readdir(dir));
    expect(files.some((name) => name.includes('.corrupt-') && name.endsWith('.bak'))).toBe(true);
  });

  it('serializes concurrent writes to the latest complete vault', async () => {
    const { store, filePath } = await makeStore();
    await Promise.all([
      store.saveAccount(accountOf(store, { id: 'a', accountId: 'a', secretCipher: store.encryptSecret({ accessToken: 'ta' }) })),
      store.saveAccount(accountOf(store, { id: 'b', accountId: 'b', secretCipher: store.encryptSecret({ accessToken: 'tb' }) })),
      store.saveAccount(accountOf(store, { id: 'c', accountId: 'c', secretCipher: store.encryptSecret({ accessToken: 'tc' }) }))
    ]);
    await store.flush();
    const reloaded = new VaultStore({ filePath, crypto: new FakeCrypto() });
    await reloaded.load();
    expect(reloaded.listAccounts().map((account) => account.id).sort()).toEqual(['a', 'b', 'c']);
  });
  it('migrates legacy inline ciphertext into a per-account space and keeps per-account files', async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const filePath = join(dir, 'vault.json');
    const crypto = new FakeCrypto();
    const legacy = {
      version: 1,
      accounts: [
        {
          id: 'legacy-1',
          label: '旧账户',
          note: '',
          source: 'manual',
          authMode: 'oauth',
          createdAt: NOW_ISO,
          updatedAt: NOW_ISO,
          tokenHint: 'abcd',
          hasRefreshToken: true,
          secretCipher: crypto.encrypt(JSON.stringify({ accessToken: 'legacy-token' })),
          status: 'idle'
        }
      ],
      settings: { ...DEFAULT_SETTINGS, refreshIntervalMin: 15 },
      activeAccountId: 'legacy-1'
    };
    await writeFile(filePath, JSON.stringify(legacy), 'utf8');
    const store = new VaultStore({ filePath, crypto, now: () => new Date(NOW_MS) });
    await store.load();
    const loaded = store.getAccount('legacy-1')!;
    expect(loaded.spaceId).toMatch(/^SP-/);
    expect(store.getActiveAccountId()).toBe('legacy-1');
    expect(store.decryptSecret(loaded).accessToken).toBe('legacy-token');
    const credFile = await readFile(join(dir, 'spaces', loaded.spaceId as string, 'credential.enc'), 'utf8');
    expect(credFile).toBe(legacy.accounts[0].secretCipher);
    await store.updateAccount('legacy-1', { label: '已迁移' });
    const raw = await readFile(filePath, 'utf8');
    expect(raw).not.toContain('secretCipher');
    expect(raw).toContain('已迁移');
  });

  it('persists the active Codex account pointer and removes the space directory on delete', async () => {
    const { store, filePath, dir } = await makeStore();
    const first = await store.saveAccount(accountOf(store, { id: 'a', accountId: 'a' }));
    const second = await store.saveAccount(
      accountOf(store, { id: 'b', accountId: 'b', spaceId: 'SP-BBBB', secretCipher: store.encryptSecret({ accessToken: 'tok-b' }) })
    );
    expect(first.spaceId).not.toBe(second.spaceId);
    await store.setActiveAccountId('a');
    expect(store.getActiveAccountId()).toBe('a');
    await expect(store.setActiveAccountId('missing')).rejects.toBeInstanceOf(VaultValidationError);

    const reloaded = new VaultStore({ filePath, crypto: new FakeCrypto() });
    await reloaded.load();
    expect(reloaded.getActiveAccountId()).toBe('a');
    expect(reloaded.getAccount('b')?.spaceId).toBe('SP-BBBB');

    await reloaded.removeAccount('a');
    expect(reloaded.getActiveAccountId()).toBeUndefined();
    expect(existsSync(join(dir, 'spaces', first.spaceId as string))).toBe(false);
    expect(existsSync(join(dir, 'spaces', 'SP-BBBB', 'credential.enc'))).toBe(true);
  });

  it('returns a friendly error when a credential file is missing', async () => {
    const { store, dir } = await makeStore();
    const saved = await store.saveAccount(accountOf(store));
    await import('node:fs/promises').then((fs) => fs.rm(join(dir, 'spaces', saved.spaceId as string, 'credential.enc')));
    const reread = new VaultStore({ filePath: join(dir, 'vault.json'), crypto: new FakeCrypto() });
    await reread.load();
    const account = reread.getAccount('acc-1')!;
    expect(account.secretCipher).toBe('');
    expect(() => reread.decryptSecret(account)).toThrow(/未找到该账户的加密凭证|无法解密/);
  });
});
