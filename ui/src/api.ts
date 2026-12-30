import type { ResumeAction } from './types';
import type {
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
  ScanResult,
  Settings,
  SwitchProgressEvent,
  SwitchResult,
  TotpCodeResult,
  VaultSnapshot,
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
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else off = unlisten;
      })
      .catch(() => undefined);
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
  if (import.meta.env.DEV) return (await import('./preview')).mockInvoke<T>(command, args);
  throw new Error('桌面服务未连接，请重启 CodexVault。');
}

export const tauri = {
  live: () => invoke<import('./types').LiveReport>('codex_live'),
  inventory: () => invoke<import('./types').Inventory>('codex_inventory'),
  getSnapshot: () => invoke<VaultSnapshot>('get_snapshot'),
  browserLogin: (request: string, expectedEmail?: string, targetId?: string) =>
    invoke<AddResult>('browser_login', { request, expectedEmail, targetId }),
  cancelBrowserLogin: (request: string) => invoke<void>('cancel_browser_login', { request }),
  exportAccount: (accountId: string, passphrase: string) =>
    invoke<boolean>('export_account', { accountId, passphrase }),
  setTotp: (accountId: string, input: string | null) =>
    invoke<VaultSnapshot>('set_totp', { accountId, input }),
  previewTotp: (input: string) => invoke<TotpCodeResult>('preview_totp', { input }),
  scanLocal: () => invoke<ScanResult>('scan_local'),
  importLocal: (candidateId: string) => invoke<AddResult>('import_local', { candidateId }),
  addCredential: (input: unknown) => invoke<AddResult>('add_credential', { input }),
  updateAccount: (id: string, patch: { label?: string; note?: string }) =>
    invoke<VaultSnapshot>('update_account', { id, patch }),
  removeAccount: (id: string) => invoke<VaultSnapshot>('remove_account', { id }),
  refreshAccounts: (accountId?: string) =>
    invoke<RefreshResult>('refresh_accounts', { accountId: accountId ?? null }),
  preflightAccount: (accountId: string) => invoke<VaultSnapshot>('preflight_account', { accountId }),
  switchAccount: (accountId: string, checkedAt?: string, fromId?: string | null) =>
    invoke<SwitchResult>('switch_account', {
      accountId,
      checkedAt: checkedAt ?? '',
      fromId: fromId ?? null,
    }),
  monitorStatus: () => invoke<MonitorStatus>('monitor_status'),
  quotaHistory: (accountId: string) => invoke<QuotaHistory>('quota_history', { accountId }),
  fusionOverview: (rangeHours: number, accountId?: string) =>
    invoke<FusionOverview>('fusion_overview', { rangeHours, accountId: accountId || null }),
  fusionSyncQuota: () => invoke<FusionQuotaSync>('fusion_sync_quota'),
  backupExport: (passphrase?: string) =>
    invoke<BackupExportResult>('backup_export', { passphrase: passphrase ?? null }),
  backupPickFile: () => invoke<string | null>('backup_pick_file'),
  backupImport: (text: string, passphrase?: string) =>
    invoke<BackupImportResult>('backup_import', { passphrase: passphrase ?? null, text }),
  backupPassphraseStatus: () => invoke<BackupPassphraseStatus>('backup_passphrase_status'),
  backupClearPassphrase: () => invoke<void>('backup_clear_passphrase'),
  backupSnapshots: () => invoke<BackupSnapshotInfo[]>('backup_snapshots'),
  backupRestoreSnapshot: (name: string) => invoke<BackupImportResult>('backup_restore_snapshot', { name }),
  syncLogin: (accountId: string) => invoke<AddResult | null>('sync_login', { accountId }),
  pickProject: () => invoke<string | null>('pick_project'),
  resumeAction: (id: string, action: ResumeAction) =>
    invoke<{ snapshot: VaultSnapshot; prompt?: string }>('resume_action', { id, action }),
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
  reportClientError: (message: string, stack?: string) =>
    invoke<void>('report_client_error', { message, stack: stack ?? null }),
  onSnapshot: (handler: (snapshot: VaultSnapshot) => void) =>
    subscribe<VaultSnapshot>('vault://snapshot', handler),
  onMonitor: (handler: (status: MonitorStatus) => void) =>
    subscribe<MonitorStatus>('vault://monitor', handler),
  onAutoSwitch: (handler: (outcome: AutoSwitchOutcome) => void) =>
    subscribe<AutoSwitchOutcome>('vault://auto-switch', handler),
  onNotify: (handler: (note: AppNotification) => void) =>
    subscribe<AppNotification>('vault://notify', handler),
  onSwitchProgress: (handler: (event: SwitchProgressEvent) => void) =>
    subscribe<SwitchProgressEvent>('vault://switch-progress', handler),
};
