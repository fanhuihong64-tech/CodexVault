import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt, scryptSync } from 'node:crypto';
import { DEFAULT_SETTINGS } from '../../shared/constants';
import type {
  AccountSource,
  AccountStatus,
  AuthMode,
  BackupCheckItem,
  BackupCheckReport,
  LoginSecret,
  QuotaSnapshot,
  ResetCreditsSnapshot,
  Settings,
  SubscriptionSnapshot
} from '../../shared/types';
import type { SecretPayload } from './credential';
import { parseLoginSecret, VaultValidationError, type StoredAccount } from './store';

export const BACKUP_FORMAT = 'codexvault-backup';
export const BACKUP_VERSION = 1;

export type BackupAccount = Omit<StoredAccount, 'secretCipher' | 'spaceId'> & {
  spaceId?: string;
  secret: SecretPayload;
};

export interface BackupPayload {
  version: number;
  exportedAt: string;
  appVersion?: string;
  settings?: Settings;
  accounts: BackupAccount[];
}

interface BackupEnvelope {
  format: string;
  version: number;
  exportedAt: string;
  kdf: { name: 'scrypt'; salt: string; N: number; r: number; p: number; keyLen: number };
  cipher: { name: 'aes-256-gcm'; iv: string; tag: string };
  data: string;
}

const KDF_N = 16_384;
const KDF_R = 8;
const KDF_P = 1;
const KEY_LEN = 32;
const AAD = Buffer.from(BACKUP_FORMAT + ':v' + BACKUP_VERSION + ':aad', 'utf8');
const MAX_ACCOUNTS = 500;
const MAX_BACKUP_BYTES = 20 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function assertBackupPassphrase(passphrase: unknown): asserts passphrase is string {
  if (typeof passphrase !== 'string' || passphrase.trim().length === 0) {
    throw new VaultValidationError('请输入备份密码。');
  }
  if (passphrase.length < 8) throw new VaultValidationError('备份密码至少 8 位。');
  if (passphrase.length > 256) throw new VaultValidationError('备份密码过长。');
}

interface KdfParams {
  N: number;
  r: number;
  p: number;
  keyLen: number;
}

function assertKdfParams(kdf: KdfParams): void {
  if (
    !Number.isInteger(kdf.N) ||
    !Number.isInteger(kdf.r) ||
    !Number.isInteger(kdf.p) ||
    !Number.isInteger(kdf.keyLen) ||
    kdf.N < 1024 ||
    kdf.N > 1_048_576 ||
    kdf.r < 1 ||
    kdf.r > 32 ||
    kdf.p < 1 ||
    kdf.p > 16 ||
    (kdf.keyLen !== 16 && kdf.keyLen !== 24 && kdf.keyLen !== 32)
  ) {
    throw new VaultValidationError('备份文件参数无效。');
  }
}

function deriveKey(passphrase: string, salt: Buffer, kdf: KdfParams): Buffer {
  assertKdfParams(kdf);
  return scryptSync(passphrase.normalize('NFKC'), salt, kdf.keyLen, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: 256 * 1024 * 1024
  });
}

/** Non-blocking KDF on Node's libuv thread pool so backup/merge work never stalls the Electron main thread. */
function deriveKeyAsync(passphrase: string, salt: Buffer, kdf: KdfParams): Promise<Buffer> {
  assertKdfParams(kdf);
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      passphrase.normalize('NFKC'),
      salt,
      kdf.keyLen,
      { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * 1024 * 1024 },
      (err, derived) => {
        if (err) reject(new VaultValidationError('备份文件参数无效。'));
        else resolve(derived);
      }
    );
  });
}

export function encryptBackup(payload: BackupPayload, passphrase: string, now: Date = new Date()): string {
  assertBackupPassphrase(passphrase);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(passphrase, salt, { N: KDF_N, r: KDF_R, p: KDF_P, keyLen: KEY_LEN });
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(AAD);
    const plain = Buffer.from(JSON.stringify(payload), 'utf8');
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    plain.fill(0);
    const envelope: BackupEnvelope = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: payload.exportedAt || now.toISOString(),
      kdf: { name: 'scrypt', salt: salt.toString('base64'), N: KDF_N, r: KDF_R, p: KDF_P, keyLen: KEY_LEN },
      cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: tag.toString('base64') },
      data: data.toString('base64')
    };
    data.fill(0);
    return JSON.stringify(envelope, null, 2);
  } finally {
    key.fill(0);
  }
}

function sanitizeAccount(raw: unknown): BackupAccount {
  if (!isRecord(raw) || !isRecord(raw.secret)) {
    throw new VaultValidationError('备份文件中的账户数据无效。');
  }
  const secretRaw = raw.secret;
  const secret: SecretPayload = {};
  for (const key of ['accessToken', 'refreshToken', 'idToken', 'accountId', 'apiKey'] as const) {
    if (typeof secretRaw[key] === 'string' && secretRaw[key]) secret[key] = (secretRaw[key] as string).slice(0, 200_000);
  }
  const login = parseLoginSecret(secretRaw.login);
  if (login) secret.login = login;
  if (!secret.accessToken && !secret.apiKey && !secret.login) {
    throw new VaultValidationError('备份文件中的账户缺少凭证。');
  }

  const authMode: AuthMode = raw.authMode === 'api_key' ? 'api_key' : 'oauth';
  const source: AccountSource = ['local', 'manual', 'file', 'login'].includes(raw.source as string)
    ? (raw.source as AccountSource)
    : 'manual';
  const status: AccountStatus = ['idle', 'ok', 'error', 'reauth'].includes(raw.status as string)
    ? (raw.status as AccountStatus)
    : 'idle';
  const createdAt = typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt)) ? raw.createdAt : new Date().toISOString();
  const updatedAt = typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt)) ? raw.updatedAt : createdAt;
  const account: BackupAccount = {
    id: typeof raw.id === 'string' && raw.id && raw.id.length <= 100 ? raw.id : randomUUID(),
    label: typeof raw.label === 'string' ? raw.label.slice(0, 60) : '',
    note: typeof raw.note === 'string' ? raw.note.slice(0, 500) : '',
    source,
    authMode,
    createdAt,
    updatedAt,
    tokenHint: typeof raw.tokenHint === 'string' ? raw.tokenHint.slice(0, 40) : '••••',
    hasRefreshToken: raw.hasRefreshToken === true || !!secret.refreshToken,
    status,
    secret
  };
  if (typeof raw.spaceId === 'string' && /^SP-[0-9A-Z]{4,12}$/.test(raw.spaceId)) account.spaceId = raw.spaceId;
  for (const key of ['sourcePath', 'email', 'name', 'accountId', 'planType', 'userId', 'tokenExpiresAt', 'lastRefreshedAt', 'statusMessage', 'lastSyncedAt'] as const) {
    if (typeof raw[key] === 'string' && raw[key]) {
      (account as unknown as Record<string, unknown>)[key] = (raw[key] as string).slice(0, key === 'sourcePath' ? 1024 : 256);
    }
  }
  if (['auth', 'network', 'unsupported', 'unknown'].includes(raw.statusCode as string)) {
    account.statusCode = raw.statusCode as BackupAccount['statusCode'];
  }
  if (secret.login) account.loginEnabled = true;
  if (secret.login?.totpSecret) account.totpEnabled = true;
  if (isRecord(raw.quota)) account.quota = raw.quota as unknown as QuotaSnapshot;
  if (isRecord(raw.subscription)) account.subscription = raw.subscription as unknown as SubscriptionSnapshot;
  if (isRecord(raw.resetCredits)) account.resetCredits = raw.resetCredits as unknown as ResetCreditsSnapshot;
  return account;
}

function sanitizeSettings(raw: unknown): Settings | undefined {
  if (!isRecord(raw)) return undefined;
  const settings: Settings = { ...DEFAULT_SETTINGS };
  if ([0, 1, 5, 15, 30].includes(raw.refreshIntervalMin as number)) {
    settings.refreshIntervalMin = raw.refreshIntervalMin as Settings['refreshIntervalMin'];
  }
  for (const key of [
    'launchAtLogin',
    'closeToTray',
    'lowQuotaNotify',
    'autoSwitchOnLowQuota',
    'autoRenewTokens',
    'autoCheckSubscription',
    'autoRepairCodexNetwork',
    'autoRestartProxy',
    'codexGlobalProxyEnv'
  ] as const) {
    if (typeof raw[key] === 'boolean') settings[key] = raw[key] as boolean;
  }
  if (typeof raw.lowQuotaThreshold === 'number' && Number.isFinite(raw.lowQuotaThreshold)) {
    settings.lowQuotaThreshold = Math.min(50, Math.max(5, Math.round(raw.lowQuotaThreshold)));
  }
  if (typeof raw.autoSwitchThreshold === 'number' && Number.isFinite(raw.autoSwitchThreshold)) {
    settings.autoSwitchThreshold = Math.min(30, Math.max(5, Math.round(raw.autoSwitchThreshold)));
  }
  if (raw.theme === 'system' || raw.theme === 'light' || raw.theme === 'dark') settings.theme = raw.theme;
  return settings;
}

export function decryptBackup(text: string, passphrase: string): BackupPayload {
  assertBackupPassphrase(passphrase);
  if (typeof text !== 'string' || !text.trim()) throw new VaultValidationError('备份文件为空。');
  if (Buffer.byteLength(text, 'utf8') > MAX_BACKUP_BYTES) throw new VaultValidationError('备份文件过大。');
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new VaultValidationError('备份文件格式无效。');
  }
  if (!isRecord(raw) || raw.format !== BACKUP_FORMAT) throw new VaultValidationError('不是 CodexVault 备份文件。');
  if (raw.version !== BACKUP_VERSION) throw new VaultValidationError('备份文件版本不受支持。');
  if (!isRecord(raw.kdf) || raw.kdf.name !== 'scrypt' || !isRecord(raw.cipher) || raw.cipher.name !== 'aes-256-gcm') {
    throw new VaultValidationError('备份文件格式无效。');
  }
  let salt: Buffer;
  let iv: Buffer;
  let tag: Buffer;
  let data: Buffer;
  try {
    salt = Buffer.from(String(raw.kdf.salt ?? ''), 'base64');
    iv = Buffer.from(String(raw.cipher.iv ?? ''), 'base64');
    tag = Buffer.from(String(raw.cipher.tag ?? ''), 'base64');
    data = Buffer.from(String(raw.data ?? ''), 'base64');
  } catch {
    throw new VaultValidationError('备份文件格式无效。');
  }
  if (iv.length !== 12 || tag.length !== 16 || salt.length < 8 || !data.length) {
    throw new VaultValidationError('备份文件格式无效。');
  }
  let key: Buffer;
  try {
    key = deriveKey(passphrase, salt, {
      N: Number(raw.kdf.N),
      r: Number(raw.kdf.r),
      p: Number(raw.kdf.p),
      keyLen: Number(raw.kdf.keyLen)
    });
  } catch (err) {
    if (err instanceof VaultValidationError) throw err;
    throw new VaultValidationError('备份文件参数无效。');
  }
  let plain: string;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw new VaultValidationError('备份密码错误或文件已损坏。');
  } finally {
    key.fill(0);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(plain) as unknown;
  } catch {
    throw new VaultValidationError('备份文件内容损坏。');
  }
  if (!isRecord(payload) || payload.version !== BACKUP_VERSION || !Array.isArray(payload.accounts)) {
    throw new VaultValidationError('备份文件内容无效。');
  }
  if (payload.accounts.length > MAX_ACCOUNTS) throw new VaultValidationError('备份文件包含过多账户。');
  const accounts = payload.accounts.map((item) => sanitizeAccount(item));
  const result: BackupPayload = {
    version: BACKUP_VERSION,
    exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : new Date().toISOString(),
    accounts
  };
  if (typeof payload.appVersion === 'string') result.appVersion = payload.appVersion;
  const settings = sanitizeSettings(payload.settings);
  if (settings) result.settings = settings;
  return result;
}

export interface BackupMergeStats {
  merged: boolean;
  cloudAccounts: number;
  addedFromCloud: number;
  updatedFromCloud: number;
  total: number;
}

function syncBackupLoginFlags(account: BackupAccount): BackupAccount {
  account.loginEnabled = !!account.secret.login;
  account.totpEnabled = !!account.secret.login?.totpSecret;
  if (!account.loginEnabled) delete account.loginEnabled;
  if (!account.totpEnabled) delete account.totpEnabled;
  return account;
}

function cloneBackupAccount(account: BackupAccount): BackupAccount {
  const copy: BackupAccount = { ...account, secret: { ...account.secret } };
  if (account.secret.login) copy.secret.login = { ...account.secret.login };
  return syncBackupLoginFlags(copy);
}

function backupTimeMs(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Freshness score used to pick the newer credential when two devices hold the same account. */
function backupFreshnessMs(account: BackupAccount): number {
  return Math.max(
    backupTimeMs(account.lastRefreshedAt),
    backupTimeMs(account.tokenExpiresAt),
    backupTimeMs(account.updatedAt),
    backupTimeMs(account.createdAt)
  );
}

function backupIdentityKeys(account: BackupAccount): string[] {
  const keys: string[] = [];
  const mode = account.authMode;
  const accountId = account.accountId?.trim().toLowerCase();
  const email = account.email?.trim().toLowerCase();
  if (accountId) keys.push(mode + ':account:' + accountId);
  if (email) keys.push(mode + ':email:' + email);
  if (account.authMode === 'api_key' && account.secret.apiKey) {
    keys.push('api_key:secret:' + createHash('sha256').update(account.secret.apiKey).digest('hex').slice(0, 24));
  }
  if (account.id) keys.push('id:' + account.id.toLowerCase());
  return keys;
}

function mergeBackupAccount(local: BackupAccount, remote: BackupAccount): BackupAccount {
  const remoteNewer = backupFreshnessMs(remote) > backupFreshnessMs(local);
  const fresh = remoteNewer ? remote : local;
  const older = remoteNewer ? local : remote;
  const secret: SecretPayload = { ...older.secret, ...fresh.secret };
  if (older.secret.login || fresh.secret.login) {
    secret.login = { ...(older.secret.login ?? {}), ...(fresh.secret.login ?? {}) } as LoginSecret;
  }
  const merged: BackupAccount = { ...fresh, id: local.id, secret };
  if (local.spaceId) merged.spaceId = local.spaceId;
  else if (fresh.spaceId) merged.spaceId = fresh.spaceId;
  else delete merged.spaceId;
  const localLabel = local.label?.trim();
  const freshLabel = fresh.label?.trim();
  merged.label = localLabel ? local.label : freshLabel ? fresh.label : older.label ?? '';
  const localNote = local.note?.trim();
  const freshNote = fresh.note?.trim();
  merged.note = localNote ? local.note : freshNote ? fresh.note : older.note ?? '';
  const createdLocal = backupTimeMs(local.createdAt);
  const createdRemote = backupTimeMs(remote.createdAt);
  if (createdLocal && createdRemote) merged.createdAt = createdLocal <= createdRemote ? local.createdAt : remote.createdAt;
  merged.hasRefreshToken = !!secret.refreshToken || fresh.hasRefreshToken;
  merged.loginEnabled = !!secret.login;
  merged.totpEnabled = !!secret.login?.totpSecret;
  for (const key of [
    'sourcePath',
    'email',
    'name',
    'accountId',
    'planType',
    'userId',
    'tokenExpiresAt',
    'lastRefreshedAt',
    'statusMessage',
    'lastSyncedAt'
  ] as const) {
    if (!merged[key] && older[key]) (merged as unknown as Record<string, unknown>)[key] = older[key];
  }
  if (!merged.quota && older.quota) merged.quota = older.quota;
  if (!merged.subscription && older.subscription) merged.subscription = older.subscription;
  if (!merged.resetCredits && older.resetCredits) merged.resetCredits = older.resetCredits;
  return syncBackupLoginFlags(merged);
}

/**
 * Merges local and cloud backup payloads into one deduplicated snapshot:
 * accounts are matched by accountId / email (or API key fingerprint / id); duplicates keep the newer credential
 * (by lastRefreshedAt / tokenExpiresAt / updatedAt / createdAt) while preserving login material missing on that side.
 * Local account order, ids, labels/notes (when set) and settings win; cloud-only accounts are appended.
 */
export function mergeBackupPayloads(
  local: BackupPayload,
  remote: BackupPayload | null | undefined,
  now: Date = new Date()
): { payload: BackupPayload; stats: BackupMergeStats } {
  const merged = local.accounts.map(cloneBackupAccount);
  const keyIndex = new Map<string, number>();
  const register = (index: number, keys: string[]): void => {
    for (const key of keys) if (!keyIndex.has(key)) keyIndex.set(key, index);
  };
  merged.forEach((account, index) => register(index, backupIdentityKeys(account)));
  let addedFromCloud = 0;
  let updatedFromCloud = 0;
  if (remote) {
    for (const entry of remote.accounts) {
      const keys = backupIdentityKeys(entry);
      let index: number | undefined;
      for (const key of keys) {
        const hit = keyIndex.get(key);
        if (hit !== undefined) {
          index = hit;
          break;
        }
      }
      if (index === undefined) {
        merged.push(cloneBackupAccount(entry));
        index = merged.length - 1;
        addedFromCloud += 1;
      } else {
        merged[index] = mergeBackupAccount(merged[index], entry);
        updatedFromCloud += 1;
      }
      register(index, keys);
    }
  }
  const payload: BackupPayload = {
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    accounts: merged
  };
  if (local.appVersion) payload.appVersion = local.appVersion;
  if (local.settings) payload.settings = local.settings;
  const stats: BackupMergeStats = {
    merged: Boolean(remote),
    cloudAccounts: remote?.accounts.length ?? 0,
    addedFromCloud,
    updatedFromCloud,
    total: merged.length
  };
  return { payload, stats };
}

/** Async variant of encryptBackup: scrypt runs on the libuv thread pool to keep the main thread responsive. */
export async function encryptBackupAsync(payload: BackupPayload, passphrase: string, now: Date = new Date()): Promise<string> {
  assertBackupPassphrase(passphrase);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKeyAsync(passphrase, salt, { N: KDF_N, r: KDF_R, p: KDF_P, keyLen: KEY_LEN });
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(AAD);
    const plain = Buffer.from(JSON.stringify(payload), 'utf8');
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    plain.fill(0);
    const envelope: BackupEnvelope = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: payload.exportedAt || now.toISOString(),
      kdf: { name: 'scrypt', salt: salt.toString('base64'), N: KDF_N, r: KDF_R, p: KDF_P, keyLen: KEY_LEN },
      cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: tag.toString('base64') },
      data: data.toString('base64')
    };
    data.fill(0);
    return JSON.stringify(envelope, null, 2);
  } finally {
    key.fill(0);
  }
}

/** Async variant of decryptBackup used by cloud sync and restore so KDF work stays off the main thread. */
export async function decryptBackupAsync(text: string, passphrase: string): Promise<BackupPayload> {
  assertBackupPassphrase(passphrase);
  if (typeof text !== 'string' || !text.trim()) throw new VaultValidationError('备份文件为空。');
  if (Buffer.byteLength(text, 'utf8') > MAX_BACKUP_BYTES) throw new VaultValidationError('备份文件过大。');
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new VaultValidationError('备份文件格式无效。');
  }
  if (!isRecord(raw) || raw.format !== BACKUP_FORMAT) throw new VaultValidationError('不是 CodexVault 备份文件。');
  if (raw.version !== BACKUP_VERSION) throw new VaultValidationError('备份文件版本不受支持。');
  if (!isRecord(raw.kdf) || raw.kdf.name !== 'scrypt' || !isRecord(raw.cipher) || raw.cipher.name !== 'aes-256-gcm') {
    throw new VaultValidationError('备份文件格式无效。');
  }
  let salt: Buffer;
  let iv: Buffer;
  let tag: Buffer;
  let data: Buffer;
  try {
    salt = Buffer.from(String(raw.kdf.salt ?? ''), 'base64');
    iv = Buffer.from(String(raw.cipher.iv ?? ''), 'base64');
    tag = Buffer.from(String(raw.cipher.tag ?? ''), 'base64');
    data = Buffer.from(String(raw.data ?? ''), 'base64');
  } catch {
    throw new VaultValidationError('备份文件格式无效。');
  }
  if (iv.length !== 12 || tag.length !== 16 || salt.length < 8 || !data.length) {
    throw new VaultValidationError('备份文件格式无效。');
  }
  let key: Buffer;
  try {
    key = await deriveKeyAsync(passphrase, salt, {
      N: Number(raw.kdf.N),
      r: Number(raw.kdf.r),
      p: Number(raw.kdf.p),
      keyLen: Number(raw.kdf.keyLen)
    });
  } catch (err) {
    if (err instanceof VaultValidationError) throw err;
    throw new VaultValidationError('备份文件参数无效。');
  }
  let plain: string;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw new VaultValidationError('备份密码错误或文件已损坏。');
  } finally {
    key.fill(0);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(plain) as unknown;
  } catch {
    throw new VaultValidationError('备份文件内容损坏。');
  }
  if (!isRecord(payload) || payload.version !== BACKUP_VERSION || !Array.isArray(payload.accounts)) {
    throw new VaultValidationError('备份文件内容无效。');
  }
  if (payload.accounts.length > MAX_ACCOUNTS) throw new VaultValidationError('备份文件包含过多账户。');
  const accounts = payload.accounts.map((item) => sanitizeAccount(item));
  const result: BackupPayload = {
    version: BACKUP_VERSION,
    exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : new Date().toISOString(),
    accounts
  };
  if (typeof payload.appVersion === 'string') result.appVersion = payload.appVersion;
  const settings = sanitizeSettings(payload.settings);
  if (settings) result.settings = settings;
  return result;
}

/** Async SHA-256 via WebCrypto (libuv/thread pool) used for backup integrity checks. */
export async function sha256HexAsync(data: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data as unknown as BufferSource);
  return Buffer.from(digest).toString('hex');
}

/** Data checks run before uploading and after uploading a cloud backup. */
export function verifyBackupPayload(payload: BackupPayload, checkedAt: string = new Date().toISOString()): BackupCheckReport {
  const items: BackupCheckItem[] = [];
  const accounts = payload.accounts;
  items.push({
    id: 'accounts',
    label: '账户数量',
    status: accounts.length > 0 ? 'pass' : 'fail',
    detail: accounts.length > 0 ? '共 ' + accounts.length + ' 个账户' : '没有可备份的账户'
  });
  const missing: string[] = [];
  const inconsistentLogin: string[] = [];
  const noRefresh: string[] = [];
  let loginCount = 0;
  let totpCount = 0;
  for (const account of accounts) {
    const name = account.label?.trim() || account.email || account.id;
    const hasSecret = Boolean(account.secret.accessToken || account.secret.apiKey || account.secret.login);
    if (!hasSecret) missing.push(name);
    if (account.secret.login) loginCount += 1;
    if (account.secret.login?.totpSecret) totpCount += 1;
    if ((account.loginEnabled && !account.secret.login) || (account.totpEnabled && !account.secret.login?.totpSecret)) {
      inconsistentLogin.push(name);
    }
    if (account.authMode === 'oauth' && !account.secret.refreshToken) noRefresh.push(name);
  }
  items.push({
    id: 'credentials',
    label: '凭证完整性',
    status: missing.length ? 'fail' : 'pass',
    detail: missing.length ? '缺少凭证：' + missing.slice(0, 3).join('、') + (missing.length > 3 ? ' 等' : '') : '全部账户凭证字段完整'
  });
  items.push({
    id: 'login',
    label: '登录信息',
    status: inconsistentLogin.length ? 'warn' : 'pass',
    detail: inconsistentLogin.length
      ? inconsistentLogin.length + ' 个账户的登录标记与凭证不一致，将在备份时按实际凭证自动修正'
      : loginCount > 0
        ? loginCount + ' 个账户含登录信息，' + totpCount + ' 个含 2FA'
        : '未保存登录信息（仅令牌/API Key）'
  });
  const seen = new Map<string, string>();
  const duplicates: string[] = [];
  for (const account of accounts) {
    const keys = backupIdentityKeys(account);
    const hit = keys.map((key) => seen.get(key)).find(Boolean);
    if (hit) duplicates.push(account.label?.trim() || account.email || account.id);
    else for (const key of keys) seen.set(key, account.id);
  }
  items.push({
    id: 'duplicates',
    label: '重复账户',
    status: duplicates.length ? 'warn' : 'pass',
    detail: duplicates.length ? '发现 ' + duplicates.length + ' 个重复账户，云端合并时将自动去重' : '未发现重复账户'
  });
  items.push({
    id: 'refresh',
    label: '令牌续期',
    status: noRefresh.length ? 'warn' : 'pass',
    detail: noRefresh.length ? noRefresh.length + ' 个 OAuth 账户无刷新令牌，过期后需重新登录' : 'OAuth 账户均含刷新令牌'
  });
  items.push({
    id: 'settings',
    label: '设置偏好',
    status: payload.settings ? 'pass' : 'warn',
    detail: payload.settings ? '已包含界面与刷新偏好' : '备份中未包含设置偏好'
  });
  return { ok: items.every((item) => item.status !== 'fail'), checkedAt, items };
}
