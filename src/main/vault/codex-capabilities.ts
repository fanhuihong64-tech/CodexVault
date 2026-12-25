import { execFile } from 'node:child_process';
import { closeSync, openSync, promises as fs, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { CodexCapabilities } from '../../shared/types';

const execFileAsync = promisify(execFile);

export type CommandRunner = (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

export interface CapabilityDetectOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  codexHome?: string;
  /** Cache file so the (large) binary scan runs once per Codex build. */
  statePath?: string;
  run?: CommandRunner;
  now?: () => Date;
  maxScanBytes?: number;
}

const MARKERS = {
  nativeProxy: ['WinHttpGetIEProxyConfigForCurrentUser', 'network.proxy_url', 'Internet Settings'],
  websocket: ['responses_websocket'],
  realtime: ['realtime_webrtc', 'realtime_websocket'],
  authMode: ['auth_mode']
} as const;

const ALL_MARKERS = [...MARKERS.nativeProxy, ...MARKERS.websocket, ...MARKERS.realtime, ...MARKERS.authMode];

export function unknownCapabilities(now: Date = new Date(), detail?: string): CodexCapabilities {
  return {
    detected: false,
    nativeSystemProxy: false,
    websocketTransport: false,
    realtimeVoice: false,
    authModeField: false,
    source: 'unknown',
    checkedAt: now.toISOString(),
    ...(detail ? { detail } : {})
  };
}

/** Parses `Get-AppxPackage OpenAI.Codex | Select Version,InstallLocation | ConvertTo-Json -Compress`. */
export function parseAppxPackageJson(text: string): { version?: string; installLocation?: string } {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const record = item as { Version?: unknown; InstallLocation?: unknown };
      const version = typeof record.Version === 'string' ? record.Version : undefined;
      const installLocation = typeof record.InstallLocation === 'string' ? record.InstallLocation : undefined;
      if (version || installLocation) {
        return { ...(version ? { version } : {}), ...(installLocation ? { installLocation } : {}) };
      }
    }
  } catch {
    // Non-JSON output (older PowerShell) is ignored.
  }
  return {};
}

/** Reads CODEX_CLI_PATH from ~/.codex/config.toml without touching the file. */
export async function readCorePathFromConfig(codexHome: string): Promise<string | undefined> {
  try {
    const raw = await fs.readFile(join(codexHome, 'config.toml'), 'utf8');
    const match = /^\s*CODEX_CLI_PATH\s*=\s*['"]([^'"]+)['"]/m.exec(raw);
    const value = match?.[1]?.trim();
    return value ? value.replace(/\\\\/g, '\\') : undefined;
  } catch {
    return undefined;
  }
}

async function existsFile(path: string | undefined): Promise<boolean> {
  if (!path) return false;
  try {
    return (await fs.stat(path)).isFile();
  } catch {
    return false;
  }
}

export async function resolveCodexCorePath(options: {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  codexHome: string;
  installLocation?: string;
}): Promise<string | undefined> {
  const override = options.env.CODEXVAULT_CODEX_CORE_PATH?.trim();
  if (override && (await existsFile(override))) return override;
  const candidates: string[] = [];
  if (options.installLocation) {
    candidates.push(join(options.installLocation, 'app', 'resources', 'codex.exe'));
    candidates.push(join(options.installLocation, 'app', 'resources', 'codex'));
  }
  const fromConfig = await readCorePathFromConfig(options.codexHome);
  if (fromConfig) candidates.push(fromConfig);
  if (options.platform === 'darwin') {
    candidates.push('/Applications/Codex.app/Contents/Resources/codex');
    candidates.push(join(homedir(), 'Applications', 'Codex.app', 'Contents', 'Resources', 'codex'));
  } else if (options.platform !== 'win32') {
    candidates.push('/usr/local/bin/codex', '/usr/bin/codex');
  }
  for (const candidate of candidates) {
    if (await existsFile(candidate)) return candidate;
  }
  return undefined;
}

/** Streams the binary once and reports which capability markers it contains. */
export function scanBinaryMarkers(path: string, maxScanBytes = 512 * 1024 * 1024): Set<string> {
  const found = new Set<string>();
  let size = 0;
  try {
    size = statSync(path).size;
  } catch {
    return found;
  }
  const limit = Math.min(size, maxScanBytes);
  const chunk = 4 * 1024 * 1024;
  const overlap = 256;
  const buffer = Buffer.alloc(chunk);
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    let position = 0;
    let carry = '';
    while (position < limit && found.size < ALL_MARKERS.length) {
      const read = readSync(fd, buffer, 0, chunk, position);
      if (read <= 0) break;
      position += read;
      const text = carry + buffer.subarray(0, read).toString('latin1');
      for (const marker of ALL_MARKERS) {
        if (!found.has(marker) && text.includes(marker)) found.add(marker);
      }
      carry = text.slice(-overlap);
    }
  } catch {
    // Unreadable binary: return whatever was found so far.
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
  return found;
}

function capabilitiesFromMarkers(markers: Set<string>): Pick<CodexCapabilities, 'nativeSystemProxy' | 'websocketTransport' | 'realtimeVoice' | 'authModeField'> {
  const has = (list: readonly string[]): boolean => list.some((marker) => markers.has(marker));
  return {
    nativeSystemProxy: has(MARKERS.nativeProxy),
    websocketTransport: has(MARKERS.websocket),
    realtimeVoice: has(MARKERS.realtime),
    authModeField: has(MARKERS.authMode)
  };
}

interface CapabilityCacheFile {
  path: string;
  size: number;
  mtimeMs: number;
  capabilities: CodexCapabilities;
}

async function readCache(statePath: string | undefined, path: string): Promise<CodexCapabilities | undefined> {
  if (!statePath) return undefined;
  try {
    const parsed = JSON.parse(await fs.readFile(statePath, 'utf8')) as Partial<CapabilityCacheFile>;
    if (parsed.path !== path || typeof parsed.size !== 'number' || typeof parsed.mtimeMs !== 'number') return undefined;
    const info = statSync(path);
    if (info.size !== parsed.size || Math.round(info.mtimeMs) !== Math.round(parsed.mtimeMs)) return undefined;
    return parsed.capabilities;
  } catch {
    return undefined;
  }
}

async function writeCache(statePath: string | undefined, path: string, capabilities: CodexCapabilities): Promise<void> {
  if (!statePath) return;
  try {
    const info = statSync(path);
    const payload: CapabilityCacheFile = { path, size: info.size, mtimeMs: Math.round(info.mtimeMs), capabilities };
    await fs.mkdir(join(statePath, '..'), { recursive: true });
    await fs.writeFile(statePath, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // Caching is best-effort.
  }
}

async function readAppxPackage(platform: NodeJS.Platform, run: CommandRunner): Promise<{ version?: string; installLocation?: string }> {
  if (platform !== 'win32') return {};
  try {
    const script =
      "Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Select-Object Version,InstallLocation | ConvertTo-Json -Compress";
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
    return parseAppxPackageJson(stdout);
  } catch {
    return {};
  }
}

/**
 * Inspects the installed Codex build once and caches the result.
 * New builds read the OS system proxy themselves, stream turns over a WebSocket and run voice over WebRTC,
 * so CodexVault must stop injecting proxy environment variables for them.
 */
export async function detectCodexCapabilities(options: CapabilityDetectOptions = {}): Promise<CodexCapabilities> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? (() => new Date());
  const codexHome = options.codexHome ?? env.CODEX_HOME?.trim() ?? join(homedir(), '.codex');
  const run: CommandRunner =
    options.run ?? (async (command, args) => {
      const { stdout, stderr } = await execFileAsync(command, args, { timeout: 8000, maxBuffer: 1024 * 1024, windowsHide: true });
      return { stdout, stderr };
    });

  const appx = await readAppxPackage(platform, run);
  const corePath = await resolveCodexCorePath({ env, platform, codexHome, ...(appx.installLocation ? { installLocation: appx.installLocation } : {}) });
  if (!corePath) {
    return unknownCapabilities(now(), appx.version ? '未找到 Codex 核心程序（' + appx.version + '）' : '未找到 Codex 核心程序');
  }

  const cached = await readCache(options.statePath, corePath);
  if (cached) return { ...cached, checkedAt: now().toISOString() };

  const markers = scanBinaryMarkers(corePath, options.maxScanBytes);
  const capabilities: CodexCapabilities = {
    detected: true,
    ...(appx.version ? { version: appx.version } : {}),
    corePath,
    ...capabilitiesFromMarkers(markers),
    source: markers.size ? 'binary' : 'package',
    checkedAt: now().toISOString(),
    ...(markers.size ? {} : { detail: '核心程序可读，但未识别到能力标记，按旧版处理' })
  };
  await writeCache(options.statePath, corePath, capabilities);
  return capabilities;
}
