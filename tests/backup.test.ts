import { describe, expect, it } from 'vitest';
import { decryptBackup, encryptBackup, type BackupPayload } from '../src/main/vault/backup';
import { VaultValidationError } from '../src/main/vault/store';

function makePayload(): BackupPayload {
  return {
    version: 1,
    exportedAt: '2026-12-17T08:00:00.000Z',
    appVersion: '1.0.0',
    settings: {
      refreshIntervalMin: 15,
      launchAtLogin: true,
      closeToTray: false,
      lowQuotaNotify: true,
      lowQuotaThreshold: 30,
      autoSwitchOnLowQuota: true,
      autoSwitchThreshold: 20,
      autoRenewTokens: true,
      autoCheckSubscription: true,
      autoRepairCodexNetwork: true,
      autoRestartProxy: true,
      codexGlobalProxyEnv: true,
      theme: 'system'
    },
    accounts: [
      {
        id: 'acct-1',
        spaceId: 'SP-AB12',
        label: '登录号',
        note: '团队共享',
        source: 'login',
        authMode: 'oauth',
        createdAt: '2026-12-17T07:00:00.000Z',
        updatedAt: '2026-12-17T07:30:00.000Z',
        email: 'user@example.com',
        name: 'Login User',
        accountId: 'acct-login-1',
        tokenHint: 'eyJh…abcd',
        hasRefreshToken: true,
        loginEnabled: true,
        totpEnabled: true,
        status: 'ok',
        statusMessage: undefined,
        secret: {
          accessToken: 'access-token-secret',
          refreshToken: 'refresh-token-secret',
          idToken: 'id-token-secret',
          login: {
            email: 'user@example.com',
            password: 'Login#Password1',
            totpSecret: 'JBSWY3DPEHPK3PXP',
            totpDigits: 6,
            totpPeriod: 30,
            totpAlgorithm: 'sha1'
          }
        }
      }
    ]
  };
}

const PASSWORD = 'backup-pass-123';

describe('backup crypto', () => {
  it('encrypts and decrypts accounts losslessly without leaking secrets into the envelope', () => {
    const payload = makePayload();
    const text = encryptBackup(payload, PASSWORD);
    for (const secret of ['Login#Password1', 'JBSWY3DPEHPK3PXP', 'access-token-secret', 'refresh-token-secret']) {
      expect(text).not.toContain(secret);
    }
    const envelope = JSON.parse(text);
    expect(envelope.format).toBe('codexvault-backup');
    expect(envelope.version).toBe(1);
    expect(envelope.kdf.name).toBe('scrypt');
    expect(envelope.cipher.name).toBe('aes-256-gcm');

    const restored = decryptBackup(text, PASSWORD);
    expect(restored.exportedAt).toBe(payload.exportedAt);
    expect(restored.appVersion).toBe('1.0.0');
    expect(restored.settings).toEqual(payload.settings);
    expect(restored.accounts).toHaveLength(1);
    const account = restored.accounts[0];
    expect(account.id).toBe('acct-1');
    expect(account.spaceId).toBe('SP-AB12');
    expect(account.label).toBe('登录号');
    expect(account.source).toBe('login');
    expect(account.loginEnabled).toBe(true);
    expect(account.totpEnabled).toBe(true);
    expect(account.secret.accessToken).toBe('access-token-secret');
    expect(account.secret.login?.password).toBe('Login#Password1');
    expect(account.secret.login?.totpSecret).toBe('JBSWY3DPEHPK3PXP');
    expect(account.secret.login?.totpDigits).toBe(6);
    expect(account.secret.login?.totpAlgorithm).toBe('sha1');
  });

  it('rejects a wrong passphrase, tampered ciphertext and malformed files', () => {
    const text = encryptBackup(makePayload(), PASSWORD);
    expect(() => decryptBackup(text, 'wrong-pass-456')).toThrow(VaultValidationError);
    expect(() => decryptBackup(text, 'wrong-pass-456')).toThrow(/备份密码错误|备份文件/);

    const envelope = JSON.parse(text);
    const data = Buffer.from(envelope.data, 'base64');
    data[0] ^= 0xff;
    envelope.data = data.toString('base64');
    expect(() => decryptBackup(JSON.stringify(envelope), PASSWORD)).toThrow(/备份密码错误/);

    const tagTampered = JSON.parse(text);
    const tag = Buffer.from(tagTampered.cipher.tag, 'base64');
    tag[0] ^= 0xff;
    tagTampered.cipher.tag = tag.toString('base64');
    expect(() => decryptBackup(JSON.stringify(tagTampered), PASSWORD)).toThrow(VaultValidationError);

    expect(() => decryptBackup('not json', PASSWORD)).toThrow(/格式无效/);
    expect(() => decryptBackup(JSON.stringify({ format: 'other' }), PASSWORD)).toThrow(/不是 CodexVault 备份/);
    expect(() => decryptBackup(text, 'short')).toThrow(/至少 8 位/);
  });

  it('supports unicode passphrases and rejects invalid accounts', () => {
    const text = encryptBackup(makePayload(), '密码密码密码123');
    const restored = decryptBackup(text, '密码密码密码123');
    expect(restored.accounts[0].secret.login?.email).toBe('user@example.com');
    expect(() => decryptBackup(text, '密码密码密码124')).toThrow(VaultValidationError);
    expect(() => encryptBackup({ version: 1, exportedAt: 'x', accounts: [] }, '')).toThrow(VaultValidationError);
  });
});
