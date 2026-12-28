import type {
  AccountView,
  AddResult,
  AppNotification,
  AutoSwitchOutcome,
  BackupExportResult,
  BackupImportResult,
  BackupPassphraseStatus,
  BackupSnapshotInfo,
  CodexCapabilities,
  CodexControlResult,
  DiagnosticsSummary,
  FusionOverview,
  FusionQuotaSync,
  MonitorStatus,
  NetworkHealthSnapshot,
  QuotaHistory,
  RefreshResult,
  RepairResult,
  ResumePoint,
  ScanResult,
  Settings,
  SwitchProgressEvent,
  SwitchResult,
  TotpCodeResult,
  VaultSnapshot,
  VaultMeta
} from './types';

declare global {
  interface Window {
    __TAURI__?: {
      core?: { invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T> };
      window?: {
        getCurrentWindow?: () => {
          minimize: () => Promise<void>;
          toggleMaximize: () => Promise<void>;
          close: () => Promise<void>;
          isMaximized: () => Promise<boolean>;
        };
      };
      event?: {
        listen: <T>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void>;
      };
    };
  }
}

/**
 * Subscribes to a backend push event. Returns a no-op unsubscribe in browser
 * preview mode where the Rust core is not running.
 */
export function subscribe<T>(event: string, handler: (payload: T) => void): () => void {
  let disposed = false;
  let off: (() => void) | null = null;
  const listener = window.__TAURI__?.event?.listen;
  if (listener) {
    void listener<T>(event, (payload) => {
      if (!disposed) handler(payload.payload);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else off = unlisten;
    }).catch(() => undefined);
  }
  return () => {
    disposed = true;
    off?.();
  };
}

export function isTauri(): boolean {
  return Boolean(window.__TAURI__?.core?.invoke);
}

function normalizeError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (typeof err === 'string') return new Error(err);
  return new Error('操作失败，请重试。');
}

async function invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const core = window.__TAURI__?.core;
  if (core?.invoke) {
    try {
      return await core.invoke<T>(command, args);
    } catch (err) {
      throw normalizeError(err);
    }
  }
  return mockInvoke<T>(command, args);
}

// ---------------------------------------------------------------------------
// Browser preview mock. Tauri always uses the Rust command layer above.
// ---------------------------------------------------------------------------

const now = () => new Date().toISOString();
const minsFromNow = (mins: number) => new Date(Date.now() + mins * 60_000).toISOString();
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

function quota(primaryUsed: number, secondaryUsed: number, plan = 'plus') {
  return {
    planType: plan,
    primary: {
      kind: 'primary',
      label: '5 小时窗口',
      usedPercent: primaryUsed,
      remainingPercent: Math.max(0, 100 - primaryUsed),
      windowSeconds: 18000,
      resetsAt: minsFromNow(172)
    },
    secondary: {
      kind: 'secondary',
      label: '每周窗口',
      usedPercent: secondaryUsed,
      remainingPercent: Math.max(0, 100 - secondaryUsed),
      windowSeconds: 604800,
      resetsAt: daysFromNow(2)
    },
    additional: [],
    credits: { hasCredits: false, unlimited: false, balance: 0 },
    limitReached: primaryUsed >= 100 || secondaryUsed >= 100,
    fetchedAt: now()
  };
}

function makeAccount(
  id: string,
  name: string,
  email: string,
  spaceId: string,
  primaryUsed: number,
  secondaryUsed: number,
  status = 'ok'
): AccountView {
  return {
    id,
    label: '',
    note: '',
    source: 'login',
    authMode: 'oauth',
    createdAt: daysFromNow(-8),
    updatedAt: now(),
    email,
    name,
    accountId: 'acc-' + id,
    planType: 'plus',
    tokenHint: 'Xk2Q',
    spaceId,
    tokenExpiresAt: daysFromNow(6),
    hasRefreshToken: true,
    lastRefreshedAt: daysFromNow(-1),
    lastSyncedAt: now(),
    status,
    quota: quota(primaryUsed, secondaryUsed),
    subscription: {
      state: 'active',
      planType: 'plus',
      expiresAt: daysFromNow(22),
      renewsAt: daysFromNow(22),
      billingPeriod: 'monthly',
      willRenew: true,
      hasActiveSubscription: true,
      isDelinquent: false,
      source: 'billing',
      checkedAt: now()
    },
    lowQuota: Math.max(100 - primaryUsed, 100 - secondaryUsed) <= 20,
    stale: false,
    needsRelogin: status === 'reauth',
    hasLoginSecret: id === 'a2',
    totpEnabled: id === 'a2',
    resetCredits: { availableCount: 0, credits: [], fetchedAt: now() }
  };
}

let mockSnapshot: VaultSnapshot = {
  revision: 1,
  accounts: [
    makeAccount('a1', 'Lin Yue', 'lin.yue@studio.dev', 'SP-38A1', 28, 46),
    makeAccount('a2', 'Ops 备用', 'ops@studio.dev', 'SP-7C2E', 12, 74),
    makeAccount('a3', 'Research', 'research@studio.dev', 'SP-B90F', 64, 88)
  ],
  settings: {
    refreshIntervalMin: 5,
    launchAtLogin: false,
    closeToTray: true,
    lowQuotaNotify: true,
    lowQuotaThreshold: 20,
    autoSwitchOnLowQuota: false,
    autoSwitchThreshold: 15,
    liveRefreshSecs: 60,
    autoRenewTokens: true,
    autoCheckSubscription: true,
    autoRepairCodexNetwork: true,
    autoRestartProxy: true,
    codexGlobalProxyEnv: true,
    theme: 'light'
  },
  meta: {
    dataDir: 'C:\\Users\\Administrator\\AppData\\Roaming\\CodexVault',
    platform: 'win32',
    appVersion: '2.1.0',
    encryptionAvailable: true,
    codexHome: 'C:\\Users\\Administrator\\.codex',
    history: {
      codexHome: 'C:\\Users\\Administrator\\.codex',
      sessionFiles: 42,
      archivedFiles: 19,
      threadDatabasePresent: true,
      configPresent: true
    },
    codexPaths: ['C:\\Users\\Administrator\\.codex\\auth.json']
  },
  activeAccountId: 'a1',
  runtime: {
    checkedAt: now(),
    codexHome: 'C:\\Users\\Administrator\\.codex',
    authFilePresent: true,
    localAuthEmail: 'lin.yue@studio.dev',
    localAuthAccountId: 'acc-a1',
    activeAccountId: 'a1',
    activeAccountName: 'Lin Yue',
    authMatchesActive: true,
    tokenUsable: true,
    refreshTokenPresent: true,
    activeQuotaStatus: 'ok',
    historyState: 'ready',
    sessionFiles: 42,
    archivedFiles: 19,
    codexProcessRunning: true,
    processNames: ['ChatGPT.exe', 'codex-code-mode-host.exe'],
    issues: []
  }
};

const mockCaps: CodexCapabilities = {
  detected: true,
  version: '26.1218.6710.0',
  corePath: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe',
  nativeSystemProxy: true,
  envProxyRequired: true,
  websocketTransport: true,
  realtimeVoice: true,
  authModeField: true,
  source: 'binary',
  checkedAt: now(),
  detail: '核心 HTTP 可原生读取系统代理；Electron durable WebSocket 仍需注入 HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY。'
};

function mockNetwork(): NetworkHealthSnapshot {
  const bucketBase = Date.now() - 60 * 60_000;
  return {
    probe: {
      checkedAt: now(),
      cause: 'healthy',
      severity: 'ok',
      title: '网络链路融合正常',
      detail: '系统代理 127.0.0.1:7890 与 Codex 后端链路均可用，durable WebSocket 代理环境已注入。',
      advice: '无需处理。',
      target: 'https://codex-cloud-backend.chatgpt.com/',
      proxy: { configured: true, url: 'http://127.0.0.1:7890', source: 'windows', listening: true },
      dns: { ok: true, addresses: ['104.18.32.47', '172.64.155.209'] },
      viaProxy: { ok: true, status: 200, latencyMs: 438, probed: true },
      direct: { ok: false, probed: false },
      codex: {
        running: true,
        reconnectCount: 0,
        reconnectActive: false,
        lastConnectedAt: now()
      }
    },
    history: {
      windowMinutes: 60,
      total: 48,
      okRate: 0.94,
      byCause: { healthy: 45, 'proxy-upstream': 2, 'codex-reconnect': 1 },
      buckets: Array.from({ length: 10 }, (_, i) => ({
        start: new Date(bucketBase + i * 6 * 60_000).toISOString(),
        ok: 4 + ((i * 3) % 3),
        warn: i === 4 ? 1 : 0,
        danger: i === 7 ? 1 : 0
      }))
    },
    userEnv: {
      supported: true,
      applied: true,
      values: {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        HTTP_PROXY: 'http://127.0.0.1:7890',
        NODE_USE_ENV_PROXY: '1',
        NO_PROXY: 'localhost,127.0.0.1,::1,10.0.0.0/8,192.168.0.0/16'
      }
    },
    proxyControlEnabled: true,
    autoRestartProxy: true,
    codexGlobalProxyEnv: true,
    codex: {
      capabilities: mockCaps,
      injection: 'legacy',
      injectionDetail: mockCaps.detail
    },
    realtime: { available: true, voiceFailures: 0, streamFailures: 0 }
  };
}

function mockDiagnostics(): DiagnosticsSummary {
  return {
    checkedAt: now(),
    codexLogAvailable: true,
    codexErrorCount: 2,
    codexNoiseCount: 7,
    codexErrors: [
      {
        at: now(),
        lastAt: now(),
        firstAt: now(),
        level: 'warn',
        message: 'retrying response stream error_kind="request_timeout"',
        title: '模型响应重试',
        category: 'network',
        cause: '模型请求失败后自动重试，通常与网络波动或代理节点有关。',
        suggestion: '切换代理节点或检查网络；频繁重试时可执行「应用代理并重启 Codex」。',
        occurrences: 5,
        noise: false,
        samples: ['session_loop: retrying response stream retries=5 max_retries=5 delay=3.458s error_kind="request_timeout"']
      },
      {
        at: now(),
        lastAt: now(),
        firstAt: now(),
        level: 'error',
        message: '[wsl] error retrieving eligible distro code=other',
        title: 'WSL 发行版检测失败',
        category: 'environment',
        cause: '桌面端无法枚举可用的 WSL 发行版。',
        suggestion: '未使用 WSL 可忽略；否则运行 wsl --status 检查。',
        occurrences: 2,
        noise: false,
        samples: ['[wsl] error retrieving eligible distro code=other']
      },
      {
        at: now(),
        lastAt: now(),
        firstAt: now(),
        level: 'error',
        message: 'ResizeObserver loop completed with undelivered notifications.',
        title: '运行时噪声',
        category: 'noise',
        occurrences: 7,
        noise: true,
        samples: ['[desktop-notifications][global-error] error="ResizeObserver loop completed with undelivered notifications."']
      }
    ],
    appErrors: [],
    logFile: 'C:\\Users\\Administrator\\AppData\\Roaming\\CodexVault\\logs\\diagnostics.jsonl',
    codexReconnects: { count: 0, active: false, lastConnectedAt: now() },
    codexEnvironment: {
      codexHome: 'C:\\Users\\Administrator\\.codex',
      desktop: { flavor: 'desktop-msix', version: '26.1218.6710.0' },
      cli: { available: false },
      logSources: { sqlite: true, text: true }
    },
    codexSources: [
      { key: 'store', label: 'Store 应用日志', path: 'C:\\...\\Packages\\OpenAI.Codex...\\Logs', available: false, detail: '当前 Store 版把桌面日志写入「Codex 桌面日志」' },
      { key: 'legacy', label: 'Codex 桌面日志', path: 'C:\\Users\\Administrator\\AppData\\Local\\Codex\\Logs', available: true },
      { key: 'sqlite', label: '核心日志数据库', path: 'C:\\Users\\Administrator\\.codex\\logs_2.sqlite', available: true }
    ],
    codexRealtime: { available: true, voiceFailures: 0, streamFailures: 0 }
  };
}

function mockFusion(rangeHours: number): FusionOverview {
  const bucketHours = rangeHours <= 26 ? 1 : rangeHours <= 200 ? 6 : 24;
  const count = rangeHours <= 26 ? 24 : rangeHours <= 200 ? 28 : 30;
  const bucketMs = bucketHours * 3_600_000;
  const start = Date.now() - bucketMs * count;
  const buckets = Array.from({ length: count }, (_, index) => {
    const wave = 0.5 + 0.5 * Math.sin((index / count) * Math.PI * 2.4 + 0.7);
    const input = Math.round(90_000 * wave * (0.7 + ((index * 37) % 13) / 18));
    const cached = Math.round(input * 0.62);
    const output = Math.round(input * 0.09);
    const reasoning = Math.round(input * 0.025);
    return {
      start: new Date(start + index * bucketMs).toISOString(),
      input,
      cached,
      output,
      reasoning,
      total: input + output + reasoning,
      primaryUsed: Math.min(100, Math.max(0, (index / count) * 84 + ((index * 7) % 9))),
      secondaryUsed: Math.min(100, 42 + index * 1.5)
    };
  });
  const totals = buckets.reduce(
    (acc, bucket) => ({
      tokens: acc.tokens + bucket.total,
      input: acc.input + bucket.input,
      cached: acc.cached + bucket.cached,
      output: acc.output + bucket.output,
      reasoning: acc.reasoning + bucket.reasoning
    }),
    { tokens: 0, input: 0, cached: 0, output: 0, reasoning: 0 }
  );
  const accounts = mockSnapshot.accounts
    .filter((account) => account.authMode === 'oauth')
    .map((account, index) => ({
      id: account.id,
      name: account.label || account.name || account.email || account.id,
      accountId: account.accountId,
      planType: account.planType,
      tokens: Math.round(totals.tokens * [0.52, 0.3, 0.18][index % 3]),
      sessions: [12, 7, 4][index % 3],
      lastActiveAt: minsFromNow(-[3, 42, 260][index % 3]),
      primaryRemaining: account.quota?.primary?.remainingPercent,
      secondaryRemaining: account.quota?.secondary?.remainingPercent,
      quotaFetchedAt: account.lastSyncedAt,
      active: account.id === mockSnapshot.activeAccountId
    }));
  const latest = buckets[buckets.length - 1];
  const samples = buckets.slice(-12).map((bucket) => ({
    at: bucket.start,
    primaryUsed: bucket.primaryUsed,
    secondaryUsed: bucket.secondaryUsed,
    planType: 'plus'
  }));
  const sessionTitles = [
    'CodexVault 融合分析页开发',
    '拉取最新目录并校准分支',
    '修复 durable WebSocket 重连',
    '重构账户切换流程',
    '生成产品设计演示稿',
    '检查 MCP 工具链',
    '同步项目文档',
    '优化额度监测面板'
  ];
  const projects = ['CodexVault', 'WanNengJiFenJu', 'DesktopControl', '设计交付'];
  const models = ['gpt-6.3-astra', 'gpt-6.3-mini', 'gpt-6.3-codex'];
  return {
    rangeHours,
    generatedAt: now(),
    totals: {
      ...totals,
      cacheHitRate: totals.input > 0 ? totals.cached / totals.input : 0,
      sessions: accounts.reduce((sum, account) => sum + account.sessions, 0),
      activeAccounts: accounts.length
    },
    timeline: buckets,
    accounts,
    models: models.map((model, index) => ({
      key: model,
      label: model,
      tokens: Math.round(totals.tokens * [0.68, 0.22, 0.1][index]),
      share: [0.68, 0.22, 0.1][index]
    })),
    projects: projects.map((project, index) => ({
      key: project,
      label: project,
      tokens: Math.round(totals.tokens * [0.46, 0.28, 0.16, 0.1][index]),
      share: [0.46, 0.28, 0.16, 0.1][index],
      detail: index === 0 ? 'E:\\GitHub\\CodexVault' : index === 1 ? 'E:\\GitHub\\WanNengJiFenJu' : undefined
    })),
    sessions: sessionTitles.map((title, index) => ({
      id: 'session-' + index,
      title,
      model: models[index % 3],
      accountName: accounts[index % accounts.length]?.name,
      project: projects[index % projects.length],
      cwd: index % 2 === 0 ? 'E:\\GitHub\\CodexVault' : 'E:\\GitHub\\WanNengJiFenJu',
      gitBranch: index % 2 === 0 ? 'release/account-workbench' : 'gpt/dev',
      tokensUsed: Math.round(totals.tokens / (12 + index * 4)),
      updatedAt: minsFromNow(-(index * 37 + 8)),
      archived: index > 6,
      source: index % 3 === 0 ? 'vscode' : 'Codex Desktop'
    })),
    burn: {
      accountId: accounts[0]?.accountId,
      accountName: accounts[0]?.name,
      tokensPerHour: Math.round(totals.tokens / Math.max(1, rangeHours)),
      quotaPercentPerHour: 6.4,
      primaryUsed: latest.primaryUsed,
      primaryRemaining: Math.max(0, 100 - (latest.primaryUsed || 0)),
      secondaryUsed: latest.secondaryUsed,
      secondaryRemaining: Math.max(0, 100 - (latest.secondaryUsed || 0)),
      windowMinutes: 300,
      minutesToExhaustion: 78,
      projectedAt: minsFromNow(78),
      lastSampleAt: latest.start,
      samples
    },
    calibration: {
      tokensPerPercent: 12_400,
      estimatedTokensRemaining: Math.round((latest.primaryUsed != null ? 100 - latest.primaryUsed : 12) * 12_400),
      samples: 4,
      confidence: 0.67
    },
    insights: [
      {
        key: 'low-quota',
        severity: 'warn',
        title: '当前账户额度偏低',
        detail: 'Research 最低剩余 12%，低于提醒阈值 20%。'
      },
      {
        key: 'burn-spike',
        severity: 'warn',
        title: 'Token 消耗激增',
        detail: '最近时段消耗 122K tokens，是区间均值 63K 的 1.9 倍。'
      },
      {
        key: 'no-usage-info',
        severity: 'info',
        title: '融合缓存已持久化',
        detail: '重启后将复用已解析的会话签名，只重新读取变化的 rollout。'
      }
    ],
    config: {
      present: true,
      path: 'C:\\Users\\Administrator\\.codex\\config.toml',
      model: 'gpt-6.3-astra',
      reasoningEffort: 'high',
      sandboxMode: 'danger-full-access',
      approvalPolicy: 'never',
      modelProvider: 'openai',
      serviceTier: 'default',
      modelVerbosity: 'high',
      cliVersion: '0.180.0-alpha.5.1',
      originator: 'Codex Desktop',
      mcpServers: ['node_repl'],
      pluginCount: 13,
      marketplaceCount: 3,
      warnings: ['Codex 当前为「完全访问 + 免审批」：可无确认执行任意命令，切换账户前请确认工作目录可信。']
    },
    sources: {
      threadsDb: true,
      rolloutFiles: 13,
      usageEvents: 415,
      quotaSnapshots: 419,
      truncatedFiles: 2,
      lastRolloutAt: minsFromNow(-2)
    }
  };
}

function mockRuntime(snapshot: VaultSnapshot, overrides: Partial<VaultSnapshot['runtime']> = {}) {
  const active = snapshot.accounts.find((a) => a.id === snapshot.activeAccountId);
  return {
    checkedAt: now(),
    codexHome: snapshot.meta.codexHome,
    authFilePresent: true,
    localAuthEmail: active?.email,
    localAuthAccountId: active?.accountId,
    activeAccountId: snapshot.activeAccountId,
    activeAccountName: active ? active.label || active.name || active.email : undefined,
    authMatchesActive: true,
    tokenUsable: true,
    refreshTokenPresent: true,
    activeQuotaStatus: 'ok',
    historyState: 'ready',
    sessionFiles: snapshot.meta.history?.sessionFiles ?? 0,
    archivedFiles: snapshot.meta.history?.archivedFiles ?? 0,
    codexProcessRunning: true,
    processNames: ['ChatGPT.exe'],
    issues: [],
    ...overrides
  };
}

async function mockInvoke<T>(command: string, args: Record<string, unknown>): Promise<T> {
  await new Promise((resolve) => setTimeout(resolve, 180));
  switch (command) {
    case 'get_snapshot':
      mockSnapshot.runtime = mockRuntime(mockSnapshot);
      return mockSnapshot as T;
    case 'scan_local':
      return {
        candidates: [
          {
            id: 'candidate-local-1',
            path: 'C:\\Users\\Administrator\\.codex\\auth.json',
            origin: '用户目录 · Codex CLI',
            authMode: 'oauth',
            email: 'lin.yue@studio.dev',
            name: 'Lin Yue',
            accountId: 'acc-a1',
            planType: 'plus',
            status: 'update',
            existingAccountId: 'a1',
            modifiedAt: now()
          }
        ],
        paths: [
          { path: 'C:\\Users\\Administrator\\.codex\\auth.json', origin: '用户目录 · Codex CLI', exists: true, readable: true },
          { path: 'C:\\Users\\Administrator\\AppData\\Roaming\\Codex\\auth.json', origin: 'Codex 桌面应用', exists: false }
        ],
        scannedAt: now()
      } as ScanResult as T;
    case 'import_local':
      return { accountId: 'a1', snapshot: mockSnapshot, action: 'updated' } as AddResult as T;
    case 'sync_login':
      return { accountId: args.accountId as string, snapshot: mockSnapshot, action: 'updated' } as AddResult as T;
    case 'add_credential': {
      const input = args.input as { kind: string; label?: string; raw?: string; accessToken?: string; note?: string };
      const id = 'a' + (mockSnapshot.accounts.length + 1);
      const next = makeAccount(id, input.label || '新账户', input.label ? input.label.toLowerCase().replace(/\s+/g, '.') + '@codex.local' : 'new.account@codex.local', 'SP-' + Math.random().toString(16).slice(2, 6).toUpperCase(), 0, 0);
      next.note = input.note || '';
      next.status = 'idle';
      if (input.kind === 'api_key') next.authMode = 'api_key';
      mockSnapshot = { ...mockSnapshot, accounts: [...mockSnapshot.accounts, next] };
      return { accountId: id, snapshot: mockSnapshot, action: 'created' } as AddResult as T;
    }
    case 'update_account': {
      const id = args.id as string;
      const patch = args.patch as { label?: string; note?: string };
      mockSnapshot = {
        ...mockSnapshot,
        accounts: mockSnapshot.accounts.map((a) => (a.id === id ? { ...a, ...patch, updatedAt: now() } : a))
      };
      return mockSnapshot as T;
    }
    case 'remove_account': {
      const id = args.id as string;
      mockSnapshot = {
        ...mockSnapshot,
        accounts: mockSnapshot.accounts.filter((a) => a.id !== id),
        activeAccountId: mockSnapshot.activeAccountId === id ? mockSnapshot.accounts.find((a) => a.id !== id)?.id : mockSnapshot.activeAccountId
      };
      return mockSnapshot as T;
    }
    case 'refresh_accounts': {
      const one = args.accountId as string | null;
      let okCount = 0;
      mockSnapshot = {
        ...mockSnapshot,
        accounts: mockSnapshot.accounts.map((a) => {
          if (one && a.id !== one) return a;
          if (a.authMode !== 'oauth') return a;
          okCount += 1;
          return {
            ...a,
            status: 'ok',
            lastSyncedAt: now(),
            quota: a.quota ? { ...a.quota, fetchedAt: now() } : quota(10, 20)
          };
        })
      };
      mockSnapshot.runtime = mockRuntime(mockSnapshot);
      return { snapshot: mockSnapshot, okCount, failedCount: 0 } as RefreshResult as T;
    }
    case 'preflight_account': {
      const id = args.accountId as string;
      const target = mockSnapshot.accounts.find((a) => a.id === id);
      if (!target) throw new Error('账户不存在或已被移除。');
      mockSnapshot = {
        ...mockSnapshot,
        revision: (mockSnapshot.revision ?? 1) + 1,
        accounts: mockSnapshot.accounts.map((a) =>
          a.id === id ? { ...a, status: 'ok', lastSyncedAt: now(), quota: a.quota ? { ...a.quota, fetchedAt: now() } : quota(20, 40) } : a
        )
      };
      return mockSnapshot as T;
    }
    case 'quota_history': {
      const id = args.accountId as string;
      const account = mockSnapshot.accounts.find((a) => a.id === id);
      const base = account?.quota?.primary?.remainingPercent ?? 60;
      const baseSecondary = account?.quota?.secondary?.remainingPercent ?? 40;
      const points = Array.from({ length: 26 }, (_, i) => {
        const t = i / 25;
        return {
          at: new Date(Date.now() - (25 - i) * 55 * 60_000).toISOString(),
          primary: Math.max(0, Math.min(100, base + Math.sin(t * 7) * 9 - t * 6)),
          secondary: Math.max(0, Math.min(100, baseSecondary + Math.sin(t * 5 + 1) * 6 - t * 4))
        };
      });
      return { accountId: id, points, fetchedAt: now() } as QuotaHistory as T;
    }
    case 'backup_export': {
      const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
      const fileName = `codexvault-backup-${stamp}.cvault`;
      return {
        fileName,
        count: mockSnapshot.accounts.length,
        path: `C:\\Users\\Administrator\\AppData\\Roaming\\CodexVault\\backups\\${fileName}`
      } as BackupExportResult as T;
    }
    case 'backup_pick_file':
      return '{"format":"codexvault-backup","version":1}' as T;
    case 'backup_import':
      return {
        snapshot: mockSnapshot,
        importedCount: 1,
        updatedCount: 1,
        addedAccounts: [
          {
            id: 'restored-1',
            label: '恢复账户',
            email: 'restored@example.test',
            authMode: 'oauth',
            hasLogin: true,
            hasTotp: false,
            hasRefreshToken: true
          }
        ],
        updatedAccounts: []
      } as BackupImportResult as T;
    case 'backup_passphrase_status':
      return { hasPassphrase: true } as BackupPassphraseStatus as T;
    case 'backup_clear_passphrase':
      return undefined as T;
    case 'backup_snapshots':
      return [
        {
          name: 'pre-switch-20261227-101500.snapshot',
          path: 'C:\\Users\\Administrator\\AppData\\Roaming\\CodexVault\\backups\\pre-switch-20261227-101500.snapshot',
          createdAt: minsFromNow(-14),
          sizeBytes: 24_576
        },
        {
          name: 'pre-switch-20261226-221500.snapshot',
          path: 'C:\\Users\\Administrator\\AppData\\Roaming\\CodexVault\\backups\\pre-switch-20261226-221500.snapshot',
          createdAt: minsFromNow(-740),
          sizeBytes: 24_064
        }
      ] as BackupSnapshotInfo[] as T;
    case 'backup_restore_snapshot':
      return {
        snapshot: mockSnapshot,
        importedCount: 0,
        updatedCount: 2,
        addedAccounts: [],
        updatedAccounts: []
      } as BackupImportResult as T;
    case 'fusion_overview':
      return mockFusion((args.rangeHours as number) || 24) as FusionOverview as T;
    case 'fusion_sync_quota':
      return {
        checkedAt: now(),
        scanned: 13,
        snapshots: 419,
        lastSampleAt: minsFromNow(-1),
        updated: [
          {
            accountId: 'a1',
            accountName: 'Lin Yue',
            at: now(),
            planType: 'plus',
            primaryUsed: 28,
            secondaryUsed: 46
          }
        ]
      } as FusionQuotaSync as T;
    case 'monitor_status': {
      const accounts = mockSnapshot.accounts
        .filter((a) => a.authMode === 'oauth')
        .map((a) => ({
          id: a.id,
          name: a.label || a.name || a.email || a.id,
          live: a.id === mockSnapshot.activeAccountId && mockSnapshot.runtime?.codexProcessRunning === true,
          inFlight: false,
          lastAttemptAt: a.lastSyncedAt,
          nextRefreshAt: new Date(Date.now() + (a.id === mockSnapshot.activeAccountId ? 45_000 : 240_000)).toISOString(),
          intervalSecs: a.id === mockSnapshot.activeAccountId ? 60 : 300,
          primaryRemaining: a.quota?.primary?.remainingPercent,
          secondaryRemaining: a.quota?.secondary?.remainingPercent
        }));
      return {
        enabled: true,
        running: false,
        codexRunning: mockSnapshot.runtime?.codexProcessRunning ?? false,
        activeAccountId: mockSnapshot.activeAccountId,
        liveIntervalSecs: 60,
        intervalSecs: 300,
        tickCount: 128 + Math.round((Date.now() % 86_400_000) / 60_000),
        revision: mockSnapshot.revision ?? 1,
        lastTickAt: now(),
        lastRefreshAt: minsFromNow(-1),
        lastRefreshDurationMs: 640,
        recentDurationsMs: [520, 480, 610, 690, 540, 720, 590, 640, 505, 660, 580, 700],
        lastActivityAt: now(),
        accounts
      } as MonitorStatus as T;
    }
    case 'switch_account': {
      const id = args.accountId as string;
      const target = mockSnapshot.accounts.find((a) => a.id === id);
      if (!target) throw new Error('账户不存在或已被移除。');
      const from = mockSnapshot.accounts.find((a) => a.id === mockSnapshot.activeAccountId);
      mockSnapshot = { ...mockSnapshot, activeAccountId: id };
      const resume: ResumePoint = {
        id: 'rp-' + Date.now(),
        createdAt: now(),
        status: 'pending',
        fromAccountId: from?.id,
        fromAccountName: from ? from.label || from.name : undefined,
        toAccountId: id,
        toAccountName: target.label || target.name || '未命名账户',
        task: { title: '继续当前任务', cwd: 'E:\\GitHub\\CodexVault', source: 'sqlite', sessionFiles: 42, archivedFiles: 19, updatedAt: now() },
        prompt: '继续上一个任务并确认当前项目状态。'
      };
      mockSnapshot = { ...mockSnapshot, resumePoint: resume, runtime: mockRuntime(mockSnapshot) };
      return {
        snapshot: mockSnapshot,
        accountId: id,
        switchedAt: now(),
        backup: 'preserved',
        history: { ...mockSnapshot.meta.history!, preservedCount: 61, historyUnchanged: true },
        stages: [
          { key: 'prepare', label: '准备目标账户', status: 'done', detail: '凭证有效' },
          { key: 'capture', label: '保护当前登录', status: 'done', detail: '保留 auth.json 字段' },
          { key: 'checkpoint', label: '记录任务断点', status: 'done', detail: '继续当前任务' },
          { key: 'close', label: '关闭 Codex', status: 'done', detail: '已关闭 2 个进程' },
          { key: 'write', label: '写入 auth.json', status: 'done', detail: '原子替换完成' },
          { key: 'verify', label: '校验登录', status: 'done', detail: '本机登录已匹配' },
          { key: 'relaunch', label: '重开 Codex', status: 'done', detail: 'durable WS 已注入代理' },
          { key: 'resume', label: '生成续接指令', status: 'done', detail: '已保存任务断点' }
        ],
        checks: [
          { id: 'credential', label: '目标凭证有效', status: 'pass', detail: '已刷新或处于有效期内' },
          { id: 'history', label: '历史完整性', status: 'pass', detail: '会话与索引未发生变动' },
          { id: 'auth', label: '本机登录', status: 'pass', detail: 'auth.json 与目标账户一致' },
          { id: 'network', label: '代理环境', status: 'pass', detail: '已同步 127.0.0.1:7890' }
        ],
        runtime: mockRuntime(mockSnapshot),
        resumePoint: resume,
        reason: 'manual',
        targetQuota: 'ok',
        processControl: { wasRunning: true, closed: 2, closeFailed: 0, relaunched: true },
        warnings: []
      } as SwitchResult as T;
    }
    case 'resume_action':
      if (mockSnapshot.resumePoint) {
        mockSnapshot = { ...mockSnapshot, resumePoint: { ...mockSnapshot.resumePoint, status: args.action === 'dismiss' ? 'dismissed' : 'resumed' } };
      }
      return { snapshot: mockSnapshot } as T;
    case 'update_settings':
      mockSnapshot = { ...mockSnapshot, settings: { ...mockSnapshot.settings, ...(args.patch as Partial<Settings>) } };
      return mockSnapshot as T;
    case 'totp_code':
      return { code: String(Date.now()).slice(-6), remainingSeconds: 18, period: 30 } as TotpCodeResult as T;
    case 'open_codex':
    case 'close_codex':
      if (mockSnapshot.runtime) mockSnapshot.runtime.codexProcessRunning = command === 'open_codex';
      return {
        action: command === 'open_codex' ? 'open' : 'close',
        changed: true,
        wasRunning: command === 'close_codex',
        launched: command === 'open_codex',
        message: command === 'open_codex' ? '已通过系统代理打开 Codex' : '已关闭 Codex',
        snapshot: mockSnapshot
      } as CodexControlResult as T;
    case 'repair_codex_network':
      return {
        proxyUrl: 'http://127.0.0.1:7890',
        proxySource: 'windows',
        wasRunning: true,
        launched: true,
        envApplied: true,
        message: '已应用系统代理 127.0.0.1:7890 并重启 Codex（durable WebSocket 已注入环境变量）',
        snapshot: mockSnapshot
      } as RepairResult as T;
    case 'codex_capabilities':
    case 'refresh_capabilities':
      return mockCaps as T;
    case 'diagnostics_summary':
      return mockDiagnostics() as T;
    case 'diagnostics_clear':
      return { ...mockDiagnostics(), codexErrors: [], codexErrorCount: 0, appErrors: [] } as T;
    case 'network_probe':
      return mockNetwork() as T;
    case 'clear_network_history':
    case 'open_data_dir':
    case 'open_codex_home':
    case 'report_client_error':
      return undefined as T;
    default:
      throw new Error('未实现的命令：' + command);
  }
}

export const tauri = {
  getSnapshot: () => invoke<VaultSnapshot>('get_snapshot'),
  scanLocal: () => invoke<ScanResult>('scan_local'),
  importLocal: (candidateId: string) => invoke<AddResult>('import_local', { candidateId }),
  addCredential: (input: unknown) => invoke<AddResult>('add_credential', { input }),
  updateAccount: (id: string, patch: { label?: string; note?: string }) => invoke<VaultSnapshot>('update_account', { id, patch }),
  removeAccount: (id: string) => invoke<VaultSnapshot>('remove_account', { id }),
  refreshAccounts: (accountId?: string) => invoke<RefreshResult>('refresh_accounts', { accountId: accountId ?? null }),
  preflightAccount: (accountId: string) => invoke<VaultSnapshot>('preflight_account', { accountId }),
  switchAccount: (accountId: string, checkedAt?: string, fromId?: string | null) =>
    invoke<SwitchResult>('switch_account', { accountId, checkedAt: checkedAt ?? '', fromId: fromId ?? null }),
  monitorStatus: () => invoke<MonitorStatus>('monitor_status'),
  quotaHistory: (accountId: string) => invoke<QuotaHistory>('quota_history', { accountId }),
  fusionOverview: (rangeHours: number) => invoke<FusionOverview>('fusion_overview', { rangeHours }),
  fusionSyncQuota: () => invoke<FusionQuotaSync>('fusion_sync_quota'),
  backupExport: (passphrase?: string) => invoke<BackupExportResult>('backup_export', { passphrase: passphrase ?? null }),
  backupPickFile: () => invoke<string | null>('backup_pick_file'),
  backupImport: (text: string, passphrase?: string) =>
    invoke<BackupImportResult>('backup_import', { passphrase: passphrase ?? null, text }),
  backupPassphraseStatus: () => invoke<BackupPassphraseStatus>('backup_passphrase_status'),
  backupClearPassphrase: () => invoke<void>('backup_clear_passphrase'),
  backupSnapshots: () => invoke<BackupSnapshotInfo[]>('backup_snapshots'),
  backupRestoreSnapshot: (name: string) => invoke<BackupImportResult>('backup_restore_snapshot', { name }),
  syncLogin: (accountId: string) => invoke<AddResult | null>('sync_login', { accountId }),
  resumeAction: (id: string, action: 'resume' | 'dismiss') => invoke<{ snapshot: VaultSnapshot; prompt?: string }>('resume_action', { id, action }),
  updateSettings: (patch: Partial<Settings>) => invoke<VaultSnapshot>('update_settings', { patch }),
  totpCode: (accountId: string) => invoke<TotpCodeResult>('totp_code', { accountId }),
  openCodex: () => invoke<CodexControlResult>('open_codex'),
  closeCodex: () => invoke<CodexControlResult>('close_codex'),
  repairCodexNetwork: () => invoke<RepairResult>('repair_codex_network'),
  codexCapabilities: () => invoke<CodexCapabilities>('codex_capabilities'),
  refreshCapabilities: () => invoke<CodexCapabilities>('refresh_capabilities'),
  diagnosticsSummary: () => invoke<DiagnosticsSummary>('diagnostics_summary'),
  diagnosticsClear: () => invoke<DiagnosticsSummary>('diagnostics_clear'),
  networkProbe: () => invoke<NetworkHealthSnapshot>('network_probe'),
  clearNetworkHistory: () => invoke<void>('clear_network_history'),
  openDataDir: () => invoke<void>('open_data_dir'),
  openCodexHome: () => invoke<void>('open_codex_home'),
  reportClientError: (message: string, stack?: string) => invoke<void>('report_client_error', { message, stack: stack ?? null }),
  onSnapshot: (handler: (snapshot: VaultSnapshot) => void) => subscribe<VaultSnapshot>('vault://snapshot', handler),
  onMonitor: (handler: (status: MonitorStatus) => void) => subscribe<MonitorStatus>('vault://monitor', handler),
  onAutoSwitch: (handler: (outcome: AutoSwitchOutcome) => void) => subscribe<AutoSwitchOutcome>('vault://auto-switch', handler),
  onNotify: (handler: (note: AppNotification) => void) => subscribe<AppNotification>('vault://notify', handler),
  onSwitchProgress: (handler: (event: SwitchProgressEvent) => void) => subscribe<SwitchProgressEvent>('vault://switch-progress', handler)
};

export type VaultMetaAlias = VaultMeta;