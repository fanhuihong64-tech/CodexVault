import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { Settings } from '../src/shared/types';
import {
  decryptBackup,
  encryptBackup,
  mergeBackupPayloads,
  type BackupAccount,
  type BackupPayload
} from '../src/main/vault/backup';

function account(overrides: Partial<BackupAccount> & { id: string; secret: BackupAccount['secret'] }): BackupAccount {
  return {
    label: '',
    note: '',
    source: 'manual',
    authMode: 'oauth',
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z',
    tokenHint: '••••abcd',
    hasRefreshToken: false,
    status: 'ok',
    ...overrides
  };
}

function settingsWith(threshold: number): Settings {
  return { ...DEFAULT_SETTINGS, lowQuotaThreshold: threshold };
}

describe('backup merge and dedupe', () => {
  it('merges two devices by accountId/email, keeps newer credentials, preserves login material and local identity', () => {
    const now = new Date('2026-12-17T12:30:00.000Z');
    const localSettings = settingsWith(25);
    const local: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T12:00:00.000Z',
      appVersion: '1.0.0',
      settings: localSettings,
      accounts: [
        account({
          id: 'local-a',
          label: '主号',
          email: 'a@example.com',
          accountId: 'acct-a',
          lastRefreshedAt: '2026-12-17T10:00:00.000Z',
          secret: { accessToken: 'a-token', refreshToken: 'a-refresh', accountId: 'acct-a' }
        }),
        account({
          id: 'local-b',
          label: '本地备注',
          note: '本地说明',
          email: 'b@example.com',
          accountId: 'acct-b',
          lastRefreshedAt: '2026-12-17T08:00:00.000Z',
          tokenExpiresAt: '2026-12-17T09:00:00.000Z',
          secret: {
            accessToken: 'b-old',
            refreshToken: 'b-refresh-old',
            accountId: 'acct-b',
            login: { email: 'b@example.com', password: 'pw', totpSecret: 'JBSWY3DPEHPK3PXP' }
          }
        })
      ]
    };
    const remote: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T11:00:00.000Z',
      appVersion: '0.9.0',
      settings: settingsWith(10),
      accounts: [
        account({
          id: 'remote-b',
          label: '云端旧标签',
          spaceId: 'SP-REM1',
          email: 'b@example.com',
          accountId: 'acct-b',
          createdAt: '2026-12-15T00:00:00.000Z',
          lastRefreshedAt: '2026-12-17T11:30:00.000Z',
          tokenExpiresAt: '2026-12-17T13:00:00.000Z',
          secret: { accessToken: 'b-new', refreshToken: 'b-refresh-new', accountId: 'acct-b' }
        }),
        account({
          id: 'remote-c',
          label: '云端独有',
          email: 'c@example.com',
          accountId: 'acct-c',
          lastRefreshedAt: '2026-12-17T09:00:00.000Z',
          secret: { accessToken: 'c-token', refreshToken: 'c-refresh', accountId: 'acct-c' }
        })
      ]
    };

    const { payload, stats } = mergeBackupPayloads(local, remote, now);
    expect(stats).toEqual({ merged: true, cloudAccounts: 2, addedFromCloud: 1, updatedFromCloud: 1, total: 3 });
    expect(payload.exportedAt).toBe(now.toISOString());
    expect(payload.settings).toEqual(localSettings);
    expect(payload.appVersion).toBe('1.0.0');
    expect(payload.accounts.map((item) => item.id)).toEqual(['local-a', 'local-b', 'remote-c']);
    expect(payload.accounts[0].secret.accessToken).toBe('a-token');
    const mergedB = payload.accounts[1];
    expect(mergedB.id).toBe('local-b');
    expect(mergedB.label).toBe('本地备注');
    expect(mergedB.note).toBe('本地说明');
    expect(mergedB.createdAt).toBe('2026-12-15T00:00:00.000Z');
    expect(mergedB.spaceId).toBe('SP-REM1');
    expect(mergedB.secret.accessToken).toBe('b-new');
    expect(mergedB.secret.refreshToken).toBe('b-refresh-new');
    expect(mergedB.secret.login?.totpSecret).toBe('JBSWY3DPEHPK3PXP');
    expect(mergedB.loginEnabled).toBe(true);
    expect(mergedB.totpEnabled).toBe(true);
    expect(payload.accounts[2].id).toBe('remote-c');
    expect(payload.accounts[2].secret.accessToken).toBe('c-token');
  });

  it('keeps local credentials when the cloud copy is older and fills missing local login from the cloud', () => {
    const now = new Date('2026-12-17T12:30:00.000Z');
    const local: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T12:00:00.000Z',
      accounts: [
        account({
          id: 'local-1',
          email: 'same@example.com',
          accountId: 'acct-same',
          lastRefreshedAt: '2026-12-17T12:00:00.000Z',
          tokenExpiresAt: '2026-12-17T14:00:00.000Z',
          secret: { accessToken: 'local-new', accountId: 'acct-same' }
        })
      ]
    };
    const remote: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-16T10:00:00.000Z',
      accounts: [
        account({
          id: 'remote-1',
          email: 'same@example.com',
          accountId: 'acct-same',
          lastRefreshedAt: '2026-12-16T10:00:00.000Z',
          secret: {
            accessToken: 'remote-old',
            refreshToken: 'remote-refresh',
            accountId: 'acct-same',
            login: { email: 'same@example.com', password: 'secret-pw', totpSecret: 'GEZDGNBVGY3TQOJQ' }
          }
        })
      ]
    };
    const { payload, stats } = mergeBackupPayloads(local, remote, now);
    expect(stats).toMatchObject({ addedFromCloud: 0, updatedFromCloud: 1, total: 1 });
    const merged = payload.accounts[0];
    expect(merged.id).toBe('local-1');
    expect(merged.secret.accessToken).toBe('local-new');
    expect(merged.secret.refreshToken).toBe('remote-refresh');
    expect(merged.secret.login?.totpSecret).toBe('GEZDGNBVGY3TQOJQ');
  });

  it('deduplicates cloud duplicates and API-key accounts by key fingerprint', () => {
    const now = new Date('2026-12-17T12:30:00.000Z');
    const local: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T12:00:00.000Z',
      accounts: [
        account({
          id: 'local-key',
          label: '本地 Key',
          authMode: 'api_key',
          lastRefreshedAt: '2026-12-17T09:00:00.000Z',
          secret: { apiKey: 'sk-same-key' }
        })
      ]
    };
    const remote: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T11:00:00.000Z',
      accounts: [
        account({
          id: 'remote-key-1',
          label: '云端 Key 1',
          authMode: 'api_key',
          lastRefreshedAt: '2026-12-17T10:00:00.000Z',
          secret: { apiKey: 'sk-same-key' }
        }),
        account({
          id: 'remote-key-2',
          label: '云端 Key 2',
          authMode: 'api_key',
          lastRefreshedAt: '2026-12-17T11:00:00.000Z',
          secret: { apiKey: 'sk-same-key' }
        }),
        account({ id: 'dup-a', email: 'dup@example.com', secret: { accessToken: 'dup-1' } }),
        account({ id: 'dup-b', email: 'DUP@example.com', secret: { accessToken: 'dup-2' } })
      ]
    };
    const { payload, stats } = mergeBackupPayloads(local, remote, now);
    expect(stats).toMatchObject({ cloudAccounts: 4, addedFromCloud: 1, updatedFromCloud: 3, total: 2 });
    expect(payload.accounts).toHaveLength(2);
    expect(payload.accounts[0].id).toBe('local-key');
    expect(payload.accounts[0].label).toBe('本地 Key');
    expect(payload.accounts[1].email).toBe('dup@example.com');
  });

  it('returns a cloned local payload when there is no cloud backup and round-trips through encryption', () => {
    const now = new Date('2026-12-17T12:30:00.000Z');
    const local: BackupPayload = {
      version: 1,
      exportedAt: '2026-12-17T12:00:00.000Z',
      settings: settingsWith(20),
      accounts: [account({ id: 'local-1', email: 'one@example.com', secret: { accessToken: 't1' } })]
    };
    const { payload, stats } = mergeBackupPayloads(local, null, now);
    expect(stats).toEqual({ merged: false, cloudAccounts: 0, addedFromCloud: 0, updatedFromCloud: 0, total: 1 });
    expect(payload.exportedAt).toBe(now.toISOString());
    expect(payload.accounts[0]).not.toBe(local.accounts[0]);
    const encrypted = encryptBackup(payload, 'merge-pass-2026', now);
    const decrypted = decryptBackup(encrypted, 'merge-pass-2026');
    expect(decrypted.accounts[0].secret.accessToken).toBe('t1');
    expect(decrypted.settings?.lowQuotaThreshold).toBe(20);
  });
});
