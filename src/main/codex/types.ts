import type { CodexFlavor } from '../../shared/types';

export interface RawCodexLogEntry {
  at: string;
  atMs: number;
  level: string;
  source: 'sqlite' | 'text';
  message: string;
  target?: string;
  file?: string;
  detail?: string;
}

export interface CodexLogCapabilities {
  sqliteLogs: boolean;
  textLogs: boolean;
}

export interface CodexDesktopInstallation {
  flavor: Exclude<CodexFlavor, 'cli'>;
  path?: string;
  version?: string;
}

export interface CodexCliInstallation {
  available: boolean;
  path?: string;
  version?: string;
}

export interface CodexInstallationsSnapshot {
  desktop?: CodexDesktopInstallation;
  cli: CodexCliInstallation;
}

export interface CodexEnvironmentSnapshot {
  home: string;
  authPath: string;
  configPath: string;
  installations: CodexInstallationsSnapshot;
  capabilities: CodexLogCapabilities;
}
