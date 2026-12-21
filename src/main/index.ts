import { app, BrowserWindow, Menu, Notification, Tray, nativeImage, net, shell } from 'electron';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { APP_NAME, IPC } from '../shared/constants';
import type { NetworkProxyStatus, QuotaWindow, VaultSnapshot } from '../shared/types';
import { isSafeExternalUrl, registerIpc } from './ipc';
import { NetworkMonitor } from './vault/network-monitor';
import { appendDiagnostic, readCodexReconnectState } from './vault/diagnostics';
import { BackgroundKeeper } from './vault/background-keeper';
import { BackupPassphraseStore } from './vault/passphrase-store';
import { CodexNetworkGuard } from './vault/codex-network-guard';
import { checkTcpReachable, detectSystemProxy } from './vault/codex-proxy';
import { detectCodexProcesses } from './vault/process-detect';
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
  codexNetworkGuard = new CodexNetworkGuard({
    resolveProxy: resolveProxyState,
    readReconnects: () => readCodexReconnectState(process.env),
    isCodexRunning: async () => (await detectCodexProcesses(process.platform)).running,
    getSettings: () => store.getSettings(),
    repair: async () => {
      const result = await service.repairCodexNetwork();
      return { message: result.message };
    },
    onEvent: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.codexNetworkEvent, event);
      }
      void appendDiagnostic(dataDir, { scope: 'network-guard', message: event.message });
      if (event.type === 'auto-repaired' && process.env.CODEXVAULT_DISABLE_NOTIFY !== '1' && Notification.isSupported()) {
        const notification = new Notification({
          title: 'Codex 连接已自动修复',
          body: event.message,
          silent: false
        });
        notification.on('click', () => showMainWindow());
        notification.show();
      }
    }
  });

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
    dataDir,
    getWindow: () => mainWindow,
    backupPassphrases,
    onSettingsChanged: () => {
      restartScheduler();
      backgroundKeeper?.restart();
      applyLaunchAtLogin();
      updateTrayMenu();
    },
    onCodexRepaired: () => codexNetworkGuard?.noteRepair()
  });

  startHidden = process.argv.includes('--autostart') && store.getSettings().closeToTray;
  if (startHidden && process.platform === 'darwin') app.dock?.hide();
  createTray();
  if (!tray) startHidden = false;
  createWindow();
  networkMonitor.start();
  restartScheduler();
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
