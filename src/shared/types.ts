export type AuthMode = 'oauth' | 'api_key';
export type AccountSource = 'local' | 'manual' | 'file' | 'login';
export type AccountStatus = 'idle' | 'ok' | 'error' | 'reauth';
export type TotpAlgorithm = 'sha1' | 'sha256' | 'sha512';

/** Login material for password accounts. Always encrypted at rest in spaces/<spaceId>/credential.enc. */
export interface LoginSecret {
  email: string;
  password: string;
  totpSecret?: string;
  totpDigits?: number;
  totpPeriod?: number;
  totpAlgorithm?: TotpAlgorithm;
  addedAt?: string;
}

export interface QuotaWindow {
  kind: string;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  windowSeconds?: number;
  resetsAt?: string;
  limitReached?: boolean;
}

export interface AdditionalLimit {
  id: string;
  name: string;
  windows: QuotaWindow[];
  limitReached?: boolean;
}

export interface CreditsInfo {
  hasCredits: boolean;
  unlimited: boolean;
  balance?: number;
}

export interface QuotaSnapshot {
  planType?: string;
  primary?: QuotaWindow;
  secondary?: QuotaWindow;
  codeReview?: { windows: QuotaWindow[]; limitReached?: boolean };
  additional: AdditionalLimit[];
  credits?: CreditsInfo;
  limitReached: boolean;
  fetchedAt: string;
}

export interface ResetCredit {
  id: string;
  title?: string;
  description?: string;
  status: string;
  resetType?: string;
  grantedAt?: string;
  expiresAt?: string;
}

export interface ResetCreditsSnapshot {
  availableCount: number;
  credits: ResetCredit[];
  fetchedAt: string;
}

export type SubscriptionState = 'active' | 'canceling' | 'past_due' | 'inactive' | 'unknown';

export interface SubscriptionSnapshot {
  state: SubscriptionState;
  planType?: string;
  expiresAt?: string;
  renewsAt?: string;
  cancelsAt?: string;
  activeStartAt?: string;
  billingPeriod?: string;
  willRenew?: boolean;
  hasActiveSubscription?: boolean;
  isDelinquent?: boolean;
  source: 'billing' | 'id_token' | 'none';
  checkedAt: string;
}

export interface AccountView {
  id: string;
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
  tokenHint: string;
  spaceId: string;
  tokenExpiresAt?: string;
  hasRefreshToken: boolean;
  lastRefreshedAt?: string;
  status: AccountStatus;
  statusCode?: 'auth' | 'network' | 'unsupported' | 'unknown';
  statusMessage?: string;
  lastSyncedAt?: string;
  quota?: QuotaSnapshot;
  subscription?: SubscriptionSnapshot;
  resetCredits?: ResetCreditsSnapshot;
  lowQuota: boolean;
  stale: boolean;
  /** True when the stored credential can no longer be refreshed and the account must be logged in again. */
  needsRelogin: boolean;
  hasLoginSecret: boolean;
  totpEnabled: boolean;
}

export interface Settings {
  refreshIntervalMin: 0 | 1 | 5 | 15 | 30;
  launchAtLogin: boolean;
  closeToTray: boolean;
  lowQuotaNotify: boolean;
  lowQuotaThreshold: number;
  autoSwitchOnLowQuota: boolean;
  autoSwitchThreshold: number;
  autoRenewTokens: boolean;
  autoCheckSubscription: boolean;
  autoRepairCodexNetwork: boolean;
  /** Restart the detected proxy process automatically when the system proxy stops working. */
  autoRestartProxy: boolean;
  /** Write user-level proxy environment variables so any Codex launch inherits them. */
  codexGlobalProxyEnv: boolean;
  /** Appearance: follow the system, or force light / dark. */
  theme: 'system' | 'light' | 'dark';
}

export interface HistorySummary {
  codexHome: string;
  sessionFiles: number;
  archivedFiles: number;
  threadDatabasePresent: boolean;
  configPresent: boolean;
}

export interface VaultMeta {
  dataDir: string;
  platform: string;
  appVersion: string;
  encryptionAvailable: boolean;
  codexHome: string;
  history?: HistorySummary;
  codexPaths: string[];
  loadWarning?: string;
}

export interface VaultSnapshot {
  accounts: AccountView[];
  settings: Settings;
  meta: VaultMeta;
  activeAccountId?: string;
  runtime?: RuntimeDetection;
  resumePoint?: ResumePoint;
}

export type SwitchStageKey =
  | 'prepare'
  | 'capture'
  | 'checkpoint'
  | 'close'
  | 'write'
  | 'verify'
  | 'runtime'
  | 'relaunch'
  | 'resume';
export type TargetQuotaStatus = 'ok' | 'low' | 'exhausted' | 'unknown';

export interface SwitchProcessControl {
  wasRunning: boolean;
  closed: number;
  closeFailed: number;
  relaunched: boolean;
  launchedPath?: string;
  launchError?: string;
}
export type SwitchStageStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface SwitchStage {
  key: SwitchStageKey;
  label: string;
  status: SwitchStageStatus;
  detail?: string;
}

export type SwitchCheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface SwitchCheck {
  id: string;
  label: string;
  status: SwitchCheckStatus;
  detail: string;
}

export interface TaskCheckpoint {
  threadId?: string;
  title: string;
  cwd?: string;
  updatedAt?: string;
  rolloutPath?: string;
  source: 'sqlite' | 'session_file' | 'none';
  sessionFiles: number;
  archivedFiles: number;
}

export interface ResumePoint {
  id: string;
  createdAt: string;
  status: 'pending' | 'resumed' | 'dismissed';
  fromAccountId?: string;
  fromAccountName?: string;
  toAccountId: string;
  toAccountName: string;
  task: TaskCheckpoint;
  prompt: string;
}

export interface RuntimeDetection {
  checkedAt: string;
  codexHome: string;
  authFilePresent: boolean;
  localAuthEmail?: string;
  localAuthAccountId?: string;
  activeAccountId?: string;
  activeAccountName?: string;
  authMatchesActive: boolean;
  tokenUsable: boolean;
  refreshTokenPresent: boolean;
  activeQuotaStatus: 'ok' | 'low' | 'exhausted' | 'unknown';
  historyState: 'ready' | 'partial' | 'missing';
  sessionFiles: number;
  archivedFiles: number;
  codexProcessRunning: boolean;
  processNames: string[];
  issues: string[];
}

export interface AutoSwitchOutcome {
  switched: boolean;
  reason: 'switched' | 'disabled' | 'no-active' | 'not-low' | 'no-backup' | 'cooldown' | 'busy' | 'failed';
  fromId?: string;
  fromName?: string;
  toId?: string;
  toName?: string;
  detail?: string;
}

export interface SwitchProgressEvent {
  accountId: string;
  accountName: string;
  fromAccountId?: string;
  fromAccountName?: string;
  reason: 'manual' | 'auto-quota';
  stage: SwitchStageKey;
  status: 'running' | 'done' | 'failed' | 'skipped';
  detail?: string;
  stages: SwitchStage[];
}

export interface ResumeActionResult {
  snapshot: VaultSnapshot;
  prompt?: string;
}

export interface SwitchHistoryResult extends HistorySummary {
  preservedCount: number;
  historyUnchanged: boolean;
}

export interface SwitchResult {
  snapshot: VaultSnapshot;
  accountId: string;
  switchedAt: string;
  refreshError?: string;
  backup: 'vault' | 'encrypted-file' | 'none';
  history: SwitchHistoryResult;
  stages: SwitchStage[];
  checks: SwitchCheck[];
  runtime: RuntimeDetection;
  resumePoint?: ResumePoint;
  reason: 'manual' | 'auto-quota';
  targetQuota: TargetQuotaStatus;
  processControl: SwitchProcessControl;
  warnings: string[];
}

export interface CodexAppControlResult {
  action: 'open' | 'close';
  changed: boolean;
  alreadyRunning?: boolean;
  wasRunning?: boolean;
  launched?: boolean;
  closed?: number;
  failed?: number;
  path?: string;
  message: string;
  snapshot: VaultSnapshot;
}

export interface CodexNetworkRepairResult {
  proxyUrl?: string;
  proxySource?: string;
  wasRunning: boolean;
  launched: boolean;
  envApplied: boolean;
  message: string;
  snapshot: VaultSnapshot;
}

export type NetworkMonitorState = 'online' | 'degraded' | 'offline';

export interface NetworkProxyStatus {
  configured: boolean;
  url?: string;
  reachable: boolean;
}

export interface NetworkStatus {
  state: NetworkMonitorState;
  latencyMs: number | null;
  checkedAt: string;
  target: string;
  detail?: string;
  consecutiveFailures: number;
  proxy?: NetworkProxyStatus;
}

export type NetworkCause =
  | 'healthy'
  | 'direct-ok'
  | 'no-proxy'
  | 'proxy-down'
  | 'proxy-upstream'
  | 'dns'
  | 'codex-reconnect'
  | 'upstream-flap';

export type NetworkSeverity = 'ok' | 'warn' | 'danger';

export interface NetworkProxyOwner {
  pid?: number;
  name: string;
  path?: string;
  commandLine?: string;
}

export interface NetworkProbeResult {
  checkedAt: string;
  cause: NetworkCause;
  severity: NetworkSeverity;
  title: string;
  detail: string;
  advice: string;
  target: string;
  proxy: {
    configured: boolean;
    url?: string;
    source?: string;
    listening: boolean;
    owner?: NetworkProxyOwner;
  };
  dns: { ok: boolean; addresses?: string[]; error?: string };
  viaProxy: { ok: boolean; status?: number; latencyMs?: number; error?: string };
  direct: { probed: boolean; ok: boolean; status?: number; latencyMs?: number; error?: string };
  codex: {
    running: boolean;
    reconnectCount: number;
    reconnectActive: boolean;
    lastReconnectAt?: string;
    lastReconnectMessage?: string;
    lastConnectedAt?: string;
  };
}

export interface NetworkHistoryEntry {
  at: string;
  cause: NetworkCause;
  severity: NetworkSeverity;
  proxyListening: boolean;
  viaProxyOk: boolean;
  viaProxyLatencyMs?: number;
  directOk: boolean;
  codexRunning: boolean;
  reconnectCount: number;
  reconnectActive: boolean;
}

export interface NetworkHistoryBucket {
  start: string;
  ok: number;
  warn: number;
  danger: number;
}

export interface NetworkHistorySummary {
  windowMinutes: number;
  total: number;
  okRate: number;
  byCause: Partial<Record<NetworkCause, number>>;
  buckets: NetworkHistoryBucket[];
  latest?: NetworkHistoryEntry;
}

export interface NetworkUserEnvState {
  supported: boolean;
  applied: boolean;
  values: Record<string, string>;
}

export interface NetworkHealthSnapshot {
  probe: NetworkProbeResult;
  history: NetworkHistorySummary;
  userEnv: NetworkUserEnvState;
  proxyControlEnabled: boolean;
  autoRestartProxy: boolean;
  codexGlobalProxyEnv: boolean;
  /** Detected Codex build and the resulting proxy-injection policy. */
  codex?: {
    capabilities: CodexCapabilities;
    injection: 'native' | 'legacy' | 'off';
    injectionDetail?: string;
  };
  realtime?: CodexRealtimeSummary;
}

export type NetworkCleanupStepKey = 'dns' | 'app-state' | 'proxy' | 'recheck';

export interface NetworkCleanupStep {
  key: NetworkCleanupStepKey;
  label: string;
  ok: boolean;
  skipped?: boolean;
  detail?: string;
}

export interface NetworkCleanupResult {
  ok: boolean;
  message: string;
  steps: NetworkCleanupStep[];
  snapshot: NetworkHealthSnapshot;
}

export interface NetworkRestartProxyResult {
  ok: boolean;
  message: string;
  snapshot: NetworkHealthSnapshot;
}

export type CodexNetworkGuardEventType =
  | 'proxy-down'
  | 'proxy-degraded'
  | 'proxy-recovered'
  | 'proxy-restarting'
  | 'proxy-restarted'
  | 'proxy-restart-failed'
  | 'dns-flushed'
  | 'needs-repair'
  | 'auto-repaired'
  | 'upstream-flap'
  | 'recovered'
  | 'user-env-synced';

export interface CodexNetworkGuardEvent {
  type: CodexNetworkGuardEventType;
  message: string;
  proxyUrl?: string;
  probe?: NetworkProbeResult;
}

export interface LocalCandidate {
  id: string;
  path: string;
  origin: string;
  modifiedAt?: string;
  sizeBytes?: number;
  authMode: AuthMode;
  email?: string;
  name?: string;
  accountId?: string;
  planType?: string;
  tokenExpiresAt?: string;
  status: 'new' | 'update' | 'invalid';
  existingAccountId?: string;
  error?: string;
}

export interface ScanPathInfo {
  path: string;
  origin: string;
  exists: boolean;
  readable?: boolean;
  note?: string;
}

export interface ScanResult {
  candidates: LocalCandidate[];
  paths: ScanPathInfo[];
  scannedAt: string;
}

export interface AddResult {
  accountId: string;
  snapshot: VaultSnapshot;
  refreshError?: string;
  action: 'created' | 'updated';
}

export type AddCredentialInput =
  | { kind: 'auth_json'; raw: string; label?: string; note?: string }
  | {
      kind: 'fields';
      label?: string;
      note?: string;
      accessToken: string;
      refreshToken?: string;
      idToken?: string;
      accountId?: string;
    };

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };

export interface RefreshResult {
  snapshot: VaultSnapshot;
  okCount: number;
  failedCount: number;
  autoSwitch?: AutoSwitchOutcome;
}

export interface PickedFile {
  fileName: string;
  content: string;
}

export type LoginStartInput =
  | { kind: 'add'; email: string; password: string; totpSecret?: string; label?: string; note?: string }
  | { kind: 'relogin'; accountId: string; password?: string; totpSecret?: string };

export type LoginPhase =
  | 'launch'
  | 'email'
  | 'password'
  | 'totp'
  | 'consent'
  | 'challenge'
  | 'manual'
  | 'exchange'
  | 'saving'
  | 'done'
  | 'failed'
  | 'cancelled';

export type LoginStepKey = 'launch' | 'email' | 'password' | 'totp' | 'consent' | 'exchange';

export interface LoginProgressEvent {
  sessionId: string;
  phase: LoginPhase;
  message?: string;
  step?: LoginStepKey;
}

export interface LoginResult {
  snapshot: VaultSnapshot;
  accountId: string;
  action: 'created' | 'updated';
  refreshError?: string;
}

export interface TotpCodeResult {
  code: string;
  remainingSeconds: number;
  period: number;
}

export interface BackupExportResult {
  fileName: string;
  count: number;
}

export interface BackupImportResult {
  snapshot: VaultSnapshot;
  importedCount: number;
  updatedCount: number;
  addedAccounts: RestoreAccountSummary[];
  updatedAccounts: RestoreAccountSummary[];
}

export interface BackupPassphraseStatus {
  hasPassphrase: boolean;
}

export interface CloudProgressEvent {
  phase: string;
  message?: string;
}

export interface CloudStatus {
  connected: boolean;
  username?: string;
  folderName: string;
  hasPassphrase: boolean;
  uid?: string;
  folderId?: string;
  backupCount?: number;
  lastBackup?: { fileName: string; at: string; size?: number };
}

export interface CloudBackupInput {
  username?: string;
  password?: string;
  passphrase?: string;
}

export interface CloudRestoreInput extends CloudBackupInput {
  fileName?: string;
}

export interface RestoreAccountSummary {
  id: string;
  label: string;
  email?: string;
  authMode: AuthMode;
  hasLogin?: boolean;
  hasTotp?: boolean;
  hasRefreshToken?: boolean;
}

export interface BackupCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface BackupCheckReport {
  ok: boolean;
  checkedAt?: string;
  items: BackupCheckItem[];
}

export interface CloudAccountSummary {
  key: string;
  label: string;
  email?: string;
  accountId?: string;
  authMode: AuthMode;
  planType?: string;
  createdAt?: string;
  updatedAt?: string;
  lastRefreshedAt?: string;
  hasLogin: boolean;
  hasTotp: boolean;
  hasRefreshToken: boolean;
  localMatch: boolean;
  localLabel?: string;
}

export interface CloudAccountsView {
  fileName?: string;
  exportedAt?: string;
  accounts: CloudAccountSummary[];
  total: number;
  checkedAt: string;
}

export interface CloudDeleteInput extends CloudBackupInput {
  key: string;
  keepLocal: boolean;
}

export interface CloudDeleteResult {
  fileName?: string;
  total: number;
  remainingAccounts: CloudAccountSummary[];
  deletedAll: boolean;
  removedLocal: boolean;
  removedLocalName?: string;
  snapshot: VaultSnapshot;
  backupCount: number;
}

export interface DiagnosticEntry {
  at: string;
  scope: string;
  message: string;
  detail?: string;
}

export type CodexFlavor = 'desktop-msix' | 'desktop-standalone' | 'desktop-macos' | 'cli';

export type CodexErrorCategory =
  | 'network'
  | 'mcp'
  | 'thread'
  | 'tool'
  | 'storage'
  | 'environment'
  | 'telemetry'
  | 'ui'
  | 'runtime'
  | 'unknown';

export interface CodexErrorEntry {
  at: string;
  level: string;
  message: string;
  file?: string;
  detail?: string;
  /** Stable id of the aggregated error group. */
  id?: string;
  source?: 'sqlite' | 'text';
  target?: string;
  category?: CodexErrorCategory;
  ruleId?: string;
  title?: string;
  cause?: string;
  suggestion?: string;
  occurrences?: number;
  firstAt?: string;
  lastAt?: string;
  noise?: boolean;
  samples?: string[];
}

export interface CodexCapabilities {
  /** True when a Codex core binary or package could be inspected. */
  detected: boolean;
  version?: string;
  corePath?: string;
  /** The core reads the OS system proxy itself (WinHTTP / scutil) and supports network.proxy_url. */
  nativeSystemProxy: boolean;
  /**
   * The desktop app's Electron durable WebSocket only routes through a proxy when proxy environment
   * variables (NODE_USE_ENV_PROXY=1 + HTTPS_PROXY/HTTP_PROXY) are injected. Native system proxy support
   * in the Rust core does not cover this Node path.
   */
  envProxyRequired: boolean;
  /** Model turns stream over a WebSocket (responses_websocket). */
  websocketTransport: boolean;
  /** Realtime voice runs over WebRTC plus a sideband WebSocket. */
  realtimeVoice: boolean;
  /** auth.json carries auth_mode and other fields that must survive an account switch. */
  authModeField: boolean;
  source: 'binary' | 'package' | 'unknown';
  checkedAt: string;
  detail?: string;
}

export interface CodexLogSource {
  key: 'store' | 'legacy' | 'sqlite';
  label: string;
  path: string;
  available: boolean;
  detail?: string;
}

export interface CodexRealtimeSummary {
  available: boolean;
  voiceFailures: number;
  streamFailures: number;
  lastAt?: string;
  lastMessage?: string;
  advice?: string;
}

export interface LegacyCleanupStep {
  key: string;
  label: string;
  ok: boolean;
  skipped?: boolean;
  detail?: string;
}

export interface LegacyCleanupResult {
  ok: boolean;
  message: string;
  steps: LegacyCleanupStep[];
}

export interface CodexReconnectSummary {
  /** Number of reconnect cycles detected in the scanned Codex logs. */
  count: number;
  lastAt?: string;
  lastMessage?: string;
  /** Latest durable-host successful connection timestamp; when newer than lastAt, Codex has recovered. */
  lastConnectedAt?: string;
  active: boolean;
}

export interface CodexLogSourcesInfo {
  sqlite: boolean;
  text: boolean;
}

export interface CodexEnvironmentInfo {
  codexHome: string;
  desktop?: {
    flavor: CodexFlavor;
    version?: string;
  };
  cli?: {
    available: boolean;
    version?: string;
  };
  logSources: CodexLogSourcesInfo;
}

export interface DiagnosticsSummary {
  checkedAt: string;
  codexLogAvailable: boolean;
  codexErrorCount: number;
  codexErrors: CodexErrorEntry[];
  appErrors: DiagnosticEntry[];
  logFile: string;
  codexClearedAt?: string;
  codexReconnects?: CodexReconnectSummary;
  /** Noise occurrences filtered out of codexErrorCount but still returned as noise groups. */
  codexNoiseCount?: number;
  /** Detected Codex installations (desktop flavour/version and CLI) plus log source availability. */
  codexEnvironment?: CodexEnvironmentInfo;
  /** Every log location CodexVault knows about, with availability. */
  codexSources?: CodexLogSource[];
  /** Voice / realtime channel health derived from the new Codex log stores. */
  codexRealtime?: CodexRealtimeSummary;
}

export interface CloudBackupMergeInfo {
  merged: boolean;
  cloudAccounts: number;
  addedFromCloud: number;
  updatedFromCloud: number;
  total: number;
}

export interface CloudLocalSyncInfo {
  importedCount: number;
  updatedCount: number;
  addedAccounts: RestoreAccountSummary[];
  updatedAccounts: RestoreAccountSummary[];
}

export interface CloudBackupResult {
  fileName: string;
  size: number;
  folder: string;
  at: string;
  folderCreated: boolean;
  backupCount: number;
  uid?: string;
  merge?: CloudBackupMergeInfo;
  precheck?: BackupCheckReport;
  postcheck?: BackupCheckReport;
  /** Accounts pulled back into the local vault from the cloud copy during this sync. */
  localSync?: CloudLocalSyncInfo;
  localSyncError?: string;
  snapshot?: VaultSnapshot;
}

export interface CloudRestoreResult {
  snapshot: VaultSnapshot;
  importedCount: number;
  updatedCount: number;
  fileName: string;
  addedAccounts: RestoreAccountSummary[];
  updatedAccounts: RestoreAccountSummary[];
}

export interface CodexVaultApi {
  getSnapshot(): Promise<VaultSnapshot>;
  scanLocal(): Promise<ScanResult>;
  importLocal(candidateId: string): Promise<ApiResult<AddResult>>;
  addCredential(input: AddCredentialInput): Promise<ApiResult<AddResult>>;
  updateAccount(id: string, patch: { label?: string; note?: string }): Promise<ApiResult<VaultSnapshot>>;
  removeAccount(id: string): Promise<ApiResult<VaultSnapshot>>;
  refresh(accountId?: string): Promise<RefreshResult>;
  switchAccount(accountId: string): Promise<ApiResult<SwitchResult>>;
  detectRuntime(): Promise<VaultSnapshot>;
  resumeAction(id: string, action: 'resume' | 'dismiss'): Promise<ApiResult<ResumeActionResult>>;
  startLogin(input: LoginStartInput): Promise<ApiResult<LoginResult>>;
  cancelLogin(): Promise<void>;
  getTotpCode(accountId: string): Promise<ApiResult<TotpCodeResult>>;
  exportBackup(passphrase: string): Promise<ApiResult<BackupExportResult | null>>;
  importBackup(passphrase: string): Promise<ApiResult<BackupImportResult | null>>;
  backupPassphraseStatus(): Promise<BackupPassphraseStatus>;
  cloudStatus(): Promise<ApiResult<CloudStatus>>;
  cloudBackup(input: CloudBackupInput): Promise<ApiResult<CloudBackupResult>>;
  cloudRestore(input: CloudRestoreInput): Promise<ApiResult<CloudRestoreResult>>;
  cloudDisconnect(): Promise<ApiResult<CloudStatus>>;
  cloudCancel(): Promise<void>;
  cloudAccounts(input: CloudBackupInput): Promise<ApiResult<CloudAccountsView>>;
  cloudDeleteAccount(input: CloudDeleteInput): Promise<ApiResult<CloudDeleteResult>>;
  diagnosticsSummary(): Promise<DiagnosticsSummary>;
  diagnosticsClear(): Promise<DiagnosticsSummary>;
  reportClientError(entry: { message: string; stack?: string }): Promise<void>;
  openCodex(): Promise<ApiResult<CodexAppControlResult>>;
  closeCodex(): Promise<ApiResult<CodexAppControlResult>>;
  repairCodexNetwork(): Promise<ApiResult<CodexNetworkRepairResult>>;
  networkStatus(): Promise<NetworkStatus | null>;
  checkNetwork(): Promise<NetworkStatus>;
  updateSettings(patch: Partial<Settings>): Promise<ApiResult<VaultSnapshot>>;
  pickAuthFile(): Promise<ApiResult<PickedFile | null>>;
  openExternal(url: string): Promise<void>;
  openDataDir(): Promise<void>;
  onSnapshot(callback: (snapshot: VaultSnapshot) => void): () => void;
  onSwitchProgress(callback: (event: SwitchProgressEvent) => void): () => void;
  onLoginProgress(callback: (event: LoginProgressEvent) => void): () => void;
  onCloudProgress(callback: (event: CloudProgressEvent) => void): () => void;
  onNetworkStatus(callback: (status: NetworkStatus) => void): () => void;
  onCodexNetworkEvent(callback: (event: CodexNetworkGuardEvent) => void): () => void;
  codexCapabilities(): Promise<CodexCapabilities>;
  legacyCleanup(): Promise<ApiResult<LegacyCleanupResult>>;
  networkProbe(): Promise<NetworkHealthSnapshot>;
  networkCleanup(): Promise<ApiResult<NetworkCleanupResult>>;
  networkRestartProxy(): Promise<ApiResult<NetworkRestartProxyResult>>;
}
