import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import {
  decryptBackupAsync,
  encryptBackupAsync,
  mergeBackupPayloads,
  sha256HexAsync,
  verifyBackupPayload,
  type BackupAccount,
  type BackupPayload
} from '../src/main/vault/backup';

function account(overrides: Partial<BackupAccount> & { id: string; secret: BackupAccount['secret'] }): BackupAccount {
  return {
    label: '',
    note: '',
    source: 'manual',
    authMode: 'oauth',
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    tokenHint: '••••abcd',
    hasRefreshToken: false,
    status: 'ok',
    ...overrides
  };
}

describe('backup verification & async crypto', () => {
  it('verifies a healthy payload and flags missing secrets, duplicates, missing refresh tokens and settings', () => {
    const payload: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T12:00:00.000Z',
      settings: { ...DEFAULT_SETTINGS },
      accounts: [
        account({
          id: 'a',
          label: '主号',
          email: 'a@example.com',
          accountId: 'acct-a',
          secret: { accessToken: 't', refreshToken: 'r', login: { email: 'a@example.com', password: 'pw', totpSecret: 'JBSWY3DPEHPK3PXP' } }
        }),
        account({ id: 'b', label: '备用', email: 'b@example.com', accountId: 'acct-b', secret: { accessToken: 't2', refreshToken: 'r2' } })
      ]
    };
    const ok = verifyBackupPayload(payload, '2026-12-17T12:00:00.000Z');
    expect(ok.ok).toBe(true);
    expect(ok.checkedAt).toBe('2026-12-17T12:00:00.000Z');
    expect(ok.items.find((item) => item.id === 'accounts')).toMatchObject({ status: 'pass', detail: '共 2 个账户' });
    expect(ok.items.find((item) => item.id === 'login')?.detail).toContain('1 个账户含登录信息，1 个含 2FA');
    expect(ok.items.find((item) => item.id === 'duplicates')?.status).toBe('pass');

    const problematic: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T12:00:00.000Z',
      accounts: [
        account({ id: 'dup-1', label: '重复一', email: 'dup@example.com', secret: { accessToken: 'x' } }),
        account({ id: 'dup-2', label: '重复二', email: 'DUP@example.com', secret: { accessToken: 'y' } }),
        account({ id: 'broken', label: '损坏账户', secret: {}, loginEnabled: true })
      ]
    };
    const bad = verifyBackupPayload(problematic);
    expect(bad.ok).toBe(false);
    expect(bad.items.find((item) => item.id === 'credentials')).toMatchObject({ status: 'fail' });
    expect(bad.items.find((item) => item.id === 'credentials')?.detail).toContain('损坏账户');
    expect(bad.items.find((item) => item.id === 'login')).toMatchObject({ status: 'warn' });
    expect(bad.items.find((item) => item.id === 'login')?.detail).toContain('自动修正');
    expect(bad.items.find((item) => item.id === 'duplicates')?.status).toBe('warn');
    expect(bad.items.find((item) => item.id === 'refresh')?.status).toBe('warn');
    expect(bad.items.find((item) => item.id === 'settings')?.status).toBe('warn');

    const empty = verifyBackupPayload({ version: 1, exportedAt: '2026-12-17T12:00:00.000Z', accounts: [] });
    expect(empty.ok).toBe(false);
    expect(empty.items.find((item) => item.id === 'accounts')?.status).toBe('fail');
  });

  it('does not block on stale login flags and repairs them while merging accounts', () => {
    const stale: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T12:00:00.000Z',
      settings: { ...DEFAULT_SETTINGS },
      accounts: [
        account({
          id: 'stale',
          label: '旧标记',
          email: 'stale@example.com',
          accountId: 'acct-stale',
          secret: { accessToken: 't', refreshToken: 'r' },
          loginEnabled: true,
          totpEnabled: true
        })
      ]
    };
    const report = verifyBackupPayload(stale);
    expect(report.ok).toBe(true);
    expect(report.items.find((item) => item.id === 'login')).toMatchObject({ status: 'warn' });
    expect(report.items.find((item) => item.id === 'login')?.detail).toContain('按实际凭证自动修正');

    const localCopy = mergeBackupPayloads(stale, null, new Date('2026-12-17T12:00:00.000Z'));
    expect(localCopy.payload.accounts[0].loginEnabled).toBeUndefined();
    expect(localCopy.payload.accounts[0].totpEnabled).toBeUndefined();
    expect(verifyBackupPayload(localCopy.payload).ok).toBe(true);

    // Newer token-only credentials from one device keep login material stored by the other device.
    const localNewer: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T13:00:00.000Z',
      accounts: [
        account({
          id: 'same',
          email: 'same@example.com',
          accountId: 'acct-same',
          secret: { accessToken: 'newer-token', refreshToken: 'newer-refresh' },
          updatedAt: '2026-12-17T13:00:00.000Z'
        })
      ]
    };
    const remoteOlder: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T10:00:00.000Z',
      accounts: [
        account({
          id: 'remote',
          email: 'same@example.com',
          accountId: 'acct-same',
          secret: {
            accessToken: 'older-token',
            refreshToken: 'older-refresh',
            login: { email: 'same@example.com', password: 'shared-pw', totpSecret: 'JBSWY3DPEHPK3PXP' }
          },
          loginEnabled: true,
          totpEnabled: true,
          updatedAt: '2026-12-17T10:00:00.000Z'
        })
      ]
    };
    const merged = mergeBackupPayloads(localNewer, remoteOlder, new Date('2026-12-17T13:00:00.000Z'));
    expect(merged.stats).toMatchObject({ merged: true, addedFromCloud: 0, updatedFromCloud: 1, total: 1 });
    const mergedAccount = merged.payload.accounts[0];
    expect(mergedAccount.secret.accessToken).toBe('newer-token');
    expect(mergedAccount.secret.login).toMatchObject({ email: 'same@example.com', password: 'shared-pw', totpSecret: 'JBSWY3DPEHPK3PXP' });
    expect(mergedAccount.loginEnabled).toBe(true);
    expect(mergedAccount.totpEnabled).toBe(true);
    expect(verifyBackupPayload(merged.payload).ok).toBe(true);
  });

  it('round-trips backups through async scrypt encryption and computes stable SHA-256 digests', async () => {
    const payload: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T12:00:00.000Z',
      settings: { ...DEFAULT_SETTINGS },
      accounts: [account({ id: 'a', email: 'a@example.com', secret: { accessToken: 'token-a', refreshToken: 'refresh-a' } })]
    };
    const json = await encryptBackupAsync(payload, 'async-pass-2026', new Date('2026-12-17T12:00:00.000Z'));
    const decoded = await decryptBackupAsync(json, 'async-pass-2026');
    expect(decoded.accounts[0].secret.accessToken).toBe('token-a');
    expect(decoded.settings?.refreshIntervalMin).toBe(DEFAULT_SETTINGS.refreshIntervalMin);
    await expect(decryptBackupAsync(json, 'wrong-pass-2026')).rejects.toMatchObject({ message: '备份密码错误或文件已损坏。' });
    const digest = await sha256HexAsync(Buffer.from('codexvault', 'utf8'));
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await sha256HexAsync(Buffer.from('codexvault', 'utf8'))).toBe(digest);
    expect(await sha256HexAsync(Buffer.from('codexvault2', 'utf8'))).not.toBe(digest);
  });
});
