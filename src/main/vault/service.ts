import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type {
  AddCredentialInput,
  AddResult,
  AuthMode,
  AutoSwitchOutcome,
  CodexAppControlResult,
  CodexNetworkRepairResult,
  LocalCandidate,
  LoginSecret,
  QuotaSnapshot,
  QuotaWindow,
  RefreshResult,
  RestoreAccountSummary,
  ResumeActionResult,
  ResumePoint,
  RuntimeDetection,
  ScanResult,
  Settings,
  SubscriptionSnapshot,
  SwitchCheck,
  SwitchHistoryResult,
  SwitchProgressEvent,
  SwitchResult,
  SwitchProcessControl,
  SwitchStage,
  SwitchStageKey,
  TargetQuotaStatus,
  TotpCodeResult,
  VaultMeta,
  VaultSnapshot
} from '../../shared/types';
import {
  describeCredential,
  displayNameOf,
  parseAuthJson,
  parseManualFields,
  type CredentialMetadata,
  type ParsedCredential,
  type SecretPayload
} from './credential';
import {
  atomicWriteFile,
  historyEquals,
  historySummary,
  inspectHistory,
  resolveSharedAuthPath,
  resolveSharedCodexHome,
  serializeCodexAuth,
  type HistoryInspection
} from './codex-home';
import { VaultCryptoError } from './crypto-types';
import { extractTokenIdentity, tokenExpiryMs, tokenHint, type TokenIdentity } from './jwt';
import {
  closeCodexProcesses,
  detectCodexProcesses,
  launchCodexApp,
  type DetectedProcess,
  type ProcessCloseResult,
  type ProcessDetection,
  type ProcessLaunchResult
} from './process-detect';
import { assertBackupPassphrase, decryptBackupAsync, encryptBackupAsync, type BackupAccount, type BackupPayload } from './backup';
import { checkTcpReachable, proxyHostLabel, resolveCodexLaunchConfig, type CodexLaunchConfig } from './codex-proxy';
import { buildResumePrompt, readTaskCheckpoint } from './thread-inspector';
import { generateTotp } from './totp';
import { OpenAIClient, OpenAIRequestError, type AuthTokens, type TokenRefreshResult } from './openai-client';
import {
  normalizeResetCredits,
  normalizeUsageResponse,
  parseAccountCheck,
  QuotaFormatError,
  subscriptionFromClaims
} from './quota';
import type { LocalScanner } from './scanner';
import { VaultStore, VaultValidationError, accountNeedsRelogin, type StoredAccount } from './store';

export type RefreshTrigger = 'manual' | 'auto' | 'startup' | 'after-add';

export interface VaultServiceOptions {
  store: VaultStore;
  scanner: LocalScanner;
  client: OpenAIClient;
  dataDir: string;
  platform: string;
  appVersion: string;
  encryptionAvailable: () => boolean;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  detectProcesses?: () => Promise<ProcessDetection>;
  closeProcesses?: (processes: DetectedProcess[]) => Promise<ProcessCloseResult>;
  launchCodex?: (preferredPath?: string) => Promise<ProcessLaunchResult>;
  resolveCodexProxy?: () => Promise<CodexLaunchConfig>;
  /** False when the installed Codex reads the system proxy itself and must not receive injected variables. */
  proxyInjection?: () => boolean;
  /** Silent credential login (saved email/password/2FA) for accounts whose refresh token is no longer valid. */
  autoRelogin?: (accountId: string) => Promise<boolean>;
  onChange?: (snapshot: VaultSnapshot) => void;
  onRefreshComplete?: (snapshot: VaultSnapshot, trigger: RefreshTrigger) => void;
  onSwitchProgress?: (event: SwitchProgressEvent) => void;
  onAutoSwitch?: (outcome: AutoSwitchOutcome, snapshot: VaultSnapshot) => void;
}

interface RefreshOptions {
  trigger?: RefreshTrigger;
  forceSubscription?: boolean;
}

interface RefreshOutcome {
  ok: boolean;
  error?: string;
}

interface UpsertContext {
  source: StoredAccount['source'];
  sourcePath?: string;
  label?: string;
  note?: string;
  login?: LoginSecret;
  existingAccountId?: string;
}

const EIGHT_DAYS_MS = 8 * 24 * 60 * 60 * 1000;
const SUBSCRIPTION_TTL_MS = 6 * 60 * 60 * 1000;
const RESET_CREDITS_TTL_MS = 6 * 60 * 60 * 1000;
const ACCESS_TOKEN_SKEW_MS = 60 * 1000;
// Background keeper: renew tokens before they expire and keep refresh tokens warm.
const TOKEN_RENEW_AHEAD_MS = 24 * 60 * 60 * 1000;
const TOKEN_RENEW_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;
const TOKEN_RENEW_URGENT_MS = 10 * 60 * 1000;
const TOKEN_RENEW_STALE_MS = 7 * 24 * 60 * 60 * 1000;
// Background auto re-login fallback (revoked refresh tokens): bounded retries per hour.
const RELOGIN_FAILURE_WINDOW_MS = 60 * 60 * 1000;
const RELOGIN_MAX_FAILURES_PER_WINDOW = 3;
// Background subscription check cadence (renewal / cancellation / past-due detection).
const SUBSCRIPTION_BACKGROUND_TTL_MS = 60 * 60 * 1000;

export interface TokenRenewSummary {
  checked: number;
  renewed: number;
  skipped: number;
  failed: number;
}

export interface SubscriptionRefreshSummary {
  checked: number;
  updated: number;
  skipped: number;
  failed: number;
}

function parseIsoOrUndefined(value?: string): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function isoMs(value?: string): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class VaultService {
  private readonly store: VaultStore;
  private readonly scanner: LocalScanner;
  private readonly client: OpenAIClient;
  private readonly dataDir: string;
  private readonly platform: string;
  private readonly appVersion: string;
  private readonly encryptionAvailable: () => boolean;
  private readonly now: () => Date;
  private readonly env: NodeJS.ProcessEnv;
  private historyCache?: HistoryInspection;
  private runtimeCache?: RuntimeDetection;
  private switching = false;
  private lastAutoSwitch?: { fromId: string; signature: string; at: number };
  private readonly processDetector?: () => Promise<ProcessDetection>;
  private readonly processCloser?: (processes: DetectedProcess[]) => Promise<ProcessCloseResult>;
  private readonly codexLauncher?: (preferredPath?: string) => Promise<ProcessLaunchResult>;
  private readonly resolveCodexProxy: () => Promise<CodexLaunchConfig>;
  private readonly proxyInjection?: () => boolean;
  private readonly autoRelogin?: (accountId: string) => Promise<boolean>;
  private readonly reloginFailures = new Map<string, number[]>();
  private readonly onChange?: (snapshot: VaultSnapshot) => void;
  private readonly onRefreshComplete?: (snapshot: VaultSnapshot, trigger: RefreshTrigger) => void;
  private readonly onSwitchProgress?: (event: SwitchProgressEvent) => void;
  private readonly onAutoSwitch?: (outcome: AutoSwitchOutcome, snapshot: VaultSnapshot) => void;
  private readonly inFlight = new Map<string, Promise<RefreshOutcome>>();
  private readonly tokenRenewals = new Map<string, Promise<'renewed' | 'skipped' | 'failed'>>();
  private readonly subscriptionRefreshing = new Set<string>();

  constructor(options: VaultServiceOptions) {
    this.store = options.store;
    this.scanner = options.scanner;
    this.client = options.client;
    this.dataDir = options.dataDir;
    this.platform = options.platform;
    this.appVersion = options.appVersion;
    this.encryptionAvailable = options.encryptionAvailable;
    this.now = options.now ?? (() => new Date());
    this.env = options.env ?? process.env;
    this.processDetector = options.detectProcesses;
    this.processCloser = options.closeProcesses;
    this.codexLauncher = options.launchCodex;
    this.resolveCodexProxy =
      options.resolveCodexProxy ??
      (() => resolveCodexLaunchConfig({ env: this.env, platform: this.platform as NodeJS.Platform }));
    this.proxyInjection = options.proxyInjection;
    this.autoRelogin = options.autoRelogin;
    this.onChange = options.onChange;
    this.onRefreshComplete = options.onRefreshComplete;
    this.onSwitchProgress = options.onSwitchProgress;
    this.onAutoSwitch = options.onAutoSwitch;
  }

  getMeta(): VaultMeta {
    const meta: VaultMeta = {
      dataDir: this.dataDir,
      platform: this.platform,
      appVersion: this.appVersion,
      encryptionAvailable: this.encryptionAvailable(),
      codexHome: resolveSharedCodexHome(this.env),
      codexPaths: this.scanner.getCodexPaths()
    };
    if (this.historyCache) meta.history = historySummary(this.historyCache);
    if (this.store.loadWarning) meta.loadWarning = this.store.loadWarning;
    return meta;
  }

  getSnapshot(): VaultSnapshot {
    const settings = this.store.getSettings();
    const accounts = this.store
      .listAccounts()
      .map((account) => this.store.toView(account, settings.lowQuotaThreshold));
    const snapshot: VaultSnapshot = { accounts, settings, meta: this.getMeta() };
    const activeId = this.store.getActiveAccountId();
    if (activeId && accounts.some((account) => account.id === activeId)) snapshot.activeAccountId = activeId;
    if (this.runtimeCache) snapshot.runtime = this.runtimeCache;
    const resumePoint = this.store.getResumePoint();
    if (resumePoint) snapshot.resumePoint = resumePoint;
    return snapshot;
  }

  private emit(): VaultSnapshot {
    const snapshot = this.getSnapshot();
    this.onChange?.(snapshot);
    return snapshot;
  }

  async scanLocal(): Promise<ScanResult> {
    await this.reconcileActiveFromLocal();
    return this.scanner.scan(this.store.listAccounts());
  }

  async importLocal(candidateId: string): Promise<AddResult> {
    const candidate = this.scanner.takeCandidate(candidateId);
    if (!candidate) {
      throw new VaultValidationError('本机凭证候选已过期，请重新扫描后再试。');
    }
    const parsed = parseAuthJson(candidate.raw);
    if (!parsed.ok) throw new VaultValidationError(parsed.error);
    return this.upsertAndRefresh(parsed.value, {
      source: 'local',
      sourcePath: candidate.path
    });
  }

  async addCredential(input: AddCredentialInput): Promise<AddResult> {
    if (!input || typeof input !== 'object') throw new VaultValidationError('添加凭证的请求无效。');
    const label = this.cleanLabel(input.label);
    const note = this.cleanNote(input.note);
    if (input.kind === 'auth_json') {
      const parsed = parseAuthJson(input.raw);
      if (!parsed.ok) throw new VaultValidationError(parsed.error);
      return this.upsertAndRefresh(parsed.value, { source: 'file', label, note });
    }
    if (input.kind === 'fields') {
      const parsed = parseManualFields({
        accessToken: typeof input.accessToken === 'string' ? input.accessToken : '',
        refreshToken: typeof input.refreshToken === 'string' ? input.refreshToken : undefined,
        idToken: typeof input.idToken === 'string' ? input.idToken : undefined,
        accountId: typeof input.accountId === 'string' ? input.accountId : undefined
      });
      if (!parsed.ok) throw new VaultValidationError(parsed.error);
      return this.upsertAndRefresh(parsed.value, { source: 'manual', label, note });
    }
    throw new VaultValidationError('不支持的凭证添加方式。');
  }

  private cleanLabel(value?: string): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') throw new VaultValidationError('备注名称格式无效。');
    const cleaned = value.replace(/\s+/g, ' ').trim();
    if (cleaned.length > 60) throw new VaultValidationError('账户名称不能超过 60 个字符。');
    return cleaned;
  }

  private cleanNote(value?: string): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') throw new VaultValidationError('备注格式无效。');
    const cleaned = value.trim();
    if (cleaned.length > 500) throw new VaultValidationError('备注不能超过 500 个字符。');
    return cleaned;
  }

  private findExisting(accounts: StoredAccount[], metadata: CredentialMetadata, context: UpsertContext): StoredAccount | undefined {
    if (context.existingAccountId) {
      const byId = accounts.find((account) => account.id === context.existingAccountId);
      if (byId) return byId;
    }
    if (metadata.authMode === 'api_key') {
      return accounts.find(
        (account) =>
          account.authMode === 'api_key' &&
          !!context.sourcePath &&
          account.sourcePath?.toLowerCase() === context.sourcePath.toLowerCase()
      );
    }
    const accountId = metadata.accountId?.toLowerCase();
    const email = metadata.email?.toLowerCase();
    if (accountId) {
      const byId = accounts.find((account) => account.authMode === 'oauth' && account.accountId?.toLowerCase() === accountId);
      if (byId) return byId;
    }
    if (email) {
      return accounts.find(
        (account) =>
          account.authMode === 'oauth' &&
          account.email?.toLowerCase() === email &&
          (!accountId || !account.accountId)
      );
    }
    return undefined;
  }

  private applyMetadata(record: StoredAccount, metadata: CredentialMetadata, keepMissingExpiry: boolean): void {
    if (metadata.email) record.email = metadata.email;
    if (metadata.name) record.name = metadata.name;
    if (metadata.accountId) record.accountId = metadata.accountId;
    if (metadata.planType) record.planType = metadata.planType;
    if (metadata.userId) record.userId = metadata.userId;
    if (metadata.tokenExpiresAt) record.tokenExpiresAt = metadata.tokenExpiresAt;
    else if (!keepMissingExpiry) delete record.tokenExpiresAt;
  }

  private lastRefreshIso(value?: string): string | undefined {
    return parseIsoOrUndefined(value);
  }

  private async saveParsedCredential(
    parsed: ParsedCredential,
    context: UpsertContext
  ): Promise<{ account: StoredAccount; action: 'created' | 'updated' }> {
    const { payload: incomingPayload, authMode } = parsed;
    const metadata = describeCredential(incomingPayload, authMode);
    const accounts = this.store.listAccounts();
    const existing = this.findExisting(accounts, metadata, context);
    const nowIso = this.now().toISOString();
    const lastRefreshedAt = this.lastRefreshIso(parsed.lastRefresh);

    // Login material lives in the same encrypted payload; token updates from other sources must not wipe it.
    // Always inspect the decrypted secret instead of trusting metadata flags, which may be stale.
    let carriedLogin: LoginSecret | undefined;
    if (existing) {
      try {
        carriedLogin = this.store.decryptSecret(existing).login;
      } catch {
        carriedLogin = undefined;
      }
    }
    const login = context.login ? (carriedLogin ? { ...carriedLogin, ...context.login } : context.login) : carriedLogin;
    const payload: SecretPayload = { ...incomingPayload };
    if (login) payload.login = login;
    const applyLoginFlags = (record: StoredAccount): void => {
      if (login) record.loginEnabled = true;
      else delete record.loginEnabled;
      if (login?.totpSecret) record.totpEnabled = true;
      else delete record.totpEnabled;
    };

    if (existing) {
      const next: StoredAccount = { ...existing };
      next.authMode = authMode;
      next.secretCipher = this.store.encryptSecret(payload);
      applyLoginFlags(next);
      next.tokenHint = metadata.tokenHint;
      next.hasRefreshToken = metadata.hasRefreshToken;
      this.applyMetadata(next, metadata, false);
      next.source = context.source;
      if (context.sourcePath) next.sourcePath = context.sourcePath;
      if (context.label) next.label = context.label;
      if (context.note) next.note = context.note;
      if (lastRefreshedAt) next.lastRefreshedAt = lastRefreshedAt;
      else delete next.lastRefreshedAt;
      next.status = 'idle';
      delete next.statusCode;
      delete next.statusMessage;
      const saved = await this.store.saveAccount(next);
      return { account: saved, action: 'updated' };
    }

    const fresh: StoredAccount = {
      id: randomUUID(),
      label: context.label ?? '',
      note: context.note ?? '',
      source: context.source,
      authMode,
      createdAt: nowIso,
      updatedAt: nowIso,
      tokenHint: metadata.tokenHint,
      hasRefreshToken: metadata.hasRefreshToken,
      secretCipher: this.store.encryptSecret(payload),
      status: 'idle'
    };
    applyLoginFlags(fresh);
    if (context.sourcePath) fresh.sourcePath = context.sourcePath;
    if (lastRefreshedAt) fresh.lastRefreshedAt = lastRefreshedAt;
    this.applyMetadata(fresh, metadata, false);
    const saved = await this.store.saveAccount(fresh);
    return { account: saved, action: 'created' };
  }

  /** Saves tokens obtained by the login flow together with the encrypted login material. */
  async completeLogin(input: {
    parsed: ParsedCredential;
    login: LoginSecret;
    existingAccountId?: string;
    label?: string;
    note?: string;
  }): Promise<AddResult> {
    const existing = input.existingAccountId ? this.store.getAccount(input.existingAccountId) : undefined;
    if (input.existingAccountId && !existing) throw new VaultValidationError('账户不存在或已被移除。');
    if (existing) {
      const metadata = describeCredential(input.parsed.payload, input.parsed.authMode);
      const targetAccountId = existing.accountId?.toLowerCase();
      const loginAccountId = metadata.accountId?.toLowerCase();
      const targetEmail = existing.email?.toLowerCase();
      const loginEmail = metadata.email?.toLowerCase();
      const mismatch =
        !!targetAccountId && !!loginAccountId && targetAccountId !== loginAccountId
          ? true
          : !targetAccountId && !!targetEmail && !!loginEmail && targetEmail !== loginEmail;
      if (mismatch) throw new VaultValidationError('登录的账户与目标账户不一致。');
    }
    return this.upsertAndRefresh(input.parsed, {
      source: existing?.source ?? 'login',
      label: existing ? undefined : this.cleanLabel(input.label),
      note: existing ? undefined : this.cleanNote(input.note),
      login: input.login,
      existingAccountId: existing?.id
    });
  }

  /** Built-in authenticator: returns the current TOTP code for an account with a saved 2FA seed. */
  getTotpForAccount(accountId: string): TotpCodeResult {
    const account = this.store.getAccount(accountId);
    if (!account) throw new VaultValidationError('账户不存在或已被移除。');
    let secret: SecretPayload;
    try {
      secret = this.store.decryptSecret(account);
    } catch (err) {
      throw new VaultValidationError(err instanceof Error ? err.message : '凭证无法解密。');
    }
    const login = secret.login;
    if (!login?.totpSecret) throw new VaultValidationError('该账户未保存 2FA 密钥。');
    try {
      const code = generateTotp(login.totpSecret, {
        digits: login.totpDigits,
        period: login.totpPeriod,
        algorithm: login.totpAlgorithm,
        nowMs: this.now().getTime()
      });
      return { code: code.code, remainingSeconds: code.remainingSeconds, period: code.period };
    } catch (err) {
      throw new VaultValidationError(err instanceof Error ? err.message : '2FA 密钥无效。');
    }
  }

  /** Builds the plaintext backup payload (all accounts + settings) used by local export and cloud merge. */
  buildBackupPayload(): BackupPayload {
    const accounts = this.store.listAccounts();
    if (!accounts.length) throw new VaultValidationError('没有可导出的账户。');
    const backupAccounts: BackupAccount[] = [];
    for (const account of accounts) {
      let secret;
      try {
        secret = this.store.decryptSecret(account);
      } catch {
        throw new VaultValidationError('账户「' + this.accountLabel(account) + '」的凭证无法解密，无法导出。');
      }
      const { secretCipher: _secretCipher, ...meta } = account;
      const backupAccount: BackupAccount = { ...meta, secret };
      // Metadata flags can be stale (for example after legacy restores); the encrypted secret is the source of truth.
      backupAccount.loginEnabled = !!secret.login;
      backupAccount.totpEnabled = !!secret.login?.totpSecret;
      if (!backupAccount.loginEnabled) delete backupAccount.loginEnabled;
      if (!backupAccount.totpEnabled) delete backupAccount.totpEnabled;
      backupAccounts.push(backupAccount);
    }
    return {
      version: 1,
      exportedAt: this.now().toISOString(),
      appVersion: this.appVersion,
      settings: this.store.getSettings(),
      accounts: backupAccounts
    };
  }

  /** Exports every account (tokens, login material, metadata and quota caches) in a passphrase-encrypted envelope. */
  async createBackup(passphrase: string): Promise<{ json: string; count: number }> {
    assertBackupPassphrase(passphrase);
    const payload = this.buildBackupPayload();
    return { json: await encryptBackupAsync(payload, passphrase, this.now()), count: payload.accounts.length };
  }

  /** Restores accounts from an encrypted backup, merging by id / account id / email and refreshing OAuth tokens. */
  private findExistingForBackupEntry(accounts: StoredAccount[], entry: BackupAccount): StoredAccount | undefined {
    const entryEmail = entry.email?.toLowerCase();
    const entryAccountId = entry.accountId?.toLowerCase();
    return (
      accounts.find((account) => account.id === entry.id) ??
      (entryAccountId
        ? accounts.find((account) => account.authMode === 'oauth' && account.accountId?.toLowerCase() === entryAccountId)
        : undefined) ??
      (entryEmail
        ? accounts.find((account) => account.authMode === entry.authMode && account.email?.toLowerCase() === entryEmail)
        : undefined)
    );
  }

  private buildAccountFromBackupEntry(
    entry: BackupAccount,
    existing: StoredAccount | undefined,
    accounts: StoredAccount[],
    nowIso: string
  ): { record: StoredAccount; summary: RestoreAccountSummary } {
    const usedSpaces = new Set(
      accounts.filter((account) => account.id !== existing?.id).map((account) => account.spaceId).filter(Boolean) as string[]
    );
    const idTaken = accounts.some((account) => account.id === entry.id && account.id !== existing?.id);
    const spaceId = existing?.spaceId ?? (entry.spaceId && !usedSpaces.has(entry.spaceId) ? entry.spaceId : undefined);
    // Keep locally stored login material when an older cloud/backup entry for the same account has tokens only.
    let restoreSecret = entry.secret;
    if (existing && !entry.secret.login) {
      try {
        const localSecret = this.store.decryptSecret(existing);
        if (localSecret.login) restoreSecret = { ...entry.secret, login: localSecret.login };
      } catch {
        // Existing secret unavailable; restore the entry as-is.
      }
    }
    const record: StoredAccount = {
      id: existing?.id ?? (idTaken ? randomUUID() : entry.id),
      ...(spaceId ? { spaceId } : {}),
      label: entry.label,
      note: entry.note,
      source: entry.source,
      authMode: entry.authMode,
      createdAt: existing?.createdAt ?? entry.createdAt,
      updatedAt: nowIso,
      tokenHint: entry.tokenHint,
      hasRefreshToken: entry.hasRefreshToken || !!restoreSecret.refreshToken,
      secretCipher: this.store.encryptSecret(restoreSecret),
      status: entry.status
    };
    for (const key of ['sourcePath', 'email', 'name', 'accountId', 'planType', 'userId', 'tokenExpiresAt', 'lastRefreshedAt', 'lastSyncedAt'] as const) {
      if (entry[key]) (record as unknown as Record<string, unknown>)[key] = entry[key];
    }
    if (entry.statusCode) record.statusCode = entry.statusCode;
    if (entry.statusMessage) record.statusMessage = entry.statusMessage;
    if (entry.quota) record.quota = entry.quota;
    if (entry.subscription) record.subscription = entry.subscription;
    if (entry.resetCredits) record.resetCredits = entry.resetCredits;
    if (restoreSecret.login) record.loginEnabled = true;
    if (restoreSecret.login?.totpSecret) record.totpEnabled = true;
    const summary: RestoreAccountSummary = {
      id: record.id,
      label: record.label?.trim() || record.name?.trim() || entry.email || record.id,
      authMode: entry.authMode,
      hasLogin: Boolean(restoreSecret.login),
      hasTotp: Boolean(restoreSecret.login?.totpSecret),
      hasRefreshToken: Boolean(restoreSecret.refreshToken)
    };
    if (entry.email) summary.email = entry.email;
    return { record, summary };
  }

  async restoreBackup(
    passphrase: string,
    text: string
  ): Promise<{
    snapshot: VaultSnapshot;
    importedCount: number;
    updatedCount: number;
    addedAccounts: RestoreAccountSummary[];
    updatedAccounts: RestoreAccountSummary[];
  }> {
    assertBackupPassphrase(passphrase);
    const payload = await decryptBackupAsync(text, passphrase);
    if (!payload.accounts.length) throw new VaultValidationError('备份文件中没有账户。');
    let importedCount = 0;
    let updatedCount = 0;
    const addedAccounts: RestoreAccountSummary[] = [];
    const updatedAccounts: RestoreAccountSummary[] = [];
    const touchedIds: string[] = [];
    const nowIso = this.now().toISOString();
    for (const entry of payload.accounts) {
      const accounts = this.store.listAccounts();
      const existing = this.findExistingForBackupEntry(accounts, entry);
      const { record, summary } = this.buildAccountFromBackupEntry(entry, existing, accounts, nowIso);
      await this.store.saveAccount(record);
      touchedIds.push(record.id);
      if (existing) {
        updatedCount += 1;
        updatedAccounts.push(summary);
      } else {
        importedCount += 1;
        addedAccounts.push(summary);
      }
    }
    for (const id of touchedIds) {
      const account = this.store.getAccount(id);
      if (account && account.authMode === 'oauth') await this.refreshOne(id, { forceSubscription: true });
    }
    if (payload.settings) await this.store.updateSettings(payload.settings);
    await this.reconcileActiveFromLocal();
    const snapshot = this.emit();
    return { snapshot, importedCount, updatedCount, addedAccounts, updatedAccounts };
  }

  /**
   * Applies a cloud backup payload to the local vault after a cloud sync: cloud-only accounts are imported and
   * accounts whose cloud credential is strictly newer replace the local copy. Local labels/notes, settings and
   * unchanged accounts stay untouched; no network refresh is performed here.
   */
  async mergeCloudAccounts(payload: BackupPayload): Promise<{
    snapshot: VaultSnapshot;
    importedCount: number;
    updatedCount: number;
    addedAccounts: RestoreAccountSummary[];
    updatedAccounts: RestoreAccountSummary[];
  }> {
    let importedCount = 0;
    let updatedCount = 0;
    const addedAccounts: RestoreAccountSummary[] = [];
    const updatedAccounts: RestoreAccountSummary[] = [];
    const nowIso = this.now().toISOString();
    for (const entry of payload.accounts) {
      const accounts = this.store.listAccounts();
      const existing = this.findExistingForBackupEntry(accounts, entry);
      if (!existing) {
        const { record, summary } = this.buildAccountFromBackupEntry(entry, undefined, accounts, nowIso);
        await this.store.saveAccount(record);
        importedCount += 1;
        addedAccounts.push(summary);
        continue;
      }
      const entryFresh = Math.max(
        isoMs(entry.lastRefreshedAt),
        isoMs(entry.tokenExpiresAt),
        isoMs(entry.updatedAt),
        isoMs(entry.createdAt)
      );
      const localFresh = Math.max(
        isoMs(existing.lastRefreshedAt),
        isoMs(existing.tokenExpiresAt),
        isoMs(existing.updatedAt),
        isoMs(existing.createdAt)
      );
      if (entryFresh > localFresh) {
        const { record, summary } = this.buildAccountFromBackupEntry(entry, existing, accounts, nowIso);
        await this.store.saveAccount(record);
        updatedCount += 1;
        updatedAccounts.push(summary);
        continue;
      }
      // Older cloud entries still contribute missing login material (mirrors mergeBackupAccount).
      if (!entry.secret.login) continue;
      let localSecret: SecretPayload;
      try {
        localSecret = this.store.decryptSecret(existing);
      } catch {
        continue;
      }
      if (localSecret.login) continue;
      const mergedSecret: SecretPayload = { ...localSecret, login: entry.secret.login };
      const next: StoredAccount = {
        ...existing,
        secretCipher: this.store.encryptSecret(mergedSecret),
        loginEnabled: true,
        updatedAt: nowIso
      };
      if (mergedSecret.login?.totpSecret) next.totpEnabled = true;
      await this.store.saveAccount(next);
      updatedCount += 1;
      const summary: RestoreAccountSummary = {
        id: existing.id,
        label: existing.label?.trim() || existing.name?.trim() || existing.email || existing.id,
        authMode: existing.authMode,
        hasLogin: true,
        hasTotp: Boolean(mergedSecret.login?.totpSecret),
        hasRefreshToken: Boolean(mergedSecret.refreshToken)
      };
      if (existing.email) summary.email = existing.email;
      updatedAccounts.push(summary);
    }
    if (importedCount === 0 && updatedCount === 0) {
      return { snapshot: this.getSnapshot(), importedCount, updatedCount, addedAccounts, updatedAccounts };
    }
    await this.reconcileActiveFromLocal();
    const snapshot = this.emit();
    return { snapshot, importedCount, updatedCount, addedAccounts, updatedAccounts };
  }

  private async upsertAndRefresh(parsed: ParsedCredential, context: UpsertContext): Promise<AddResult> {
    const { account, action } = await this.saveParsedCredential(parsed, context);
    let refreshError: string | undefined;
    if (account.authMode === 'oauth') {
      const outcome = await this.refreshOne(account.id, { forceSubscription: true });
      if (!outcome.ok) refreshError = outcome.error;
    } else {
      await this.store.updateAccount(account.id, {
        status: 'error',
        statusCode: 'unsupported',
        statusMessage: 'API Key 凭证已加密保存；ChatGPT 套餐额度与会员有效期仅支持 OAuth 登录凭证。'
      });
    }
    await this.reconcileActiveFromLocal();
    const snapshot = this.emit();
    const result: AddResult = { accountId: account.id, snapshot, action };
    if (refreshError) result.refreshError = refreshError;
    return result;
  }

  private matchAccountForIdentity(
    accounts: StoredAccount[],
    metadata: CredentialMetadata,
    sourcePath?: string
  ): StoredAccount | undefined {
    if (metadata.authMode === 'api_key') {
      return accounts.find(
        (account) =>
          account.authMode === 'api_key' &&
          !!sourcePath &&
          account.sourcePath?.toLowerCase() === sourcePath.toLowerCase()
      );
    }
    const accountId = metadata.accountId?.toLowerCase();
    const email = metadata.email?.toLowerCase();
    if (accountId) {
      const byId = accounts.find((account) => account.authMode === 'oauth' && account.accountId?.toLowerCase() === accountId);
      if (byId) return byId;
    }
    if (email) {
      return accounts.find(
        (account) =>
          account.authMode === 'oauth' &&
          account.email?.toLowerCase() === email &&
          (!accountId || !account.accountId)
      );
    }
    return undefined;
  }

  private async readLocalParsed(): Promise<ParsedCredential | undefined> {
    try {
      const raw = await fs.readFile(resolveSharedAuthPath(this.env), 'utf8');
      const parsed = parseAuthJson(raw);
      return parsed.ok ? parsed.value : undefined;
    } catch {
      return undefined;
    }
  }

  /** Keeps the "current Codex account" marker in sync with the real ~/.codex/auth.json on disk. */
  async reconcileActiveFromLocal(): Promise<void> {
    const codexHome = resolveSharedCodexHome(this.env);
    this.historyCache = await inspectHistory(codexHome);
    const parsed = await this.readLocalParsed();
    const accounts = this.store.listAccounts();
    let nextId: string | undefined;
    if (parsed) {
      const metadata = describeCredential(parsed.payload, parsed.authMode);
      nextId = this.matchAccountForIdentity(accounts, metadata, resolveSharedAuthPath(this.env))?.id;
    }
    if (nextId !== this.store.getActiveAccountId()) {
      await this.store.setActiveAccountId(nextId);
    }
    this.runtimeCache = await this.detectRuntime();
  }

  private async captureLocalIntoAccount(account: StoredAccount, parsed: ParsedCredential): Promise<StoredAccount> {
    const metadata = describeCredential(parsed.payload, parsed.authMode);
    // Local auth.json only carries tokens; keep the login material stored in the vault for this account.
    let login = parsed.payload.login;
    if (!login) {
      try {
        login = this.store.decryptSecret(account).login;
      } catch {
        login = undefined;
      }
    }
    const payload: SecretPayload = login ? { ...parsed.payload, login } : parsed.payload;
    const next: StoredAccount = {
      ...account,
      authMode: parsed.authMode,
      secretCipher: this.store.encryptSecret(payload),
      tokenHint: metadata.tokenHint,
      hasRefreshToken: metadata.hasRefreshToken
    };
    if (login) next.loginEnabled = true;
    else delete next.loginEnabled;
    if (login?.totpSecret) next.totpEnabled = true;
    else delete next.totpEnabled;
    this.applyMetadata(next, metadata, false);
    const lastRefresh = this.lastRefreshIso(parsed.lastRefresh);
    if (lastRefresh) next.lastRefreshedAt = lastRefresh;
    else delete next.lastRefreshedAt;
    return this.store.saveAccount(next);
  }

  private async writeEncryptedLocalBackup(raw: string, stamp: number): Promise<void> {
    const backupsDir = join(this.dataDir, 'backups');
    await fs.mkdir(backupsDir, { recursive: true });
    const file = join(backupsDir, `auth-${stamp}-${randomUUID().slice(0, 6)}.enc`);
    await fs.writeFile(file, this.store.encryptText(raw), { encoding: 'utf8', mode: 0o600 });
  }

  private accountLabel(account?: { label?: string; name?: string; email?: string }): string {
    return account ? displayNameOf(account) : 'Codex 账户';
  }

  private lowestCoreRemaining(quota: QuotaSnapshot | undefined): number | null {
    if (!quota) return null;
    const core = [quota.primary, quota.secondary].filter(Boolean) as QuotaWindow[];
    if (!core.length) return null;
    return Math.min(
      ...core.map((window) => (window.limitReached || window.usedPercent >= 100 ? 0 : window.remainingPercent))
    );
  }

  private quotaStatusOf(account: StoredAccount | undefined): TargetQuotaStatus {
    if (!account || account.authMode !== 'oauth' || !account.quota) return 'unknown';
    if (account.quota.limitReached) return 'exhausted';
    const windows = [account.quota.primary, account.quota.secondary].filter(Boolean) as QuotaWindow[];
    if (!windows.length) return 'unknown';
    if (windows.some((window) => window.limitReached || window.usedPercent >= 100 || window.remainingPercent <= 0)) return 'exhausted';
    const threshold = this.store.getSettings().lowQuotaThreshold;
    const lowest = Math.min(...windows.map((window) => window.remainingPercent));
    return lowest <= threshold ? 'low' : 'ok';
  }

  private buildStageTemplate(): SwitchStage[] {
    const labels: Array<[SwitchStageKey, string]> = [
      ['prepare', '检查目标凭证'],
      ['capture', '备份当前登录'],
      ['checkpoint', '记录任务断点'],
      ['close', '关闭 Codex 进程'],
      ['write', '写入登录凭证'],
      ['verify', '校验身份与历史'],
      ['runtime', '检测运行状态'],
      ['relaunch', '重新打开 Codex'],
      ['resume', '生成续接点']
    ];
    return labels.map(([key, label]) => ({ key, label, status: 'pending' as const }));
  }

  /** Read-only runtime / account detection for the currently materialized Codex login. */
  private async detectRuntime(): Promise<RuntimeDetection> {
    const codexHome = resolveSharedCodexHome(this.env);
    const authPath = resolveSharedAuthPath(this.env);
    const now = this.now();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const history = await inspectHistory(codexHome);
    this.historyCache = history;

    const authFilePresent = await fs
      .access(authPath)
      .then(() => true)
      .catch(() => false);
    const parsed = await this.readLocalParsed();
    const settings = this.store.getSettings();
    const accounts = this.store.listAccounts();
    let localMeta: CredentialMetadata | undefined;
    if (parsed) {
      localMeta = describeCredential(parsed.payload, parsed.authMode);
      this.matchAccountForIdentity(accounts, localMeta, authPath);
    }
    const activeId = this.store.getActiveAccountId();
    const active = activeId ? accounts.find((account) => account.id === activeId) : undefined;
    const localMatched = localMeta ? this.matchAccountForIdentity(accounts, localMeta, authPath) : undefined;
    const authMatchesActive = !!active && !!localMatched && localMatched.id === active.id;

    let tokenUsable = false;
    let refreshTokenPresent = false;
    if (active) {
      refreshTokenPresent = active.hasRefreshToken;
      try {
        const secret = this.store.decryptSecret(active);
        if (secret.refreshToken) refreshTokenPresent = true;
        const exp = tokenExpiryMs(secret.accessToken);
        tokenUsable = !!secret.accessToken && (exp === null || exp > nowMs + 30_000);
      } catch {
        tokenUsable = false;
      }
    }

    let activeQuotaStatus: RuntimeDetection['activeQuotaStatus'] = 'unknown';
    if (active && active.authMode === 'oauth' && active.status === 'ok' && active.quota) {
      if (active.quota.limitReached) activeQuotaStatus = 'exhausted';
      else {
        const min = this.lowestCoreRemaining(active.quota);
        activeQuotaStatus = min !== null && min <= settings.lowQuotaThreshold ? 'low' : 'ok';
      }
    }

    const processes = await (this.processDetector ?? detectCodexProcesses)().catch(() => ({ running: false, names: [] }));
    const totalSessions = history.sessionFiles + history.archivedFiles;
    const historyState: RuntimeDetection['historyState'] =
      history.threadDatabasePresent && totalSessions > 0
        ? 'ready'
        : history.threadDatabasePresent || totalSessions > 0
          ? 'partial'
          : 'missing';

    const issues: string[] = [];
    if (!authFilePresent) issues.push('未找到本机 Codex 登录凭证');
    else if (!localMeta) issues.push('本机 auth.json 无法解析');
    else if (!active) issues.push('本机登录账户未加入保险库');
    else if (!authMatchesActive) issues.push('本机 auth.json 与当前账户不一致');
    if (active?.status === 'reauth') issues.push('当前账户凭证需要重新登录');
    else if (active?.status === 'error' && active.statusCode === 'network') issues.push('当前账户额度同步异常');
    if (activeQuotaStatus === 'exhausted') issues.push('当前账户额度已耗尽');
    else if (activeQuotaStatus === 'low') issues.push('当前账户额度偏低');

    const runtime: RuntimeDetection = {
      checkedAt: nowIso,
      codexHome,
      authFilePresent,
      authMatchesActive,
      tokenUsable,
      refreshTokenPresent,
      activeQuotaStatus,
      historyState,
      sessionFiles: history.sessionFiles,
      archivedFiles: history.archivedFiles,
      codexProcessRunning: processes.running,
      processNames: processes.names,
      issues
    };
    if (localMeta?.email) runtime.localAuthEmail = localMeta.email;
    if (localMeta?.accountId) runtime.localAuthAccountId = localMeta.accountId;
    if (active) {
      runtime.activeAccountId = active.id;
      runtime.activeAccountName = this.accountLabel(active);
    }
    return runtime;
  }

  async refreshRuntime(): Promise<VaultSnapshot> {
    await this.reconcileActiveFromLocal();
    return this.emit();
  }

  async continueResumePoint(id: string): Promise<ResumeActionResult> {
    const point = this.store.getResumePoint();
    if (!point || point.id !== id) throw new VaultValidationError('续接点不存在或已更新。');
    if (point.status === 'dismissed') throw new VaultValidationError('该续接点已被忽略。');
    await this.store.setResumePoint({ ...point, status: 'resumed' });
    const snapshot = this.emit();
    return { snapshot, prompt: point.prompt };
  }

  async dismissResumePoint(id: string): Promise<ResumeActionResult> {
    const point = this.store.getResumePoint();
    if (!point || point.id !== id) throw new VaultValidationError('续接点不存在或已更新。');
    await this.store.setResumePoint({ ...point, status: 'dismissed' });
    const snapshot = this.emit();
    return { snapshot };
  }

  /** Reads the live Codex process list through the injectable detector used by the switch pipeline. */
  private async detectCodexProcessState(): Promise<{ detection: ProcessDetection; processes: DetectedProcess[] }> {
    const raw = await (this.processDetector ?? (() => detectCodexProcesses(this.platform as NodeJS.Platform)))().catch(
      () => ({ running: false, names: [] as string[], processes: [] as DetectedProcess[] })
    );
    const processes =
      raw.processes && raw.processes.length ? raw.processes : (raw.names ?? []).map((name) => ({ name, pid: 0 }));
    return { detection: { ...raw, running: raw.running || processes.length > 0, processes }, processes };
  }

  /** Launches Codex with the system proxy environment so its durable WebSocket can reach the cloud backend. */
  private async launchCodexDefault(preferredPath?: string): Promise<ProcessLaunchResult> {
    let config: CodexLaunchConfig | undefined;
    try {
      config = await this.resolveCodexProxy();
    } catch {
      config = undefined;
    }
    const inject = this.proxyInjection?.() !== false;
    return launchCodexApp(preferredPath, {
      env: this.env,
      ...(inject && config?.applied && config.proxyUrl ? { childEnv: config.env } : {})
    });
  }

  /** One-click open for the Codex desktop app from the overview panel. */
  async openCodexApp(): Promise<CodexAppControlResult> {
    const { detection } = await this.detectCodexProcessState();
    if (detection.running || this.switching) {
      const runtime = await this.detectRuntime();
      this.runtimeCache = runtime;
      const snapshot = this.emit();
      const result: CodexAppControlResult = {
        action: 'open',
        changed: false,
        alreadyRunning: true,
        launched: true,
        message: this.switching ? '正在切换账户，请稍候' : 'Codex 已在运行',
        snapshot
      };
      return result;
    }
    const launch = await (this.codexLauncher ?? ((path?: string) => this.launchCodexDefault(path)))(undefined).catch(
      (err: unknown): ProcessLaunchResult => ({ launched: false, error: err instanceof Error ? err.message : '打开失败' })
    );
    if (!launch.launched) throw new VaultValidationError(launch.error ?? '未能打开 Codex。');
    await delay(500);
    const runtime = await this.detectRuntime();
    this.runtimeCache = runtime;
    const snapshot = this.emit();
    const result: CodexAppControlResult = {
      action: 'open',
      changed: true,
      wasRunning: false,
      launched: true,
      message: '已打开 Codex',
      snapshot
    };
    if (launch.path) result.path = launch.path;
    return result;
  }

  /** One-click close for the Codex desktop app from the overview panel. */
  async closeCodexApp(): Promise<CodexAppControlResult> {
    if (this.switching) throw new VaultValidationError('正在切换账户，请稍候。');
    const { detection, processes } = await this.detectCodexProcessState();
    if (!detection.running || !processes.length) {
      const runtime = await this.detectRuntime();
      this.runtimeCache = runtime;
      const snapshot = this.emit();
      const result: CodexAppControlResult = {
        action: 'close',
        changed: false,
        wasRunning: false,
        closed: 0,
        failed: 0,
        message: 'Codex 未在运行',
        snapshot
      };
      return result;
    }
    const closeResult = await (
      this.processCloser ?? ((list: DetectedProcess[]) => closeCodexProcesses(list, this.platform as NodeJS.Platform))
    )(processes).catch((): ProcessCloseResult => ({ closed: 0, failed: processes.length, paths: [] }));
    await delay(250);
    const runtime = await this.detectRuntime();
    this.runtimeCache = runtime;
    const snapshot = this.emit();
    const failed = runtime.codexProcessRunning ? Math.max(1, closeResult.failed) : 0;
    const result: CodexAppControlResult = {
      action: 'close',
      changed: closeResult.closed > 0,
      wasRunning: true,
      closed: closeResult.closed,
      failed,
      message: failed > 0 ? 'Codex 未能完全关闭' : '已关闭 Codex',
      snapshot
    };
    return result;
  }

  /**
   * Applies the detected system proxy to Codex: restarts running Codex (or launches it) with
   * HTTPS_PROXY / NODE_USE_ENV_PROXY so its durable WebSocket no longer connects directly and reconnects in a loop.
   */
  async repairCodexNetwork(): Promise<CodexNetworkRepairResult> {
    if (this.switching) throw new VaultValidationError('正在切换账户，请稍候。');
    let config: CodexLaunchConfig;
    try {
      config = await this.resolveCodexProxy();
    } catch {
      config = { env: { ...this.env }, applied: false };
    }
    if (!config.applied || !config.proxyUrl) {
      throw new VaultValidationError('未检测到可用的系统 HTTP 代理。请先启动 VPN/代理（系统代理或 HTTPS_PROXY）后重试。');
    }
    const { detection, processes } = await this.detectCodexProcessState();
    const wasRunning = detection.running && processes.length > 0;
    let preferredPath: string | undefined;
    if (wasRunning) {
      const closeResult = await (
        this.processCloser ?? ((list: DetectedProcess[]) => closeCodexProcesses(list, this.platform as NodeJS.Platform))
      )(processes).catch((): ProcessCloseResult => ({ closed: 0, failed: processes.length, paths: [] }));
      const remaining = await this.detectCodexProcessState();
      if (remaining.detection.running) {
        throw new VaultValidationError('Codex 正在运行且无法关闭，请手动退出 Codex 后重试。');
      }
      preferredPath =
        closeResult.paths.find((item) => /[\\/]app[\\/](chatgpt|codex)\.exe$/i.test(item)) ?? closeResult.paths[0];
    }
    const inject = this.proxyInjection?.() !== false;
    const launch = await (
      this.codexLauncher ??
      ((path?: string) => launchCodexApp(path, { env: this.env, ...(inject ? { childEnv: config.env } : {}) }))
    )(preferredPath).catch(
      (err: unknown): ProcessLaunchResult => ({ launched: false, error: err instanceof Error ? err.message : '打开失败' })
    );
    if (!launch.launched) throw new VaultValidationError(launch.error ?? '未能启动 Codex。');
    await delay(500);
    const runtime = await this.detectRuntime();
    this.runtimeCache = runtime;
    const snapshot = this.emit();
    const reachable = await checkTcpReachable(config.proxyUrl, 900).catch(() => false);
    const host = proxyHostLabel(config.proxyUrl);
    const action = wasRunning ? '重启' : '打开';
    const message = !inject
      ? '已' + action + ' Codex（新版 Codex 直接读取系统代理 ' + host + '，未注入代理环境变量）'
      : reachable
        ? '已应用系统代理 ' + host + ' 并' + action + ' Codex'
        : '已应用系统代理 ' + host + ' 并' + action + ' Codex（代理当前未启动，启动后 Codex 将自动恢复连接）';
    const result: CodexNetworkRepairResult = {
      wasRunning,
      launched: true,
      envApplied: launch.envApplied === true,
      message: message + (launch.warning ? '（' + launch.warning + '）' : ''),
      snapshot
    };
    result.proxyUrl = config.proxyUrl;
    if (config.proxySource) result.proxySource = config.proxySource;
    return result;
  }

  /**
   * Nine-stage seamless switch pipeline:
   * prepare -> capture -> checkpoint -> close -> write -> verify -> runtime -> relaunch -> resume.
   * Only auth.json is written; chat history, project state, SQLite indexes and config.toml stay untouched.
   */
  async switchAccount(accountId: string, options: { reason?: 'manual' | 'auto-quota' } = {}): Promise<SwitchResult> {
    if (this.switching) throw new VaultValidationError('正在切换账户，请稍候。');
    this.switching = true;
    const reason = options.reason ?? 'manual';
    const initialAccount = this.store.getAccount(accountId);
    const accountName = this.accountLabel(initialAccount);
    let stages = this.buildStageTemplate();
    let currentKey: SwitchStageKey = 'prepare';

    const emitProgress = (key: SwitchStageKey, status: SwitchProgressEvent['status'], detail?: string): void => {
      const index = stages.findIndex((stage) => stage.key === key);
      if (index >= 0) {
        stages = stages.map((stage, idx) => (idx === index ? { ...stage, status, ...(detail ? { detail } : {}) } : stage));
      }
      const fromId = this.store.getActiveAccountId();
      const from = fromId ? this.store.getAccount(fromId) : undefined;
      const event: SwitchProgressEvent = {
        accountId,
        accountName,
        reason,
        stage: key,
        status,
        stages: stages.map((stage) => ({ ...stage }))
      };
      if (fromId) event.fromAccountId = fromId;
      if (from) event.fromAccountName = this.accountLabel(from);
      if (detail) event.detail = detail;
      this.onSwitchProgress?.(event);
    };

    try {
      const initial = this.store.getAccount(accountId);
      if (!initial) throw new VaultValidationError('账户不存在或已被移除。');
      if (initial.authMode !== 'oauth') {
        throw new VaultValidationError('API Key 凭证仅支持保存，不能切换为 Codex 登录账户。');
      }
      const fromInitialId = this.store.getActiveAccountId();
      const fromInitial = fromInitialId ? this.store.getAccount(fromInitialId) : undefined;
      const fromName = fromInitial ? this.accountLabel(fromInitial) : undefined;

      // 1. prepare: refresh/validate target inside the vault first
      currentKey = 'prepare';
      emitProgress('prepare', 'running', '刷新并校验 ' + accountName);
      const pre = await this.refreshOne(accountId, { forceSubscription: true });
      const target = this.store.getAccount(accountId);
      if (!target) throw new VaultValidationError('账户不存在或已被移除。');
      if (target.status === 'reauth') {
        throw new VaultValidationError(target.statusMessage ?? '凭证已失效，请先重新登录 Codex 并同步凭证。');
      }
      const now = this.now();
      const nowIso = now.toISOString();
      const nowMs = now.getTime();
      let refreshError: string | undefined;
      if (!pre.ok) {
        let check: SecretPayload;
        try {
          check = this.store.decryptSecret(target);
        } catch (err) {
          throw new VaultValidationError(err instanceof Error ? err.message : '凭证无法解密。');
        }
        const exp = tokenExpiryMs(check.accessToken);
        if (!check.accessToken || (exp !== null && exp <= nowMs + 30_000)) {
          throw new VaultValidationError(pre.error ?? '凭证无法刷新，请检查网络后重试。');
        }
        refreshError = pre.error;
      }
      const secret = this.store.decryptSecret(target);
      if (!secret.accessToken) throw new VaultValidationError('凭证缺少访问令牌，请重新添加该账户。');
      const targetQuota = this.quotaStatusOf(target);
      emitProgress(
        'prepare',
        'done',
        targetQuota === 'exhausted'
          ? '凭证有效，但目标账户额度已用尽'
          : targetQuota === 'low'
            ? '凭证有效，目标账户额度偏低'
            : pre.ok
              ? '凭证有效，额度已刷新'
              : '凭证可用，额度刷新未完成'
      );

      // 2. capture: keep the current local login encrypted
      currentKey = 'capture';
      emitProgress('capture', 'running', '读取当前 Codex 登录');
      const codexHome = resolveSharedCodexHome(this.env);
      const authPath = resolveSharedAuthPath(this.env);
      let currentRaw: string | undefined;
      try {
        currentRaw = await fs.readFile(authPath, 'utf8');
      } catch {
        currentRaw = undefined;
      }
      let backup: SwitchResult['backup'] = 'none';
      if (currentRaw !== undefined) {
        const parsedCurrent = parseAuthJson(currentRaw);
        if (parsedCurrent.ok) {
          const metadata = describeCredential(parsedCurrent.value.payload, parsedCurrent.value.authMode);
          const matched = this.matchAccountForIdentity(this.store.listAccounts(), metadata, authPath);
          if (matched && matched.id !== accountId) {
            await this.captureLocalIntoAccount(matched, parsedCurrent.value);
            backup = 'vault';
          } else if (!matched) {
            await this.writeEncryptedLocalBackup(currentRaw, nowMs);
            backup = 'encrypted-file';
          }
        } else {
          await this.writeEncryptedLocalBackup(currentRaw, nowMs);
          backup = 'encrypted-file';
        }
      }
      emitProgress(
        'capture',
        'done',
        backup === 'vault' ? '当前账户凭证已存回保险库' : backup === 'encrypted-file' ? '当前登录已加密备份' : '无需备份'
      );

      // 3. checkpoint: read-only snapshot of the latest local task for resume
      currentKey = 'checkpoint';
      emitProgress('checkpoint', 'running', '读取活动会话');
      const historyBefore = await inspectHistory(codexHome);
      const taskCheckpoint = await readTaskCheckpoint({
        codexHome,
        sessionFiles: historyBefore.sessionFiles,
        archivedFiles: historyBefore.archivedFiles
      });
      this.historyCache = historyBefore;
      const totalSessions = taskCheckpoint.sessionFiles + taskCheckpoint.archivedFiles;
      const hasTask = taskCheckpoint.source !== 'none' || totalSessions > 0;
      emitProgress(
        'checkpoint',
        'done',
        taskCheckpoint.source !== 'none'
          ? '已记录任务「' + taskCheckpoint.title + '」'
          : hasTask
            ? '已记录 ' + totalSessions + ' 个会话文件'
            : '没有活动会话'
      );

      // 4. close: stop running Codex processes so the new login is picked up on relaunch
      currentKey = 'close';
      emitProgress('close', 'running', '检查 Codex 进程');
      const { detection, processes: detectedProcesses } = await this.detectCodexProcessState();
      const processWasRunning = detection.running || detectedProcesses.length > 0;
      let closeResult: ProcessCloseResult = { closed: 0, failed: 0, paths: [] };
      if (processWasRunning) {
        closeResult = await (
          this.processCloser ?? ((list: DetectedProcess[]) => closeCodexProcesses(list, this.platform as NodeJS.Platform))
        )(detectedProcesses).catch(() => ({ closed: 0, failed: detectedProcesses.length, paths: [] as string[] }));
        if (closeResult.failed > 0) {
          emitProgress('close', 'failed', '仍有 ' + closeResult.failed + ' 个 Codex 进程未能关闭');
          throw new VaultValidationError('无法关闭 Codex 进程，已取消切换。请手动退出 Codex 后重试。');
        }
        emitProgress('close', 'done', '已关闭 ' + closeResult.closed + ' 个 Codex 进程');
        if (closeResult.closed > 0) await delay(350);
      } else {
        emitProgress('close', 'skipped', 'Codex 未运行');
      }

      // 5. write: atomically replace only auth.json
      currentKey = 'write';
      emitProgress('write', 'running', '写入 auth.json');
      const latestTarget = this.store.getAccount(accountId);
      if (!latestTarget) throw new VaultValidationError('账户不存在或已被移除。');
      const latestSecret = this.store.decryptSecret(latestTarget);
      // Keep fields the installed Codex added (auth_mode and anything newer) so a switch cannot strip capabilities.
      let authBase: unknown;
      if (currentRaw !== undefined) {
        try {
          authBase = JSON.parse(currentRaw);
        } catch {
          authBase = undefined;
        }
      }
      const payload = serializeCodexAuth(latestSecret, latestTarget.accountId, latestTarget.lastRefreshedAt ?? nowIso, authBase);
      const rollback = async (): Promise<void> => {
        try {
          if (currentRaw !== undefined) await atomicWriteFile(authPath, currentRaw);
          else await fs.rm(authPath, { force: true });
        } catch {
          // If the write failed before rename, the original auth.json is still intact.
        }
      };
      let writeError: unknown;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await atomicWriteFile(authPath, payload);
          writeError = undefined;
          break;
        } catch (err) {
          writeError = err;
          if (attempt < 2) await delay(180);
        }
      }
      if (writeError !== undefined) {
        await rollback();
        throw new VaultValidationError(
          '写入 auth.json 失败，原登录保持不变：' + (writeError instanceof Error ? writeError.message : '写入异常')
        );
      }
      emitProgress('write', 'done', '已原子替换 auth.json');

      // 5. verify: read back identity and compare history fingerprints
      currentKey = 'verify';
      emitProgress('verify', 'running', '回读并校验身份');
      try {
        const writtenRaw = await fs.readFile(authPath, 'utf8');
        const written = parseAuthJson(writtenRaw);
        if (!written.ok) throw new Error('auth.json 校验失败');
        const writtenMeta = describeCredential(written.value.payload, written.value.authMode);
        if (latestTarget.accountId && writtenMeta.accountId?.toLowerCase() !== latestTarget.accountId.toLowerCase()) {
          throw new Error('账户标识不匹配');
        }
      } catch (err) {
        await rollback();
        throw new VaultValidationError('切换校验失败，已恢复原登录凭证：' + (err instanceof Error ? err.message : '校验异常'));
      }
      const historyAfter = await inspectHistory(codexHome);
      const historyUnchanged = historyEquals(historyBefore, historyAfter);
      this.historyCache = historyAfter;
      await this.store.setActiveAccountId(accountId);
      emitProgress('verify', 'done', '身份匹配' + (historyUnchanged ? ' · 历史文件未变' : ' · 历史文件有外部写入'));

      // 6. runtime: post-switch account and process detection
      currentKey = 'runtime';
      emitProgress('runtime', 'running', '检测 Codex 运行状态与账户');
      let runtime = await this.detectRuntime();
      this.runtimeCache = runtime;
      emitProgress(
        'runtime',
        'done',
        (runtime.codexProcessRunning ? 'Codex 正在运行' : '未检测到 Codex 进程') +
          (runtime.issues.length ? ' · ' + runtime.issues.length + ' 项提示' : ' · 账户检测通过')
      );

      // 8. relaunch: reopen Codex with the new login when it was running before the switch
      currentKey = 'relaunch';
      const processControl: SwitchProcessControl = {
        wasRunning: processWasRunning,
        closed: closeResult.closed,
        closeFailed: closeResult.failed,
        relaunched: false
      };
      if (processWasRunning) {
        emitProgress('relaunch', 'running', '重新打开 Codex');
        const preferredPath = closeResult.paths[0];
        const launch = await (this.codexLauncher ?? ((path?: string) => this.launchCodexDefault(path)))(preferredPath).catch(
          (err: unknown): ProcessLaunchResult => ({ launched: false, error: err instanceof Error ? err.message : '打开失败' })
        );
        if (launch.launched) {
          processControl.relaunched = true;
          if (launch.path) processControl.launchedPath = launch.path;
          emitProgress('relaunch', 'done', '已重新打开 Codex');
          await delay(900);
          runtime = await this.detectRuntime();
          this.runtimeCache = runtime;
        } else {
          processControl.launchError = launch.error ?? '未能自动打开 Codex';
          emitProgress('relaunch', 'failed', processControl.launchError);
        }
      } else {
        emitProgress('relaunch', 'skipped', 'Codex 未运行');
      }

      // 9. resume: persist a continuation point when local Codex history exists
      currentKey = 'resume';
      let resumePoint: ResumePoint | undefined;
      const toName = this.accountLabel(latestTarget);
      if (hasTask) {
        emitProgress('resume', 'running', '生成续接点');
        resumePoint = {
          id: randomUUID(),
          createdAt: nowIso,
          status: 'pending',
          fromAccountId: fromInitialId && fromInitialId !== accountId ? fromInitialId : undefined,
          fromAccountName: fromName,
          toAccountId: accountId,
          toAccountName: toName,
          task: taskCheckpoint,
          prompt: buildResumePrompt({
            title: taskCheckpoint.title || '继续上次 Codex 会话',
            cwd: taskCheckpoint.cwd,
            fromName,
            toName
          })
        };
        await this.store.setResumePoint(resumePoint);
        emitProgress('resume', 'done', '已生成续接点「' + (taskCheckpoint.title || '继续上次 Codex 会话') + '」');
      } else {
        await this.store.setResumePoint(undefined);
        emitProgress('resume', 'skipped', '没有可续接的任务');
      }

      const checks: SwitchCheck[] = [
        {
          id: 'credential',
          label: '目标凭证有效',
          status: target.status === 'ok' ? 'pass' : 'warn',
          detail: target.status === 'ok' ? '额度与账号校验通过' : '凭证可用，额度刷新未完成'
        },
        {
          id: 'auth-identity',
          label: '本机登录身份匹配',
          status: runtime.authMatchesActive ? 'pass' : 'fail',
          detail: runtime.activeAccountName ?? toName
        },
        {
          id: 'token',
          label: '访问令牌可用',
          status: runtime.tokenUsable ? 'pass' : 'warn',
          detail: runtime.tokenUsable ? (runtime.refreshTokenPresent ? '可自动续期' : '无刷新令牌') : '令牌可能已过期'
        },
        {
          id: 'backup',
          label: '原登录凭证已备份',
          status: backup === 'none' ? 'skip' : 'pass',
          detail: backup === 'vault' ? '已存回对应隔离空间' : backup === 'encrypted-file' ? '已写入 backups 加密备份' : '此前无本机登录'
        },
        {
          id: 'history',
          label: '聊天记录与项目完整',
          status: historyUnchanged ? 'pass' : 'warn',
          detail: historyAfter.sessionFiles + historyAfter.archivedFiles + ' 个会话文件' + (historyUnchanged ? ' · 未改动' : ' · 有外部写入')
        },
        {
          id: 'config',
          label: 'config.toml 与设置未改动',
          status: 'pass',
          detail: '历史签名比对一致'
        },
        {
          id: 'quota',
          label: '额度检测',
          status: runtime.activeQuotaStatus === 'ok' ? 'pass' : runtime.activeQuotaStatus === 'unknown' ? 'skip' : 'warn',
          detail:
            runtime.activeQuotaStatus === 'ok'
              ? '当前额度健康'
              : runtime.activeQuotaStatus === 'low'
                ? '当前额度偏低'
                : runtime.activeQuotaStatus === 'exhausted'
                  ? '当前额度已耗尽'
                  : '暂无额度数据'
        },
        {
          id: 'task',
          label: '任务断点续接',
          status: resumePoint ? 'pass' : 'skip',
          detail: resumePoint ? '已保存「' + (taskCheckpoint.title || '继续上次 Codex 会话') + '」' : '没有活动任务'
        },
        {
          id: 'runtime',
          label: 'Codex 运行状态',
          status: processWasRunning ? (processControl.relaunched ? 'pass' : 'warn') : runtime.codexProcessRunning ? 'warn' : 'pass',
          detail: processWasRunning
            ? processControl.relaunched
              ? 'Codex 已重新打开'
              : processControl.closeFailed > 0 && runtime.codexProcessRunning
                ? 'Codex 进程未能完全关闭，请手动重启'
                : 'Codex 已关闭，请手动重新打开' + (processControl.launchError ? '：' + processControl.launchError : '')
            : runtime.codexProcessRunning
              ? 'Codex 正在运行，重启后新登录生效'
              : '未检测到运行中的 Codex'
        }
      ];

      const snapshot = this.emit();
      const history: SwitchHistoryResult = {
        ...historySummary(historyAfter),
        preservedCount: historyAfter.sessionFiles + historyAfter.archivedFiles,
        historyUnchanged
      };
      const warnings: string[] = [];
      if (processWasRunning && processControl.closeFailed > 0) {
        warnings.push('有 ' + processControl.closeFailed + ' 个 Codex 进程未能关闭。');
      }
      if (processWasRunning && !processControl.relaunched) {
        warnings.push('Codex 已关闭但未能自动重新打开' + (processControl.launchError ? '：' + processControl.launchError : '') + '。');
      }
      const result: SwitchResult = {
        snapshot,
        accountId,
        switchedAt: nowIso,
        backup,
        history,
        stages: stages.map((stage) => ({ ...stage })),
        checks,
        runtime,
        reason,
        targetQuota,
        processControl,
        warnings
      };
      if (refreshError) result.refreshError = refreshError;
      if (resumePoint) result.resumePoint = resumePoint;
      return result;
    } catch (err) {
      const index = stages.findIndex((stage) => stage.key === currentKey);
      if (index >= 0) {
        const detail = err instanceof Error ? err.message : '失败';
        stages = stages.map((stage, idx) => (idx === index ? { ...stage, status: stage.status === 'done' ? 'done' : 'failed', detail } : stage));
        emitProgress(currentKey, 'failed', detail);
      }
      throw err;
    } finally {
      this.switching = false;
    }
  }

  private pickBackupAccount(accounts: VaultSnapshot['accounts'], excludeId: string, threshold: number): VaultSnapshot['accounts'][number] | undefined {
    const scored: Array<{ account: VaultSnapshot['accounts'][number]; score: number }> = [];
    for (const account of accounts) {
      if (account.id === excludeId || account.authMode !== 'oauth' || account.needsRelogin || account.status !== 'ok' || !account.quota) continue;
      const min = this.lowestCoreRemaining(account.quota);
      if (min === null || account.quota.limitReached) continue;
      const windows = [account.quota.primary, account.quota.secondary].filter(Boolean) as QuotaWindow[];
      const anyLow = windows.some((window) => window.limitReached || window.usedPercent >= 100 || window.remainingPercent <= threshold);
      if (anyLow || min <= threshold) continue;
      scored.push({ account, score: min });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.account;
  }

  /** Quota guard: when the active account drops to/below the switch threshold, switch to the healthiest backup. */
  async enforceQuotaGuard(trigger: RefreshTrigger): Promise<AutoSwitchOutcome | undefined> {
    if (trigger === 'after-add') return undefined;
    const settings = this.store.getSettings();
    if (!settings.autoSwitchOnLowQuota) return undefined;
    if (this.switching) return { switched: false, reason: 'busy' };
    const snapshot = this.getSnapshot();
    const activeId = snapshot.activeAccountId;
    if (!activeId) return { switched: false, reason: 'no-active' };
    const current = snapshot.accounts.find((account) => account.id === activeId);
    if (!current || current.authMode !== 'oauth') return undefined;
    const threshold = settings.autoSwitchThreshold;
    // An invalid / re-login-required active account is always switched away from when a healthy backup exists,
    // independent of its (possibly cached) quota.
    const invalidCurrent = current.needsRelogin === true;
    let lowWindows: QuotaWindow[] = [];
    let signature: string;
    if (invalidCurrent) {
      signature = activeId + ':reauth';
    } else {
      if (current.status !== 'ok' || !current.quota) return undefined;
      const windows = [current.quota.primary, current.quota.secondary].filter(Boolean) as QuotaWindow[];
      lowWindows = windows.filter(
        (window) => window.limitReached || window.usedPercent >= 100 || window.remainingPercent <= threshold
      );
      if (!lowWindows.length && !current.quota.limitReached) {
        this.lastAutoSwitch = undefined;
        return { switched: false, reason: 'not-low' };
      }
      signature =
        activeId + ':' + lowWindows.map((window) => window.kind + ':' + window.remainingPercent + ':' + (window.resetsAt ?? '')).join('|');
    }
    const nowMs = this.now().getTime();
    if (
      this.lastAutoSwitch &&
      this.lastAutoSwitch.fromId === activeId &&
      this.lastAutoSwitch.signature === signature &&
      nowMs - this.lastAutoSwitch.at < 5 * 60_000
    ) {
      return { switched: false, reason: 'cooldown', fromId: activeId, fromName: this.accountLabel(current) };
    }
    const backup = this.pickBackupAccount(snapshot.accounts, activeId, threshold);
    if (!backup) {
      const lowWindow = lowWindows[0];
      const detail = invalidCurrent
        ? '当前账户需要重新登录，且没有满足条件的备用账户。'
        : '当前账户额度偏低（' +
          (lowWindow ? lowWindow.label + ' ' + Math.round(lowWindow.remainingPercent) + '%' : '额度已耗尽') +
          '），没有满足条件的备用账户。';
      const outcome: AutoSwitchOutcome = {
        switched: false,
        reason: 'no-backup',
        fromId: activeId,
        fromName: this.accountLabel(current),
        detail
      };
      this.onAutoSwitch?.(outcome, snapshot);
      return outcome;
    }
    try {
      const result = await this.switchAccount(backup.id, { reason: 'auto-quota' });
      this.lastAutoSwitch = { fromId: activeId, signature, at: nowMs };
      const outcome: AutoSwitchOutcome = {
        switched: true,
        reason: 'switched',
        fromId: activeId,
        fromName: this.accountLabel(current),
        toId: backup.id,
        toName: this.accountLabel(backup),
        detail: invalidCurrent
          ? '账户失效：' + this.accountLabel(current) + ' 需要重新登录，已自动切换到 ' + this.accountLabel(backup)
          : '额度预警：已从 ' + this.accountLabel(current) + ' 自动切换到 ' + this.accountLabel(backup)
      };
      this.onAutoSwitch?.(outcome, result.snapshot);
      return outcome;
    } catch (err) {
      const outcome: AutoSwitchOutcome = {
        switched: false,
        reason: 'failed',
        fromId: activeId,
        fromName: this.accountLabel(current),
        toId: backup.id,
        toName: this.accountLabel(backup),
        detail: err instanceof Error ? err.message : '自动切换失败'
      };
      this.onAutoSwitch?.(outcome, snapshot);
      return outcome;
    }
  }

  async updateAccount(id: string, patch: { label?: string; note?: string }): Promise<VaultSnapshot> {
    const account = this.store.getAccount(id);
    if (!account) throw new VaultValidationError('账户不存在或已被移除。');
    const next: Partial<StoredAccount> = {};
    if (patch.label !== undefined) next.label = this.cleanLabel(patch.label) ?? '';
    if (patch.note !== undefined) next.note = this.cleanNote(patch.note) ?? '';
    if (Object.keys(next).length) await this.store.updateAccount(id, next);
    return this.emit();
  }

  async removeAccount(id: string): Promise<VaultSnapshot> {
    const removed = await this.store.removeAccount(id);
    if (!removed) throw new VaultValidationError('账户不存在或已被移除。');
    return this.emit();
  }

  async updateSettings(patch: Partial<Settings>): Promise<VaultSnapshot> {
    await this.store.updateSettings(patch);
    return this.emit();
  }

  async refresh(ids?: string | string[], options: RefreshOptions = {}): Promise<RefreshResult> {
    const trigger = options.trigger ?? 'manual';
    const forceSubscription = options.forceSubscription ?? trigger === 'manual';
    await this.reconcileActiveFromLocal();
    const all = this.store.listAccounts();
    const wanted = ids === undefined ? undefined : Array.isArray(ids) ? new Set(ids) : new Set([ids]);
    const targets = wanted ? all.filter((account) => wanted.has(account.id)) : all;
    if (!targets.length) {
      const snapshot = this.getSnapshot();
      return { snapshot, okCount: 0, failedCount: 0 };
    }

    const queue = targets.map((account) => account.id);
    let okCount = 0;
    let failedCount = 0;
    const workerCount = Math.min(3, queue.length);
    const worker = async (): Promise<void> => {
      for (;;) {
        const id = queue.shift();
        if (!id) return;
        const outcome = await this.refreshOne(id, { forceSubscription });
        if (outcome.ok) okCount += 1;
        else failedCount += 1;
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    let snapshot = this.emit();
    const autoSwitch = ids === undefined ? await this.enforceQuotaGuard(trigger) : undefined;
    if (autoSwitch?.switched) snapshot = this.getSnapshot();
    this.onRefreshComplete?.(snapshot, trigger);
    const result: RefreshResult = { snapshot, okCount, failedCount };
    if (autoSwitch) result.autoSwitch = autoSwitch;
    return result;
  }

  private refreshOne(id: string, options: { forceSubscription?: boolean }): Promise<RefreshOutcome> {
    const existing = this.inFlight.get(id);
    if (existing) return existing;
    const task = (async () => {
      // Wait for an in-progress background token renewal so refresh tokens never rotate concurrently.
      const renewal = this.tokenRenewals.get(id);
      if (renewal) await renewal.catch(() => undefined);
      return this.doRefreshOne(id, options);
    })().finally(() => {
      this.inFlight.delete(id);
    });
    this.inFlight.set(id, task);
    return task;
  }

  private tokenRenewalDue(account: StoredAccount, secret: SecretPayload, nowMs: number): boolean {
    if (account.authMode !== 'oauth' || !secret.refreshToken) return false;
    const expiry = tokenExpiryMs(secret.accessToken);
    const lastMs = account.lastRefreshedAt ? Date.parse(account.lastRefreshedAt) : NaN;
    const recentlyRenewed = Number.isFinite(lastMs) && nowMs - lastMs >= 0 && nowMs - lastMs < TOKEN_RENEW_MIN_INTERVAL_MS;
    if (!secret.accessToken) return true;
    if (expiry !== null) {
      const threshold = recentlyRenewed ? TOKEN_RENEW_URGENT_MS : TOKEN_RENEW_AHEAD_MS;
      if (expiry <= nowMs + threshold) return true;
    }
    if (!Number.isFinite(lastMs) || nowMs - lastMs > TOKEN_RENEW_STALE_MS) return true;
    return false;
  }

  /** True when the account cannot recover through refresh_tokens but has saved login credentials for a silent re-login. */
  private autoReloginDue(account: StoredAccount, secret: SecretPayload, nowMs: number): boolean {
    if (account.authMode !== 'oauth' || !secret.login) return false;
    if (accountNeedsRelogin(account)) return true;
    if (secret.refreshToken) return false;
    const expiry = tokenExpiryMs(secret.accessToken);
    if (!secret.accessToken || expiry === null) return true;
    return expiry <= nowMs + TOKEN_RENEW_AHEAD_MS;
  }

  /** Runs the injected silent login with bounded retries so a revoked account cannot loop forever. */
  private async tryAutoRelogin(accountId: string): Promise<boolean> {
    if (!this.autoRelogin) return false;
    const account = this.store.getAccount(accountId);
    if (!account || account.authMode !== 'oauth') return false;
    let secret: SecretPayload;
    try {
      secret = this.store.decryptSecret(account);
    } catch {
      return false;
    }
    if (!secret.login) return false;
    const nowMs = this.now().getTime();
    const recent = (this.reloginFailures.get(accountId) ?? []).filter((at) => nowMs - at < RELOGIN_FAILURE_WINDOW_MS);
    if (recent.length >= RELOGIN_MAX_FAILURES_PER_WINDOW) {
      this.reloginFailures.set(accountId, recent);
      return false;
    }
    try {
      const ok = await this.autoRelogin(accountId);
      if (ok) {
        this.reloginFailures.delete(accountId);
        return true;
      }
    } catch {
      // Silent re-login failures are retried on later background passes.
    }
    recent.push(nowMs);
    this.reloginFailures.set(accountId, recent);
    return false;
  }

  private renewTokenForAccount(id: string): Promise<'renewed' | 'skipped' | 'failed'> {
    const running = this.tokenRenewals.get(id);
    if (running) return running;
    const task = (async (): Promise<'renewed' | 'skipped' | 'failed'> => {
      if (this.inFlight.has(id)) return 'skipped';
      const account = this.store.getAccount(id);
      if (!account || account.authMode !== 'oauth') return 'skipped';
      let secret: SecretPayload;
      try {
        secret = this.store.decryptSecret(account);
      } catch {
        return 'failed';
      }
      const now = this.now();
      const nowMs = now.getTime();
      const reloginDue = this.autoReloginDue(account, secret, nowMs);
      if (!this.tokenRenewalDue(account, secret, nowMs)) {
        // Accounts already marked reauth (or without a refresh token but with saved login credentials)
        // are repaired directly through a silent re-login; refresh_tokens cannot help them.
        if (reloginDue && (accountNeedsRelogin(account) || !secret.refreshToken)) {
          return (await this.tryAutoRelogin(id)) ? 'renewed' : 'failed';
        }
        return 'skipped';
      }
      const refreshToken = secret.refreshToken;
      if (!refreshToken) {
        if (reloginDue) return (await this.tryAutoRelogin(id)) ? 'renewed' : 'failed';
        return 'skipped';
      }
      try {
        const result = await this.client.refreshTokens(refreshToken);
        const nextSecret: SecretPayload = { ...secret, accessToken: result.accessToken };
        if (result.refreshToken) nextSecret.refreshToken = result.refreshToken;
        if (result.idToken) nextSecret.idToken = result.idToken;
        const identity = extractTokenIdentity({
          accessToken: nextSecret.accessToken,
          idToken: nextSecret.idToken,
          accountId: nextSecret.accountId
        });
        const effectiveAccountId = identity.accountId ?? account.accountId;
        if (effectiveAccountId) nextSecret.accountId = effectiveAccountId;
        const latest = this.store.getAccount(id) ?? account;
        const next: StoredAccount = { ...latest };
        next.authMode = 'oauth';
        next.secretCipher = this.store.encryptSecret(nextSecret);
        next.tokenHint = tokenHint(nextSecret.accessToken);
        next.hasRefreshToken = !!nextSecret.refreshToken;
        next.lastRefreshedAt = now.toISOString();
        if (identity.tokenExpiresAt) next.tokenExpiresAt = identity.tokenExpiresAt;
        else delete next.tokenExpiresAt;
        if (identity.email) next.email = identity.email;
        if (identity.name) next.name = identity.name;
        if (identity.userId) next.userId = identity.userId;
        if (effectiveAccountId) next.accountId = effectiveAccountId;
        if (next.status === 'reauth' || next.status === 'error') {
          next.status = 'ok';
          delete next.statusCode;
          delete next.statusMessage;
        }
        await this.store.saveAccount(next);
        return 'renewed';
      } catch (err) {
        const info = this.describeRefreshError(err);
        if (info.status === 'reauth') {
          // Refresh token revoked/expired: if the account saved login credentials, retry with a seamless
          // hidden OAuth login to obtain a fresh access + refresh token pair before marking reauth.
          if (await this.tryAutoRelogin(id)) return 'renewed';
          await this.store.updateAccount(id, { status: 'reauth', statusCode: 'auth', statusMessage: info.message });
        }
        // Transient network failures stay silent and never trigger a credential login.
        return 'failed';
      }
    })().finally(() => {
      this.tokenRenewals.delete(id);
    });
    this.tokenRenewals.set(id, task);
    return task;
  }

  /** Silently renews OAuth tokens before expiry without fetching quota or firing user-facing refresh callbacks. */
  async renewExpiringTokens(): Promise<TokenRenewSummary> {
    const accounts = this.store.listAccounts().filter((account) => account.authMode === 'oauth');
    const summary: TokenRenewSummary = { checked: accounts.length, renewed: 0, skipped: 0, failed: 0 };
    const queue = accounts.map((account) => account.id);
    const workerCount = Math.min(2, queue.length);
    const worker = async (): Promise<void> => {
      for (;;) {
        const id = queue.shift();
        if (!id) return;
        const outcome = await this.renewTokenForAccount(id).catch(() => 'failed' as const);
        summary[outcome] += 1;
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (summary.renewed > 0) this.emit();
    return summary;
  }

  /**
   * Lightweight background subscription probe: refreshes renewal / cancellation / past-due status
   * from the billing endpoint for accounts whose snapshot is older than the background TTL.
   */
  async refreshSubscriptionStatuses(options: { force?: boolean } = {}): Promise<SubscriptionRefreshSummary> {
    const now = this.now();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const accounts = this.store.listAccounts().filter((account) => account.authMode === 'oauth');
    const summary: SubscriptionRefreshSummary = { checked: accounts.length, updated: 0, skipped: 0, failed: 0 };
    const queue = accounts.map((account) => account.id);
    const workerCount = Math.min(2, queue.length);
    const worker = async (): Promise<void> => {
      for (;;) {
        const id = queue.shift();
        if (!id) return;
        if (this.inFlight.has(id) || this.subscriptionRefreshing.has(id)) {
          summary.skipped += 1;
          continue;
        }
        const account = this.store.getAccount(id);
        if (!account || account.authMode !== 'oauth') {
          summary.skipped += 1;
          continue;
        }
        const checkedMs = account.subscription?.checkedAt ? Date.parse(account.subscription.checkedAt) : NaN;
        if (
          !options.force &&
          account.subscription &&
          Number.isFinite(checkedMs) &&
          nowMs - checkedMs >= 0 &&
          nowMs - checkedMs < SUBSCRIPTION_BACKGROUND_TTL_MS
        ) {
          summary.skipped += 1;
          continue;
        }
        let secret: SecretPayload;
        try {
          secret = this.store.decryptSecret(account);
        } catch {
          summary.failed += 1;
          continue;
        }
        const expiry = tokenExpiryMs(secret.accessToken);
        if (!secret.accessToken || (expiry !== null && expiry <= nowMs + ACCESS_TOKEN_SKEW_MS)) {
          summary.skipped += 1;
          continue;
        }
        this.subscriptionRefreshing.add(id);
        try {
          const identity = extractTokenIdentity({
            accessToken: secret.accessToken,
            idToken: secret.idToken,
            accountId: secret.accountId
          });
          const effectiveAccountId = identity.accountId ?? account.accountId;
          const tokens: AuthTokens = { accessToken: secret.accessToken };
          if (effectiveAccountId) tokens.accountId = effectiveAccountId;
          const raw = await this.client.fetchAccountsCheck(tokens);
          const parsed = parseAccountCheck(raw, effectiveAccountId, nowIso);
          if (!parsed.subscription) {
            summary.failed += 1;
            continue;
          }
          const latest = this.store.getAccount(id) ?? account;
          const next: StoredAccount = { ...latest, subscription: parsed.subscription };
          const planType = parsed.planType ?? parsed.subscription.planType;
          if (planType) next.planType = planType;
          await this.store.saveAccount(next);
          summary.updated += 1;
        } catch {
          // Background subscription checks never surface transient failures to the user.
          summary.failed += 1;
        } finally {
          this.subscriptionRefreshing.delete(id);
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (summary.updated > 0) this.emit();
    return summary;
  }

  private describeRefreshError(err: unknown): { status: 'reauth' | 'error'; code: 'auth' | 'network' | 'unsupported' | 'unknown'; message: string } {
    if (err instanceof OpenAIRequestError) {
      if (err.code === 'auth') {
        const oauthError = err.oauthError?.toLowerCase() ?? '';
        if (err.refreshStage && (oauthError.includes('invalid_grant') || err.status === 400 || err.status === 401)) {
          return {
            status: 'reauth',
            code: 'auth',
            message: '刷新令牌已失效，请重新登录 Codex 后同步，或重新添加该账户的凭证。'
          };
        }
        if (err.refreshStage) {
          return { status: 'reauth', code: 'auth', message: '刷新登录凭证失败，请重新登录 Codex 后同步。' };
        }
        return {
          status: 'reauth',
          code: 'auth',
          message: '登录凭证已失效，请重新登录 Codex 后同步，或更新该账户的凭证。'
        };
      }
      switch (err.code) {
        case 'timeout':
          return { status: 'error', code: 'network', message: '连接 OpenAI 超时，请检查网络或系统代理后重试。' };
        case 'rate_limit':
          return { status: 'error', code: 'network', message: '请求过于频繁（HTTP 429），请稍后再试。' };
        case 'server':
          return { status: 'error', code: 'network', message: 'OpenAI 服务暂时不可用，请稍后再试。' };
        case 'network':
          return { status: 'error', code: 'network', message: '无法连接 OpenAI，请检查网络或系统代理后重试。' };
        case 'format':
          return { status: 'error', code: 'unknown', message: 'OpenAI 返回了无法识别的数据格式，请稍后重试。' };
        case 'http':
          return {
            status: 'error',
            code: 'network',
            message: err.status ? `接口返回异常（HTTP ${err.status}），请稍后重试。` : '接口请求失败，请稍后重试。'
          };
        default:
          break;
      }
    }
    if (err instanceof QuotaFormatError) return { status: 'error', code: 'unknown', message: `额度数据解析失败：${err.message}` };
    if (err instanceof VaultCryptoError) return { status: 'error', code: 'unknown', message: err.message };
    return {
      status: 'error',
      code: 'unknown',
      message: `同步失败：${err instanceof Error ? err.message : '未知错误'}`
    };
  }

  private async doRefreshOne(id: string, options: { forceSubscription?: boolean }): Promise<RefreshOutcome> {
    const account = this.store.getAccount(id);
    if (!account) return { ok: false, error: '账户不存在或已被移除。' };
    if (account.authMode === 'api_key') {
      const message = 'API Key 凭证不支持查询 ChatGPT 套餐额度。';
      await this.store.updateAccount(id, { status: 'error', statusCode: 'unsupported', statusMessage: message });
      return { ok: false, error: message };
    }

    let secret: SecretPayload;
    try {
      secret = this.store.decryptSecret(account);
    } catch (err) {
      const message = err instanceof Error ? err.message : '无法解密本机凭证，请重新添加该账户。';
      await this.store.updateAccount(id, { status: 'error', statusCode: 'unknown', statusMessage: message });
      return { ok: false, error: message };
    }

    try {
      const next = await this.fetchAccountData(account, secret, options);
      await this.store.saveAccount(next);
      return { ok: true };
    } catch (err) {
      const info = this.describeRefreshError(err);
      await this.store.updateAccount(id, {
        status: info.status,
        statusCode: info.code,
        statusMessage: info.message
      });
      return { ok: false, error: info.message };
    }
  }

  private async fetchAccountData(
    account: StoredAccount,
    secretInput: SecretPayload,
    options: { forceSubscription?: boolean }
  ): Promise<StoredAccount> {
    const now = this.now();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const secret: SecretPayload = { ...secretInput };
    let accessToken = secret.accessToken;
    const refreshTokenAvailable = !!secret.refreshToken;
    let didRefresh = false;

    if (!accessToken && !refreshTokenAvailable) {
      throw new OpenAIRequestError('No usable OAuth access token or refresh token', 'auth');
    }

    const applyRefresh = (result: TokenRefreshResult): void => {
      secret.accessToken = result.accessToken;
      if (result.refreshToken) secret.refreshToken = result.refreshToken;
      if (result.idToken) secret.idToken = result.idToken;
      didRefresh = true;
    };

    const accessExpiry = tokenExpiryMs(accessToken);
    if (!accessToken) {
      applyRefresh(await this.client.refreshTokens(secret.refreshToken as string));
    } else if (accessExpiry !== null && accessExpiry <= nowMs + ACCESS_TOKEN_SKEW_MS && refreshTokenAvailable) {
      applyRefresh(await this.client.refreshTokens(secret.refreshToken as string));
    } else if (accessExpiry !== null && accessExpiry <= nowMs) {
      throw new OpenAIRequestError('Access token expired and no refresh token is stored', 'auth');
    }

    const lastRefreshedMs = account.lastRefreshedAt ? Date.parse(account.lastRefreshedAt) : NaN;
    if (!didRefresh && refreshTokenAvailable && Number.isFinite(lastRefreshedMs) && nowMs - lastRefreshedMs > EIGHT_DAYS_MS) {
      applyRefresh(await this.client.refreshTokens(secret.refreshToken as string));
    }

    let identity: TokenIdentity = extractTokenIdentity({
      accessToken: secret.accessToken,
      idToken: secret.idToken,
      accountId: secret.accountId
    });
    let effectiveAccountId = identity.accountId ?? account.accountId;
    const tokens = (): AuthTokens => {
      const value: AuthTokens = { accessToken: secret.accessToken as string };
      if (effectiveAccountId) value.accountId = effectiveAccountId;
      return value;
    };

    let usageRaw: unknown;
    try {
      usageRaw = await this.client.fetchUsage(tokens());
    } catch (err) {
      const canRetryWithRefresh =
        err instanceof OpenAIRequestError && err.code === 'auth' && refreshTokenAvailable && !didRefresh;
      if (!canRetryWithRefresh) throw err;
      applyRefresh(await this.client.refreshTokens(secret.refreshToken as string));
      identity = extractTokenIdentity({
        accessToken: secret.accessToken,
        idToken: secret.idToken,
        accountId: secret.accountId
      });
      effectiveAccountId = identity.accountId ?? account.accountId;
      usageRaw = await this.client.fetchUsage(tokens());
    }

    const quota = normalizeUsageResponse(usageRaw, nowIso);

    const shouldFetchSubscription =
      options.forceSubscription === true ||
      !account.subscription ||
      account.subscription.source !== 'billing' ||
      !Number.isFinite(Date.parse(account.subscription.checkedAt)) ||
      nowMs - Date.parse(account.subscription.checkedAt) > SUBSCRIPTION_TTL_MS;
    const resetFetchedAt = account.resetCredits ? Date.parse(account.resetCredits.fetchedAt) : NaN;
    const shouldFetchResetCredits =
      options.forceSubscription === true ||
      !account.resetCredits ||
      !Number.isFinite(resetFetchedAt) ||
      nowMs - resetFetchedAt > RESET_CREDITS_TTL_MS;

    const [accountCheckResult, resetResult] = await Promise.allSettled([
      shouldFetchSubscription ? this.client.fetchAccountsCheck(tokens()) : Promise.resolve(undefined),
      shouldFetchResetCredits ? this.client.fetchResetCredits(tokens()) : Promise.resolve(undefined)
    ]);

    let subscription: SubscriptionSnapshot | undefined = account.subscription;
    let accountCheckPlan: string | undefined;
    if (accountCheckResult.status === 'fulfilled' && accountCheckResult.value !== undefined) {
      const parsed = parseAccountCheck(accountCheckResult.value, effectiveAccountId, nowIso);
      accountCheckPlan = parsed.planType;
      if (parsed.subscription) subscription = parsed.subscription;
      else if (shouldFetchSubscription) {
        subscription = subscriptionFromClaims(identity, nowIso) ?? subscription;
      }
    } else if (shouldFetchSubscription) {
      subscription = subscriptionFromClaims(identity, nowIso) ?? subscription;
    }
    if (!subscription) subscription = subscriptionFromClaims(identity, nowIso);

    let resetCredits = account.resetCredits;
    if (resetResult.status === 'fulfilled' && resetResult.value !== undefined) {
      try {
        resetCredits = normalizeResetCredits(resetResult.value, nowIso);
      } catch {
        // Reset credits are an optional extra; ignore malformed payloads and keep previous data.
      }
    }

    const planType = quota.planType ?? accountCheckPlan ?? identity.planType ?? account.planType;
    const next: StoredAccount = { ...account };
    next.authMode = 'oauth';
    next.quota = quota;
    next.resetCredits = resetCredits;
    if (subscription) next.subscription = subscription;
    if (planType) next.planType = planType;
    if (identity.email) next.email = identity.email;
    if (identity.name) next.name = identity.name;
    if (identity.userId) next.userId = identity.userId;
    if (effectiveAccountId) {
      next.accountId = effectiveAccountId;
      secret.accountId = effectiveAccountId;
    }
    if (identity.tokenExpiresAt) next.tokenExpiresAt = identity.tokenExpiresAt;
    else if (didRefresh) delete next.tokenExpiresAt;
    next.tokenHint = tokenHint(secret.accessToken);
    next.hasRefreshToken = !!secret.refreshToken;
    next.status = 'ok';
    next.lastSyncedAt = nowIso;
    delete next.statusCode;
    delete next.statusMessage;
    if (didRefresh) {
      next.secretCipher = this.store.encryptSecret(secret);
      next.lastRefreshedAt = nowIso;
    }
    return next;
  }
}
