import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/constants';
import type {
  AddCredentialInput,
  ApiResult,
  BackupExportResult,
  BackupImportResult,
  BackupPassphraseStatus,
  CloudBackupInput,
  CloudBackupResult,
  CloudDeleteInput,
  CloudProgressEvent,
  CloudRestoreInput,
  CloudRestoreResult,
  CloudStatus,
  CodexCapabilities,
  CodexNetworkGuardEvent,
  CodexNetworkRepairResult,
  CodexVaultApi,
  LegacyCleanupResult,
  NetworkCleanupResult,
  NetworkHealthSnapshot,
  NetworkRestartProxyResult,
  LoginProgressEvent,
  LoginResult,
  LoginStartInput,
  NetworkStatus,
  PickedFile,
  RefreshResult,
  ResumeActionResult,
  ScanResult,
  Settings,
  SwitchProgressEvent,
  SwitchResult,
  TotpCodeResult,
  VaultSnapshot
} from '../shared/types';

const api: CodexVaultApi = {
  getSnapshot: () => ipcRenderer.invoke(IPC.snapshot) as Promise<VaultSnapshot>,
  scanLocal: () => ipcRenderer.invoke(IPC.scanLocal) as Promise<ScanResult>,
  importLocal: (candidateId: string) => ipcRenderer.invoke(IPC.importLocal, candidateId),
  addCredential: (input: AddCredentialInput) => ipcRenderer.invoke(IPC.addCredential, input),
  updateAccount: (id, patch) => ipcRenderer.invoke(IPC.updateAccount, id, patch),
  removeAccount: (id: string) => ipcRenderer.invoke(IPC.removeAccount, id),
  refresh: (accountId?: string) => ipcRenderer.invoke(IPC.refresh, accountId) as Promise<RefreshResult>,
  switchAccount: (accountId: string) => ipcRenderer.invoke(IPC.switchAccount, accountId) as Promise<ApiResult<SwitchResult>>,
  detectRuntime: () => ipcRenderer.invoke(IPC.runtimeDetect) as Promise<VaultSnapshot>,
  resumeAction: (id: string, action: 'resume' | 'dismiss') =>
    ipcRenderer.invoke(IPC.resumeAction, id, action) as Promise<ApiResult<ResumeActionResult>>,
  startLogin: (input: LoginStartInput) => ipcRenderer.invoke(IPC.loginStart, input) as Promise<ApiResult<LoginResult>>,
  cancelLogin: () => ipcRenderer.invoke(IPC.loginCancel).then(() => undefined),
  getTotpCode: (accountId: string) => ipcRenderer.invoke(IPC.totpCode, accountId) as Promise<ApiResult<TotpCodeResult>>,
  exportBackup: (passphrase: string) =>
    ipcRenderer.invoke(IPC.exportBackup, passphrase) as Promise<ApiResult<BackupExportResult | null>>,
  importBackup: (passphrase: string) =>
    ipcRenderer.invoke(IPC.importBackup, passphrase) as Promise<ApiResult<BackupImportResult | null>>,
  backupPassphraseStatus: () => ipcRenderer.invoke(IPC.backupPassphraseStatus) as Promise<BackupPassphraseStatus>,
  cloudStatus: () => ipcRenderer.invoke(IPC.cloudStatus) as Promise<ApiResult<CloudStatus>>,
  cloudBackup: (input: CloudBackupInput) => ipcRenderer.invoke(IPC.cloudBackup, input) as Promise<ApiResult<CloudBackupResult>>,
  cloudRestore: (input: CloudRestoreInput) => ipcRenderer.invoke(IPC.cloudRestore, input) as Promise<ApiResult<CloudRestoreResult>>,
  cloudDisconnect: () => ipcRenderer.invoke(IPC.cloudDisconnect) as Promise<ApiResult<CloudStatus>>,
  cloudCancel: () => ipcRenderer.invoke(IPC.cloudCancel).then(() => undefined),
  cloudAccounts: (input: CloudBackupInput) => ipcRenderer.invoke(IPC.cloudAccounts, input),
  cloudDeleteAccount: (input: CloudDeleteInput) => ipcRenderer.invoke(IPC.cloudDelete, input),
  diagnosticsSummary: () => ipcRenderer.invoke(IPC.diagnosticsSummary),
  diagnosticsClear: () => ipcRenderer.invoke(IPC.diagnosticsClear),
  reportClientError: (entry: { message: string; stack?: string }) => ipcRenderer.invoke(IPC.reportClientError, entry).then(() => undefined),
  codexCapabilities: () => ipcRenderer.invoke(IPC.codexCapabilities) as Promise<CodexCapabilities>,
  legacyCleanup: () => ipcRenderer.invoke(IPC.legacyCleanup) as Promise<ApiResult<LegacyCleanupResult>>,
  networkProbe: () => ipcRenderer.invoke(IPC.networkProbe) as Promise<NetworkHealthSnapshot>,
  networkCleanup: () => ipcRenderer.invoke(IPC.networkCleanup) as Promise<ApiResult<NetworkCleanupResult>>,
  networkRestartProxy: () => ipcRenderer.invoke(IPC.networkRestartProxy) as Promise<ApiResult<NetworkRestartProxyResult>>,
  openCodex: () => ipcRenderer.invoke(IPC.codexOpen),
  closeCodex: () => ipcRenderer.invoke(IPC.codexClose),
  repairCodexNetwork: () => ipcRenderer.invoke(IPC.codexRepairNetwork) as Promise<ApiResult<CodexNetworkRepairResult>>,
  networkStatus: () => ipcRenderer.invoke(IPC.networkStatus) as Promise<NetworkStatus | null>,
  checkNetwork: () => ipcRenderer.invoke(IPC.networkCheck) as Promise<NetworkStatus>,
  updateSettings: (patch: Partial<Settings>) => ipcRenderer.invoke(IPC.updateSettings, patch),
  pickAuthFile: () => ipcRenderer.invoke(IPC.pickAuthFile) as Promise<ApiResult<PickedFile | null>>,
  openExternal: (url: string) => ipcRenderer.invoke(IPC.openExternal, url) as Promise<void>,
  openDataDir: () => ipcRenderer.invoke(IPC.openDataDir) as Promise<void>,
  onSnapshot: (callback: (snapshot: VaultSnapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: VaultSnapshot): void => callback(snapshot);
    ipcRenderer.on(IPC.snapshotEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC.snapshotEvent, listener);
    };
  },
  onSwitchProgress: (callback: (event: SwitchProgressEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: SwitchProgressEvent): void => callback(progress);
    ipcRenderer.on(IPC.switchProgressEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC.switchProgressEvent, listener);
    };
  },
  onLoginProgress: (callback: (event: LoginProgressEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: LoginProgressEvent): void => callback(progress);
    ipcRenderer.on(IPC.loginProgressEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC.loginProgressEvent, listener);
    };
  },
  onCloudProgress: (callback: (event: CloudProgressEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: CloudProgressEvent): void => callback(progress);
    ipcRenderer.on(IPC.cloudProgressEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC.cloudProgressEvent, listener);
    };
  },
  onNetworkStatus: (callback: (status: NetworkStatus) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: NetworkStatus): void => callback(status);
    ipcRenderer.on(IPC.networkStatusEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC.networkStatusEvent, listener);
    };
  },
  onCodexNetworkEvent: (callback: (event: CodexNetworkGuardEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: CodexNetworkGuardEvent): void => callback(payload);
    ipcRenderer.on(IPC.codexNetworkEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC.codexNetworkEvent, listener);
    };
  }
};

contextBridge.exposeInMainWorld('codexvault', api);
