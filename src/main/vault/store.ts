import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_SETTINGS } from '../../shared/constants';
import { isLowQuota } from '../../shared/format';
import type {
  AccountSource,
  AccountStatus,
  AccountView,
  AuthMode,
  LoginSecret,
  QuotaSnapshot,
  ResetCreditsSnapshot,
  ResumePoint,
  Settings,
  SubscriptionSnapshot,
  TotpAlgorithm
} from '../../shared/types';
import { VaultCryptoError, type CryptoProvider } from './crypto-types';
import type { SecretPayload } from './credential';

export class VaultValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultValidationError';
  }
}

export interface StoredAccount {
  id: string;
  spaceId?: string;
  label: string;
  note: string;
  source: AccountSource;
  sourcePath?: string;
  authMode: AuthMode;
  createdAt: string;
  updatedAt: string;
  email?: string;
  name?: string;
  accountId?: string;
  planType?: string;
  userId?: string;
  tokenHint: string;
  tokenExpiresAt?: string;
  hasRefreshToken: boolean;
  lastRefreshedAt?: string;
  /** True when a login-type credential (email/password/2FA) is stored in credential.enc. */
  loginEnabled?: boolean;
  totpEnabled?: boolean;
  /** Credential ciphertext. Loaded from spaces/<spaceId>/credential.enc and never written to vault.json. */
  secretCipher: string;
  status: AccountStatus;
  statusCode?: 'auth' | 'network' | 'unsupported' | 'unknown';
  statusMessage?: string;
  lastSyncedAt?: string;
  quota?: QuotaSnapshot;
  subscription?: SubscriptionSnapshot;
  resetCredits?: ResetCreditsSnapshot;
}

export interface StoredVault {
  version: 1;
  accounts: StoredAccount[];
  settings: Settings;
  activeAccountId?: string;
  resumePoint?: ResumePoint;
}

export interface VaultStoreOptions {
  filePath: string;
  crypto: CryptoProvider;
  now?: () => Date;
  spacesDir?: string;
}

const VALID_INTERVALS = new Set([0, 1, 5, 15, 30]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function writePrivateFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, content, { encoding: 'utf8', mode: 0o600 });
  try {
    await fs.rename(tmp, filePath);
  } catch {
    await fs.rm(filePath, { force: true });
    await fs.rename(tmp, filePath);
  }
  try {
    await fs.chmod(filePath, 0o600);
  } catch {
    // chmod is best-effort on Windows.
  }
}

export function parseLoginSecret(value: unknown): LoginSecret | undefined {
  if (!isRecord(value)) return undefined;
  const email = typeof value.email === 'string' ? value.email.trim() : '';
  const password = typeof value.password === 'string' ? value.password : '';
  if (!email || !password) return undefined;
  const login: LoginSecret = { email, password };
  if (typeof value.totpSecret === 'string' && value.totpSecret) login.totpSecret = value.totpSecret;
  if (typeof value.totpDigits === 'number' && Number.isFinite(value.totpDigits)) login.totpDigits = value.totpDigits;
  if (typeof value.totpPeriod === 'number' && Number.isFinite(value.totpPeriod)) login.totpPeriod = value.totpPeriod;
  if (value.totpAlgorithm === 'sha1' || value.totpAlgorithm === 'sha256' || value.totpAlgorithm === 'sha512') {
    login.totpAlgorithm = value.totpAlgorithm as TotpAlgorithm;
  }
  if (typeof value.addedAt === 'string' && value.addedAt) login.addedAt = value.addedAt;
  return login;
}

/** True when stored OAuth material is known to require a fresh sign-in rather than a retry. */
export function accountNeedsRelogin(account: Pick<StoredAccount, 'authMode' | 'status' | 'statusCode'>): boolean {
  if (account.authMode !== 'oauth') return false;
  return account.status === 'reauth' || (account.status === 'error' && account.statusCode === 'auth');
}

export class VaultStore {
  private readonly filePath: string;
  private readonly spacesDir: string;
  private readonly crypto: CryptoProvider;
  private readonly now: () => Date;
  private data: StoredVault;
  private activeAccountId?: string;
  private resumePoint?: ResumePoint;
  private writeChain: Promise<void> = Promise.resolve();
  public loadWarning?: string;

  constructor(options: VaultStoreOptions) {
    this.filePath = options.filePath;
    this.spacesDir = options.spacesDir ?? join(dirname(options.filePath), 'spaces');
    this.crypto = options.crypto;
    this.now = options.now ?? (() => new Date());
    this.data = { version: 1, accounts: [], settings: { ...DEFAULT_SETTINGS } };
  }

  getFilePath(): string {
    return this.filePath;
  }

  getSpacesRoot(): string {
    return this.spacesDir;
  }

  getSpaceDir(spaceId: string): string {
    return join(this.spacesDir, spaceId);
  }

  private credentialPath(spaceId: string): string {
    return join(this.spacesDir, spaceId, 'credential.enc');
  }

  private spaceMetaPath(spaceId: string): string {
    return join(this.spacesDir, spaceId, 'space.json');
  }

  async load(): Promise<void> {
    this.loadWarning = undefined;
    let text: string;
    try {
      text = await fs.readFile(this.filePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.data = { version: 1, accounts: [], settings: { ...DEFAULT_SETTINGS } };
        this.activeAccountId = undefined;
        this.resumePoint = undefined;
        return;
      }
      throw err;
    }

    try {
      const parsed = JSON.parse(text) as unknown;
      this.data = this.normalizeVault(parsed);
    } catch {
      const backup = `${this.filePath}.corrupt-${Date.now()}.bak`;
      try {
        await fs.copyFile(this.filePath, backup);
        this.loadWarning = `本机数据文件损坏，已备份为 ${backup}，并启用新的空保险库。`;
      } catch {
        this.loadWarning = '本机数据文件损坏，且备份失败；已启用新的空保险库。';
      }
      this.data = { version: 1, accounts: [], settings: { ...DEFAULT_SETTINGS } };
      this.activeAccountId = undefined;
      this.resumePoint = undefined;
    }

    await this.rehydrateSpaces();
  }

  private async rehydrateSpaces(): Promise<void> {
    for (const account of this.data.accounts) {
      if (!account.spaceId) account.spaceId = this.newSpaceId();
      let credential: string | undefined;
      try {
        credential = (await fs.readFile(this.credentialPath(account.spaceId), 'utf8')).trim();
      } catch {
        credential = undefined;
      }
      if (!credential && account.secretCipher) {
        // Migrate legacy inline ciphertext into the per-account space folder.
        credential = account.secretCipher;
        await this.writeCredential(account.spaceId, credential).catch(() => undefined);
      }
      account.secretCipher = credential ?? '';
      await this.writeSpaceMeta(account).catch(() => undefined);
    }
    if (this.activeAccountId && !this.data.accounts.some((account) => account.id === this.activeAccountId)) {
      this.activeAccountId = undefined;
    }
    if (this.resumePoint && !this.data.accounts.some((account) => account.id === this.resumePoint?.toAccountId)) {
      this.resumePoint = undefined;
    }
  }

  private normalizeVault(value: unknown): StoredVault {
    if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.accounts)) {
      throw new Error('Unsupported vault format');
    }
    const accounts: StoredAccount[] = [];
    const seenSpaces = new Set<string>();
    for (const raw of value.accounts) {
      if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) continue;
      const rawCipher = typeof raw.secretCipher === 'string' ? raw.secretCipher : '';
      const rawSpace = typeof raw.spaceId === 'string' && raw.spaceId.trim() ? raw.spaceId.trim() : undefined;
      if (!rawCipher && !rawSpace) continue;
      const nowIso = this.nowIso();
      let spaceId = rawSpace;
      if (!spaceId || seenSpaces.has(spaceId)) {
        spaceId = `SP-${randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase()}`;
        while (seenSpaces.has(spaceId)) {
          spaceId = `SP-${randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase()}`;
        }
      }
      seenSpaces.add(spaceId);
      const account: StoredAccount = {
        id: raw.id,
        spaceId,
        label: typeof raw.label === 'string' ? raw.label : '',
        note: typeof raw.note === 'string' ? raw.note : '',
        source: ['local', 'manual', 'file', 'login'].includes(raw.source as string) ? (raw.source as AccountSource) : 'manual',
        authMode: raw.authMode === 'api_key' ? 'api_key' : 'oauth',
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso,
        tokenHint: typeof raw.tokenHint === 'string' ? raw.tokenHint : '••••',
        hasRefreshToken: raw.hasRefreshToken === true,
        secretCipher: rawCipher,
        status: ['idle', 'ok', 'error', 'reauth'].includes(raw.status as string) ? (raw.status as AccountStatus) : 'idle'
      };
      for (const key of ['sourcePath', 'email', 'name', 'accountId', 'planType', 'userId', 'tokenExpiresAt', 'lastRefreshedAt', 'statusMessage', 'lastSyncedAt'] as const) {
        if (typeof raw[key] === 'string' && raw[key]) (account as unknown as Record<string, unknown>)[key] = raw[key];
      }
      if (['auth', 'network', 'unsupported', 'unknown'].includes(raw.statusCode as string)) {
        account.statusCode = raw.statusCode as StoredAccount['statusCode'];
      }
      if (raw.loginEnabled === true) account.loginEnabled = true;
      if (raw.totpEnabled === true) account.totpEnabled = true;
      if (isRecord(raw.quota)) account.quota = raw.quota as unknown as QuotaSnapshot;
      if (isRecord(raw.subscription)) account.subscription = raw.subscription as unknown as SubscriptionSnapshot;
      if (isRecord(raw.resetCredits)) account.resetCredits = raw.resetCredits as unknown as ResetCreditsSnapshot;
      accounts.push(account);
    }
    const vault: StoredVault = {
      version: 1,
      accounts,
      settings: this.coerceSettings(isRecord(value.settings) ? (value.settings as Partial<Settings>) : {})
    };
    this.activeAccountId =
      typeof value.activeAccountId === 'string' && accounts.some((account) => account.id === value.activeAccountId)
        ? (value.activeAccountId as string)
        : undefined;
    this.resumePoint =
      isRecord(value.resumePoint) &&
      typeof value.resumePoint.id === 'string' &&
      typeof value.resumePoint.toAccountId === 'string' &&
      typeof value.resumePoint.prompt === 'string' &&
      isRecord(value.resumePoint.task)
        ? (value.resumePoint as unknown as ResumePoint)
        : undefined;
    return vault;
  }

  private coerceSettings(input: Partial<Settings>): Settings {
    const settings: Settings = { ...DEFAULT_SETTINGS };
    if (input && typeof input === 'object') {
      if (typeof input.refreshIntervalMin === 'number' && VALID_INTERVALS.has(input.refreshIntervalMin)) {
        settings.refreshIntervalMin = input.refreshIntervalMin as Settings['refreshIntervalMin'];
      }
      if (typeof input.launchAtLogin === 'boolean') settings.launchAtLogin = input.launchAtLogin;
      if (typeof input.closeToTray === 'boolean') settings.closeToTray = input.closeToTray;
      if (typeof input.lowQuotaNotify === 'boolean') settings.lowQuotaNotify = input.lowQuotaNotify;
      if (typeof input.lowQuotaThreshold === 'number' && Number.isFinite(input.lowQuotaThreshold)) {
        settings.lowQuotaThreshold = Math.min(50, Math.max(5, Math.round(input.lowQuotaThreshold)));
      }
      if (typeof input.autoSwitchOnLowQuota === 'boolean') settings.autoSwitchOnLowQuota = input.autoSwitchOnLowQuota;
      if (typeof input.autoSwitchThreshold === 'number' && Number.isFinite(input.autoSwitchThreshold)) {
        settings.autoSwitchThreshold = Math.min(30, Math.max(5, Math.round(input.autoSwitchThreshold)));
      }
      if (typeof input.autoRenewTokens === 'boolean') settings.autoRenewTokens = input.autoRenewTokens;
      if (typeof input.autoCheckSubscription === 'boolean') settings.autoCheckSubscription = input.autoCheckSubscription;
      if (typeof input.autoRepairCodexNetwork === 'boolean') settings.autoRepairCodexNetwork = input.autoRepairCodexNetwork;
      if (typeof input.autoRestartProxy === 'boolean') settings.autoRestartProxy = input.autoRestartProxy;
      if (typeof input.codexGlobalProxyEnv === 'boolean') settings.codexGlobalProxyEnv = input.codexGlobalProxyEnv;
      if (input.theme === 'system' || input.theme === 'light' || input.theme === 'dark') settings.theme = input.theme;
    }
    return settings;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private serialize(): string {
    const accounts = this.data.accounts.map((account) => {
      const copy: Record<string, unknown> = { ...account };
      delete copy.secretCipher;
      return copy;
    });
    const payload: Record<string, unknown> = {
      version: 1,
      accounts,
      settings: this.data.settings
    };
    if (this.activeAccountId) payload.activeAccountId = this.activeAccountId;
    if (this.resumePoint) payload.resumePoint = this.resumePoint;
    return JSON.stringify(payload, null, 2);
  }

  private async persist(): Promise<void> {
    const payload = this.serialize();
    const task = async (): Promise<void> => {
      await writePrivateFile(this.filePath, payload);
    };
    this.writeChain = this.writeChain.then(task, task);
    await this.writeChain;
  }

  async flush(): Promise<void> {
    await this.writeChain.catch(() => undefined);
  }

  private newSpaceId(): string {
    const used = new Set((this.data?.accounts ?? []).map((account) => account.spaceId).filter(Boolean));
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const id = `SP-${randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase()}`;
      if (!used.has(id)) return id;
    }
    return `SP-${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  }

  private async writeCredential(spaceId: string, cipher: string): Promise<void> {
    await writePrivateFile(this.credentialPath(spaceId), cipher);
  }

  private async writeSpaceMeta(account: StoredAccount): Promise<void> {
    if (!account.spaceId) return;
    const meta = {
      spaceId: account.spaceId,
      accountId: account.accountId ?? null,
      email: account.email ?? null,
      name: account.name ?? null,
      label: account.label,
      source: account.source,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
      isolation: {
        credential: 'encrypted-per-space',
        cache: 'per-account',
        history: 'shared'
      }
    };
    await writePrivateFile(this.spaceMetaPath(account.spaceId), JSON.stringify(meta, null, 2) + '\n');
  }

  getSettings(): Settings {
    return { ...this.data.settings };
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    if (!isRecord(patch)) throw new VaultValidationError('设置内容无效。');
    const next = { ...this.data.settings };
    if (patch.refreshIntervalMin !== undefined) {
      if (typeof patch.refreshIntervalMin !== 'number' || !VALID_INTERVALS.has(patch.refreshIntervalMin)) {
        throw new VaultValidationError('自动刷新间隔无效。');
      }
      next.refreshIntervalMin = patch.refreshIntervalMin as Settings['refreshIntervalMin'];
    }
    if (patch.launchAtLogin !== undefined) {
      if (typeof patch.launchAtLogin !== 'boolean') throw new VaultValidationError('开机启动设置无效。');
      next.launchAtLogin = patch.launchAtLogin;
    }
    if (patch.closeToTray !== undefined) {
      if (typeof patch.closeToTray !== 'boolean') throw new VaultValidationError('托盘设置无效。');
      next.closeToTray = patch.closeToTray;
    }
    if (patch.lowQuotaNotify !== undefined) {
      if (typeof patch.lowQuotaNotify !== 'boolean') throw new VaultValidationError('额度提醒设置无效。');
      next.lowQuotaNotify = patch.lowQuotaNotify;
    }
    if (patch.lowQuotaThreshold !== undefined) {
      if (typeof patch.lowQuotaThreshold !== 'number' || !Number.isFinite(patch.lowQuotaThreshold)) {
        throw new VaultValidationError('低额度阈值无效。');
      }
      next.lowQuotaThreshold = Math.min(50, Math.max(5, Math.round(patch.lowQuotaThreshold)));
    }
    if (patch.autoSwitchOnLowQuota !== undefined) {
      if (typeof patch.autoSwitchOnLowQuota !== 'boolean') throw new VaultValidationError('自动切换设置无效。');
      next.autoSwitchOnLowQuota = patch.autoSwitchOnLowQuota;
    }
    if (patch.autoSwitchThreshold !== undefined) {
      if (typeof patch.autoSwitchThreshold !== 'number' || !Number.isFinite(patch.autoSwitchThreshold)) {
        throw new VaultValidationError('自动切换阈值无效。');
      }
      next.autoSwitchThreshold = Math.min(30, Math.max(5, Math.round(patch.autoSwitchThreshold)));
    }
    if (patch.autoRepairCodexNetwork !== undefined) {
      if (typeof patch.autoRepairCodexNetwork !== 'boolean') throw new VaultValidationError('自动修复连接设置无效。');
      next.autoRepairCodexNetwork = patch.autoRepairCodexNetwork;
    }
    if (patch.autoRestartProxy !== undefined) {
      if (typeof patch.autoRestartProxy !== 'boolean') throw new VaultValidationError('自动重启代理设置无效。');
      next.autoRestartProxy = patch.autoRestartProxy;
    }
    if (patch.codexGlobalProxyEnv !== undefined) {
      if (typeof patch.codexGlobalProxyEnv !== 'boolean') throw new VaultValidationError('全局代理环境设置无效。');
      next.codexGlobalProxyEnv = patch.codexGlobalProxyEnv;
    }
    if (patch.theme !== undefined) {
      if (patch.theme !== 'system' && patch.theme !== 'light' && patch.theme !== 'dark') {
        throw new VaultValidationError('外观设置无效。');
      }
      next.theme = patch.theme;
    }
    this.data.settings = next;
    await this.persist();
    return this.getSettings();
  }

  getActiveAccountId(): string | undefined {
    return this.activeAccountId;
  }

  async setActiveAccountId(accountId: string | undefined): Promise<void> {
    if (accountId !== undefined && !this.data.accounts.some((account) => account.id === accountId)) {
      throw new VaultValidationError('账户不存在或已被移除。');
    }
    if (this.activeAccountId === accountId) return;
    this.activeAccountId = accountId;
    await this.persist();
  }

  getResumePoint(): ResumePoint | undefined {
    return this.resumePoint ? { ...this.resumePoint, task: { ...this.resumePoint.task } } : undefined;
  }

  async setResumePoint(resumePoint: ResumePoint | undefined): Promise<void> {
    this.resumePoint = resumePoint ? { ...resumePoint, task: { ...resumePoint.task } } : undefined;
    await this.persist();
  }

  listAccounts(): StoredAccount[] {
    return this.data.accounts.map((account) => ({ ...account }));
  }

  getAccount(id: string): StoredAccount | undefined {
    const found = this.data.accounts.find((account) => account.id === id);
    return found ? { ...found } : undefined;
  }

  async saveAccount(account: StoredAccount): Promise<StoredAccount> {
    if (!account.secretCipher) throw new VaultValidationError('缺少加密凭证，无法保存账户。');
    const index = this.data.accounts.findIndex((item) => item.id === account.id);
    const spaceId = account.spaceId ?? this.newSpaceId();
    const copy: StoredAccount = { ...account, spaceId, updatedAt: this.nowIso() };
    await this.writeCredential(spaceId, copy.secretCipher);
    await this.writeSpaceMeta(copy);
    if (index >= 0) this.data.accounts[index] = copy;
    else this.data.accounts.push(copy);
    await this.persist();
    return { ...copy };
  }

  async updateAccount(id: string, patch: Partial<StoredAccount>): Promise<StoredAccount> {
    const index = this.data.accounts.findIndex((item) => item.id === id);
    if (index < 0) throw new VaultValidationError('账户不存在或已被移除。');
    const existing = this.data.accounts[index];
    const next: StoredAccount = {
      ...existing,
      ...patch,
      id,
      spaceId: existing.spaceId ?? this.newSpaceId(),
      updatedAt: this.nowIso()
    };
    if (patch.secretCipher !== undefined) {
      await this.writeCredential(next.spaceId as string, next.secretCipher);
    }
    await this.writeSpaceMeta(next);
    this.data.accounts[index] = next;
    await this.persist();
    return { ...next };
  }

  async removeAccount(id: string): Promise<boolean> {
    const existing = this.data.accounts.find((account) => account.id === id);
    if (!existing) return false;
    this.data.accounts = this.data.accounts.filter((account) => account.id !== id);
    if (this.activeAccountId === id) this.activeAccountId = undefined;
    if (this.resumePoint && (this.resumePoint.toAccountId === id || this.resumePoint.fromAccountId === id)) {
      this.resumePoint = undefined;
    }
    await this.persist();
    if (existing.spaceId) {
      await fs.rm(this.getSpaceDir(existing.spaceId), { recursive: true, force: true }).catch(() => undefined);
    }
    return true;
  }

  encryptText(plain: string): string {
    if (!this.crypto.isAvailable()) {
      throw new VaultCryptoError('系统安全存储当前不可用，CodexVault 不会以明文保存凭证。');
    }
    const encrypted = this.crypto.encrypt(plain);
    if (!encrypted) throw new VaultCryptoError('凭证加密失败。');
    return encrypted;
  }

  encryptSecret(payload: SecretPayload): string {
    return this.encryptText(JSON.stringify(payload));
  }

  decryptText(cipher: string): string {
    try {
      return this.crypto.decrypt(cipher);
    } catch (err) {
      if (err instanceof VaultCryptoError) throw err;
      throw new VaultCryptoError('无法解密本机保存的数据。');
    }
  }

  decryptSecret(account: StoredAccount): SecretPayload {
    if (!account.secretCipher) {
      throw new VaultCryptoError('未找到该账户的加密凭证，请重新添加或同步该账户。');
    }
    let plain: string;
    try {
      plain = this.crypto.decrypt(account.secretCipher);
    } catch (err) {
      if (err instanceof VaultCryptoError) throw err;
      throw new VaultCryptoError('无法解密本机凭证。系统密钥环境可能已变化，请重新添加该账户。');
    }
    try {
      const parsed = JSON.parse(plain) as unknown;
      if (!isRecord(parsed)) throw new Error('Invalid secret payload');
      const payload: SecretPayload = {};
      for (const key of ['accessToken', 'refreshToken', 'idToken', 'accountId', 'apiKey'] as const) {
        if (typeof parsed[key] === 'string' && parsed[key]) payload[key] = parsed[key] as string;
      }
      const login = parseLoginSecret(parsed.login);
      if (login) payload.login = login;
      if (!payload.accessToken && !payload.apiKey && !payload.login) throw new Error('Missing credential material');
      return payload;
    } catch {
      throw new VaultCryptoError('凭证密文格式异常，请重新添加该账户。');
    }
  }

  toView(account: StoredAccount, threshold: number): AccountView {
    const view: AccountView = {
      id: account.id,
      spaceId: account.spaceId ?? 'SP-UNSET',
      label: account.label,
      note: account.note,
      source: account.source,
      authMode: account.authMode,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
      tokenHint: account.tokenHint,
      hasRefreshToken: account.hasRefreshToken,
      status: account.status,
      lowQuota: account.authMode === 'oauth' && isLowQuota(account.quota, threshold),
      stale: (account.status === 'reauth' || account.status === 'error') && !!(account.quota || account.subscription),
      needsRelogin: accountNeedsRelogin(account),
      hasLoginSecret: account.loginEnabled === true,
      totpEnabled: account.totpEnabled === true
    };
    if (account.sourcePath) view.sourcePath = account.sourcePath;
    if (account.email) view.email = account.email;
    if (account.name) view.name = account.name;
    if (account.accountId) view.accountId = account.accountId;
    if (account.planType) view.planType = account.planType;
    if (account.tokenExpiresAt) view.tokenExpiresAt = account.tokenExpiresAt;
    if (account.lastRefreshedAt) view.lastRefreshedAt = account.lastRefreshedAt;
    if (account.statusCode) view.statusCode = account.statusCode;
    if (account.statusMessage) view.statusMessage = account.statusMessage;
    if (account.lastSyncedAt) view.lastSyncedAt = account.lastSyncedAt;
    if (account.quota) view.quota = account.quota;
    if (account.subscription) view.subscription = account.subscription;
    if (account.resetCredits) view.resetCredits = account.resetCredits;
    return view;
  }
}
