export type PageKey = 'overview' | 'accounts' | 'network' | 'diagnostics' | 'settings';

export interface QuotaWindow {
  kind: string;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  windowSeconds?: number;
  resetsAt?: string;
  limitReached?: boolean;
}

export interface QuotaSnapshot {
  planType?: string;
  primary?: QuotaWindow;
  secondary?: QuotaWindow;
  codeReview?: { windows: QuotaWindow[]; limitReached?: boolean };
  additional: { id: string; name: string; windows: QuotaWindow[]; limitReached?: boolean }[];
  credits?: { hasCredits: boolean; unlimited: boolean; balance?: number };
  limitReached: boolean;
  fetchedAt: string;
}

export interface SubscriptionSnapshot {
  state: string;
  planType?: string;
  expiresAt?: string;
  renewsAt?: string;
  cancelsAt?: string;
  billingPeriod?: string;
  willRenew?: boolean;
  hasActiveSubscription?: boolean;
  isDelinquent?: boolean;
  source: string;
  checkedAt: string;
}

export interface ResetCreditsSnapshot {
  availableCount: number;
  credits: { id: string; title?: string; description?: string; status: string; expiresAt?: string }[];
  fetchedAt: string;
}

export interface AccountView {
  id: string;
  label: string;
  note: string;
  source: string;
  sourcePath?: string;
  authMode: string;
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
  status: string;
  statusCode?: string;
  statusMessage?: string;
  lastSyncedAt?: string;
  quota?: QuotaSnapshot;
  subscription?: SubscriptionSnapshot;
  resetCredits?: ResetCreditsSnapshot;
  lowQuota: boolean;
  stale: boolean;
  needsRelogin: boolean;
  hasLoginSecret: boolean;
  totpEnabled: boolean;
}

export interface Settings {
  refreshIntervalMin: number;
  launchAtLogin: boolean;
  closeToTray: boolean;
  lowQuotaNotify: boolean;
  lowQuotaThreshold: number;
  autoSwitchOnLowQuota: boolean;
  autoSwitchThreshold: number;
  autoRenewTokens: boolean;
  autoCheckSubscription: boolean;
  autoRepairCodexNetwork: boolean;
  autoRestartProxy: boolean;
  codexGlobalProxyEnv: boolean;
  theme: 'system' | 'light' | 'dark';
}

export interface HistorySummary {
  codexHome: string;
  sessionFiles: number;
  archivedFiles: number;
  threadDatabasePresent: boolean;
  configPresent: boolean;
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
  activeQuotaStatus: string;
  historyState: string;
  sessionFiles: number;
  archivedFiles: number;
  codexProcessRunning: boolean;
  processNames: string[];
  issues: string[];
}

export interface TaskCheckpoint {
  threadId?: string;
  title: string;
  cwd?: string;
  updatedAt?: string;
  rolloutPath?: string;
  source: string;
  sessionFiles: number;
  archivedFiles: number;
}

export interface ResumePoint {
  id: string;
  createdAt: string;
  status: string;
  fromAccountId?: string;
  fromAccountName?: string;
  toAccountId: string;
  toAccountName: string;
  task: TaskCheckpoint;
  prompt: string;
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

export interface LocalCandidate {
  id: string;
  path: string;
  origin: string;
  modifiedAt?: string;
  sizeBytes?: number;
  authMode: string;
  email?: string;
  name?: string;
  accountId?: string;
  planType?: string;
  tokenExpiresAt?: string;
  status: string;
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
  action: 'created' | 'updated' | string;
}

export interface RefreshResult {
  snapshot: VaultSnapshot;
  okCount: number;
  failedCount: number;
}

export interface SwitchStage {
  key: string;
  label: string;
  status: string;
  detail?: string;
}

export interface SwitchCheck {
  id: string;
  label: string;
  status: string;
  detail: string;
}

export interface SwitchResult {
  snapshot: VaultSnapshot;
  accountId: string;
  switchedAt: string;
  refreshError?: string;
  backup: string;
  history: HistorySummary & { preservedCount: number; historyUnchanged: boolean };
  stages: SwitchStage[];
  checks: SwitchCheck[];
  runtime: RuntimeDetection;
  resumePoint?: ResumePoint;
  reason: string;
  targetQuota: string;
  processControl: {
    wasRunning: boolean;
    closed: number;
    closeFailed: number;
    relaunched: boolean;
    launchedPath?: string;
    launchError?: string;
  };
  warnings: string[];
}

export interface TotpCodeResult {
  code: string;
  remainingSeconds: number;
  period: number;
}

export interface CodexCapabilities {
  detected: boolean;
  version?: string;
  corePath?: string;
  nativeSystemProxy: boolean;
  envProxyRequired: boolean;
  websocketTransport: boolean;
  realtimeVoice: boolean;
  authModeField: boolean;
  source: string;
  checkedAt: string;
  detail?: string;
}

export interface ProbeCheck {
  ok?: boolean;
  status?: number;
  latencyMs?: number;
  error?: string;
  probed?: boolean;
}

export interface NetworkProbe {
  checkedAt: string;
  cause: string;
  severity: 'ok' | 'warn' | 'danger' | string;
  title: string;
  detail: string;
  advice: string;
  target: string;
  proxy: { configured: boolean; url?: string; source?: string; listening: boolean; owner?: { name: string; pid?: number } };
  dns: { ok: boolean; addresses?: string[]; error?: string };
  viaProxy: ProbeCheck;
  direct: ProbeCheck;
  codex: {
    running: boolean;
    reconnectCount: number;
    reconnectActive: boolean;
    lastReconnectAt?: string;
    lastReconnectMessage?: string;
    lastConnectedAt?: string;
  };
}

export interface NetworkHistoryBucket {
  start: string;
  ok: number;
  warn: number;
  danger: number;
}

export interface NetworkHealthSnapshot {
  probe: NetworkProbe;
  history: {
    windowMinutes: number;
    total: number;
    okRate: number;
    byCause: Record<string, number>;
    buckets: NetworkHistoryBucket[];
    latest?: unknown;
  };
  userEnv: { supported: boolean; applied: boolean; values: Record<string, string> };
  proxyControlEnabled: boolean;
  autoRestartProxy: boolean;
  codexGlobalProxyEnv: boolean;
  codex?: { capabilities: CodexCapabilities; injection: string; injectionDetail?: string };
  realtime?: CodexRealtimeSummary;
}

export interface CodexRealtimeSummary {
  available: boolean;
  voiceFailures: number;
  streamFailures: number;
  lastAt?: string;
  lastMessage?: string;
  advice?: string;
}

export interface CodexReconnectSummary {
  count: number;
  lastAt?: string;
  lastMessage?: string;
  lastConnectedAt?: string;
  active: boolean;
}

export interface CodexErrorEntry {
  at: string;
  level: string;
  message: string;
  file?: string;
  detail?: string;
  id?: string;
  source?: string;
  target?: string;
  category?: string;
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

export interface DiagnosticsSummary {
  checkedAt: string;
  codexLogAvailable: boolean;
  codexErrorCount: number;
  codexErrors: CodexErrorEntry[];
  appErrors: { at: string; scope: string; message: string; detail?: string }[];
  logFile: string;
  codexClearedAt?: string;
  codexReconnects?: CodexReconnectSummary;
  codexNoiseCount?: number;
  codexEnvironment?: {
    codexHome: string;
    desktop?: { flavor: string; version?: string };
    cli?: { available: boolean; version?: string };
    logSources: { sqlite: boolean; text: boolean };
  };
  codexSources?: { key: string; label: string; path: string; available: boolean; detail?: string }[];
  codexRealtime?: CodexRealtimeSummary;
}

export interface CodexControlResult {
  action: string;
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

export interface RepairResult {
  proxyUrl?: string;
  proxySource?: string;
  wasRunning: boolean;
  launched: boolean;
  envApplied: boolean;
  message: string;
  snapshot: VaultSnapshot;
}

export interface ApiResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}