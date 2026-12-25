import { BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import { promises as fs } from 'node:fs';
import { basename } from 'node:path';
import { IPC } from '../shared/constants';
import type {
  AddCredentialInput,
  ApiResult,
  CodexCapabilities,
  CodexNetworkRepairResult,
  LegacyCleanupResult,
  BackupExportResult,
  BackupImportResult,
  CloudBackupInput,
  CloudRestoreInput,
  LoginStartInput,
  NetworkCleanupResult,
  NetworkHealthSnapshot,
  NetworkRestartProxyResult,
  PickedFile,
  Settings,
  VaultSnapshot
} from '../shared/types';
import type { CloudService } from './vault/cloud-service';
import { appendDiagnostic, clearDiagnostics, getDiagnosticsSummary } from './vault/diagnostics';
import { VaultCryptoError } from './vault/crypto-types';
import type { LoginController } from './vault/login-controller';
import type { BackupPassphraseStore } from './vault/passphrase-store';
import type { NetworkMonitor } from './vault/network-monitor';
import { OpenAIRequestError } from './vault/openai-client';
import type { VaultService } from './vault/service';
import { VaultValidationError } from './vault/store';
import { unknownCapabilities } from './vault/codex-capabilities';

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'chatgpt.com',
  'www.chatgpt.com',
  'openai.com',
  'www.openai.com',
  'platform.openai.com',
  'help.openai.com',
  'auth.openai.com',
  'github.com',
  'www.github.com'
]);

export function isSafeExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 2048) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function friendlyError(err: unknown): string {
  if (err instanceof VaultValidationError || err instanceof VaultCryptoError) return err.message;
  if (err instanceof OpenAIRequestError) {
    if (/code exchange/i.test(err.message)) {
      if (err.code === 'network' || err.code === 'timeout') return '无法连接 OpenAI，请检查网络或系统代理后重试。';
      return '登录未完成，请重试。';
    }
    if (err.code === 'auth') return '登录凭证无效或已过期，请重新登录 Codex 后同步。';
    if (err.code === 'network' || err.code === 'timeout') return '无法连接 OpenAI，请检查网络或系统代理后重试。';
    return '与 OpenAI 通信失败，请稍后重试。';
  }
  if (err instanceof Error && err.message) {
    // Avoid leaking protocol internals / stack traces to the renderer.
    if (/invoking remote method|ipc/i.test(err.message)) return '操作失败，请重试。';
    return err.message;
  }
  return '操作失败，请重试。';
}

async function guard<T>(task: () => Promise<T>): Promise<ApiResult<T>> {
  try {
    return { ok: true, data: await task() };
  } catch (err) {
    return { ok: false, error: friendlyError(err) };
  }
}

export interface RegisterIpcOptions {
  service: VaultService;
  login: LoginController;
  cloud: CloudService;
  network: NetworkMonitor;
  dataDir: string;
  getWindow: () => BrowserWindow | null;
  onSettingsChanged?: (snapshot: VaultSnapshot) => void;
  onCodexRepaired?: (result: CodexNetworkRepairResult) => void;
  backupPassphrases?: BackupPassphraseStore;
  networkHealth: {
    probe: () => Promise<NetworkHealthSnapshot>;
    cleanup: () => Promise<NetworkCleanupResult>;
    restartProxy: () => Promise<NetworkRestartProxyResult>;
    legacyCleanup?: () => Promise<LegacyCleanupResult>;
  };
  codexCapabilities?: () => CodexCapabilities | Promise<CodexCapabilities>;
}

export function registerIpc(options: RegisterIpcOptions): void {
  const { service, login, cloud, network, dataDir, getWindow } = options;

  ipcMain.handle(IPC.snapshot, () => service.getSnapshot());

  ipcMain.handle(IPC.scanLocal, () => service.scanLocal());

  ipcMain.handle(IPC.importLocal, (_event, candidateId: unknown) =>
    guard(async () => {
      if (typeof candidateId !== 'string' || !candidateId) throw new VaultValidationError('凭证候选无效，请重新扫描。');
      return service.importLocal(candidateId);
    })
  );

  ipcMain.handle(IPC.addCredential, (_event, input: unknown) =>
    guard(() => service.addCredential(input as AddCredentialInput))
  );

  ipcMain.handle(IPC.updateAccount, (_event, id: unknown, patch: unknown) =>
    guard(async () => {
      if (typeof id !== 'string' || !id) throw new VaultValidationError('账户无效。');
      const safePatch = patch && typeof patch === 'object' ? (patch as { label?: string; note?: string }) : {};
      const clean: { label?: string; note?: string } = {};
      if (safePatch.label !== undefined) clean.label = safePatch.label;
      if (safePatch.note !== undefined) clean.note = safePatch.note;
      return service.updateAccount(id, clean);
    })
  );

  ipcMain.handle(IPC.removeAccount, (_event, id: unknown) =>
    guard(async () => {
      if (typeof id !== 'string' || !id) throw new VaultValidationError('账户无效。');
      return service.removeAccount(id);
    })
  );

  ipcMain.handle(IPC.refresh, (_event, accountId: unknown) => {
    const ids = typeof accountId === 'string' && accountId ? accountId : undefined;
    return service.refresh(ids, { trigger: 'manual', forceSubscription: true });
  });

  ipcMain.handle(IPC.switchAccount, (_event, accountId: unknown) =>
    guard(async () => {
      if (typeof accountId !== 'string' || !accountId) throw new VaultValidationError('账户无效。');
      return service.switchAccount(accountId);
    })
  );

  ipcMain.handle(IPC.updateSettings, (_event, patch: unknown) =>
    guard(async () => {
      const safePatch = patch && typeof patch === 'object' ? (patch as Partial<Settings>) : {};
      const snapshot = await service.updateSettings(safePatch);
      options.onSettingsChanged?.(snapshot);
      return snapshot;
    })
  );

  ipcMain.handle(IPC.runtimeDetect, () => service.refreshRuntime());

  ipcMain.handle(IPC.loginStart, (_event, input: unknown) => guard(() => login.start(input as LoginStartInput)));

  ipcMain.handle(IPC.loginCancel, () => {
    login.cancel();
  });

  ipcMain.handle(IPC.totpCode, (_event, accountId: unknown) =>
    guard(async () => {
      if (typeof accountId !== 'string' || !accountId) throw new VaultValidationError('账户无效。');
      return service.getTotpForAccount(accountId);
    })
  );

  ipcMain.handle(IPC.exportBackup, (_event, passphrase: unknown) =>
    guard<BackupExportResult | null>(async () => {
      if (typeof passphrase !== 'string') throw new VaultValidationError('请输入备份密码。');
      const backup = await service.createBackup(passphrase);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const defaultName = 'CodexVault-backup-' + stamp + '.cvault';
      const smokePath = process.env.CODEXVAULT_BACKUP_SAVE_PATH?.trim();
      let targetPath: string | undefined;
      if (smokePath) {
        targetPath = smokePath;
      } else {
        const win = getWindow();
        const dialogOptions: Electron.SaveDialogOptions = {
          title: '导出账户备份',
          defaultPath: defaultName,
          filters: [{ name: 'CodexVault 备份', extensions: ['cvault'] }]
        };
        const picked = win ? await dialog.showSaveDialog(win, dialogOptions) : await dialog.showSaveDialog(dialogOptions);
        if (picked.canceled || !picked.filePath) return null;
        targetPath = picked.filePath;
      }
      await fs.writeFile(targetPath, backup.json, { encoding: 'utf8', mode: 0o600 });
      await options.backupPassphrases?.save(passphrase).catch(() => undefined);
      return { fileName: basename(targetPath), count: backup.count };
    })
  );

  ipcMain.handle(IPC.importBackup, (_event, passphrase: unknown) =>
    guard<BackupImportResult | null>(async () => {
      const rawPassphrase = typeof passphrase === 'string' ? passphrase : '';
      const savedPassphrase = rawPassphrase
        ? undefined
        : await options.backupPassphrases?.get().catch(() => undefined);
      const effectivePassphrase = rawPassphrase || savedPassphrase || '';
      if (effectivePassphrase.trim().length === 0) throw new VaultValidationError('请输入备份密码。');
      if (effectivePassphrase.length < 8) throw new VaultValidationError('备份密码至少 8 位。');
      const smokePath = process.env.CODEXVAULT_BACKUP_OPEN_PATH?.trim();
      let sourcePath: string | undefined;
      if (smokePath) {
        sourcePath = smokePath;
      } else {
        const win = getWindow();
        const dialogOptions: Electron.OpenDialogOptions = {
          title: '选择账户备份',
          properties: ['openFile'],
          filters: [
            { name: 'CodexVault 备份', extensions: ['cvault'] },
            { name: '所有文件', extensions: ['*'] }
          ]
        };
        const picked = win ? await dialog.showOpenDialog(win, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
        if (picked.canceled || !picked.filePaths[0]) return null;
        sourcePath = picked.filePaths[0];
      }
      const stat = await fs.stat(sourcePath);
      if (!stat.isFile()) throw new VaultValidationError('请选择一个备份文件。');
      if (stat.size > 20 * 1024 * 1024) throw new VaultValidationError('备份文件过大。');
      const text = await fs.readFile(sourcePath, 'utf8');
      const restored = await service.restoreBackup(effectivePassphrase, text);
      await options.backupPassphrases?.save(effectivePassphrase).catch(() => undefined);
      options.onSettingsChanged?.(restored.snapshot);
      return {
        snapshot: restored.snapshot,
        importedCount: restored.importedCount,
        updatedCount: restored.updatedCount,
        addedAccounts: restored.addedAccounts,
        updatedAccounts: restored.updatedAccounts
      };
    })
  );

  ipcMain.handle(IPC.backupPassphraseStatus, async () => ({
    hasPassphrase: Boolean(await options.backupPassphrases?.get().catch(() => undefined))
  }));

  ipcMain.handle(IPC.cloudStatus, () => guard(() => cloud.getStatus()));

  ipcMain.handle(IPC.cloudBackup, (_event, input: unknown) =>
    guard(() => cloud.backup((input && typeof input === 'object' ? input : {}) as CloudBackupInput))
  );

  ipcMain.handle(IPC.cloudRestore, (_event, input: unknown) =>
    guard(async () => {
      const restored = await cloud.restore((input && typeof input === 'object' ? input : {}) as CloudRestoreInput);
      options.onSettingsChanged?.(restored.snapshot);
      return restored;
    })
  );

  ipcMain.handle(IPC.cloudDisconnect, () => guard(() => cloud.disconnect()));

  ipcMain.handle(IPC.cloudCancel, () => {
    cloud.cancel();
  });

  ipcMain.handle(IPC.cloudAccounts, (_event, input: unknown) =>
    guard(() => cloud.listCloudAccounts((input && typeof input === 'object' ? input : {}) as CloudBackupInput))
  );

  ipcMain.handle(IPC.cloudDelete, (_event, input: unknown) =>
    guard(async () => {
      const payload = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      if (typeof payload.key !== 'string' || !payload.key) throw new VaultValidationError('请选择要删除的云端凭证。');
      const deleted = await cloud.deleteCloudAccount({
        ...(typeof payload.username === 'string' ? { username: payload.username } : {}),
        ...(typeof payload.password === 'string' ? { password: payload.password } : {}),
        ...(typeof payload.passphrase === 'string' ? { passphrase: payload.passphrase } : {}),
        key: payload.key,
        keepLocal: payload.keepLocal !== false
      });
      if (deleted.removedLocal) options.onSettingsChanged?.(deleted.snapshot);
      return deleted;
    })
  );

  ipcMain.handle(IPC.codexCapabilities, () =>
    Promise.resolve(options.codexCapabilities?.()).then((caps) => caps ?? unknownCapabilities())
  );

  ipcMain.handle(IPC.legacyCleanup, () =>
    guard(async () => {
      if (!options.networkHealth.legacyCleanup) throw new VaultValidationError('当前版本不支持彻底清理。');
      return options.networkHealth.legacyCleanup();
    })
  );

  ipcMain.handle(IPC.diagnosticsSummary, () => getDiagnosticsSummary(dataDir));

  ipcMain.handle(IPC.diagnosticsClear, () => clearDiagnostics(dataDir));

  ipcMain.handle(IPC.reportClientError, async (_event, input: unknown) => {
    const payload = input && typeof input === 'object' ? (input as { message?: unknown; stack?: unknown }) : {};
    const message = typeof payload.message === 'string' && payload.message ? payload.message : '渲染层错误';
    const stack = typeof payload.stack === 'string' ? payload.stack : undefined;
    await appendDiagnostic(dataDir, { scope: 'renderer', message, ...(stack ? { detail: stack } : {}) });
  });

  ipcMain.handle(IPC.codexOpen, () => guard(() => service.openCodexApp()));

  ipcMain.handle(IPC.codexClose, () => guard(() => service.closeCodexApp()));

  ipcMain.handle(IPC.codexRepairNetwork, () =>
    guard(async () => {
      const repaired = await service.repairCodexNetwork();
      options.onCodexRepaired?.(repaired);
      return repaired;
    })
  );

  ipcMain.handle(IPC.networkStatus, () => network.getStatus());

  ipcMain.handle(IPC.networkCheck, () => network.checkNow());

  ipcMain.handle(IPC.networkProbe, () => options.networkHealth.probe());

  ipcMain.handle(IPC.networkCleanup, () => guard(() => options.networkHealth.cleanup()));

  ipcMain.handle(IPC.networkRestartProxy, () => guard(() => options.networkHealth.restartProxy()));

  ipcMain.handle(IPC.resumeAction, (_event, id: unknown, action: unknown) =>
    guard(async () => {
      if (typeof id !== 'string' || !id) throw new VaultValidationError('续接点无效。');
      if (action !== 'resume' && action !== 'dismiss') throw new VaultValidationError('操作无效。');
      const result = action === 'resume' ? await service.continueResumePoint(id) : await service.dismissResumePoint(id);
      if (result.prompt) clipboard.writeText(result.prompt);
      return result;
    })
  );

  ipcMain.handle(IPC.pickAuthFile, () =>
    guard<PickedFile | null>(async () => {
      const win = getWindow();
      const dialogOptions: Electron.OpenDialogOptions = {
        title: '选择 Codex auth.json',
        buttonLabel: '读取凭证',
        properties: ['openFile'],
        filters: [
          { name: 'Codex 凭证 (JSON)', extensions: ['json'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      };
      const picked = win ? await dialog.showOpenDialog(win, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
      if (picked.canceled || !picked.filePaths[0]) return null;
      const filePath = picked.filePaths[0];
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) throw new VaultValidationError('请选择一个 JSON 文件。');
      if (stat.size > 1_000_000) throw new VaultValidationError('文件超过 1 MB，已拒绝读取。');
      const content = await fs.readFile(filePath, 'utf8');
      return { fileName: basename(filePath), content };
    })
  );

  ipcMain.handle(IPC.openExternal, async (_event, url: unknown) => {
    if (!isSafeExternalUrl(url)) return;
    try {
      await shell.openExternal(url);
    } catch {
      // Ignore shell failures; the UI never depends on the browser launching.
    }
  });

  ipcMain.handle(IPC.openDataDir, async () => {
    try {
      await fs.mkdir(dataDir, { recursive: true });
      await shell.openPath(dataDir);
    } catch {
      // Ignore open failures.
    }
  });
}
