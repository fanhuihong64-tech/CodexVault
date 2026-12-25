import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type ProcessRole = 'main' | 'helper';

export interface DetectedProcess {
  name: string;
  pid: number;
  path?: string;
  parentPid?: number;
  root?: boolean;
  role?: ProcessRole;
}

export interface ProcessDetection {
  running: boolean;
  names: string[];
  processes?: DetectedProcess[];
  /** True when a desktop main process (ChatGPT.exe / Codex.exe) is running, not just helpers. */
  mainRunning?: boolean;
  /** Helper processes of the new Codex builds (code-mode host, computer-use). */
  helpers?: string[];
}

export interface ProcessCloseResult {
  closed: number;
  failed: number;
  paths: string[];
}

export interface ProcessLaunchResult {
  launched: boolean;
  path?: string;
  error?: string;
  method?: 'exe' | 'shortcut' | 'appid' | 'open';
  /** True when the spawned process received the injected environment (only direct .exe launches can). */
  envApplied?: boolean;
  /** False when a packaged executable was spawned directly, which leaves the process without MSIX identity. */
  packageIdentity?: boolean;
  warning?: string;
}

export interface LaunchCodexOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Environment for the spawned Codex process (e.g. proxy variables). Direct .exe launches inherit it. */
  childEnv?: NodeJS.ProcessEnv;
  /**
   * Activate MSIX installs through the shell (shortcut / AppsFolder) so the app keeps its package identity.
   * Defaults to true when no environment has to be injected.
   */
  preferPackagedActivation?: boolean;
}

/**
 * True for executables inside a Store / MSIX package directory.
 * Spawning them directly starts the app without package identity, so packaged components (Skydive and
 * friends) fail with "该进程没有程序包标识符"; shell activation keeps the identity.
 */
export function isPackagedAppExe(filePath: string): boolean {
  return /[\\/]WindowsApps[\\/]OpenAI\.Codex[^\\/]*[\\/]app[\\/]/i.test(filePath ?? '');
}

/**
 * True for the zero-byte AppExecutionAlias shims under %LOCALAPPDATA%\Microsoft\WindowsApps
 * (chatgpt-desktop.exe / codex.exe). Spawning an alias activates the Store package through the app
 * model, so it keeps the MSIX identity AND inherits the caller's environment — the only combination
 * that satisfies both proxy injection and packaged components such as Skydive.
 */
export function isAppExecutionAlias(filePath: string): boolean {
  const value = filePath ?? '';
  if (!/[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(value)) return false;
  if (/[\\/]WindowsApps[\\/]OpenAI\.Codex[^\\/]*[\\/]app[\\/]/i.test(value)) return false;
  return /^(chatgpt-desktop|chatgpt|codex)\.exe$/i.test(basename(value));
}

const MAIN_NAME = /^(codex|chatgpt)(\.exe)?$/i;
const HELPER_NAME = /^(codex-code-mode-host|codex-computer-use-swift)(\.exe)?$/i;
const EXCLUDED_NAME = /^codex-windows-sandbox-service(\.exe)?$/i;

/**
 * Classifies a process name. The system sandbox service is ignored; the helpers the new Codex builds spawn
 * are tracked so an account switch never leaves a process behind holding the old auth.json.
 */
export function classifyProcessName(name: string): ProcessRole | null {
  const value = (name ?? '').trim();
  if (!value || EXCLUDED_NAME.test(value)) return null;
  if (MAIN_NAME.test(value)) return 'main';
  if (HELPER_NAME.test(value)) return 'helper';
  return null;
}
const WINDOWS_CODEX_APP_IDS = ['OpenAI.Codex_2p2nqsd0c76g0!App', 'OpenAI.Codex!App'];

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isMainExecutablePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (/[\\/]resources[\\/]/.test(lower)) return false;
  const base = basename(lower);
  return base === 'chatgpt.exe' || base === 'codex.exe';
}

/** Detect whether the Codex desktop app is currently running (read-only). */
export async function detectCodexProcesses(platform: NodeJS.Platform = process.platform): Promise<ProcessDetection> {
  try {
    if (platform === 'win32') {
      const { stdout } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], {
        timeout: 2500,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true
      });
      const names = new Set<string>();
      const processes: DetectedProcess[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const fields = line.trim().match(/"([^"]*)"/g);
        if (!fields || fields.length < 2) continue;
        const name = fields[0].replace(/"/g, '');
        const role = classifyProcessName(name);
        if (!role) continue;
        names.add(name);
        const pid = Number(fields[1].replace(/"/g, ''));
        if (Number.isFinite(pid) && pid > 0) processes.push({ name, pid, role });
      }
      return {
        running: names.size > 0,
        names: Array.from(names),
        processes,
        mainRunning: processes.some((process) => process.role === 'main'),
        helpers: Array.from(new Set(processes.filter((process) => process.role === 'helper').map((process) => process.name)))
      };
    }
    const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,comm='], { timeout: 2500, maxBuffer: 1024 * 1024 });
    const names = new Set<string>();
    const processes: DetectedProcess[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      const comm = match[2];
      const base = comm.split('/').pop() ?? '';
      const role = classifyProcessName(base);
      if (!role) continue;
      names.add(base);
      const process: DetectedProcess = { name: base, pid, role };
      if (comm.startsWith('/')) process.path = comm;
      processes.push(process);
    }
    return {
      running: processes.length > 0,
      names: Array.from(names),
      processes,
      mainRunning: processes.some((process) => process.role === 'main'),
      helpers: Array.from(new Set(processes.filter((process) => process.role === 'helper').map((process) => process.name)))
    };
  } catch {
    return { running: false, names: [], processes: [] };
  }
}

interface WindowsProcessInfo {
  pid: number;
  parentPid: number;
  name: string;
  path?: string;
}

/** One CIM call for the matched process names; gives parent relationships so only app roots need taskkill /T. */
async function resolveWindowsProcessTree(
  names: string[],
  processes: DetectedProcess[]
): Promise<Map<number, WindowsProcessInfo>> {
  const map = new Map<number, WindowsProcessInfo>();
  const safeNames = names.map((name) => name.replace(/'/g, '')).filter((name) => classifyProcessName(name) !== null);
  let script: string;
  if (safeNames.length) {
    const filter = safeNames.map((name) => "Name='" + name + "'").join(' OR ');
    script =
      'Get-CimInstance Win32_Process -Filter "' +
      filter +
      '" | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath | ConvertTo-Json -Compress';
  } else {
    const pids = processes.map((process) => process.pid).filter((pid) => pid > 0);
    if (!pids.length) return map;
    const filter = pids.map((pid) => 'ProcessId=' + pid).join(' OR ');
    script =
      'Get-CimInstance Win32_Process -Filter "' +
      filter +
      '" | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath | ConvertTo-Json -Compress';
  }
  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 6000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true
    });
    const text = stdout.trim();
    if (!text) return map;
    const parsed = JSON.parse(text) as unknown;
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const record = item as { ProcessId?: number; ParentProcessId?: number; Name?: string; ExecutablePath?: string };
      const pid = Number(record.ProcessId);
      if (!Number.isFinite(pid) || pid <= 0) continue;
      const info: WindowsProcessInfo = {
        pid,
        parentPid: Number.isFinite(Number(record.ParentProcessId)) ? Number(record.ParentProcessId) : 0,
        name: typeof record.Name === 'string' ? record.Name : ''
      };
      if (typeof record.ExecutablePath === 'string' && record.ExecutablePath) info.path = record.ExecutablePath;
      map.set(pid, info);
    }
  } catch {
    // Best-effort tree lookup; close falls back to /IM when it fails.
  }
  return map;
}

function mainExecutableScore(path: string): number {
  const lower = path.toLowerCase();
  if (/[\\/]resources[\\/]/.test(lower)) return 3;
  if (lower.endsWith('\\app\\chatgpt.exe') || lower.endsWith('/app/chatgpt.exe')) return 0;
  if (basename(lower) === 'chatgpt.exe') return 1;
  if (basename(lower) === 'codex.exe') return 2;
  return 4;
}

/** Closes the Codex app processes: kills only app root processes with /T, then verifies nothing is left. */
export async function closeCodexProcesses(
  processes: DetectedProcess[],
  platform: NodeJS.Platform = process.platform
): Promise<ProcessCloseResult> {
  const paths: string[] = [];
  let closed = 0;
  let failed = 0;
  if (!processes.length) return { closed, failed, paths };

  if (platform === 'win32') {
    const names = Array.from(new Set(processes.map((process) => process.name).filter(Boolean)));
    const tree = await resolveWindowsProcessTree(names, processes);
    const knownPids = new Set<number>([...processes.map((process) => process.pid), ...tree.keys()]);
    const roots: DetectedProcess[] = [];
    if (tree.size) {
      for (const info of tree.values()) {
        if (!knownPids.has(info.parentPid) || info.parentPid === info.pid) {
          const root: DetectedProcess = { name: info.name || 'Codex.exe', pid: info.pid };
          if (info.path) root.path = info.path;
          roots.push(root);
        }
      }
    }
    if (!roots.length) {
      // Tree lookup unavailable: prefer the main executable from the caller's list, otherwise every unique entry.
      for (const process of processes) {
        if (process.pid > 0 && (!process.path || isMainExecutablePath(process.path))) roots.push(process);
      }
      if (!roots.length) roots.push(...processes);
    }
    // Ensure the desktop main executable is killed first; Chromium children exit with its process tree.
    roots.sort((a, b) => mainExecutableScore(a.path ?? '') - mainExecutableScore(b.path ?? ''));
    const uniquePaths = new Map<string, number>();
    for (const root of roots) {
      if (root.path) uniquePaths.set(root.path, mainExecutableScore(root.path));
      const args = root.pid > 0 ? ['/PID', String(root.pid), '/T', '/F'] : ['/IM', root.name, '/T', '/F'];
      try {
        await execFileAsync('taskkill', args, { timeout: 6000, windowsHide: true });
        closed += 1;
      } catch {
        // The process may already be exiting; final detection below decides whether it really failed.
      }
    }
    paths.push(...Array.from(uniquePaths.entries()).sort((a, b) => a[1] - b[1]).map(([path]) => path));

    const waitGone = async (timeoutMs: number): Promise<ProcessDetection> => {
      const deadline = Date.now() + timeoutMs;
      let current = await detectCodexProcesses('win32');
      while (current.running && Date.now() < deadline) {
        await wait(320);
        current = await detectCodexProcesses('win32');
      }
      return current;
    };
    let remaining = await waitGone(2600);
    if (remaining.running) {
      for (const name of remaining.names) {
        try {
          await execFileAsync('taskkill', ['/IM', name, '/T', '/F'], { timeout: 6000, windowsHide: true });
        } catch {
          // Ignore; final detection reports the real state.
        }
      }
      remaining = await waitGone(1400);
    }
    failed = remaining.running ? Math.max(1, remaining.processes?.length ?? 0) : 0;
    if (failed === 0 && closed === 0) closed = 1;
    if (failed > 0) closed = Math.min(closed, Math.max(0, closed));
    return { closed, failed, paths };
  }

  const uniquePaths = new Set<string>();
  for (const proc of processes) {
    if (proc.path) uniquePaths.add(proc.path);
    if (!(proc.pid > 0)) {
      failed += 1;
      continue;
    }
    try {
      process.kill(proc.pid, 'SIGTERM');
      closed += 1;
    } catch {
      failed += 1;
    }
  }
  if (closed > 0) {
    await wait(800);
    for (const proc of processes) {
      if (!(proc.pid > 0)) continue;
      try {
        process.kill(proc.pid, 0);
        try {
          process.kill(proc.pid, 'SIGKILL');
        } catch {
          // Process exited between checks.
        }
      } catch {
        // Already gone.
      }
    }
  }
  paths.push(...uniquePaths);
  return { closed, failed, paths };
}

function spawnDetached(
  exe: string,
  args: string[],
  options: { windowsVerbatimArguments?: boolean; env?: NodeJS.ProcessEnv } = {}
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, error?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const result: { ok: boolean; error?: string } = { ok };
      if (error) result.error = error;
      resolve(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exe, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: options.windowsVerbatimArguments ? true : false,
        ...(options.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        ...(options.env ? { env: options.env } : {})
      });
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : '启动失败' });
      return;
    }
    const timer = setTimeout(() => {
      if (!settled) {
        try {
          child.unref();
        } catch {
          // ignore
        }
        finish(true);
      }
    }, 1500);
    child.once('error', (err) => finish(false, err.message));
    child.once('spawn', () => {
      try {
        child.unref();
      } catch {
        // ignore
      }
      finish(true);
    });
  });
}

/** Waits for the desktop main process; a leftover helper must not be mistaken for a successful relaunch. */
async function waitForRunning(platform: NodeJS.Platform, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await wait(350);
    const detection = await detectCodexProcesses(platform);
    if (detection.mainRunning ?? detection.running) return true;
  }
  return false;
}

/** True when the pid still belongs to a live process (used for native apps reported in the desktop logs). */
export async function isPidAlive(pid: number, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    if (platform === 'win32') {
      const { stdout } = await execFileAsync('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], {
        timeout: 2500,
        maxBuffer: 512 * 1024,
        windowsHide: true
      });
      return stdout.trim().length > 0 && !/No tasks/i.test(stdout);
    }
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'pid='], { timeout: 2500 });
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

function mainExeFromPreferred(preferredPath: string | undefined): string | undefined {
  if (!preferredPath) return undefined;
  const lower = preferredPath.toLowerCase();
  if (/[\\/]resources[\\/]/.test(lower) && (lower.endsWith('codex.exe') || lower.endsWith('codex-core-command-runner.exe'))) {
    // A helper under app\resources: resolve the desktop main executable next to that resources folder.
    const appDir = dirname(dirname(preferredPath));
    for (const name of ['ChatGPT.exe', 'Codex.exe']) {
      const candidate = join(appDir, name);
      if (existsSync(candidate)) return candidate;
    }
    return undefined;
  }
  return existsSync(preferredPath) && isMainExecutablePath(preferredPath) ? preferredPath : undefined;
}

function listDirectorySafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function windowsLaunchCandidates(preferredPath: string | undefined, env: NodeJS.ProcessEnv): string[] {
  const candidates: string[] = [];
  const push = (candidate: string | undefined): void => {
    if (candidate && !candidates.some((item) => item.toLowerCase() === candidate.toLowerCase())) candidates.push(candidate);
  };
  push(mainExeFromPreferred(preferredPath));
  const local = env.LOCALAPPDATA ?? '';
  const programFiles = env.ProgramFiles ?? '';
  const programFilesX86 = env['ProgramFiles(x86)'] ?? '';
  if (local) {
    push(join(local, 'Programs', 'ChatGPT', 'ChatGPT.exe'));
    push(join(local, 'Programs', 'Codex', 'Codex.exe'));
    push(join(local, 'Codex', 'Codex.exe'));
    push(join(local, 'Microsoft', 'WindowsApps', 'Codex.exe'));
    // Microsoft Store install: prefer the AppExecutionAlias, then the packaged main executable.
    const aliasRoot = join(local, 'Microsoft', 'WindowsApps');
    push(join(aliasRoot, 'chatgpt-desktop.exe'));
    for (const dir of listDirectorySafe(aliasRoot)) {
      if (!/^OpenAI\.Codex_/i.test(dir) || /PrimaryRuntime/i.test(dir)) continue;
      push(join(aliasRoot, dir, 'chatgpt-desktop.exe'));
    }
    push(join(aliasRoot, 'OpenAI.Codex_2p2nqsd0c76g0', 'chatgpt-desktop.exe'));
  }
  if (programFiles) push(join(programFiles, 'Codex', 'Codex.exe'));
  if (programFilesX86) push(join(programFilesX86, 'Codex', 'Codex.exe'));
  for (const root of ['C:\\Program Files\\WindowsApps']) {
    for (const dir of listDirectorySafe(root)) {
      if (!/^OpenAI\.Codex_/i.test(dir) || /PrimaryRuntime/i.test(dir)) continue;
      push(join(root, dir, 'app', 'ChatGPT.exe'));
      push(join(root, dir, 'app', 'Codex.exe'));
    }
  }
  const startMenus = [env.APPDATA, env.ProgramData]
    .filter((root): root is string => !!root)
    .map((root) => join(root, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  const shortcuts = ['Codex.lnk', 'OpenAI Codex.lnk', 'ChatGPT.lnk', 'OpenAI ChatGPT.lnk'];
  for (const dir of startMenus) for (const shortcut of shortcuts) push(join(dir, shortcut));
  return candidates;
}

async function resolveWindowsCodexAppId(): Promise<string | undefined> {
  try {
    const script = "Get-StartApps | Where-Object { $_.Name -in @('ChatGPT','Codex','OpenAI Codex') } | Select-Object -First 1 -ExpandProperty AppID";
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 6000,
      maxBuffer: 1024 * 1024,
      windowsHide: true
    });
    const appId = stdout.trim();
    if (/^[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/.test(appId)) return appId;
  } catch {
    // Fall back to the known package AppID below.
  }
  return undefined;
}

/** Launches the Codex desktop app after a switch (prefers the previously running executable). */
export async function launchCodexApp(
  preferredPath?: string,
  options: LaunchCodexOptions = {}
): Promise<ProcessLaunchResult> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const childEnv = options.childEnv;
  if (platform === 'win32') {
    const discovered = windowsLaunchCandidates(preferredPath, env);
    let lastError: string | undefined;
    // Packaged installs must keep the MSIX identity that Skydive and the other packaged components need.
    // App execution aliases do both: they activate the package through the app model and inherit childEnv,
    // so when proxy variables have to be injected try aliases before direct .exe spawns.
    const candidates = childEnv
      ? [
          ...discovered.filter((candidate) => isAppExecutionAlias(candidate)),
          ...discovered.filter((candidate) => !isAppExecutionAlias(candidate))
        ]
      : discovered;
    const preferPackaged =
      (options.preferPackagedActivation ?? !childEnv) &&
      (candidates.some((candidate) => isPackagedAppExe(candidate)) || candidates.some((candidate) => isAppExecutionAlias(candidate)));
    if (preferPackaged) {
      const shortcut = candidates.find((candidate) => candidate.toLowerCase().endsWith('.lnk') && existsSync(candidate));
      if (shortcut) {
        const spawned = await spawnDetached('cmd.exe', ['/d', '/c', 'start', '""', '"' + shortcut + '"'], {
          windowsVerbatimArguments: true
        });
        if (spawned.ok && (await waitForRunning('win32', 6500))) {
          return { launched: true, path: shortcut, method: 'shortcut', packageIdentity: true };
        }
        if (!spawned.ok) lastError = spawned.error;
      }
      const earlyAppIds = [await resolveWindowsCodexAppId(), ...WINDOWS_CODEX_APP_IDS].filter((id): id is string => !!id);
      const triedEarly = new Set<string>();
      for (const appId of earlyAppIds) {
        if (triedEarly.has(appId)) continue;
        triedEarly.add(appId);
        const spawned = await spawnDetached('explorer.exe', ['shell:AppsFolder\\' + appId]);
        if (await waitForRunning('win32', 7000)) {
          return { launched: true, path: 'shell:AppsFolder\\' + appId, method: 'appid', packageIdentity: true };
        }
        if (!spawned.ok) lastError = spawned.error;
      }
    }
    for (const candidate of candidates) {
      const lower = candidate.toLowerCase();
      if (lower.endsWith('.exe') && existsSync(candidate)) {
        const spawned = await spawnDetached(candidate, [], childEnv ? { env: childEnv } : {});
        if (!spawned.ok) {
          lastError = spawned.error;
          continue;
        }
        if (await waitForRunning('win32', 6500)) {
          const packaged = isPackagedAppExe(candidate);
          return {
            launched: true,
            path: candidate,
            method: 'exe',
            ...(childEnv ? { envApplied: true } : {}),
            packageIdentity: !packaged,
            ...(packaged
              ? { warning: 'Codex 以直接启动打包程序的方式打开，缺少 MSIX 包身份，Skydive 等打包组件将无法使用。' }
              : {})
          };
        }
        lastError = 'Codex 启动超时';
        break;
      }
    }
    if (!lastError || lastError === 'Codex 启动超时') {
      const shortcut = candidates.find((candidate) => candidate.toLowerCase().endsWith('.lnk') && existsSync(candidate));
      if (shortcut) {
        const spawned = await spawnDetached('cmd.exe', ['/d', '/c', 'start', '""', '"' + shortcut + '"'], {
          windowsVerbatimArguments: true,
          ...(childEnv ? { env: childEnv } : {})
        });
        if (spawned.ok && (await waitForRunning('win32', 6500))) return { launched: true, path: shortcut, method: 'shortcut' };
        if (!spawned.ok) lastError = spawned.error;
      }
    }
    // Microsoft Store / MSIX fallback: activate through the AppsFolder AppUserModelId.
    const appIds = [await resolveWindowsCodexAppId(), ...WINDOWS_CODEX_APP_IDS].filter((id): id is string => !!id);
    const tried = new Set<string>();
    for (const appId of appIds) {
      if (tried.has(appId)) continue;
      tried.add(appId);
      const spawned = await spawnDetached('explorer.exe', ['shell:AppsFolder\\' + appId]);
      if (await waitForRunning('win32', 7000)) {
        return { launched: true, path: 'shell:AppsFolder\\' + appId, method: 'appid' };
      }
      if (!spawned.ok) lastError = spawned.error;
    }
    return { launched: false, error: lastError || '未找到 Codex 程序', method: 'exe' };
  }
  if (platform === 'darwin') {
    const home = env.HOME ?? homedir();
    const candidates: string[] = [];
    if (preferredPath) candidates.push(preferredPath);
    candidates.push(
      '/Applications/Codex.app',
      join(home, 'Applications', 'Codex.app'),
      '/Applications/ChatGPT.app',
      join(home, 'Applications', 'ChatGPT.app')
    );
    const app = candidates.find((candidate) => existsSync(candidate));
    if (!app) return { launched: false, error: '未找到 Codex 程序' };
    const spawned = await spawnDetached('open', ['-a', app]);
    if (!spawned.ok) return { launched: false, path: app, error: spawned.error ?? '启动失败' };
    return { launched: true, path: app, method: 'open' };
  }
  return { launched: false, error: '当前平台不支持自动打开' };
}
