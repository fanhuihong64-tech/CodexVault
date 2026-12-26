import type {
  AccountView,
  AddResult,
  CodexCapabilities,
  CodexControlResult,
  DiagnosticsSummary,
  NetworkHealthSnapshot,
  RefreshResult,
  RepairResult,
  ResumePoint,
  ScanResult,
  Settings,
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
    };
  }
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
    autoRenewTokens: true,
    autoCheckSubscription: true,
    autoRepairCodexNetwork: true,
    autoRestartProxy: true,
    codexGlobalProxyEnv: true,
    theme: 'dark'
  },
  meta: {
    dataDir: 'C:\\Users\\Administrator\\AppData\\Roaming\\CodexVault',
    platform: 'win32',
    appVersion: '2.0.0',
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
  switchAccount: (accountId: string) => invoke<SwitchResult>('switch_account', { accountId }),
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
  reportClientError: (message: string, stack?: string) => invoke<void>('report_client_error', { message, stack: stack ?? null })
};

export type VaultMetaAlias = VaultMeta;