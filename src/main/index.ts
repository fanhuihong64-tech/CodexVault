import { app, BrowserWindow, Menu, Notification, Tray, nativeImage, net, shell } from 'electron';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { APP_NAME, IPC } from '../shared/constants';
import type {
  CodexCapabilities,
  LegacyCleanupResult,
  NetworkCleanupResult,
  NetworkHealthSnapshot,
  NetworkProbeResult,
  NetworkProxyStatus,
  NetworkRestartProxyResult,
  QuotaWindow,
  VaultSnapshot
} from '../shared/types';
import { isSafeExternalUrl, registerIpc } from './ipc';
import { NetworkMonitor } from './vault/network-monitor';
import { appendDiagnostic, readCodexReconnectState, readCodexRealtimeState, readNativeAppStates } from './vault/diagnostics';
import { detectCodexCapabilities, unknownCapabilities } from './vault/codex-capabilities';
import { readSqliteLogRows, resolveCodexHomeForLogs } from './vault/codex-logs';
import { runLegacyCleanup } from './vault/legacy-cleanup';
import { BackgroundKeeper } from './vault/background-keeper';
import { BackupPassphraseStore } from './vault/passphrase-store';
import { CodexNetworkGuard } from './vault/codex-network-guard';
import { checkTcpReachable, detectSystemProxy } from './vault/codex-proxy';
import { captureProxyOwner, proxyPortOf, runNetworkProbe } from './vault/network-probe';
import { appendNetworkHistory, readNetworkHistory, summarizeNetworkHistory, toHistoryEntry } from './vault/network-history';
import { applyUserProxyEnv, clearUserProxyEnv, isUserEnvSupported, readUserProxyEnv } from './vault/user-proxy-env';
import { readOwnerRecord, restartProxyProcess, toOwnerRecord, writeOwnerRecord, type ProxyOwnerRecord } from './vault/proxy-process';
import { flushDnsCache, runNetworkCleanup } from './vault/network-cleanup';
import { detectCodexProcesses, isPidAlive } from './vault/process-detect';
import { createElectronCrypto } from './vault/electron-crypto';
import { CloudService } from './vault/cloud-service';
import { LanzouController } from './vault/lanzou-controller';
import { LoginController } from './vault/login-controller';
import { OpenAIClient, type FetchLike } from './vault/openai-client';
import { defaultVaultPath } from './vault/paths';
import { LocalScanner } from './vault/scanner';
import { VaultService, type RefreshTrigger } from './vault/service';
import { VaultStore } from './vault/store';

app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('com.codexvault.app');
// Memory tuning: software compositing avoids a heavy GPU process and no HTTP disk cache is kept.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-http-cache');

const dataDirOverride = process.env.CODEXVAULT_DATA_DIR?.trim();
if (dataDirOverride) {
  app.setPath('userData', resolve(dataDirOverride));
}
const skipSingleInstanceLock = !!dataDirOverride;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let startHidden = false;
let refreshTimer: NodeJS.Timeout | null = null;
let backgroundKeeper: BackgroundKeeper | null = null;
let codexNetworkGuard: CodexNetworkGuard | null = null;
let store: VaultStore;
let service: VaultService;
let loginController: LoginController | null = null;
let lanzouController: LanzouController | null = null;
let networkMonitor: NetworkMonitor | null = null;
let codexCapabilities: CodexCapabilities = unknownCapabilities();
const notifiedLowSignatures = new Map<string, string>();

function resolveResource(fileName: string): string {
  const packagedPath = join(process.resourcesPath, fileName);
  if (app.isPackaged && existsSync(packagedPath)) return packagedPath;
  const devMap: Record<string, string> = {
    'tray.png': join('resources', 'tray.png'),
    'icon.png': join('resources', 'icons', 'icon-256.png'),
    'icon.ico': join('build', 'icon.ico')
  };
  const devPath = join(app.getAppPath(), devMap[fileName] ?? fileName);
  if (existsSync(devPath)) return devPath;
  return packagedPath;
}

function setupMacMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: APP_NAME,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: '窗口',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray(): void {
  const imagePath = resolveResource('tray.png');
  const source = nativeImage.createFromPath(imagePath);
  if (source.isEmpty()) return;
  const trayImage = source.resize({ width: 16, height: 16 });
  tray = new Tray(trayImage);
  tray.setToolTip(`${APP_NAME} · 凭证管家`);
  if (process.platform === 'win32' || process.platform === 'linux') {
    tray.on('click', () => showMainWindow());
  }
  tray.on('double-click', () => showMainWindow());
  updateTrayMenu();
}

function updateTrayMenu(): void {
  if (!tray) return;
  if (!store) return;
  const settings = store.getSettings();
  const count = store.listAccounts().length;
  const interval = settings.refreshIntervalMin === 0 ? '手动刷新' : `每 ${settings.refreshIntervalMin} 分钟`;
  const menu = Menu.buildFromTemplate([
    { label: '打开 CodexVault', click: () => showMainWindow() },
    {
      label: '立即刷新全部账户',
      click: () => {
        void service.refresh(undefined, { trigger: 'manual', forceSubscription: true }).catch(() => undefined);
      }
    },
    { type: 'separator' },
    { label: `已保存账户 ${count} 个 · 自动刷新：${interval}`, enabled: false },
    { type: 'separator' },
    {
      label: '退出 CodexVault',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function createWindow(): void {
  const width = Number(process.env.CODEXVAULT_WINDOW_WIDTH) || 1380;
  const height = Number(process.env.CODEXVAULT_WINDOW_HEIGHT) || 880;
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: Number.isFinite(width) ? width : 1380,
    height: Number.isFinite(height) ? height : 880,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    backgroundColor: '#F4F5F7',
    title: APP_NAME,
    icon: process.platform === 'win32' ? resolveResource('icon.ico') : resolveResource('icon.png'),
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 16, y: 12 } }
      : { titleBarOverlay: { color: '#F7F8FA', symbolColor: '#3D4654', height: 40 } }),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true
    }
  });
  mainWindow = win;
  win.setMenuBarVisibility(false);

  win.once('ready-to-show', () => {
    if (!startHidden) win.show();
  });

  win.on('close', (event) => {
    if (isQuitting) return;
    if (store?.getSettings().closeToTray && tray) {
      event.preventDefault();
      win.hide();
      void win.webContents.session.clearCache().catch(() => undefined);
      if (process.platform === 'darwin') app.dock?.hide();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    const current = win.webContents.getURL();
    if (url === current) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    startHidden = false;
    if (process.platform === 'darwin') app.dock?.show();
    createWindow();
    return;
  }
  if (process.platform === 'darwin') app.dock?.show();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  void networkMonitor?.checkNow().catch(() => undefined);
}

function restartScheduler(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  const minutes = store.getSettings().refreshIntervalMin;
  if (minutes > 0) {
    refreshTimer = setInterval(() => {
      void service.refresh(undefined, { trigger: 'auto', forceSubscription: false }).catch(() => undefined);
    }, minutes * 60_000);
  }
}

function applyLaunchAtLogin(): void {
  if (!app.isPackaged) return;
  if (process.env.CODEXVAULT_DISABLE_AUTOSTART === '1') return;
  // The portable build runs from a temporary extraction directory, so registering it as a login item would break on reboot.
  if (process.env.PORTABLE_EXECUTABLE_DIR) return;
  const settings = store.getSettings();
  try {
    const options: Electron.Settings = { openAtLogin: settings.launchAtLogin };
    if (process.platform === 'win32') {
      options.args = settings.closeToTray ? ['--autostart'] : [];
    }
    app.setLoginItemSettings(options);
  } catch {
    // Autostart registration is best-effort; the setting remains stored for the next launch.
  }
}

function maybeNotifyLowQuota(snapshot: VaultSnapshot): void {
  if (process.env.CODEXVAULT_DISABLE_NOTIFY === '1') return;
  if (!snapshot.settings.lowQuotaNotify || !Notification.isSupported()) return;
  const threshold = snapshot.settings.lowQuotaThreshold;
  let shown = 0;
  for (const account of snapshot.accounts) {
    if (account.authMode !== 'oauth' || account.status !== 'ok' || !account.quota) continue;
    const windows: QuotaWindow[] = [account.quota.primary, account.quota.secondary].filter(Boolean) as QuotaWindow[];
    const low = windows.filter((item) => item.limitReached || item.usedPercent >= 100 || item.remainingPercent <= threshold);
    if (!low.length) {
      notifiedLowSignatures.delete(account.id);
      continue;
    }
    const signature = low.map((item) => `${item.kind}:${item.remainingPercent}:${item.resetsAt ?? ''}`).join('|');
    if (notifiedLowSignatures.get(account.id) === signature) continue;
    notifiedLowSignatures.set(account.id, signature);
    if (shown >= 3) continue;
    shown += 1;
    const first = low[0];
    const displayName = account.label || account.name || account.email || 'Codex 账户';
    const notification = new Notification({
      title: `额度提醒 · ${displayName}`,
      body: `${first.label}剩余 ${Math.round(first.remainingPercent)}%（已用 ${Math.round(first.usedPercent)}%）。`,
      silent: false
    });
    notification.on('click', () => showMainWindow());
    notification.show();
  }
}

function handleRefreshComplete(snapshot: VaultSnapshot, trigger: RefreshTrigger): void {
  if (trigger === 'auto' || trigger === 'startup') maybeNotifyLowQuota(snapshot);
}

async function bootstrap(): Promise<void> {
  await app.whenReady();
  setupMacMenu();

  const dataDir = app.getPath('userData');
  await mkdir(dataDir, { recursive: true });
  process.on('uncaughtException', (err) => {
    void appendDiagnostic(dataDir, { scope: 'main', message: err.message || '主进程异常', ...(err.stack ? { detail: err.stack } : {}) });
  });
  process.on('unhandledRejection', (reason) => {
    const message = reason instanceof Error ? reason.message : String(reason);
    const detail = reason instanceof Error ? reason.stack : undefined;
    void appendDiagnostic(dataDir, { scope: 'main-promise', message: message || '未处理的异步异常', ...(detail ? { detail } : {}) });
  });

  const cryptoProvider = createElectronCrypto();
  store = new VaultStore({ filePath: defaultVaultPath(dataDir), crypto: cryptoProvider });
  await store.load();

  const scanner = new LocalScanner();
  const fetchImpl: FetchLike = (url, init) => {
    const requestInit = { ...(init ?? {}), bypassCustomProtocolHandlers: true } as RequestInit & {
      bypassCustomProtocolHandlers: boolean;
    };
    return net.fetch(url, requestInit) as unknown as Promise<Response>;
  };
  const client = new OpenAIClient({ fetchImpl });

  service = new VaultService({
    store,
    scanner,
    client,
    dataDir,
    platform: process.platform,
    appVersion: app.getVersion(),
    encryptionAvailable: () => cryptoProvider.isAvailable(),
    // Native system proxy support in the Rust core does not cover the Electron durable WebSocket,
    // which only uses a proxy when NODE_USE_ENV_PROXY=1 + HTTPS_PROXY/HTTP_PROXY are injected.
    proxyInjection: () => codexCapabilities.envProxyRequired || !codexCapabilities.nativeSystemProxy,
    autoRelogin: (accountId) =>
      loginController ? loginController.reloginSilently(accountId) : Promise.resolve(false),
    onChange: (snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.snapshotEvent, snapshot);
      }
      updateTrayMenu();
    },
    onRefreshComplete: handleRefreshComplete,
    onSwitchProgress: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.switchProgressEvent, event);
      }
    },
    onAutoSwitch: (outcome) => {
      if (process.env.CODEXVAULT_DISABLE_NOTIFY === '1' || !Notification.isSupported()) return;
      if (!outcome.detail) return;
      const notification = new Notification({
        title: outcome.switched ? '额度预警 · 已自动切换' : '额度预警',
        body: outcome.detail,
        silent: false
      });
      notification.on('click', () => showMainWindow());
      notification.show();
    }
  });

  await service.reconcileActiveFromLocal().catch(() => undefined);

  loginController = new LoginController({
    client,
    service,
    store,
    getParentWindow: () => mainWindow,
    onProgress: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.loginProgressEvent, event);
      }
    }
  });

  lanzouController = new LanzouController({
    getParentWindow: () => mainWindow,
    onProgress: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.cloudProgressEvent, event);
      }
    }
  });
  const cloudService = new CloudService({
    store,
    service,
    controller: lanzouController,
    dataDir,
    appVersion: app.getVersion(),
    onProgress: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.cloudProgressEvent, event);
      }
    }
  });

  const resolveProxyState = async (): Promise<NetworkProxyStatus> => {
    const info = await detectSystemProxy({ env: process.env, platform: process.platform }).catch(() => undefined);
    if (!info) return { configured: false, reachable: false };
    const reachable = await checkTcpReachable(info.url, 1200).catch(() => false);
    return { configured: true, url: info.url, reachable };
  };

  networkMonitor = new NetworkMonitor({
    fetchImpl: (url, init) =>
      net.fetch(url, {
        ...(init ?? {}),
        bypassCustomProtocolHandlers: true
      } as RequestInit & { bypassCustomProtocolHandlers: boolean }) as unknown as Promise<Response>,
    resolveProxy: resolveProxyState,
    onUpdate: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.networkStatusEvent, status);
      }
    },
    shouldPoll: () => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()
  });

  backgroundKeeper = new BackgroundKeeper({ service, store });

  const proxyControlEnabled = process.env.CODEXVAULT_DISABLE_PROXY_CONTROL !== '1';
  const userEnvSupported = isUserEnvSupported(process.platform);
  const userEnvEnabled = userEnvSupported && process.env.CODEXVAULT_DISABLE_USER_ENV !== '1';
  const proxyOwnerPath = join(dataDir, 'logs', 'network-proxy.json');
  const userEnvStatePath = join(dataDir, 'logs', 'user-proxy-env.json');
  const capabilitiesStatePath = join(dataDir, 'logs', 'codex-capabilities.json');

  const refreshCapabilities = async (): Promise<CodexCapabilities> => {
    const detected = await detectCodexCapabilities({
      env: process.env,
      platform: process.platform,
      statePath: capabilitiesStatePath
    }).catch((err: unknown) => unknownCapabilities(new Date(), err instanceof Error ? err.message : String(err)));
    codexCapabilities = detected;
    return detected;
  };

  void refreshCapabilities();
  let cachedOwner: { record: ProxyOwnerRecord; at: number } | null = null;

  const runProbe = async (): Promise<NetworkProbeResult> => {
    const [codexRunning, reconnects] = await Promise.all([
      detectCodexProcesses(process.platform)
        .then((detection) => detection.running)
        .catch(() => false),
      readCodexReconnectState(process.env).catch(
        (): { count: number; active: boolean; lastAt?: string; lastMessage?: string; lastConnectedAt?: string } => ({ count: 0, active: false })
      )
    ]);
    const probe = await runNetworkProbe({
      env: process.env,
      platform: process.platform,
      ...(process.env.CODEXVAULT_CODEX_BACKEND_URL ? { backendUrl: process.env.CODEXVAULT_CODEX_BACKEND_URL } : {}),
      ...(process.env.CODEXVAULT_PROXY_OVERRIDE ? { proxyOverride: process.env.CODEXVAULT_PROXY_OVERRIDE } : {}),
      captureOwner: async (port) => {
        const nowMs = Date.now();
        if (cachedOwner && nowMs - cachedOwner.at < 120_000) {
          const cached = cachedOwner.record;
          return { ...(cached.pid !== undefined ? { pid: cached.pid } : {}), name: cached.name, path: cached.path };
        }
        const owner = await captureProxyOwner(port, { platform: process.platform });
        const record = owner ? toOwnerRecord(owner, new Date()) : undefined;
        if (record) {
          cachedOwner = { record, at: nowMs };
          await writeOwnerRecord(proxyOwnerPath, record).catch(() => undefined);
        }
        return owner;
      },
      codex: {
        running: codexRunning,
        reconnects: {
          count: reconnects.count,
          active: reconnects.active,
          ...(reconnects.lastAt ? { lastAt: reconnects.lastAt } : {}),
          ...(reconnects.lastMessage ? { lastMessage: reconnects.lastMessage } : {}),
          ...(reconnects.lastConnectedAt ? { lastConnectedAt: reconnects.lastConnectedAt } : {})
        }
      },
      now: () => new Date()
    });
    await appendNetworkHistory(dataDir, toHistoryEntry(probe)).catch(() => undefined);
    return probe;
  };

  const restartProxy = async (probe: NetworkProbeResult): Promise<{ ok: boolean; message: string }> => {
    if (!proxyControlEnabled) return { ok: false, message: '代理控制已在测试模式下禁用。' };
    const port = proxyPortOf(probe.proxy.url);
    if (!probe.proxy.configured || !probe.proxy.url || !port) {
      return { ok: false, message: '未检测到可用的系统 HTTP 代理，无法重新打开代理。' };
    }
    const owner =
      (probe.proxy.owner ? toOwnerRecord(probe.proxy.owner, new Date()) : undefined) ??
      (await readOwnerRecord(proxyOwnerPath).catch(() => undefined));
    if (!owner) return { ok: false, message: '尚未记录代理程序信息，请先手动启动一次代理后再试。' };
    cachedOwner = null;
    const result = await restartProxyProcess({
      owner,
      port,
      platform: process.platform,
      isListening: () => checkTcpReachable(probe.proxy.url as string, 1200).catch(() => false)
    });
    return { ok: result.ok, message: result.message };
  };

  const flushDns = async (): Promise<{ ok: boolean; message?: string }> => {
    if (process.env.CODEXVAULT_SKIP_DNS_FLUSH === '1') return { ok: true, message: '已跳过（测试模式）' };
    const result = await flushDnsCache(process.platform);
    return { ok: result.ok, ...(result.detail ? { message: result.detail } : {}) };
  };

  const syncUserEnv = async (probe: NetworkProbeResult, enabled: boolean): Promise<{ changed: boolean; message?: string }> => {
    if (!userEnvEnabled) return { changed: false };
    const options = { platform: process.platform, statePath: userEnvStatePath };
    const info = await detectSystemProxy({ env: process.env, platform: process.platform }).catch(() => undefined);
    const applyOptions = { ...options, ...(info?.bypass ? { bypass: info.bypass } : {}) };
    if (!enabled || !probe.proxy.configured || !probe.proxy.url) {
      const cleared = await clearUserProxyEnv(options).catch(() => ({ changed: false }));
      if (!cleared.changed) return { changed: false };
      return { changed: true, message: enabled ? '系统代理已关闭，已移除用户级代理环境变量。' : '已移除 CodexVault 写入的用户级代理环境变量。' };
    }
    // New Codex builds read the OS proxy for their Rust core, but the Electron durable WebSocket still
    // needs NODE_USE_ENV_PROXY=1 + HTTPS_PROXY/HTTP_PROXY. Keep the user-level variables so Codex also
    // gets the proxy when launched from the Start menu or the Store entry.
    const applied = await applyUserProxyEnv(probe.proxy.url, applyOptions).catch(() => ({ changed: false, values: {} }));
    return applied.changed
      ? { changed: true, message: '已更新用户级代理环境变量，新启动的 Codex 将自动带代理（含 durable WebSocket）。' }
      : { changed: false };
  };

  const buildHealthSnapshot = async (probe?: NetworkProbeResult): Promise<NetworkHealthSnapshot> => {
    const current = probe ?? (await runProbe());
    const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const entries = await readNetworkHistory(dataDir, since).catch(() => []);
    const history = summarizeNetworkHistory(entries, Date.now(), 60, 1);
    const values: Record<string, string> = await readUserProxyEnv({ platform: process.platform }).catch(
      () => ({}) as Record<string, string>
    );
    const settings = store.getSettings();
    const userValues: Record<string, string> = {};
    for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'NODE_USE_ENV_PROXY', 'NO_PROXY']) {
      if (values[key] !== undefined) userValues[key] = values[key];
    }
    const realtime = await readCodexRealtimeState(process.env).catch(() => undefined);
    const envProxyRequired = codexCapabilities.envProxyRequired || !codexCapabilities.nativeSystemProxy;
    const injection = envProxyRequired
      ? settings.codexGlobalProxyEnv || codexCapabilities.envProxyRequired
        ? 'legacy'
        : 'off'
      : codexCapabilities.nativeSystemProxy
        ? 'native'
        : 'off';
    const injectionDetail = codexCapabilities.envProxyRequired
      ? '新版 Codex 的核心可读取系统代理，但 Electron durable WebSocket 仍需注入 HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY；CodexVault 会自动注入并同步用户级变量。'
      : codexCapabilities.nativeSystemProxy
        ? '新版 Codex 自行读取系统代理，无需注入代理环境变量。'
        : settings.codexGlobalProxyEnv
          ? '当前 Codex 需要注入代理环境变量才能走系统代理。'
          : '已关闭代理环境变量注入。';
    return {
      probe: current,
      history,
      userEnv: { supported: userEnvSupported, applied: values.NODE_USE_ENV_PROXY === '1' && Boolean(values.HTTPS_PROXY), values: userValues },
      proxyControlEnabled,
      autoRestartProxy: settings.autoRestartProxy,
      codexGlobalProxyEnv: settings.codexGlobalProxyEnv,
      codex: { capabilities: codexCapabilities, injection, injectionDetail },
      ...(realtime ? { realtime } : {})
    };
  };

  codexNetworkGuard = new CodexNetworkGuard({
    probe: runProbe,
    getSettings: () => store.getSettings(),
    repairCodex: async () => {
      const result = await service.repairCodexNetwork();
      return { message: result.message, envApplied: result.envApplied };
    },
    restartProxy,
    flushDns,
    syncUserEnv,
    isRestartBlocked: async () => {
      const apps = await readNativeAppStates(process.env).catch(() => []);
      const alive: string[] = [];
      for (const app of apps) {
        if (app.exited) continue;
        if (await isPidAlive(app.pid, process.platform).catch(() => false)) alive.push(app.name);
      }
      if (alive.length) return { blocked: true, reason: '检测到正在运行的 ' + alive.join('、') + ' 会话' };
      const rows = await readSqliteLogRows(resolveCodexHomeForLogs(process.env), { limit: 200 }).catch(() => ({
        available: false,
        rows: [],
        maxId: 0
      }));
      const nowSec = Math.floor(Date.now() / 1000);
      const voiceActive = rows.rows.some((row) => row.target.includes('realtime') && nowSec - Number(row.ts) <= 180);
      return voiceActive ? { blocked: true, reason: '检测到进行中的实时语音会话' } : { blocked: false };
    },
    onEvent: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.codexNetworkEvent, event);
      }
      void appendDiagnostic(dataDir, { scope: 'network-guard', message: event.message });
      const notify = event.type === 'auto-repaired' || event.type === 'proxy-restarted';
      if (notify && process.env.CODEXVAULT_DISABLE_NOTIFY !== '1' && Notification.isSupported()) {
        const notification = new Notification({
          title: event.type === 'auto-repaired' ? 'Codex 连接已自动修复' : '代理已重新打开',
          body: event.message,
          silent: false
        });
        notification.on('click', () => showMainWindow());
        notification.show();
      }
    }
  });

  const networkHealth = {
    probe: () => buildHealthSnapshot(),
    legacyCleanup: async (): Promise<LegacyCleanupResult> => {
      const result = await runLegacyCleanup({
        dataDir,
        syncUserEnv: async () => {
          const probe = await runProbe();
          const synced = await syncUserEnv(probe, store.getSettings().codexGlobalProxyEnv);
          return { changed: synced.changed, ...(synced.message ? { detail: synced.message } : {}) };
        },
        migrateSettings: async () => {
          if (!codexCapabilities.envProxyRequired) {
            return { changed: false, detail: '当前 Codex 无需用户级代理环境变量，保留现有设置' };
          }
          if (store.getSettings().codexGlobalProxyEnv === true) {
            return { changed: false, detail: '已开启用户级代理环境变量（durable WebSocket 需要）' };
          }
          await service.updateSettings({ codexGlobalProxyEnv: true });
          return { changed: true, detail: '已开启「为所有 Codex 启动方式写入用户级代理环境变量」，保障 durable WebSocket 走代理' };
        },
        recheck: async () => {
          networkMonitor?.reset();
          codexNetworkGuard?.reset();
          const probe = await runProbe();
          return probe.title;
        }
      });
      await refreshCapabilities().catch(() => undefined);
      return result;
    },
    cleanup: async (): Promise<NetworkCleanupResult> => {
      const outcome = await runNetworkCleanup({
        platform: process.platform,
        env: process.env,
        flushDns,
        resetAppState: async () => {
          networkMonitor?.reset();
          codexNetworkGuard?.reset();
          return { ok: true, detail: '已重置网络探测缓存与失败计数' };
        },
        restartProxy: async (probe) => {
          const result = await restartProxy(probe);
          return { ok: result.ok, message: result.message };
        },
        probe: runProbe
      });
      const snapshot = await buildHealthSnapshot(outcome.probe);
      return { ok: outcome.ok, message: outcome.message, steps: outcome.steps, snapshot };
    },
    restartProxy: async (): Promise<NetworkRestartProxyResult> => {
      const before = await runProbe();
      const result = await restartProxy(before);
      const snapshot = await buildHealthSnapshot(await runProbe());
      return { ok: result.ok, message: result.message, snapshot };
    }
  };

  const backupPassphrases = new BackupPassphraseStore({
    dataDir,
    encryptText: (plain) => store.encryptText(plain),
    decryptText: (cipher) => store.decryptText(cipher)
  });

  registerIpc({
    service,
    login: loginController,
    cloud: cloudService,
    network: networkMonitor,
    networkHealth,
    codexCapabilities: () => codexCapabilities,
    dataDir,
    getWindow: () => mainWindow,
    backupPassphrases,
    onSettingsChanged: () => {
      restartScheduler();
      backgroundKeeper?.restart();
      applyLaunchAtLogin();
      updateTrayMenu();
    },
    onCodexRepaired: (result) => {
      if (result.envApplied) codexNetworkGuard?.noteRepair();
    }
  });

  startHidden = process.argv.includes('--autostart') && store.getSettings().closeToTray;
  if (startHidden && process.platform === 'darwin') app.dock?.hide();
  createTray();
  if (!tray) startHidden = false;
  createWindow();
  networkMonitor.start();
  restartScheduler();
  if (userEnvEnabled && process.env.CODEXVAULT_NO_AUTO_START !== '1') {
    // Apply the user-level proxy variables right away so a Codex launched from the shell inherits them
    // even before the guard's first delayed tick.
    void runProbe()
      .then((probe) => syncUserEnv(probe, store.getSettings().codexGlobalProxyEnv))
      .catch(() => undefined);
  }
  if (process.env.CODEXVAULT_NO_AUTO_START !== '1') {
    backgroundKeeper.start();
    codexNetworkGuard.start();
  }
  applyLaunchAtLogin();
  const idleTrim = setInterval(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      void mainWindow.webContents.session.clearCache().catch(() => undefined);
    }
  }, 10 * 60_000);
  idleTrim.unref?.();

  app.on('second-instance', () => showMainWindow());
  app.on('activate', () => {
    if (app.isReady()) showMainWindow();
  });

  if (store.listAccounts().length > 0 && process.env.CODEXVAULT_NO_AUTO_START !== '1') {
    const timer = setTimeout(() => {
      void service.refresh(undefined, { trigger: 'startup', forceSubscription: true }).catch(() => undefined);
    }, 900);
    timer.unref?.();
  }
}

if (!skipSingleInstanceLock && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('before-quit', () => {
    isQuitting = true;
    loginController?.cancel();
    lanzouController?.cancel();
    networkMonitor?.stop();
    backgroundKeeper?.stop();
    codexNetworkGuard?.stop();
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  bootstrap().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[CodexVault] Failed to start:', message);
    if (app.isReady()) {
      // Lazy import avoids pulling dialog before app is ready.
      const { dialog } = require('electron') as typeof import('electron');
      dialog.showErrorBox('CodexVault 启动失败', `无法初始化本机保险库：${message}`);
    }
    app.quit();
  });
}
