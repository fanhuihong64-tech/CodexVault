import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalScanner } from '../src/main/vault/scanner';
import type { StoredAccount } from '../src/main/vault/store';
import { authJson, makeTempDir, NOW_ISO, NOW_MS, removeDir, tokenBundle } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

async function workspace() {
  const root = await makeTempDir();
  dirs.push(root);
  const home = join(root, 'home');
  const codexHome = join(root, 'codex-home');
  const appData = join(root, 'appdata');
  await mkdir(home, { recursive: true });
  await mkdir(codexHome, { recursive: true });
  await mkdir(appData, { recursive: true });
  return { root, home, codexHome, appData };
}

function existingFrom(bundle: ReturnType<typeof tokenBundle>, overrides: Partial<StoredAccount> = {}): StoredAccount {
  return {
    id: 'existing-1',
    label: '',
    note: '',
    source: 'local',
    authMode: 'oauth',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    email: bundle.email,
    accountId: bundle.accountId,
    tokenHint: 'abcd',
    hasRefreshToken: true,
    secretCipher: 'x',
    status: 'ok',
    ...overrides
  };
}

describe('LocalScanner', () => {
  it('scans CODEX_HOME, home, XDG and Windows desktop candidates without exposing tokens', async () => {
    const { home, codexHome, appData } = await workspace();
    const bundle = tokenBundle();
    await writeFile(join(codexHome, 'auth.json'), authJson(bundle), 'utf8');
    await mkdir(join(home, '.config', 'codex'), { recursive: true });
    await writeFile(join(home, '.config', 'codex', 'auth.json'), JSON.stringify({ tokens: {} }), 'utf8');
    const scanner = new LocalScanner({
      env: { CODEX_HOME: codexHome, APPDATA: appData },
      platform: 'win32',
      homeDir: home,
      now: () => new Date(NOW_MS)
    });
    const result = await scanner.scan([]);
    expect(result.scannedAt).toBe(NOW_ISO);
    expect(result.candidates).toHaveLength(2);
    const fresh = result.candidates.find((item) => item.status === 'new');
    expect(fresh).toBeTruthy();
    expect(fresh!.email).toBe('lin@example.com');
    expect(fresh!.planType).toBe('plus');
    expect(fresh!.accountId).toBe(bundle.accountId);
    expect(fresh!.origin).toBe('CODEX_HOME');
    expect(fresh!.authMode).toBe('oauth');
    expect(fresh!.tokenExpiresAt).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain(bundle.accessToken);
    expect(JSON.stringify(result)).not.toContain(bundle.refreshToken);

    const invalid = result.candidates.find((item) => item.status === 'invalid');
    expect(invalid?.error).toContain('未找到 OAuth 访问令牌');

    expect(result.paths.filter((item) => item.exists).map((item) => item.origin)).toEqual(
      expect.arrayContaining(['CODEX_HOME', 'XDG 配置目录'])
    );
    expect(result.paths.some((item) => item.path.includes('.codex'))).toBe(true);

    const raw = scanner.takeCandidate(fresh!.id);
    expect(raw?.raw).toContain(bundle.accessToken);
    expect(scanner.takeCandidate(invalid!.id)).toBeUndefined();
    expect(scanner.takeCandidate('missing')).toBeUndefined();
    expect(scanner.takeCandidate(fresh!.id)?.origin).toBe('CODEX_HOME');
  });

  it('flags candidates already stored as updates and matches only by account id first', async () => {
    const { home, codexHome } = await workspace();
    const bundle = tokenBundle({ email: 'lin@example.com', accountId: 'acct-a' });
    await writeFile(join(codexHome, 'auth.json'), authJson(bundle), 'utf8');
    const scanner = new LocalScanner({
      env: { CODEX_HOME: codexHome },
      platform: 'win32',
      homeDir: home,
      now: () => new Date(NOW_MS)
    });

    const updated = await scanner.scan([existingFrom(bundle)]);
    expect(updated.candidates[0].status).toBe('update');
    expect(updated.candidates[0].existingAccountId).toBe('existing-1');

    const otherWorkspace = await scanner.scan([existingFrom(bundle, { accountId: 'acct-other', email: 'lin@example.com' })]);
    expect(otherWorkspace.candidates[0].status).toBe('new');
    expect(otherWorkspace.candidates[0].existingAccountId).toBeUndefined();
  });

  it('deduplicates locations when CODEX_HOME equals ~/.codex', async () => {
    const { home } = await workspace();
    const defaultHome = join(home, '.codex');
    await mkdir(defaultHome, { recursive: true });
    await writeFile(join(defaultHome, 'auth.json'), authJson(tokenBundle()), 'utf8');
    const scanner = new LocalScanner({
      env: { CODEX_HOME: defaultHome, APPDATA: '' },
      platform: 'win32',
      homeDir: home
    });
    const paths = scanner.getCodexPaths();
    expect(new Set(paths.map((item) => item.toLowerCase())).size).toBe(paths.length);
    const result = await scanner.scan([]);
    expect(result.candidates).toHaveLength(1);
    expect(result.paths.filter((item) => item.exists)).toHaveLength(1);
  });

  it('imports API-key-only credentials and matches them by source path', async () => {
    const { home, codexHome } = await workspace();
    await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-local' }), 'utf8');
    const scanner = new LocalScanner({ env: { CODEX_HOME: codexHome }, platform: 'win32', homeDir: home });
    const first = await scanner.scan([]);
    const candidate = first.candidates.find((item) => item.authMode === 'api_key');
    expect(candidate?.status).toBe('new');
    const existing = existingFrom(tokenBundle(), {
      id: 'api-1',
      authMode: 'api_key',
      email: undefined,
      accountId: undefined,
      sourcePath: join(codexHome, 'auth.json')
    });
    const second = await scanner.scan([existing]);
    expect(second.candidates.find((item) => item.authMode === 'api_key')?.status).toBe('update');
    expect(second.candidates.find((item) => item.authMode === 'api_key')?.existingAccountId).toBe('api-1');
  });

  it('uses the macOS Codex Auth keychain entry when available and reports it when missing', async () => {
    const { home } = await workspace();
    const raw = authJson(tokenBundle({ email: 'mac@example.com', accountId: 'acct-mac' }));
    const scanner = new LocalScanner({
      env: {},
      platform: 'darwin',
      homeDir: home,
      now: () => new Date(NOW_MS),
      readKeychain: async () => raw
    });
    const result = await scanner.scan([]);
    const keychainCandidate = result.candidates.find((item) => item.origin === 'macOS 钥匙串');
    expect(keychainCandidate?.email).toBe('mac@example.com');
    expect(keychainCandidate?.status).toBe('new');
    expect(result.paths.find((item) => item.origin === 'macOS 钥匙串')?.exists).toBe(true);
    expect(scanner.takeCandidate(keychainCandidate!.id)?.raw).toBe(raw);

    const missing = new LocalScanner({
      env: {},
      platform: 'darwin',
      homeDir: home,
      readKeychain: async () => null
    });
    const second = await missing.scan([]);
    expect(second.candidates.some((item) => item.origin === 'macOS 钥匙串')).toBe(false);
    expect(second.paths.find((item) => item.origin === 'macOS 钥匙串')).toMatchObject({ exists: false });
  });

  it('finds desktop app candidates under APPDATA on Windows and reports unreadable/oversized files', async () => {
    const { home, codexHome, appData } = await workspace();
    const desktopDir = join(appData, 'OpenAI', 'Codex');
    await mkdir(desktopDir, { recursive: true });
    await writeFile(join(desktopDir, 'auth.json'), authJson(tokenBundle({ email: 'desktop@example.com', accountId: 'acct-desktop' })), 'utf8');
    await mkdir(join(home, '.codex'), { recursive: true });
    await writeFile(join(home, '.codex', 'auth.json'), 'x'.repeat(1_000_001), 'utf8');
    const scanner = new LocalScanner({
      env: { CODEX_HOME: codexHome, APPDATA: appData },
      platform: 'win32',
      homeDir: home
    });
    const result = await scanner.scan([]);
    expect(result.candidates.find((item) => item.email === 'desktop@example.com')?.origin).toBe('Codex 桌面应用');
    const big = result.paths.find((item) => item.path.endsWith(join('.codex', 'auth.json')));
    expect(big).toMatchObject({ exists: true, readable: false });
    expect(big?.note).toContain('1 MB');
  });
});
