import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { CodexCliInstallation, CodexDesktopInstallation, CodexInstallationsSnapshot } from './types';

const execFileAsync = promisify(execFile);

const MSIX_PACKAGE_FAMILY = 'OpenAI.Codex_2p2nqsd0c76g0';
const INSTALLATION_CACHE_TTL_MS = 5 * 60_000;

export interface InstallationDeps {
  exists?: (path: string) => boolean;
  probeMsixVersion?: () => Promise<string | undefined>;
  probeFileVersion?: (path: string) => Promise<string | undefined>;
  probeCliVersion?: (path: string) => Promise<string | undefined>;
  probeMacVersion?: (appPath: string) => Promise<string | undefined>;
}

interface CacheEntry {
  at: number;
  value: CodexInstallationsSnapshot;
}

const cache = new Map<string, CacheEntry>();

export function resetInstallationCache(): void {
  cache.clear();
}

export function parseCliVersion(output: string): string | undefined {
  const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(String(output ?? ''));
  return match?.[1];
}

function cacheKey(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  return [
    platform,
    env.LOCALAPPDATA ?? '',
    env.APPDATA ?? '',
    env.ProgramFiles ?? '',
    env['ProgramFiles(x86)'] ?? '',
    env.HOME ?? '',
    env.CODEXVAULT_CODEX_CLI_PATH ?? '',
    env.PATH ?? env.Path ?? ''
  ].join('|');
}

async function safeProbe(probe: () => Promise<string | undefined>): Promise<string | undefined> {
  try {
    const value = await probe();
    return value || undefined;
  } catch {
    return undefined;
  }
}

async function defaultProbeMsixVersion(): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty Version'
      ],
      { timeout: 4000, windowsHide: true, encoding: 'utf8' }
    );
    const value = String(stdout ?? '').trim();
    return /^\d+(\.\d+){1,3}$/.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

async function defaultProbeFileVersion(exePath: string): Promise<string | undefined> {
  try {
    const escaped = exePath.replace(/'/g, "''");
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "(Get-Item -LiteralPath '" + escaped + "').VersionInfo.ProductVersion"
      ],
      { timeout: 3000, windowsHide: true, encoding: 'utf8' }
    );
    const value = String(stdout ?? '').trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

async function defaultProbeCliVersion(cliPath: string, platform: NodeJS.Platform): Promise<string | undefined> {
  try {
    const { stdout } =
      platform === 'win32' && /\.(cmd|bat)$/i.test(cliPath)
        ? await execFileAsync('cmd.exe', ['/d', '/s', '/c', '"' + cliPath + '" --version'], {
            timeout: 4000,
            windowsHide: true,
            encoding: 'utf8'
          })
        : await execFileAsync(cliPath, ['--version'], { timeout: 4000, windowsHide: true, encoding: 'utf8' });
    return String(stdout ?? '');
  } catch {
    return undefined;
  }
}

async function defaultProbeMacVersion(appPath: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'defaults',
      ['read', join(appPath, 'Contents', 'Info'), 'CFBundleShortVersionString'],
      { timeout: 3000 }
    );
    const value = String(stdout ?? '').trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

function findCliPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean
): string | undefined {
  const override = env.CODEXVAULT_CODEX_CLI_PATH?.trim();
  if (override && exists(override)) return override;
  const names = platform === 'win32' ? ['codex.exe', 'codex.cmd'] : ['codex'];
  const pathVar = platform === 'win32' ? env.PATH ?? env.Path ?? '' : env.PATH ?? '';
  const separator = platform === 'win32' ? ';' : ':';
  const dirs = pathVar
    .split(separator)
    .map((entry) => entry.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  const extra: string[] = [];
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim();
    if (appData) extra.push(join(appData, 'npm'));
  } else {
    const home = env.HOME?.trim() || homedir();
    extra.push(join(home, '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin');
  }
  const seen = new Set<string>();
  for (const dir of [...dirs, ...extra]) {
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const name of names) {
      const candidate = join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

async function collectCli(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  deps: InstallationDeps,
  exists: (path: string) => boolean
): Promise<CodexCliInstallation> {
  const cliPath = findCliPath(env, platform, exists);
  if (!cliPath) return { available: false };
  const probe = deps.probeCliVersion ?? ((path: string) => defaultProbeCliVersion(path, platform));
  const version = parseCliVersion((await safeProbe(() => probe(cliPath))) ?? '');
  return { available: true, path: cliPath, ...(version ? { version } : {}) };
}

async function collectDesktop(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  deps: InstallationDeps,
  exists: (path: string) => boolean
): Promise<CodexDesktopInstallation | undefined> {
  const home = env.HOME?.trim() || homedir();
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA?.trim() ?? '';
    const probeFile = async (exePath: string): Promise<CodexDesktopInstallation> => {
      const version = await safeProbe(() => (deps.probeFileVersion ?? defaultProbeFileVersion)(exePath));
      return { flavor: 'desktop-standalone', path: exePath, ...(version ? { version } : {}) };
    };
    if (local) {
      const aliasRoot = join(local, 'Microsoft', 'WindowsApps');
      const familyDir = join(aliasRoot, MSIX_PACKAGE_FAMILY);
      if (exists(familyDir) || exists(join(aliasRoot, 'chatgpt-desktop.exe'))) {
        const version = await safeProbe(deps.probeMsixVersion ?? defaultProbeMsixVersion);
        return { flavor: 'desktop-msix', path: familyDir, ...(version ? { version } : {}) };
      }
      const localCandidates = [
        join(local, 'Programs', 'ChatGPT', 'ChatGPT.exe'),
        join(local, 'Programs', 'Codex', 'Codex.exe'),
        join(local, 'Codex', 'Codex.exe')
      ];
      for (const candidate of localCandidates) {
        if (exists(candidate)) return probeFile(candidate);
      }
    }
    for (const root of [env.ProgramFiles?.trim() ?? '', env['ProgramFiles(x86)']?.trim() ?? '']) {
      if (!root) continue;
      const candidate = join(root, 'Codex', 'Codex.exe');
      if (exists(candidate)) return probeFile(candidate);
    }
    return undefined;
  }
  if (platform === 'darwin') {
    const candidates = [
      '/Applications/Codex.app',
      join(home, 'Applications', 'Codex.app'),
      '/Applications/ChatGPT.app',
      join(home, 'Applications', 'ChatGPT.app')
    ];
    for (const candidate of candidates) {
      if (!exists(candidate)) continue;
      const version = await safeProbe(() => (deps.probeMacVersion ?? defaultProbeMacVersion)(candidate));
      return { flavor: 'desktop-macos', path: candidate, ...(version ? { version } : {}) };
    }
  }
  return undefined;
}

/** Detects desktop (MSIX / standalone / macOS) and CLI installations with a short TTL cache. */
export async function detectInstallations(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  deps: InstallationDeps = {}
): Promise<CodexInstallationsSnapshot> {
  const key = cacheKey(env, platform);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < INSTALLATION_CACHE_TTL_MS) return hit.value;
  const exists = deps.exists ?? existsSync;
  const [desktop, cli] = await Promise.all([
    collectDesktop(env, platform, deps, exists),
    collectCli(env, platform, deps, exists)
  ]);
  const value: CodexInstallationsSnapshot = { ...(desktop ? { desktop } : {}), cli };
  cache.set(key, { at: Date.now(), value });
  return value;
}
