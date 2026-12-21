export const APP_NAME = 'CodexVault';
export const APP_TAGLINE = '凭证管家';

export const IPC = {
  snapshot: 'vault:snapshot',
  scanLocal: 'vault:scan-local',
  importLocal: 'vault:import-local',
  addCredential: 'vault:add-credential',
  updateAccount: 'vault:update-account',
  removeAccount: 'vault:remove-account',
  refresh: 'vault:refresh',
  switchAccount: 'vault:switch-account',
  switchProgressEvent: 'vault:switch-progress',
  runtimeDetect: 'vault:runtime-detect',
  resumeAction: 'vault:resume-action',
  loginStart: 'vault:login-start',
  loginCancel: 'vault:login-cancel',
  loginProgressEvent: 'vault:login-progress',
  totpCode: 'vault:totp-code',
  exportBackup: 'vault:export-backup',
  importBackup: 'vault:import-backup',
  backupPassphraseStatus: 'vault:backup-passphrase-status',
  cloudStatus: 'cloud:status',
  cloudBackup: 'cloud:backup',
  cloudRestore: 'cloud:restore',
  cloudDisconnect: 'cloud:disconnect',
  cloudCancel: 'cloud:cancel',
  cloudAccounts: 'cloud:accounts',
  cloudDelete: 'cloud:delete-account',
  cloudProgressEvent: 'cloud:progress',
  diagnosticsSummary: 'diagnostics:summary',
  diagnosticsClear: 'diagnostics:clear',
  reportClientError: 'diagnostics:client-error',
  codexOpen: 'codex:open',
  codexClose: 'codex:close',
  codexRepairNetwork: 'codex:repair-network',
  networkStatus: 'network:status',
  networkCheck: 'network:check',
  networkStatusEvent: 'network:updated',
  codexNetworkEvent: 'codex:network-event',
  updateSettings: 'vault:update-settings',
  pickAuthFile: 'dialog:pick-auth-file',
  openExternal: 'shell:open-external',
  openDataDir: 'shell:open-data-dir',
  snapshotEvent: 'vault:updated'
} as const;

export const DEFAULT_SETTINGS = {
  refreshIntervalMin: 5,
  launchAtLogin: false,
  closeToTray: true,
  lowQuotaNotify: true,
  lowQuotaThreshold: 20,
  autoSwitchOnLowQuota: false,
  autoSwitchThreshold: 15,
  autoRenewTokens: true,
  autoCheckSubscription: true,
  autoRepairCodexNetwork: true
} as const;

export const USAGE_PAGE_URL = 'https://chatgpt.com/codex/settings/usage';
