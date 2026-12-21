import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { mergeCodexNoProxy, normalizeHttpProxyUrl } from './codex-proxy';

const execFileAsync = promisify(execFile);

export type EnvRunner = (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

export interface UserProxyEnvOptions {
  platform?: NodeJS.Platform;
  run?: EnvRunner;
  /** Where the previously applied values are remembered so clearing can restore the user's own NO_PROXY. */
  statePath?: string;
  now?: () => Date;
}

export interface UserProxyEnvStateFile {
  version: 1;
  applied: Record<string, string>;
  previousNoProxy?: string | null;
  at: string;
}

export const MANAGED_KEYS = ['HTTPS_PROXY', 'HTTP_PROXY', 'NODE_USE_ENV_PROXY'] as const;
export const NO_PROXY_KEY = 'NO_PROXY';
const REG_KEY = 'HKCU\\Environment';

const defaultRunner: EnvRunner = async (command, args) => {
  const { stdout, stderr } = await execFileAsync(command, args, { timeout: 8000, maxBuffer: 512 * 1024, windowsHide: true });
  return { stdout, stderr };
};

export function isUserEnvSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32';
}

/** Parses `reg query HKCU\Environment` output into a name → value map. */
export function parseRegEnvironment(stdout: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$/.exec(line);
    if (match) values[match[1]] = match[2].trim();
  }
  return values;
}

export function buildUserProxyEnv(proxyUrl: string, existingNoProxy?: string): Record<string, string> {
  const url = normalizeHttpProxyUrl(proxyUrl);
  if (!url) throw new Error('代理地址无效，无法写入用户级环境变量。');
  return {
    HTTPS_PROXY: url,
    HTTP_PROXY: url,
    NODE_USE_ENV_PROXY: '1',
    [NO_PROXY_KEY]: mergeCodexNoProxy(existingNoProxy)
  };
}

export function userEnvMatches(current: Record<string, string>, expected: Record<string, string>): boolean {
  return Object.entries(expected).every(([key, value]) => current[key] === value);
}

export async function readUserProxyEnv(options: UserProxyEnvOptions = {}): Promise<Record<string, string>> {
  const platform = options.platform ?? process.platform;
  if (!isUserEnvSupported(platform)) return {};
  const run = options.run ?? defaultRunner;
  try {
    const { stdout } = await run('reg.exe', ['query', REG_KEY]);
    return parseRegEnvironment(stdout);
  } catch {
    return {};
  }
}

async function readState(statePath: string | undefined): Promise<UserProxyEnvStateFile | undefined> {
  if (!statePath) return undefined;
  try {
    const parsed = JSON.parse(await fs.readFile(statePath, 'utf8')) as Partial<UserProxyEnvStateFile>;
    if (parsed.version !== 1 || typeof parsed.applied !== 'object' || !parsed.applied) return undefined;
    return parsed as UserProxyEnvStateFile;
  } catch {
    return undefined;
  }
}

async function writeState(statePath: string | undefined, state: UserProxyEnvStateFile): Promise<void> {
  if (!statePath) return;
  await fs.mkdir(dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, JSON.stringify(state, null, 2), 'utf8');
}

const BROADCAST_SCRIPT = [
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class CodexVaultEnvBroadcast {',
  '  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]',
  '  public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);',
  '}',
  '"@',
  '$result = [UIntPtr]::Zero',
  '[CodexVaultEnvBroadcast]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, "Environment", 0x2, 5000, [ref]$result) | Out-Null'
].join('\n');

/** Notifies Explorer / other processes that user environment variables changed (WM_SETTINGCHANGE). */
export async function broadcastEnvironmentChange(options: UserProxyEnvOptions = {}): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  if (!isUserEnvSupported(platform)) return false;
  const run = options.run ?? defaultRunner;
  try {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', BROADCAST_SCRIPT]);
    return true;
  } catch {
    return false;
  }
}

export async function applyUserProxyEnv(
  proxyUrl: string,
  options: UserProxyEnvOptions = {}
): Promise<{ changed: boolean; values: Record<string, string> }> {
  const platform = options.platform ?? process.platform;
  if (!isUserEnvSupported(platform)) return { changed: false, values: {} };
  const run = options.run ?? defaultRunner;
  const current = await readUserProxyEnv({ ...options, run });
  const previousState = await readState(options.statePath);
  // The original NO_PROXY is the one captured before CodexVault first wrote its merged value.
  const baseNoProxy =
    previousState && current[NO_PROXY_KEY] === previousState.applied[NO_PROXY_KEY]
      ? previousState.previousNoProxy ?? undefined
      : current[NO_PROXY_KEY];
  const desired = buildUserProxyEnv(proxyUrl, baseNoProxy);
  let changed = false;
  for (const [key, value] of Object.entries(desired)) {
    if (current[key] === value) continue;
    await run('reg.exe', ['add', REG_KEY, '/v', key, '/t', 'REG_SZ', '/d', value, '/f']);
    changed = true;
  }
  if (changed) {
    await writeState(options.statePath, {
      version: 1,
      applied: desired,
      ...(baseNoProxy !== undefined ? { previousNoProxy: baseNoProxy } : { previousNoProxy: null }),
      at: (options.now ?? (() => new Date()))().toISOString()
    });
    await broadcastEnvironmentChange({ ...options, run });
  }
  return { changed, values: desired };
}

export async function clearUserProxyEnv(options: UserProxyEnvOptions = {}): Promise<{ changed: boolean }> {
  const platform = options.platform ?? process.platform;
  if (!isUserEnvSupported(platform)) return { changed: false };
  const run = options.run ?? defaultRunner;
  const state = await readState(options.statePath);
  if (!state) return { changed: false };
  const current = await readUserProxyEnv({ ...options, run });
  let changed = false;
  for (const key of MANAGED_KEYS) {
    if (current[key] === undefined || current[key] !== state.applied[key]) continue;
    await run('reg.exe', ['delete', REG_KEY, '/v', key, '/f']);
    changed = true;
  }
  if (current[NO_PROXY_KEY] === state.applied[NO_PROXY_KEY]) {
    if (state.previousNoProxy === null || state.previousNoProxy === undefined) {
      await run('reg.exe', ['delete', REG_KEY, '/v', NO_PROXY_KEY, '/f']);
    } else {
      await run('reg.exe', ['add', REG_KEY, '/v', NO_PROXY_KEY, '/t', 'REG_SZ', '/d', state.previousNoProxy, '/f']);
    }
    changed = true;
  }
  if (changed) {
    await fs.rm(options.statePath as string, { force: true }).catch(() => undefined);
    await broadcastEnvironmentChange({ ...options, run });
  }
  return { changed };
}
