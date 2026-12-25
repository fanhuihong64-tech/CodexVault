import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encryptBackupAsync, verifyBackupPayload } from '../src/main/vault/backup';
import type { CodexLaunchConfig } from '../src/main/vault/codex-proxy';
import { parseAuthJson } from '../src/main/vault/credential';
import { OpenAIClient, type FetchLike } from '../src/main/vault/openai-client';
import type { DetectedProcess, ProcessCloseResult, ProcessDetection, ProcessLaunchResult } from '../src/main/vault/process-detect';
import { LocalScanner } from '../src/main/vault/scanner';
import { VaultService } from '../src/main/vault/service';
import { VaultStore, VaultValidationError } from '../src/main/vault/store';
import { generateTotp } from '../src/main/vault/totp';
import {
  accountCheckPayload,
  authJson,
  FakeCrypto,
  jsonResponse,
  makeTempDir,
  NOW_ISO,
  NOW_MS,
  removeDir,
  resetCreditsPayload,
  tokenBundle,
  usagePayload
} from './helpers';

interface HandlerResult {
  status?: number;
  body?: unknown;
}

interface Handlers {
  usage?: (token: string, headers: Headers) => HandlerResult;
  check?: (token: string, headers: Headers) => HandlerResult;
  reset?: (token: string, headers: Headers) => HandlerResult;
  refresh?: (params: URLSearchParams) => HandlerResult;
}

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

async function setup(
  handlers: Handlers = {},
  options: {
    processes?: () => Promise<ProcessDetection>;
    onClose?: (processes: DetectedProcess[]) => Promise<ProcessCloseResult>;
    onLaunch?: (preferredPath?: string) => Promise<ProcessLaunchResult>;
    resolveCodexProxy?: () => Promise<CodexLaunchConfig>;
    autoRelogin?: (accountId: string) => Promise<boolean>;
  } = {}
) {
  const root = await makeTempDir('codexvault-service-');
  dirs.push(root);
  const home = join(root, 'home');
  const codexHome = join(root, 'codex-home');
  await mkdir(home, { recursive: true });
  await mkdir(codexHome, { recursive: true });

  const crypto = new FakeCrypto();
  const store = new VaultStore({ filePath: join(root, 'vault.json'), crypto, now: () => new Date(NOW_MS) });
  await store.load();
  const scanner = new LocalScanner({
    env: { CODEX_HOME: codexHome },
    platform: 'win32',
    homeDir: home,
    now: () => new Date(NOW_MS)
  });

  const log = {
    usageCalls: 0,
    checkCalls: 0,
    resetCalls: 0,
    refreshCalls: 0,
    usageTokens: [] as string[],
    accountIdHeaders: [] as Array<string | null>,
    refreshParams: [] as URLSearchParams[]
  };

  const fetchImpl: FetchLike = async (url, init) => {
    const parsed = new URL(url);
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    const token = (headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (parsed.pathname === '/oauth/token') {
      log.refreshCalls += 1;
      const params = new URLSearchParams(String(init?.body ?? ''));
      log.refreshParams.push(params);
      const result = handlers.refresh?.(params) ?? {
        status: 200,
        body: { access_token: 'refreshed-token-1', refresh_token: 'rotated-refresh-1' }
      };
      return jsonResponse(result.body ?? {}, result.status ?? 200);
    }
    if (parsed.pathname === '/backend-api/wham/usage') {
      log.usageCalls += 1;
      log.usageTokens.push(token);
      log.accountIdHeaders.push(headers.get('chatgpt-account-id'));
      const result = handlers.usage ? handlers.usage(token, headers) : { status: 200, body: usagePayload() };
      return jsonResponse(result.body ?? {}, result.status ?? 200);
    }
    if (parsed.pathname === '/backend-api/accounts/check/v4-2023-04-27') {
      log.checkCalls += 1;
      const result = handlers.check
        ? handlers.check(token, headers)
        : { status: 200, body: accountCheckPayload(headers.get('chatgpt-account-id') ?? 'acct-1111-2222-3333') };
      return jsonResponse(result.body ?? {}, result.status ?? 200);
    }
    if (parsed.pathname === '/backend-api/wham/rate-limit-reset-credits') {
      log.resetCalls += 1;
      const result = handlers.reset ? handlers.reset(token, headers) : { status: 200, body: resetCreditsPayload() };
      return jsonResponse(result.body ?? {}, result.status ?? 200);
    }
    return jsonResponse({ error: 'not found' }, 404);
  };

  const client = new OpenAIClient({
    fetchImpl,
    chatgptBaseUrl: 'https://chatgpt.test',
    authBaseUrl: 'https://auth.test',
    clientId: 'test-client',
    userAgent: 'codexvault-test',
    timeoutMs: 1000
  });

  const snapshots: string[] = [];
  const refreshEvents: string[] = [];
  const progressEvents: string[] = [];
  const autoEvents: Array<{ switched: boolean; reason: string; detail?: string }> = [];
  const processLog = {
    closeCalls: [] as Array<Array<{ name: string; pid: number; path?: string }>>,
    launchCalls: [] as Array<string | undefined>
  };
  const service = new VaultService({
    store,
    scanner,
    client,
    dataDir: root,
    platform: 'win32',
    appVersion: '1.0.0',
    encryptionAvailable: () => crypto.isAvailable(),
    now: () => new Date(NOW_MS),
    env: { CODEX_HOME: codexHome },
    detectProcesses: options.processes ?? (async () => ({ running: false, names: [] })),
    closeProcesses: async (processes) => {
      processLog.closeCalls.push(processes);
      if (options.onClose) return options.onClose(processes);
      return { closed: processes.length, failed: 0, paths: ['C:\\Apps\\Codex.exe'] };
    },
    launchCodex: async (preferredPath) => {
      processLog.launchCalls.push(preferredPath);
      if (options.onLaunch) return options.onLaunch(preferredPath);
      return { launched: true, path: preferredPath ?? 'C:\\Apps\\Codex.exe' };
    },
    ...(options.resolveCodexProxy ? { resolveCodexProxy: options.resolveCodexProxy } : {}),
    ...(options.autoRelogin ? { autoRelogin: options.autoRelogin } : {}),
    onChange: (snapshot) => snapshots.push(snapshot.accounts.map((account) => account.id).join(',')),
    onRefreshComplete: (_snapshot, trigger) => refreshEvents.push(trigger),
    onSwitchProgress: (event) => progressEvents.push(event.stage + ':' + event.status),
    onAutoSwitch: (outcome) => autoEvents.push({ switched: outcome.switched, reason: outcome.reason, ...(outcome.detail ? { detail: outcome.detail } : {}) })
  });

  return { root, home, codexHome, crypto, store, scanner, service, log, snapshots, refreshEvents, progressEvents, autoEvents, processLog };
}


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

async function seedHistory(codexHome: string): Promise<void> {
  await mkdir(join(codexHome, 'sessions', '2026', '12', '17'), { recursive: true });
  await mkdir(join(codexHome, 'archived_sessions'), { recursive: true });
  await writeFile(join(codexHome, 'sessions', '2026', '12', '17', 'rollout-a.jsonl'), '{"type":"session_meta","id":"a"}\n', 'utf8');
  await writeFile(join(codexHome, 'sessions', '2026', '12', '17', 'rollout-b.jsonl'), '{"type":"user_message"}\n', 'utf8');
  await writeFile(join(codexHome, 'archived_sessions', 'rollout-old.jsonl'), '{"archived":true}\n', 'utf8');
  await writeFile(join(codexHome, 'state_5.sqlite'), 'fake-thread-index', 'utf8');
  await writeFile(join(codexHome, 'thread_history_1.sqlite'), 'fake-thread-history', 'utf8');
  await writeFile(join(codexHome, 'session_index.jsonl'), '{"id":"a"}\n', 'utf8');
  await writeFile(join(codexHome, '.codex-global-state.json'), '{"projects":2}\n', 'utf8');
  await writeFile(join(codexHome, 'config.toml'), 'model = "gpt-5-codex"\n', 'utf8');
}

async function readHistory(codexHome: string): Promise<Record<string, string>> {
  const entries = await Promise.all(HISTORY_FILES.map(async (file) => [file, await readFile(join(codexHome, file), 'utf8')] as const));
  return Object.fromEntries(entries);
}

describe('VaultService orchestration', () => {
  it('adds an auth.json credential, queries quota, billing subscription and reset credits, and stores secrets encrypted', async () => {
    const h = await setup();
    const bundle = tokenBundle();
    const result = await h.service.addCredential({ kind: 'auth_json', raw: authJson(bundle), label: ' 主号 ', note: ' 个人 ' });
    expect(result.action).toBe('created');
    expect(result.refreshError).toBeUndefined();

    const account = result.snapshot.accounts.find((item) => item.id === result.accountId)!;
    expect(account.label).toBe('主号');
    expect(account.note).toBe('个人');
    expect(account.email).toBe('lin@example.com');
    expect(account.planType).toBe('plus');
    expect(account.status).toBe('ok');
    expect(account.statusCode).toBeUndefined();
    expect(account.lowQuota).toBe(false);
    expect(account.stale).toBe(false);
    expect(account.quota?.primary?.remainingPercent).toBe(72);
    expect(account.quota?.secondary?.remainingPercent).toBe(54);
    expect(account.quota?.credits?.balance).toBe(5.39);
    expect(account.subscription?.source).toBe('billing');
    expect(account.subscription?.state).toBe('active');
    expect(account.subscription?.expiresAt).toBe('2027-01-08T11:03:33.000Z');
    expect(account.resetCredits?.availableCount).toBe(2);
    expect(account.lastSyncedAt).toBe(NOW_ISO);
    expect(account.hasRefreshToken).toBe(true);

    expect(h.log.usageCalls).toBe(1);
    expect(h.log.checkCalls).toBe(1);
    expect(h.log.resetCalls).toBe(1);
    expect(h.log.refreshCalls).toBe(0);
    expect(h.log.usageTokens[0]).toBe(bundle.accessToken);
    expect(h.log.accountIdHeaders[0]).toBe(bundle.accountId);
    expect(h.snapshots.length).toBeGreaterThanOrEqual(1);

    const rawVault = await readFile(join(h.root, 'vault.json'), 'utf8');
    expect(rawVault).not.toContain(bundle.accessToken);
    expect(rawVault).not.toContain(bundle.refreshToken);
    const stored = h.store.getAccount(result.accountId)!;
    expect(h.store.decryptSecret(stored).accessToken).toBe(bundle.accessToken);
  });

  it('imports local credentials, deduplicates on rescan and preserves user alias/note on sync', async () => {
    const h = await setup();
    const bundle = tokenBundle();
    await writeFile(join(h.codexHome, 'auth.json'), authJson(bundle), 'utf8');

    const scan1 = await h.service.scanLocal();
    expect(scan1.candidates.filter((item) => item.status === 'new')).toHaveLength(1);
    const candidate = scan1.candidates.find((item) => item.status === 'new')!;
    const first = await h.service.importLocal(candidate.id);
    expect(first.action).toBe('created');
    expect(first.refreshError).toBeUndefined();
    expect(first.snapshot.activeAccountId).toBe(first.accountId);

    await h.service.updateAccount(first.accountId, { label: '工作号', note: '团队共享' });

    const scan2 = await h.service.scanLocal();
    const updateCandidate = scan2.candidates.find((item) => item.status === 'update');
    expect(updateCandidate?.existingAccountId).toBe(first.accountId);
    const second = await h.service.importLocal(updateCandidate!.id);
    expect(second.action).toBe('updated');
    expect(second.accountId).toBe(first.accountId);
    expect(second.snapshot.accounts).toHaveLength(1);
    const account = second.snapshot.accounts[0];
    expect(account.label).toBe('工作号');
    expect(account.note).toBe('团队共享');
    expect(account.source).toBe('local');
    expect(account.sourcePath).toBe(join(h.codexHome, 'auth.json'));
    expect(h.log.usageCalls).toBe(2);

    await expect(h.service.importLocal('expired-candidate')).rejects.toBeInstanceOf(VaultValidationError);
  });

  it('proactively refreshes an expired access JWT before calling usage and rotates stored tokens', async () => {
    const h = await setup();
    const bundle = tokenBundle({ exp: Math.floor(NOW_MS / 1000) - 30 });
    const result = await h.service.addCredential({
      kind: 'fields',
      accessToken: bundle.accessToken,
      refreshToken: bundle.refreshToken,
      idToken: bundle.idToken,
      accountId: bundle.accountId
    });
    expect(result.refreshError).toBeUndefined();
    expect(h.log.refreshCalls).toBe(1);
    expect(h.log.usageCalls).toBe(1);
    expect(h.log.usageTokens).toEqual(['refreshed-token-1']);

    const params = h.log.refreshParams[0];
    expect(params.get('grant_type')).toBe('refresh_token');
    expect(params.get('client_id')).toBe('test-client');
    expect(params.get('refresh_token')).toBe(bundle.refreshToken);

    const account = result.snapshot.accounts[0];
    expect(account.status).toBe('ok');
    expect(account.lastRefreshedAt).toBe(NOW_ISO);
    expect(account.email).toBe('lin@example.com');
    expect(account.planType).toBe('plus');
    const secret = h.store.decryptSecret(h.store.getAccount(result.accountId)!);
    expect(secret.accessToken).toBe('refreshed-token-1');
    expect(secret.refreshToken).toBe('rotated-refresh-1');
    expect(secret.idToken).toBe(bundle.idToken);
  });

  it('refreshes once and retries usage after an unexpected 401', async () => {
    const h = await setup({
      usage: (token) => (token === 'opaque-old' ? { status: 401, body: { error: 'expired' } } : { status: 200, body: usagePayload() })
    });
    const bundle = tokenBundle();
    const result = await h.service.addCredential({
      kind: 'fields',
      accessToken: 'opaque-old',
      refreshToken: 'opaque-refresh',
      idToken: bundle.idToken,
      accountId: bundle.accountId
    });
    expect(result.refreshError).toBeUndefined();
    expect(h.log.refreshCalls).toBe(1);
    expect(h.log.usageCalls).toBe(2);
    expect(h.log.usageTokens).toEqual(['opaque-old', 'refreshed-token-1']);
    const account = result.snapshot.accounts[0];
    expect(account.status).toBe('ok');
    expect(account.quota?.primary?.remainingPercent).toBe(72);
    expect(account.subscription?.state).toBe('active');
  });

  it('marks the account reauth-required on invalid_grant and keeps cached quota and subscription as stale', async () => {
    let mode: 'ok' | 'reauth' = 'ok';
    const h = await setup({
      usage: () => (mode === 'ok' ? { status: 200, body: usagePayload() } : { status: 401, body: { error: 'expired' } }),
      refresh: () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'refresh token revoked' } })
    });
    const bundle = tokenBundle();
    const added = await h.service.addCredential({ kind: 'auth_json', raw: authJson(bundle) });
    expect(added.refreshError).toBeUndefined();
    expect(h.log.usageCalls).toBe(1);

    mode = 'reauth';
    const result = await h.service.refresh(undefined, { trigger: 'manual' });
    expect(result.okCount).toBe(0);
    expect(result.failedCount).toBe(1);
    expect(h.log.refreshCalls).toBe(1);
    expect(h.log.usageCalls).toBe(2);

    const account = result.snapshot.accounts[0];
    expect(account.status).toBe('reauth');
    expect(account.statusCode).toBe('auth');
    expect(account.needsRelogin).toBe(true);
    expect(account.stale).toBe(true);
    expect(account.statusMessage).toContain('刷新令牌已失效');
    expect(account.quota?.primary?.remainingPercent).toBe(72);
    expect(account.subscription?.expiresAt).toBe('2027-01-08T11:03:33.000Z');
    expect(account.lastSyncedAt).toBe(NOW_ISO);
    expect(h.refreshEvents).toEqual(['manual']);
  });

  it('keeps cached data and reports a friendly error when the network request fails', async () => {
    let mode: 'ok' | 'network' = 'ok';
    const h = await setup({
      usage: () => {
        if (mode === 'network') throw new TypeError('fetch failed');
        return { status: 200, body: usagePayload() };
      }
    });
    const added = await h.service.addCredential({ kind: 'auth_json', raw: authJson(tokenBundle()) });
    expect(added.refreshError).toBeUndefined();
    mode = 'network';
    const result = await h.service.refresh(undefined, { trigger: 'manual' });
    expect(result.failedCount).toBe(1);
    const account = result.snapshot.accounts[0];
    expect(account.status).toBe('error');
    expect(account.statusCode).toBe('network');
    expect(account.needsRelogin).toBe(false);
    expect(account.statusMessage).toContain('无法连接 OpenAI');
    expect(account.stale).toBe(true);
    expect(account.quota?.secondary?.remainingPercent).toBe(54);
    expect(account.subscription?.source).toBe('billing');
  });

  it('falls back to token claims for membership expiry when the billing endpoint fails', async () => {
    const h = await setup({
      check: () => ({ status: 500, body: { error: 'unavailable' } }),
      reset: () => ({ status: 200, body: resetCreditsPayload() })
    });
    const result = await h.service.addCredential({ kind: 'auth_json', raw: authJson(tokenBundle()) });
    expect(result.refreshError).toBeUndefined();
    const account = result.snapshot.accounts[0];
    expect(account.status).toBe('ok');
    expect(account.subscription?.source).toBe('id_token');
    expect(account.subscription?.state).toBe('active');
    expect(account.subscription?.expiresAt).toBe('2027-01-08T12:00:00.000Z');
    expect(account.subscription?.checkedAt).toBe(NOW_ISO);
    expect(account.planType).toBe('plus');
    expect(account.resetCredits?.availableCount).toBe(2);
  });

  it('caches subscription and reset-credit lookups for background refreshes but bypasses cache for manual refreshes', async () => {
    const h = await setup();
    await h.service.addCredential({ kind: 'auth_json', raw: authJson(tokenBundle()) });
    expect([h.log.usageCalls, h.log.checkCalls, h.log.resetCalls]).toEqual([1, 1, 1]);

    const autoResult = await h.service.refresh(undefined, { trigger: 'auto', forceSubscription: false });
    expect(autoResult.okCount).toBe(1);
    expect([h.log.usageCalls, h.log.checkCalls, h.log.resetCalls]).toEqual([2, 1, 1]);
    expect(h.refreshEvents).toEqual(['auto']);

    const manualResult = await h.service.refresh(undefined, { trigger: 'manual', forceSubscription: true });
    expect(manualResult.okCount).toBe(1);
    expect([h.log.usageCalls, h.log.checkCalls, h.log.resetCalls]).toEqual([3, 2, 2]);
    expect(h.refreshEvents).toEqual(['auto', 'manual']);
  });

  it('stores API-key-only local credentials encrypted but reports quota lookup as unsupported', async () => {
    const h = await setup();
    await writeFile(join(h.codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-local-only' }), 'utf8');
    const scan = await h.service.scanLocal();
    const candidate = scan.candidates.find((item) => item.authMode === 'api_key')!;
    const added = await h.service.importLocal(candidate.id);
    expect(added.refreshError).toBeUndefined();
    expect(h.log.usageCalls).toBe(0);

    const account = added.snapshot.accounts[0];
    expect(account.authMode).toBe('api_key');
    expect(account.status).toBe('error');
    expect(account.statusCode).toBe('unsupported');
    expect(account.stale).toBe(false);
    expect(account.lowQuota).toBe(false);
    expect(account.statusMessage).toContain('API Key');
    expect(account.quota).toBeUndefined();
    expect(h.store.decryptSecret(h.store.getAccount(added.accountId)!).apiKey).toBe('sk-local-only');

    const refreshed = await h.service.refresh(undefined, { trigger: 'manual' });
    expect(refreshed.failedCount).toBe(1);
    expect(h.log.usageCalls).toBe(0);
  });

  it('does not retry with a missing refresh token when an imported access token is already expired', async () => {
    const h = await setup();
    const expired = tokenBundle({ exp: Math.floor(NOW_MS / 1000) - 120 });
    const added = await h.service.addCredential({
      kind: 'auth_json',
      raw: authJson({ accessToken: expired.accessToken, idToken: expired.idToken, accountId: expired.accountId })
    });
    expect(added.refreshError).toContain('登录凭证已失效');
    expect(h.log.usageCalls).toBe(0);
    expect(h.log.refreshCalls).toBe(0);
    const account = added.snapshot.accounts[0];
    expect(account.status).toBe('reauth');
    expect(account.statusCode).toBe('auth');
    expect(account.quota).toBeUndefined();
    expect(account.stale).toBe(false);
  });

  it('validates manual input, updates metadata without touching secrets, and removes accounts', async () => {
    const h = await setup();
    const bundle = tokenBundle();

    await expect(h.service.addCredential({ kind: 'fields', accessToken: '' })).rejects.toBeInstanceOf(VaultValidationError);
    await expect(
      h.service.addCredential({ kind: 'fields', accessToken: bundle.accessToken, label: 'x'.repeat(61) })
    ).rejects.toBeInstanceOf(VaultValidationError);
    await expect(
      h.service.addCredential({ kind: 'fields', accessToken: bundle.accessToken, note: 'x'.repeat(501) })
    ).rejects.toBeInstanceOf(VaultValidationError);

    const added = await h.service.addCredential({
      kind: 'fields',
      accessToken: bundle.accessToken,
      refreshToken: bundle.refreshToken,
      idToken: bundle.idToken,
      label: '  个人   主号  ',
      note: '  月度续费  '
    });
    expect(added.refreshError).toBeUndefined();
    expect(added.snapshot.accounts[0].label).toBe('个人 主号');
    expect(added.snapshot.accounts[0].note).toBe('月度续费');
    const cipherBefore = h.store.getAccount(added.accountId)!.secretCipher;

    const updated = await h.service.updateAccount(added.accountId, { label: '', note: '新备注' });
    expect(updated.accounts[0].label).toBe('');
    expect(updated.accounts[0].note).toBe('新备注');
    expect(h.store.getAccount(added.accountId)!.secretCipher).toBe(cipherBefore);

    await expect(
      h.service.updateAccount(added.accountId, { note: 'y'.repeat(501) })
    ).rejects.toBeInstanceOf(VaultValidationError);
    await expect(h.service.updateAccount('missing', { label: 'x' })).rejects.toBeInstanceOf(VaultValidationError);

    const removed = await h.service.removeAccount(added.accountId);
    expect(removed.accounts).toEqual([]);
    await expect(h.service.removeAccount(added.accountId)).rejects.toBeInstanceOf(VaultValidationError);
  });

  it('refreshes multiple accounts concurrently and isolates per-account failures', async () => {
    const a = tokenBundle({ email: 'a@example.com', accountId: 'acct-a' });
    const b = tokenBundle({ email: 'b@example.com', accountId: 'acct-b' });
    const h = await setup({
      usage: (token) => (token === b.accessToken ? { status: 503, body: { error: 'down' } } : { status: 200, body: usagePayload({ primary: 10 }) })
    });

    const first = await h.service.addCredential({ kind: 'auth_json', raw: authJson(a) });
    expect(first.refreshError).toBeUndefined();
    const second = await h.service.addCredential({ kind: 'auth_json', raw: authJson(b) });
    expect(second.refreshError).toContain('OpenAI 服务暂时不可用');

    const snapshot = h.service.getSnapshot();
    expect(snapshot.accounts).toHaveLength(2);
    const viewA = snapshot.accounts.find((item) => item.email === 'a@example.com')!;
    const viewB = snapshot.accounts.find((item) => item.email === 'b@example.com')!;
    expect(viewA.status).toBe('ok');
    expect(viewB.status).toBe('error');
    expect(viewB.statusCode).toBe('network');
    expect(viewB.stale).toBe(false);
    expect(viewB.statusMessage).toContain('OpenAI 服务暂时不可用');

    const refreshed = await h.service.refresh(undefined, { trigger: 'manual' });
    expect(refreshed.okCount).toBe(1);
    expect(refreshed.failedCount).toBe(1);
    expect(refreshed.snapshot.accounts.find((item) => item.id === first.accountId)?.status).toBe('ok');
    expect(refreshed.snapshot.accounts.find((item) => item.id === second.accountId)?.status).toBe('error');
  });

  it('flags low quota in snapshot views using the configured threshold', async () => {
    const h = await setup({
      usage: () => ({ status: 200, body: usagePayload({ primary: 85, secondary: 92 }) })
    });
    const added = await h.service.addCredential({ kind: 'auth_json', raw: authJson(tokenBundle()) });
    expect(added.snapshot.accounts[0].lowQuota).toBe(true);
    const settings = await h.service.updateSettings({ lowQuotaThreshold: 5 });
    expect(settings.accounts[0].lowQuota).toBe(false);
    const meta = h.service.getMeta();
    expect(meta.codexPaths).toContain(join(h.codexHome, 'auth.json'));
    expect(meta.encryptionAvailable).toBe(true);
  });
  it('switches the active Codex account atomically, preserves chat history and captures rotated local tokens', async () => {
    const h = await setup();
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const accountB = tokenBundle({ email: 'b@example.com', accountId: 'acct-bbb' });
    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    await seedHistory(h.codexHome);

    const scan = await h.service.scanLocal();
    const candidateA = scan.candidates.find((candidate) => candidate.status === 'new')!;
    const addedA = await h.service.importLocal(candidateA.id);
    expect(addedA.snapshot.activeAccountId).toBe(addedA.accountId);

    const addedB = await h.service.addCredential({
      kind: 'fields',
      accessToken: accountB.accessToken,
      refreshToken: accountB.refreshToken,
      idToken: accountB.idToken,
      accountId: accountB.accountId,
      label: 'B 工作号'
    });
    expect(addedB.refreshError).toBeUndefined();
    expect(addedB.snapshot.activeAccountId).toBe(addedA.accountId);

    // Codex rotated the local account's refresh token outside CodexVault.
    await writeFile(
      join(h.codexHome, 'auth.json'),
      authJson({ ...accountA, refreshToken: 'rotated-local-refresh-A' }),
      'utf8'
    );
    const historyBefore = await readHistory(h.codexHome);
    const configBefore = await readFile(join(h.codexHome, 'config.toml'), 'utf8');

    const switched = await h.service.switchAccount(addedB.accountId);
    expect(switched.accountId).toBe(addedB.accountId);
    expect(switched.snapshot.activeAccountId).toBe(addedB.accountId);
    expect(switched.backup).toBe('vault');
    expect(switched.refreshError).toBeUndefined();
    expect(switched.history).toMatchObject({
      codexHome: h.codexHome,
      sessionFiles: 2,
      archivedFiles: 1,
      preservedCount: 3,
      threadDatabasePresent: true,
      configPresent: true,
      historyUnchanged: true
    });

    const localAfterB = parseAuthJson(await readFile(join(h.codexHome, 'auth.json'), 'utf8'));
    expect(localAfterB.ok).toBe(true);
    if (localAfterB.ok) {
      expect(localAfterB.value.payload.accessToken).toBe(accountB.accessToken);
      expect(localAfterB.value.payload.refreshToken).toBe(accountB.refreshToken);
      expect(localAfterB.value.payload.idToken).toBe(accountB.idToken);
      expect(localAfterB.value.payload.accountId).toBe(accountB.accountId);
    }
    expect(await readHistory(h.codexHome)).toEqual(historyBefore);
    expect(await readFile(join(h.codexHome, 'config.toml'), 'utf8')).toBe(configBefore);
    expect(h.service.getSnapshot().meta.history).toMatchObject({ sessionFiles: 2, archivedFiles: 1 });

    // The previous local account's newer tokens were captured into its isolated vault space.
    const storedA = h.store.getAccount(addedA.accountId)!;
    expect(h.store.decryptSecret(storedA).refreshToken).toBe('rotated-local-refresh-A');
    const spaceA = await readFile(join(h.root, 'spaces', storedA.spaceId as string, 'space.json'), 'utf8');
    expect(spaceA).toContain('a@example.com');
    expect(spaceA).not.toContain(accountA.accessToken);

    const switchedBack = await h.service.switchAccount(addedA.accountId);
    expect(switchedBack.snapshot.activeAccountId).toBe(addedA.accountId);
    expect(switchedBack.history.preservedCount).toBe(3);
    expect(switchedBack.history.historyUnchanged).toBe(true);
    const localAfterA = parseAuthJson(await readFile(join(h.codexHome, 'auth.json'), 'utf8'));
    expect(localAfterA.ok && localAfterA.value.payload.refreshToken).toBe('rotated-local-refresh-A');
    expect(await readHistory(h.codexHome)).toEqual(historyBefore);
  });

  it('refreshes the target before materializing auth.json so local login always matches the vault secret', async () => {
    const h = await setup({
      usage: (token) =>
        token === 'retry-me-token'
          ? { status: 401, body: { error: 'expired' } }
          : { status: 200, body: usagePayload() }
    });
    const bundle = tokenBundle({ email: 'refresh@example.com', accountId: 'acct-refresh' });
    const added = await h.service.addCredential({
      kind: 'fields',
      accessToken: bundle.accessToken,
      refreshToken: bundle.refreshToken,
      idToken: bundle.idToken,
      accountId: bundle.accountId
    });
    expect(added.refreshError).toBeUndefined();

    // Simulate an access token that expired after the last sync while the vault still holds it.
    const stored = h.store.getAccount(added.accountId)!;
    const secret = h.store.decryptSecret(stored);
    await h.store.updateAccount(stored.id, {
      secretCipher: h.store.encryptSecret({ ...secret, accessToken: 'retry-me-token' }),
      lastRefreshedAt: undefined
    });

    const switched = await h.service.switchAccount(added.accountId);
    expect(switched.refreshError).toBeUndefined();
    expect(switched.history.historyUnchanged).toBe(true);
    const local = parseAuthJson(await readFile(join(h.codexHome, 'auth.json'), 'utf8'));
    expect(local.ok && local.value.payload.accessToken).toBe('refreshed-token-1');
    const updated = h.store.getAccount(added.accountId)!;
    expect(h.store.decryptSecret(updated).accessToken).toBe('refreshed-token-1');
    expect(updated.lastRefreshedAt).toBe(NOW_ISO);
  });

  it('backs up an unknown local account encrypted before replacing auth.json', async () => {
    const h = await setup();
    const unknownLocal = tokenBundle({ email: 'unknown@example.com', accountId: 'acct-unknown' });
    const localRaw = authJson(unknownLocal);
    await writeFile(join(h.codexHome, 'auth.json'), localRaw, 'utf8');
    await seedHistory(h.codexHome);

    const target = tokenBundle({ email: 'target@example.com', accountId: 'acct-target' });
    const added = await h.service.addCredential({
      kind: 'fields',
      accessToken: target.accessToken,
      refreshToken: target.refreshToken,
      idToken: target.idToken,
      accountId: target.accountId
    });
    expect(h.service.getSnapshot().activeAccountId).toBeUndefined();

    const switched = await h.service.switchAccount(added.accountId);
    expect(switched.backup).toBe('encrypted-file');
    expect(switched.snapshot.activeAccountId).toBe(added.accountId);
    const backupFiles = await readdir(join(h.root, 'backups'));
    expect(backupFiles).toHaveLength(1);
    const cipher = await readFile(join(h.root, 'backups', backupFiles[0]), 'utf8');
    expect(cipher).not.toContain(unknownLocal.accessToken);
    expect(h.crypto.decrypt(cipher)).toBe(localRaw);
    expect(switched.history.historyUnchanged).toBe(true);
  });

  it('rejects invalid switches without touching the existing auth.json or history', async () => {
    let mode: 'ok' | 'reauth' = 'ok';
    const h = await setup({
      usage: () => (mode === 'ok' ? { status: 200, body: usagePayload() } : { status: 401, body: { error: 'expired' } }),
      refresh: () => ({ status: 400, body: { error: 'invalid_grant' } })
    });
    const target = tokenBundle({ email: 'target@example.com', accountId: 'acct-target' });
    const added = await h.service.addCredential({ kind: 'auth_json', raw: authJson(target) });
    expect(added.refreshError).toBeUndefined();

    const sentinel = '{"sentinel":"local-auth-must-stay"}';
    await writeFile(join(h.codexHome, 'auth.json'), sentinel, 'utf8');
    await seedHistory(h.codexHome);
    const before = await readHistory(h.codexHome);

    await expect(h.service.switchAccount('missing-account')).rejects.toBeInstanceOf(VaultValidationError);
    expect(await readFile(join(h.codexHome, 'auth.json'), 'utf8')).toBe(sentinel);

    mode = 'reauth';
    await expect(h.service.switchAccount(added.accountId)).rejects.toThrow(/刷新令牌已失效|凭证已失效/);
    expect(await readFile(join(h.codexHome, 'auth.json'), 'utf8')).toBe(sentinel);
    expect(await readHistory(h.codexHome)).toEqual(before);
    expect(h.service.getSnapshot().activeAccountId).toBeUndefined();

    const apiKeyFile = join(h.codexHome, 'auth.json');
    await writeFile(apiKeyFile, JSON.stringify({ OPENAI_API_KEY: 'sk-api-only' }), 'utf8');
    const scan = await h.service.scanLocal();
    const apiKeyCandidate = scan.candidates.find((candidate) => candidate.authMode === 'api_key')!;
    const importedApiKey = await h.service.importLocal(apiKeyCandidate.id);
    await expect(h.service.switchAccount(importedApiKey.accountId)).rejects.toThrow(/API Key/);
  });

  it('reconciles the active account marker with external auth.json changes', async () => {
    const h = await setup();
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const accountB = tokenBundle({ email: 'b@example.com', accountId: 'acct-bbb' });
    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    const scan = await h.service.scanLocal();
    const addedA = await h.service.importLocal(scan.candidates.find((item) => item.status === 'new')!.id);
    expect(h.service.getSnapshot().activeAccountId).toBe(addedA.accountId);

    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountB), 'utf8');
    await h.service.reconcileActiveFromLocal();
    expect(h.service.getSnapshot().activeAccountId).toBeUndefined();

    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    await h.service.reconcileActiveFromLocal();
    expect(h.service.getSnapshot().activeAccountId).toBe(addedA.accountId);

    await writeFile(join(h.codexHome, 'auth.json'), '{broken', 'utf8');
    await h.service.reconcileActiveFromLocal();
    expect(h.service.getSnapshot().activeAccountId).toBeUndefined();
  });

  it('assigns a separate isolated space to every account', async () => {
    const h = await setup();
    const first = await h.service.addCredential({ kind: 'auth_json', raw: authJson(tokenBundle({ email: 'one@example.com', accountId: 'acct-one' })) });
    const second = await h.service.addCredential({ kind: 'auth_json', raw: authJson(tokenBundle({ email: 'two@example.com', accountId: 'acct-two' })) });
    const a = first.snapshot.accounts.find((item) => item.id === first.accountId)!;
    const b = second.snapshot.accounts.find((item) => item.id === second.accountId)!;
    expect(a.spaceId).toMatch(/^SP-/);
    expect(b.spaceId).toMatch(/^SP-/);
    expect(a.spaceId).not.toBe(b.spaceId);
    for (const account of [a, b]) {
      const dir = join(h.root, 'spaces', account.spaceId);
      expect(await readFile(join(dir, 'credential.enc'), 'utf8')).toBe(h.store.getAccount(account.id)!.secretCipher);
      const meta = JSON.parse(await readFile(join(dir, 'space.json'), 'utf8'));
      expect(meta.spaceId).toBe(account.spaceId);
      expect(meta.isolation).toEqual({ credential: 'encrypted-per-space', cache: 'per-account', history: 'shared' });
    }
  });
  it('runs the nine-stage switch pipeline with checks, process relaunch and a resumable task checkpoint', async () => {
    const h = await setup({}, { processes: async () => ({ running: true, names: ['Codex.exe'] }) });
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const accountB = tokenBundle({ email: 'b@example.com', accountId: 'acct-bbb' });
    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    await seedHistory(h.codexHome);
    const scan = await h.service.scanLocal();
    const addedA = await h.service.importLocal(scan.candidates.find((candidate) => candidate.status === 'new')!.id);
    const addedB = await h.service.addCredential({
      kind: 'fields',
      accessToken: accountB.accessToken,
      refreshToken: accountB.refreshToken,
      idToken: accountB.idToken,
      accountId: accountB.accountId,
      label: '备用账户'
    });
    expect(addedA.refreshError).toBeUndefined();
    expect(addedB.refreshError).toBeUndefined();

    const switched = await h.service.switchAccount(addedB.accountId, { reason: 'manual' });
    expect(switched.reason).toBe('manual');
    expect(switched.stages.map((stage) => stage.key)).toEqual([
      'prepare',
      'capture',
      'checkpoint',
      'close',
      'write',
      'verify',
      'runtime',
      'relaunch',
      'resume'
    ]);
    expect(switched.stages.every((stage) => stage.status === 'done')).toBe(true);
    expect(switched.stages.every((stage) => !!stage.detail)).toBe(true);
    expect(switched.checks).toHaveLength(9);
    const checks = Object.fromEntries(switched.checks.map((check) => [check.id, check]));
    expect(checks['auth-identity'].status).toBe('pass');
    expect(checks['credential'].status).toBe('pass');
    expect(checks['token'].status).toBe('pass');
    expect(checks['backup'].status).toBe('pass');
    expect(checks['history'].status).toBe('pass');
    expect(checks['history'].detail).toContain('3 个会话文件');
    expect(checks['config'].status).toBe('pass');
    expect(checks['quota'].status).toBe('pass');
    expect(checks['task'].status).toBe('pass');
    expect(checks['runtime'].status).toBe('pass');
    expect(checks['runtime'].detail).toBe('Codex 已重新打开');
    expect(switched.targetQuota).toBe('ok');
    expect(switched.warnings).toEqual([]);
    expect(switched.processControl).toMatchObject({ wasRunning: true, closed: 1, closeFailed: 0, relaunched: true, launchedPath: 'C:\\Apps\\Codex.exe' });
    expect(switched.stages.find((stage) => stage.key === 'close')?.detail).toContain('已关闭 1 个 Codex 进程');
    expect(switched.stages.find((stage) => stage.key === 'relaunch')?.detail).toContain('已重新打开 Codex');
    expect(h.processLog.closeCalls).toHaveLength(1);
    expect(h.processLog.launchCalls).toEqual(['C:\\Apps\\Codex.exe']);

    expect(switched.runtime.codexProcessRunning).toBe(true);
    expect(switched.runtime.processNames).toEqual(['Codex.exe']);
    expect(switched.runtime.authMatchesActive).toBe(true);
    expect(switched.runtime.activeAccountId).toBe(addedB.accountId);
    expect(switched.runtime.historyState).toBe('ready');
    expect(switched.runtime.issues).toEqual([]);
    expect(switched.snapshot.runtime?.codexProcessRunning).toBe(true);

    expect(switched.resumePoint).toBeTruthy();
    expect(switched.resumePoint?.status).toBe('pending');
    expect(switched.resumePoint?.toAccountId).toBe(addedB.accountId);
    expect(switched.resumePoint?.fromAccountId).toBe(addedA.accountId);
    expect(switched.resumePoint?.toAccountName).toBe('备用账户');
    expect(switched.resumePoint?.task.sessionFiles).toBe(2);
    expect(switched.resumePoint?.task.archivedFiles).toBe(1);
    expect(switched.resumePoint?.task.source).toBe('session_file');
    expect(switched.resumePoint?.task.title.length).toBeGreaterThan(0);
    expect(switched.resumePoint?.prompt).toContain('继续上一个任务');
    expect(switched.resumePoint?.prompt).toContain('备用账户');
    expect(switched.snapshot.resumePoint?.id).toBe(switched.resumePoint?.id);

    expect(h.progressEvents.filter((event) => event.endsWith(':running'))).toHaveLength(9);
    expect(h.progressEvents.filter((event) => event.endsWith(':done'))).toHaveLength(9);

    const resumed = await h.service.continueResumePoint(switched.resumePoint!.id);
    expect(resumed.prompt).toContain('继续上一个任务');
    expect(resumed.snapshot.resumePoint?.status).toBe('resumed');
    const reloaded = new VaultStore({ filePath: join(h.root, 'vault.json'), crypto: h.crypto, now: () => new Date(NOW_MS) });
    await reloaded.load();
    expect(reloaded.getResumePoint()?.status).toBe('resumed');
    await expect(h.service.continueResumePoint('missing')).rejects.toBeInstanceOf(VaultValidationError);
  });

  it('flags an exhausted target quota and skips process control when Codex is idle', async () => {
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const accountB = tokenBundle({ email: 'b@example.com', accountId: 'acct-bbb' });
    const h = await setup({
      usage: (token) =>
        token === accountB.accessToken
          ? { status: 200, body: usagePayload({ primary: 100, secondary: 40, limitReached: true }) }
          : { status: 200, body: usagePayload() }
    });
    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    const scan = await h.service.scanLocal();
    const addedA = await h.service.importLocal(scan.candidates.find((candidate) => candidate.status === 'new')!.id);
    const addedB = await h.service.addCredential({
      kind: 'fields',
      accessToken: accountB.accessToken,
      refreshToken: accountB.refreshToken,
      idToken: accountB.idToken,
      accountId: accountB.accountId,
      label: '耗尽账户'
    });
    expect(addedA.refreshError).toBeUndefined();
    expect(addedB.refreshError).toBeUndefined();

    const switched = await h.service.switchAccount(addedB.accountId);
    expect(switched.targetQuota).toBe('exhausted');
    expect(switched.stages.find((stage) => stage.key === 'prepare')?.detail).toContain('额度已用尽');
    expect(switched.stages.find((stage) => stage.key === 'close')?.status).toBe('skipped');
    expect(switched.stages.find((stage) => stage.key === 'relaunch')?.status).toBe('skipped');
    expect(switched.processControl).toMatchObject({ wasRunning: false, closed: 0, relaunched: false });
    expect(switched.warnings).toEqual([]);
    const checks = Object.fromEntries(switched.checks.map((check) => [check.id, check]));
    expect(checks['quota'].status).toBe('warn');
    expect(checks['quota'].detail).toContain('已耗尽');
    expect(checks['runtime'].status).toBe('pass');
    expect(checks['runtime'].detail).toBe('未检测到运行中的 Codex');
    expect(h.processLog.closeCalls).toHaveLength(0);
    expect(h.processLog.launchCalls).toHaveLength(0);
  });

  it('opens and closes Codex from the panel control API and refreshes the runtime snapshot', async () => {
    let running = false;
    const h = await setup(
      {},
      {
        processes: async () =>
          running
            ? {
                running: true,
                names: ['ChatGPT.exe', 'codex.exe'],
                processes: [{ name: 'ChatGPT.exe', pid: 4321, path: 'C:\\Apps\\ChatGPT.exe' }]
              }
            : { running: false, names: [], processes: [] },
        onClose: async () => {
          running = false;
          return { closed: 1, failed: 0, paths: ['C:\\Apps\\ChatGPT.exe'] };
        },
        onLaunch: async () => {
          running = true;
          return { launched: true, path: 'C:\\Apps\\ChatGPT.exe' };
        }
      }
    );
    await seedHistory(h.codexHome);

    const opened = await h.service.openCodexApp();
    expect(opened).toMatchObject({ action: 'open', changed: true, launched: true, wasRunning: false, message: '已打开 Codex' });
    expect(opened.path).toBe('C:\\Apps\\ChatGPT.exe');
    expect(opened.snapshot.runtime?.codexProcessRunning).toBe(true);
    expect(h.processLog.launchCalls).toEqual([undefined]);

    const already = await h.service.openCodexApp();
    expect(already).toMatchObject({ action: 'open', changed: false, alreadyRunning: true, message: 'Codex 已在运行' });
    expect(h.processLog.launchCalls).toHaveLength(1);

    const closed = await h.service.closeCodexApp();
    expect(closed).toMatchObject({ action: 'close', changed: true, wasRunning: true, closed: 1, failed: 0, message: '已关闭 Codex' });
    expect(closed.snapshot.runtime?.codexProcessRunning).toBe(false);
    expect(h.processLog.closeCalls).toHaveLength(1);
    expect(h.processLog.closeCalls[0][0]).toMatchObject({ name: 'ChatGPT.exe', pid: 4321 });

    const idleClose = await h.service.closeCodexApp();
    expect(idleClose).toMatchObject({ action: 'close', changed: false, wasRunning: false, closed: 0, failed: 0, message: 'Codex 未在运行' });
    expect(h.processLog.closeCalls).toHaveLength(1);
  });

  it('surfaces open failures and reports when Codex processes remain after a close attempt', async () => {
    const failingOpen = await setup({}, { onLaunch: async () => ({ launched: false, error: '未找到 Codex 程序' }) });
    await expect(failingOpen.service.openCodexApp()).rejects.toMatchObject({ message: '未找到 Codex 程序' });

    const stuck = await setup(
      {},
      {
        processes: async () => ({ running: true, names: ['ChatGPT.exe'], processes: [{ name: 'ChatGPT.exe', pid: 9001 }] }),
        onClose: async () => ({ closed: 0, failed: 2, paths: [] })
      }
    );
    const result = await stuck.service.closeCodexApp();
    expect(result).toMatchObject({ action: 'close', changed: false, wasRunning: true, closed: 0, failed: 2, message: 'Codex 未能完全关闭' });
    expect(result.snapshot.runtime?.codexProcessRunning).toBe(true);
  });

  it('aborts a switch when Codex processes cannot be closed and leaves auth.json untouched', async () => {
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const accountB = tokenBundle({ email: 'b@example.com', accountId: 'acct-bbb' });
    const h = await setup(
      {},
      {
        processes: async () => ({
          running: true,
          names: ['ChatGPT.exe'],
          processes: [{ name: 'ChatGPT.exe', pid: 777, path: 'C:\\Apps\\ChatGPT.exe' }]
        }),
        onClose: async () => ({ closed: 0, failed: 2, paths: [] })
      }
    );
    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    const scan = await h.service.scanLocal();
    const addedA = await h.service.importLocal(scan.candidates.find((candidate) => candidate.status === 'new')!.id);
    const addedB = await h.service.addCredential({
      kind: 'fields',
      accessToken: accountB.accessToken,
      refreshToken: accountB.refreshToken,
      idToken: accountB.idToken,
      accountId: accountB.accountId,
      label: '无法关闭'
    });
    const before = await readFile(join(h.codexHome, 'auth.json'), 'utf8');
    await expect(h.service.switchAccount(addedB.accountId)).rejects.toMatchObject({
      message: '无法关闭 Codex 进程，已取消切换。请手动退出 Codex 后重试。'
    });
    expect(await readFile(join(h.codexHome, 'auth.json'), 'utf8')).toBe(before);
    expect(h.processLog.launchCalls).toHaveLength(0);
    expect(h.store.getActiveAccountId()).toBe(addedA.accountId);
    expect(h.progressEvents).toContain('close:failed');
  });

  it('dismisses resume points and reports runtime issues when local auth.json is missing', async () => {
    const h = await setup();
    await seedHistory(h.codexHome);
    const target = tokenBundle({ email: 'target@example.com', accountId: 'acct-target' });
    const added = await h.service.addCredential({
      kind: 'fields',
      accessToken: target.accessToken,
      refreshToken: target.refreshToken,
      idToken: target.idToken,
      accountId: target.accountId
    });
    const switched = await h.service.switchAccount(added.accountId);
    expect(switched.resumePoint?.status).toBe('pending');
    expect(switched.runtime.issues).toEqual([]);

    const dismissed = await h.service.dismissResumePoint(switched.resumePoint!.id);
    expect(dismissed.snapshot.resumePoint?.status).toBe('dismissed');
    await expect(h.service.dismissResumePoint('missing')).rejects.toBeInstanceOf(VaultValidationError);

    await import('node:fs/promises').then((fs) => fs.rm(join(h.codexHome, 'auth.json')));
    const updated = await h.service.refreshRuntime();
    expect(updated.activeAccountId).toBeUndefined();
    expect(updated.runtime?.authFilePresent).toBe(false);
    expect(updated.runtime?.authMatchesActive).toBe(false);
    expect(updated.runtime?.issues).toContain('未找到本机 Codex 登录凭证');
  });

  it('auto-switches to the healthiest backup when the active account hits the quota warning threshold', async () => {
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const accountB = tokenBundle({ email: 'b@example.com', accountId: 'acct-bbb' });
    const h = await setup({
      usage: (token) =>
        token === accountA.accessToken
          ? { status: 200, body: usagePayload({ primary: 92, secondary: 50 }) }
          : { status: 200, body: usagePayload({ primary: 20, secondary: 10 }) }
    });
    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    await seedHistory(h.codexHome);
    const scan = await h.service.scanLocal();
    const addedA = await h.service.importLocal(scan.candidates.find((candidate) => candidate.status === 'new')!.id);
    const addedB = await h.service.addCredential({
      kind: 'fields',
      accessToken: accountB.accessToken,
      refreshToken: accountB.refreshToken,
      idToken: accountB.idToken,
      accountId: accountB.accountId,
      label: '高额度备用'
    });
    expect(addedA.refreshError).toBeUndefined();
    expect(addedB.refreshError).toBeUndefined();
    expect(h.service.getSnapshot().activeAccountId).toBe(addedA.accountId);

    await h.service.updateSettings({ autoSwitchOnLowQuota: true, autoSwitchThreshold: 15 });
    const single = await h.service.refresh(addedA.accountId, { trigger: 'manual' });
    expect(single.autoSwitch).toBeUndefined();
    expect(h.service.getSnapshot().activeAccountId).toBe(addedA.accountId);

    const result = await h.service.refresh(undefined, { trigger: 'auto' });
    expect(result.autoSwitch?.switched).toBe(true);
    expect(result.autoSwitch?.reason).toBe('switched');
    expect(result.autoSwitch?.fromId).toBe(addedA.accountId);
    expect(result.autoSwitch?.toId).toBe(addedB.accountId);
    expect(result.autoSwitch?.detail).toContain('额度预警');
    expect(result.snapshot.activeAccountId).toBe(addedB.accountId);
    expect(h.autoEvents[0]).toMatchObject({ switched: true, reason: 'switched' });

    const local = parseAuthJson(await readFile(join(h.codexHome, 'auth.json'), 'utf8'));
    expect(local.ok && local.value.payload.accountId).toBe(accountB.accountId);
    expect(result.snapshot.resumePoint?.toAccountId).toBe(addedB.accountId);
    expect(result.snapshot.resumePoint?.status).toBe('pending');
    expect(result.snapshot.resumePoint?.fromAccountId).toBe(addedA.accountId);
    expect(result.snapshot.runtime?.activeAccountId).toBe(addedB.accountId);
    expect(result.snapshot.runtime?.activeQuotaStatus).toBe('ok');

    const second = await h.service.refresh(undefined, { trigger: 'auto' });
    expect(second.autoSwitch?.switched).toBe(false);
    expect(second.autoSwitch?.reason).toBe('not-low');
    expect(second.snapshot.activeAccountId).toBe(addedB.accountId);
  });

  it('reports a quota warning without switching when no healthy backup is available', async () => {
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const h = await setup({
      usage: () => ({ status: 200, body: usagePayload({ primary: 95, secondary: 60 }) })
    });
    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    await seedHistory(h.codexHome);
    const scan = await h.service.scanLocal();
    const addedA = await h.service.importLocal(scan.candidates.find((candidate) => candidate.status === 'new')!.id);
    expect(addedA.refreshError).toBeUndefined();
    await h.service.updateSettings({ autoSwitchOnLowQuota: true, autoSwitchThreshold: 15 });

    const result = await h.service.refresh(undefined, { trigger: 'auto' });
    expect(result.autoSwitch?.switched).toBe(false);
    expect(result.autoSwitch?.reason).toBe('no-backup');
    expect(result.autoSwitch?.detail).toContain('没有满足条件的备用账户');
    expect(result.snapshot.activeAccountId).toBe(addedA.accountId);
    expect(h.autoEvents[0]).toMatchObject({ switched: false, reason: 'no-backup' });
    expect(result.snapshot.resumePoint).toBeUndefined();
  });

  it('silently renews expiring OAuth tokens without quota calls, notifications or losing login material', async () => {
    const h = await setup();
    const bundle = tokenBundle({ email: 'renew@example.com', accountId: 'acct-renew' });
    const parsed = parseAuthJson(authJson(bundle));
    if (!parsed.ok) throw new Error('fixture token is invalid');
    const added = await h.service.completeLogin({
      parsed: parsed.value,
      login: { email: 'renew@example.com', password: 'pw-renew', totpSecret: 'JBSWY3DPEHPK3PXP' }
    });
    expect(added.refreshError).toBeUndefined();
    const usageBefore = h.log.usageCalls;
    const refreshBefore = h.log.refreshCalls;
    const eventsBefore = h.refreshEvents.length;

    const first = await h.service.renewExpiringTokens();
    expect(first).toMatchObject({ checked: 1, renewed: 1, failed: 0 });
    expect(h.log.refreshCalls).toBe(refreshBefore + 1);
    expect(h.log.usageCalls).toBe(usageBefore);
    expect(h.refreshEvents.length).toBe(eventsBefore);
    const stored = h.store.getAccount(added.accountId)!;
    const secret = h.store.decryptSecret(stored);
    expect(secret.accessToken).toBe('refreshed-token-1');
    expect(secret.refreshToken).toBe('rotated-refresh-1');
    expect(secret.login).toMatchObject({ email: 'renew@example.com', password: 'pw-renew', totpSecret: 'JBSWY3DPEHPK3PXP' });
    expect(stored.lastRefreshedAt).toBe(NOW_ISO);
    expect(stored.status).toBe('ok');

    const second = await h.service.renewExpiringTokens();
    expect(second).toMatchObject({ renewed: 0, skipped: 1 });
    expect(h.log.refreshCalls).toBe(refreshBefore + 1);
  });

  it('falls back to a silent re-login when the refresh token is revoked and login credentials are saved', async () => {
    let h!: Awaited<ReturnType<typeof setup>>;
    let reloginCalls = 0;
    h = await setup(
      { refresh: () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'refresh token revoked' } }) },
      {
        autoRelogin: async (accountId) => {
          reloginCalls += 1;
          const account = h.store.getAccount(accountId)!;
          const secret = h.store.decryptSecret(account);
          await h.store.saveAccount({
            ...account,
            secretCipher: h.store.encryptSecret({
              ...secret,
              accessToken: 'fresh-access-after-relogin',
              refreshToken: 'fresh-refresh-after-relogin'
            }),
            hasRefreshToken: true,
            lastRefreshedAt: NOW_ISO,
            status: 'ok'
          });
          return true;
        }
      }
    );
    const bundle = tokenBundle({ email: 'relogin@example.com', accountId: 'acct-relogin' });
    const parsed = parseAuthJson(authJson(bundle));
    if (!parsed.ok) throw new Error('fixture token is invalid');
    const added = await h.service.completeLogin({
      parsed: parsed.value,
      login: { email: 'relogin@example.com', password: 'pw-relogin', totpSecret: 'JBSWY3DPEHPK3PXP' }
    });
    expect(added.refreshError).toBeUndefined();
    const refreshBefore = h.log.refreshCalls;

    const first = await h.service.renewExpiringTokens();
    expect(first).toMatchObject({ checked: 1, renewed: 1, failed: 0 });
    expect(h.log.refreshCalls).toBe(refreshBefore + 1);
    expect(reloginCalls).toBe(1);
    const stored = h.store.getAccount(added.accountId)!;
    expect(stored.status).toBe('ok');
    const secret = h.store.decryptSecret(stored);
    expect(secret.accessToken).toBe('fresh-access-after-relogin');
    expect(secret.refreshToken).toBe('fresh-refresh-after-relogin');
    expect(secret.login).toMatchObject({ email: 'relogin@example.com', password: 'pw-relogin' });

    const second = await h.service.renewExpiringTokens();
    expect(second).toMatchObject({ renewed: 0, skipped: 1 });
    expect(reloginCalls).toBe(1);
  });

  it('repairs a reauth-marked account with saved login credentials through silent re-login on the background pass', async () => {
    let h!: Awaited<ReturnType<typeof setup>>;
    let reloginCalls = 0;
    h = await setup(
      {},
      {
        autoRelogin: async (accountId) => {
          reloginCalls += 1;
          const account = h.store.getAccount(accountId)!;
          const secret = h.store.decryptSecret(account);
          await h.store.saveAccount({
            ...account,
            secretCipher: h.store.encryptSecret({
              ...secret,
              accessToken: 'reauth-fresh-token',
              refreshToken: 'reauth-fresh-refresh'
            }),
            hasRefreshToken: true,
            lastRefreshedAt: NOW_ISO,
            status: 'ok'
          });
          return true;
        }
      }
    );
    const bundle = tokenBundle({ email: 'reauth@example.com', accountId: 'acct-reauth' });
    const parsed = parseAuthJson(authJson(bundle));
    if (!parsed.ok) throw new Error('fixture token is invalid');
    const added = await h.service.completeLogin({
      parsed: parsed.value,
      login: { email: 'reauth@example.com', password: 'pw-reauth' }
    });
    expect(added.refreshError).toBeUndefined();
    const refreshBefore = h.log.refreshCalls;
    await h.store.updateAccount(added.accountId, {
      status: 'reauth',
      statusCode: 'auth',
      statusMessage: '刷新令牌已失效',
      lastRefreshedAt: NOW_ISO
    });

    const summary = await h.service.renewExpiringTokens();
    expect(summary).toMatchObject({ checked: 1, renewed: 1, failed: 0 });
    expect(h.log.refreshCalls).toBe(refreshBefore);
    expect(reloginCalls).toBe(1);
    const stored = h.store.getAccount(added.accountId)!;
    expect(stored.status).toBe('ok');
    expect(h.store.decryptSecret(stored).accessToken).toBe('reauth-fresh-token');
  });

  it('never invokes silent re-login without saved login credentials or on transient network errors', async () => {
    let reloginCalls = 0;
    let refreshStatus = 400;
    const h = await setup(
      {
        refresh: () =>
          refreshStatus === 400
            ? { status: 400, body: { error: 'invalid_grant', error_description: 'refresh token revoked' } }
            : { status: 503, body: {} }
      },
      {
        autoRelogin: async () => {
          reloginCalls += 1;
          return true;
        }
      }
    );
    const bundle = tokenBundle({ email: 'nologin@example.com', accountId: 'acct-nologin' });
    const added = await h.service.addCredential({
      kind: 'fields',
      accessToken: bundle.accessToken,
      refreshToken: bundle.refreshToken,
      idToken: bundle.idToken,
      accountId: bundle.accountId
    });
    expect(added.refreshError).toBeUndefined();
    await h.store.updateAccount(added.accountId, { lastRefreshedAt: new Date(0).toISOString() });

    const revoked = await h.service.renewExpiringTokens();
    expect(revoked.failed).toBe(1);
    expect(reloginCalls).toBe(0);
    expect(h.store.getAccount(added.accountId)?.status).toBe('reauth');

    refreshStatus = 503;
    await h.store.updateAccount(added.accountId, {
      status: 'ok',
      lastRefreshedAt: new Date(0).toISOString()
    });
    const transient = await h.service.renewExpiringTokens();
    expect(transient.failed).toBe(1);
    expect(reloginCalls).toBe(0);
  });

  it('caps silent re-login attempts per hour when it keeps failing', async () => {
    let h!: Awaited<ReturnType<typeof setup>>;
    let reloginCalls = 0;
    h = await setup(
      { refresh: () => ({ status: 400, body: { error: 'invalid_grant' } }) },
      {
        autoRelogin: async () => {
          reloginCalls += 1;
          return false;
        }
      }
    );
    const bundle = tokenBundle({ email: 'cap@example.com', accountId: 'acct-cap' });
    const parsed = parseAuthJson(authJson(bundle));
    if (!parsed.ok) throw new Error('fixture token is invalid');
    const added = await h.service.completeLogin({
      parsed: parsed.value,
      login: { email: 'cap@example.com', password: 'pw-cap' }
    });
    expect(added.refreshError).toBeUndefined();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const summary = await h.service.renewExpiringTokens();
      expect(summary.failed).toBe(1);
    }
    expect(reloginCalls).toBe(3);
  });

  it('refreshes subscription renewal and cancellation status in the background without touching quota', async () => {
    let subState: 'active' | 'canceling' | 'past_due' = 'active';
    const h = await setup({
      check: () => ({ status: 200, body: accountCheckPayload('acct-sub', { state: subState }) })
    });
    const bundle = tokenBundle({ email: 'sub@example.com', accountId: 'acct-sub' });
    await h.service.addCredential({
      kind: 'fields',
      accessToken: bundle.accessToken,
      refreshToken: bundle.refreshToken,
      idToken: bundle.idToken,
      accountId: bundle.accountId
    });
    const id = h.store.listAccounts()[0].id;
    expect(h.store.getAccount(id)?.subscription?.state).toBe('active');

    const fresh = await h.service.refreshSubscriptionStatuses();
    expect(fresh).toMatchObject({ skipped: 1, updated: 0 });

    const current = h.store.getAccount(id)!;
    await h.store.updateAccount(id, {
      subscription: { ...current.subscription!, checkedAt: '2026-12-17T00:00:00.000Z' }
    });
    subState = 'canceling';
    const usageBefore = h.log.usageCalls;
    const eventsBefore = h.refreshEvents.length;
    const changed = await h.service.refreshSubscriptionStatuses();
    expect(changed.updated).toBe(1);
    expect(h.log.usageCalls).toBe(usageBefore);
    expect(h.refreshEvents.length).toBe(eventsBefore);
    expect(h.store.getAccount(id)?.subscription).toMatchObject({ state: 'canceling', willRenew: false, checkedAt: NOW_ISO });

    subState = 'past_due';
    const forced = await h.service.refreshSubscriptionStatuses({ force: true });
    expect(forced.updated).toBe(1);
    expect(h.store.getAccount(id)?.subscription?.state).toBe('past_due');
  });

  it('stores login accounts encrypted, exposes local TOTP codes, and keeps login material across token updates', async () => {
    const h = await setup();
    const bundle = tokenBundle({ email: 'login@example.com', accountId: 'acct-login' });
    const parsed = parseAuthJson(authJson(bundle));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const added = await h.service.completeLogin({
      parsed: parsed.value,
      login: {
        email: 'login@example.com',
        password: 'pw-secret#1',
        totpSecret: 'JBSWY3DPEHPK3PXP',
        totpDigits: 6,
        totpPeriod: 30,
        totpAlgorithm: 'sha1'
      },
      label: '登录账户'
    });
    expect(added.action).toBe('created');
    expect(added.refreshError).toBeUndefined();
    const view = added.snapshot.accounts.find((account) => account.id === added.accountId)!;
    expect(view.source).toBe('login');
    expect(view.hasLoginSecret).toBe(true);
    expect(view.totpEnabled).toBe(true);
    expect(view.label).toBe('登录账户');
    expect(JSON.stringify(added.snapshot)).not.toContain('pw-secret#1');
    expect(JSON.stringify(added.snapshot)).not.toContain('JBSWY3DPEHPK3PXP');

    const vaultText = await readFile(join(h.root, 'vault.json'), 'utf8');
    expect(vaultText).not.toContain('pw-secret#1');
    expect(vaultText).not.toContain('JBSWY3DPEHPK3PXP');
    expect(vaultText).toContain('"loginEnabled": true');
    expect(vaultText).toContain('"totpEnabled": true');
    const stored = h.store.getAccount(added.accountId)!;
    expect(stored.secretCipher).not.toContain('pw-secret#1');
    const spaceDir = join(h.root, 'spaces', view.spaceId);
    expect(await readFile(join(spaceDir, 'credential.enc'), 'utf8')).toBe(stored.secretCipher);
    expect(await readFile(join(spaceDir, 'credential.enc'), 'utf8')).not.toContain('pw-secret#1');
    expect(h.store.decryptSecret(stored).login?.password).toBe('pw-secret#1');

    const expected = generateTotp('JBSWY3DPEHPK3PXP', { nowMs: NOW_MS });
    const code = h.service.getTotpForAccount(added.accountId);
    expect(code).toEqual({ code: expected.code, remainingSeconds: expected.remainingSeconds, period: 30 });
    expect(() => h.service.getTotpForAccount('missing')).toThrow(VaultValidationError);

    const reloaded = new VaultStore({ filePath: join(h.root, 'vault.json'), crypto: h.crypto, now: () => new Date(NOW_MS) });
    await reloaded.load();
    expect(reloaded.getAccount(added.accountId)?.loginEnabled).toBe(true);
    expect(reloaded.getAccount(added.accountId)?.totpEnabled).toBe(true);

    // Re-importing tokens for the same identity must not wipe the saved login material.
    const updatedTokens = tokenBundle({ email: 'login@example.com', accountId: 'acct-login' });
    const readded = await h.service.addCredential({ kind: 'auth_json', raw: authJson(updatedTokens) });
    expect(readded.action).toBe('updated');
    expect(readded.accountId).toBe(added.accountId);
    const after = h.store.getAccount(added.accountId)!;
    expect(after.loginEnabled).toBe(true);
    expect(after.totpEnabled).toBe(true);
    expect(h.store.decryptSecret(after).login?.password).toBe('pw-secret#1');
    expect(h.store.decryptSecret(after).login?.totpSecret).toBe('JBSWY3DPEHPK3PXP');
    expect(h.store.decryptSecret(after).accessToken).toBe(updatedTokens.accessToken);

    // Backup roundtrip keeps login material and settings, then restores into the same vault.
    await h.service.updateSettings({ refreshIntervalMin: 15, autoSwitchOnLowQuota: true, autoSwitchThreshold: 20, lowQuotaThreshold: 30 });
    const backup = await h.service.createBackup('backup-pass-123');
    expect(backup.count).toBe(1);
    expect(backup.json).not.toContain('pw-secret#1');
    expect(backup.json).not.toContain('JBSWY3DPEHPK3PXP');
    await h.service.updateSettings({ refreshIntervalMin: 5, autoSwitchOnLowQuota: false, autoSwitchThreshold: 15, lowQuotaThreshold: 20 });
    const restored = await h.service.restoreBackup('backup-pass-123', backup.json);
    expect(restored.importedCount).toBe(0);
    expect(restored.updatedCount).toBe(1);
    expect(restored.snapshot.settings.refreshIntervalMin).toBe(15);
    expect(restored.snapshot.settings.autoSwitchOnLowQuota).toBe(true);
    expect(restored.snapshot.settings.autoSwitchThreshold).toBe(20);
    expect(restored.snapshot.settings.lowQuotaThreshold).toBe(30);
    const restoredAccount = h.store.getAccount(added.accountId)!;
    expect(restoredAccount.label).toBe('登录账户');
    expect(restoredAccount.loginEnabled).toBe(true);
    expect(h.store.decryptSecret(restoredAccount).login?.password).toBe('pw-secret#1');
    expect(h.store.decryptSecret(restoredAccount).login?.totpSecret).toBe('JBSWY3DPEHPK3PXP');
    await expect(h.service.restoreBackup('wrong-pass-456', backup.json)).rejects.toBeInstanceOf(VaultValidationError);
  });

  it('keeps login material across account switches, stale flags and token-only restores', async () => {
    const h = await setup();
    const bundleA = tokenBundle({ email: 'login@example.com', accountId: 'acct-login' });
    const parsedA = parseAuthJson(authJson(bundleA));
    if (!parsedA.ok) throw new Error('fixture token is invalid');
    const addedA = await h.service.completeLogin({
      parsed: parsedA.value,
      login: { email: 'login@example.com', password: 'pw-shared#1', totpSecret: 'JBSWY3DPEHPK3PXP' }
    });
    expect(addedA.refreshError).toBeUndefined();
    const bundleB = tokenBundle({ email: 'other@example.com', accountId: 'acct-bbb' });
    const addedB = await h.service.addCredential({
      kind: 'fields',
      accessToken: bundleB.accessToken,
      refreshToken: bundleB.refreshToken,
      idToken: bundleB.idToken,
      accountId: bundleB.accountId,
      label: 'B 账户'
    });
    expect(addedB.refreshError).toBeUndefined();

    // Codex currently holds A's token-only auth.json (as after a normal CLI login); switching captures it back.
    await writeFile(join(h.codexHome, 'auth.json'), authJson(bundleA), 'utf8');
    const switched = await h.service.switchAccount(addedB.accountId);
    expect(switched.snapshot.activeAccountId).toBe(addedB.accountId);
    const storedA = h.store.getAccount(addedA.accountId)!;
    expect(storedA.loginEnabled).toBe(true);
    expect(storedA.totpEnabled).toBe(true);
    expect(h.store.decryptSecret(storedA).login).toMatchObject({
      email: 'login@example.com',
      password: 'pw-shared#1',
      totpSecret: 'JBSWY3DPEHPK3PXP'
    });

    // Legacy metadata flags can be stale (loginEnabled true without login in credential.enc).
    const storedB = h.store.getAccount(addedB.accountId)!;
    await h.store.saveAccount({ ...storedB, loginEnabled: true, totpEnabled: true });
    const backupPayload = h.service.buildBackupPayload();
    const exportedA = backupPayload.accounts.find((entry) => entry.id === addedA.accountId)!;
    const exportedB = backupPayload.accounts.find((entry) => entry.id === addedB.accountId)!;
    expect(exportedA.loginEnabled).toBe(true);
    expect(exportedA.totpEnabled).toBe(true);
    expect(exportedB.loginEnabled).toBeUndefined();
    expect(exportedB.totpEnabled).toBeUndefined();
    expect(verifyBackupPayload(backupPayload).items.find((item) => item.id === 'login')?.status).toBe('pass');

    // A token-only backup for the same login account restores without wiping this device's login material.
    const tokenOnly = await encryptBackupAsync(
      {
        version: 1,
        exportedAt: NOW_ISO,
        accounts: [
          {
            id: 'other-device-id',
            label: '登录账户',
            note: '',
            source: 'login',
            authMode: 'oauth',
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            tokenHint: '••••',
            hasRefreshToken: true,
            status: 'ok',
            email: 'login@example.com',
            accountId: 'acct-login',
            secret: { accessToken: bundleA.accessToken, refreshToken: bundleA.refreshToken }
          }
        ]
      },
      'restore-pass-123',
      new Date(NOW_MS)
    );
    const restored = await h.service.restoreBackup('restore-pass-123', tokenOnly);
    expect(restored.importedCount).toBe(0);
    expect(restored.updatedCount).toBe(1);
    expect(restored.updatedAccounts[0]).toMatchObject({ id: addedA.accountId, hasLogin: true, hasTotp: true, hasRefreshToken: true });
    const afterRestore = h.store.getAccount(addedA.accountId)!;
    expect(afterRestore.loginEnabled).toBe(true);
    expect(afterRestore.totpEnabled).toBe(true);
    expect(h.store.decryptSecret(afterRestore).login?.password).toBe('pw-shared#1');
    expect(h.store.decryptSecret(afterRestore).login?.totpSecret).toBe('JBSWY3DPEHPK3PXP');
  });

  it('relogin updates tokens and login material while rejecting a mismatched account', async () => {
    const h = await setup();
    const first = tokenBundle({ email: 'login@example.com', accountId: 'acct-login' });
    const firstParsed = parseAuthJson(authJson(first));
    if (!firstParsed.ok) throw new Error('fixture token is invalid');
    const added = await h.service.completeLogin({
      parsed: firstParsed.value,
      login: { email: 'login@example.com', password: 'old-pw', totpSecret: 'JBSWY3DPEHPK3PXP' }
    });
    expect(added.refreshError).toBeUndefined();

    const second = tokenBundle({ email: 'login@example.com', accountId: 'acct-login' });
    const secondParsed = parseAuthJson(authJson(second));
    if (!secondParsed.ok) throw new Error('fixture token is invalid');
    const updated = await h.service.completeLogin({
      parsed: secondParsed.value,
      login: { email: 'login@example.com', password: 'new-pw' },
      existingAccountId: added.accountId
    });
    expect(updated.action).toBe('updated');
    expect(updated.accountId).toBe(added.accountId);
    expect(updated.snapshot.accounts).toHaveLength(1);
    const stored = h.store.getAccount(added.accountId)!;
    expect(stored.source).toBe('login');
    expect(h.store.decryptSecret(stored).login?.password).toBe('new-pw');
    expect(h.store.decryptSecret(stored).login?.totpSecret).toBe('JBSWY3DPEHPK3PXP');
    expect(h.store.decryptSecret(stored).accessToken).toBe(second.accessToken);

    const other = tokenBundle({ email: 'other@example.com', accountId: 'acct-other' });
    const otherParsed = parseAuthJson(authJson(other));
    if (!otherParsed.ok) throw new Error('fixture token is invalid');
    await expect(
      h.service.completeLogin({
        parsed: otherParsed.value,
        login: { email: 'other@example.com', password: 'pw' },
        existingAccountId: added.accountId
      })
    ).rejects.toThrow(/不一致/);
    expect(h.store.getAccount(added.accountId)?.accountId).toBe('acct-login');
    await expect(
      h.service.completeLogin({
        parsed: secondParsed.value,
        login: { email: 'login@example.com', password: 'pw' },
        existingAccountId: 'missing'
      })
    ).rejects.toBeInstanceOf(VaultValidationError);
  });

  it('auto-switches away from an active account that needs re-login when a healthy backup exists', async () => {
    let mode: 'ok' | 'reauth' = 'ok';
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const accountB = tokenBundle({ email: 'b@example.com', accountId: 'acct-bbb' });
    const h = await setup({
      usage: (token) => {
        if (token === accountA.accessToken) {
          return mode === 'ok' ? { status: 200, body: usagePayload() } : { status: 401, body: { error: 'expired' } };
        }
        return { status: 200, body: usagePayload({ primary: 20, secondary: 10 }) };
      },
      refresh: () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'refresh token revoked' } })
    });
    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    await seedHistory(h.codexHome);
    const scan = await h.service.scanLocal();
    const addedA = await h.service.importLocal(scan.candidates.find((candidate) => candidate.status === 'new')!.id);
    expect(addedA.refreshError).toBeUndefined();
    const addedB = await h.service.addCredential({
      kind: 'fields',
      accessToken: accountB.accessToken,
      refreshToken: accountB.refreshToken,
      idToken: accountB.idToken,
      accountId: accountB.accountId,
      label: '健康备用'
    });
    expect(addedB.refreshError).toBeUndefined();
    expect(h.service.getSnapshot().accounts.find((account) => account.id === addedB.accountId)?.needsRelogin).toBe(false);
    await h.service.updateSettings({ autoSwitchOnLowQuota: true, autoSwitchThreshold: 15 });

    mode = 'reauth';
    const result = await h.service.refresh(undefined, { trigger: 'auto' });
    const reloginAccount = result.snapshot.accounts.find((account) => account.id === addedA.accountId);
    expect(reloginAccount?.status).toBe('reauth');
    expect(reloginAccount?.needsRelogin).toBe(true);
    expect(result.autoSwitch?.switched).toBe(true);
    expect(result.autoSwitch?.toId).toBe(addedB.accountId);
    expect(result.autoSwitch?.detail).toContain('需要重新登录');
    expect(result.snapshot.activeAccountId).toBe(addedB.accountId);
    const local = parseAuthJson(await readFile(join(h.codexHome, 'auth.json'), 'utf8'));
    expect(local.ok && local.value.payload.accountId).toBe(accountB.accountId);
  });

  it('excludes accounts that need re-login from auto-switch backup candidates', async () => {
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const accountB = tokenBundle({ email: 'b@example.com', accountId: 'acct-bbb' });
    const h = await setup({
      usage: (token) =>
        token === accountA.accessToken
          ? { status: 200, body: usagePayload({ primary: 92, secondary: 50 }) }
          : { status: 200, body: usagePayload({ primary: 20, secondary: 10 }) }
    });
    await writeFile(join(h.codexHome, 'auth.json'), authJson(accountA), 'utf8');
    await seedHistory(h.codexHome);
    const scan = await h.service.scanLocal();
    const addedA = await h.service.importLocal(scan.candidates.find((candidate) => candidate.status === 'new')!.id);
    expect(addedA.refreshError).toBeUndefined();
    const addedB = await h.service.addCredential({
      kind: 'fields',
      accessToken: accountB.accessToken,
      refreshToken: accountB.refreshToken,
      idToken: accountB.idToken,
      accountId: accountB.accountId,
      label: '失效备用'
    });
    expect(addedB.refreshError).toBeUndefined();
    await h.store.updateAccount(addedB.accountId, { status: 'reauth', statusCode: 'auth', statusMessage: '刷新令牌已失效' });
    await h.service.updateSettings({ autoSwitchOnLowQuota: true, autoSwitchThreshold: 15 });
    const outcome = await h.service.enforceQuotaGuard('auto');
    expect(outcome?.switched).toBe(false);
    expect(outcome?.reason).toBe('no-backup');
    expect(outcome?.detail).toContain('没有满足条件的备用账户');
    const snapshot = h.service.getSnapshot();
    expect(snapshot.accounts.find((account) => account.id === addedB.accountId)?.needsRelogin).toBe(true);
    expect(snapshot.activeAccountId).toBe(addedA.accountId);
  });

  it('merges cloud-only and strictly newer accounts into the local vault without network calls', async () => {
    const h = await setup();
    const accountA = tokenBundle({ email: 'a@example.com', accountId: 'acct-aaa' });
    const accountB = tokenBundle({ email: 'b@example.com', accountId: 'acct-bbb' });
    const addedA = await h.service.addCredential({
      kind: 'fields',
      accessToken: accountA.accessToken,
      refreshToken: accountA.refreshToken,
      idToken: accountA.idToken,
      accountId: accountA.accountId,
      label: '账户 A'
    });
    expect(addedA.refreshError).toBeUndefined();
    const addedB = await h.service.addCredential({
      kind: 'fields',
      accessToken: accountB.accessToken,
      refreshToken: accountB.refreshToken,
      idToken: accountB.idToken,
      accountId: accountB.accountId,
      label: '账户 B'
    });
    expect(addedB.refreshError).toBeUndefined();
    const cloudPayload = h.service.buildBackupPayload();
    expect(cloudPayload.accounts).toHaveLength(2);
    await h.service.removeAccount(addedB.accountId);
    expect(h.service.getSnapshot().accounts).toHaveLength(1);
    const usageBefore = h.log.usageCalls;

    const synced = await h.service.mergeCloudAccounts(cloudPayload);
    expect(synced.importedCount).toBe(1);
    expect(synced.updatedCount).toBe(0);
    expect(synced.addedAccounts.map((item) => item.label)).toContain('账户 B');
    expect(synced.snapshot.accounts.map((account) => account.label).sort()).toEqual(['账户 A', '账户 B']);
    expect(h.log.usageCalls).toBe(usageBefore);

    const again = await h.service.mergeCloudAccounts(cloudPayload);
    expect(again.importedCount).toBe(0);
    expect(again.updatedCount).toBe(0);

    const newer = JSON.parse(JSON.stringify(cloudPayload)) as typeof cloudPayload;
    const entryB = newer.accounts.find((entry) => entry.email === 'b@example.com')!;
    entryB.lastRefreshedAt = new Date(NOW_MS + 2 * 60 * 60_000).toISOString();
    entryB.updatedAt = entryB.lastRefreshedAt;
    if (entryB.quota?.primary) {
      entryB.quota.primary.remainingPercent = 33;
      entryB.quota.primary.usedPercent = 67;
    }
    const updated = await h.service.mergeCloudAccounts(newer);
    expect(updated.importedCount).toBe(0);
    expect(updated.updatedCount).toBe(1);
    const mergedB = updated.snapshot.accounts.find((account) => account.email === 'b@example.com');
    expect(mergedB?.quota?.primary?.remainingPercent).toBe(33);
    expect(h.log.usageCalls).toBe(usageBefore);
  });

  it('applies the detected system proxy and restarts running Codex through repairCodexNetwork', async () => {
    const server: Server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    const proxyUrl = 'http://127.0.0.1:' + address.port;
    try {
      let running = true;
      const h = await setup(
        {},
        {
          processes: async () =>
            running
              ? { running: true, names: ['ChatGPT.exe'], processes: [{ name: 'ChatGPT.exe', pid: 4321 }] }
              : { running: false, names: [] },
          onClose: async () => {
            running = false;
            return { closed: 1, failed: 0, paths: ['C:\\Program Files\\WindowsApps\\OpenAI.Codex_1\\app\\ChatGPT.exe'] };
          },
          onLaunch: async () => ({
            launched: true,
            path: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1\\app\\ChatGPT.exe',
            method: 'exe',
            envApplied: true
          }),
          resolveCodexProxy: async () => ({
            env: { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: proxyUrl },
            applied: true,
            proxyUrl,
            proxySource: 'windows'
          })
        }
      );
      const result = await h.service.repairCodexNetwork();
      expect(result.wasRunning).toBe(true);
      expect(result.launched).toBe(true);
      expect(result.envApplied).toBe(true);
      expect(result.proxyUrl).toBe(proxyUrl);
      expect(result.proxySource).toBe('windows');
      expect(result.message).toContain('已应用系统代理 127.0.0.1:' + address.port + ' 并重启 Codex');
      expect(h.processLog.closeCalls).toHaveLength(1);
      expect(h.processLog.launchCalls).toEqual(['C:\\Program Files\\WindowsApps\\OpenAI.Codex_1\\app\\ChatGPT.exe']);

      running = false;
      const launched = await h.service.repairCodexNetwork();
      expect(launched.wasRunning).toBe(false);
      expect(launched.message).toContain('并打开 Codex');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects network repair when no HTTP proxy is available', async () => {
    const h = await setup(
      {},
      {
        resolveCodexProxy: async () => ({ env: {}, applied: false })
      }
    );
    await expect(h.service.repairCodexNetwork()).rejects.toThrow(/未检测到可用的系统 HTTP 代理/);
  });
});



