import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import type { NetworkProxyOwner } from '../../shared/types';

const execFileAsync = promisify(execFile);

export type CommandRunner = (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

export interface ProxyOwnerRecord {
  pid?: number;
  name: string;
  path: string;
  args: string[];
  capturedAt: string;
}

export interface RestartProxyOptions {
  owner: ProxyOwnerRecord;
  port: number;
  platform?: NodeJS.Platform;
  run?: CommandRunner;
  isListening: () => Promise<boolean>;
  isAlive?: (pid: number, name: string) => Promise<boolean>;
  kill?: (pid: number, name: string) => Promise<{ ok: boolean; error?: string }>;
  spawn?: (exe: string, args: string[]) => Promise<{ ok: boolean; error?: string }>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  waitStopMs?: number;
  waitRespawnMs?: number;
  waitStartMs?: number;
  pollMs?: number;
}

export interface RestartProxyResult {
  ok: boolean;
  action: 'respawned' | 'relaunched' | 'failed';
  message: string;
}

const defaultRunner: CommandRunner = async (command, args) => {
  const { stdout, stderr } = await execFileAsync(command, args, { timeout: 8000, maxBuffer: 256 * 1024, windowsHide: true });
  return { stdout, stderr };
};

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Splits a Windows-style command line into tokens, honouring double quotes. */
export function tokenizeCommandLine(commandLine: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;
  for (const char of commandLine) {
    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /\s/.test(char)) {
      if (current) tokens.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

export function relaunchFromCommandLine(commandLine: string): { exe: string; args: string[] } | undefined {
  const tokens = tokenizeCommandLine(commandLine.trim());
  if (!tokens.length) return undefined;
  return { exe: tokens[0], args: tokens.slice(1) };
}

export function toOwnerRecord(owner: NetworkProxyOwner, now: Date): ProxyOwnerRecord | undefined {
  const fromCommand = owner.commandLine ? relaunchFromCommandLine(owner.commandLine) : undefined;
  const path = owner.path ?? fromCommand?.exe;
  if (!path) return undefined;
  const record: ProxyOwnerRecord = {
    name: owner.name,
    path,
    args: fromCommand ? fromCommand.args : [],
    capturedAt: now.toISOString()
  };
  if (owner.pid !== undefined) record.pid = owner.pid;
  return record;
}

export async function readOwnerRecord(statePath: string): Promise<ProxyOwnerRecord | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(statePath, 'utf8')) as Partial<ProxyOwnerRecord>;
    if (typeof parsed.name !== 'string' || typeof parsed.path !== 'string') return undefined;
    return {
      name: parsed.name,
      path: parsed.path,
      args: Array.isArray(parsed.args) ? parsed.args.filter((item): item is string => typeof item === 'string') : [],
      capturedAt: typeof parsed.capturedAt === 'string' ? parsed.capturedAt : new Date().toISOString(),
      ...(typeof parsed.pid === 'number' ? { pid: parsed.pid } : {})
    };
  } catch {
    return undefined;
  }
}

export async function writeOwnerRecord(statePath: string, record: ProxyOwnerRecord): Promise<void> {
  await fs.mkdir(dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, JSON.stringify(record, null, 2), 'utf8');
}

function namesMatch(a: string, b: string): boolean {
  const normalize = (value: string): string => value.toLowerCase().replace(/\.exe$/, '');
  return normalize(a) === normalize(b);
}

async function defaultIsAlive(pid: number, name: string, platform: NodeJS.Platform, run: CommandRunner): Promise<boolean> {
  try {
    if (platform === 'win32') {
      const { stdout } = await run('tasklist.exe', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH']);
      const first = stdout.split(/\r?\n/).find((line) => line.trim());
      if (!first || /No tasks/i.test(first)) return false;
      const match = /^"([^"]+)"/.exec(first.trim());
      return Boolean(match && namesMatch(match[1], name));
    }
    const { stdout } = await run('ps', ['-p', String(pid), '-o', 'comm=']);
    const comm = stdout.trim().split(/\r?\n/)[0] ?? '';
    return Boolean(comm) && namesMatch(comm.split('/').pop() ?? comm, name);
  } catch {
    return false;
  }
}

async function defaultKill(pid: number, platform: NodeJS.Platform, run: CommandRunner, sleep: (ms: number) => Promise<void>): Promise<{ ok: boolean; error?: string }> {
  try {
    if (platform === 'win32') {
      await run('taskkill.exe', ['/PID', String(pid), '/T', '/F']);
      return { ok: true };
    }
    await run('kill', ['-TERM', String(pid)]);
    await sleep(1200);
    try {
      await run('kill', ['-KILL', String(pid)]);
    } catch {
      // Already exited.
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function defaultSpawn(exe: string, args: string[]): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { ok: boolean; error?: string }): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = spawn(exe, args, { detached: true, stdio: 'ignore', cwd: dirname(exe), windowsHide: false });
      child.once('error', (err: Error) => finish({ ok: false, error: err.message }));
      child.once('spawn', () => {
        child.unref();
        finish({ ok: true });
      });
      setTimeout(() => finish({ ok: false, error: '启动超时' }), 4000).unref?.();
    } catch (err) {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

/**
 * Restarts the process behind the system proxy port:
 * 1. terminate the running core (if any) and wait for the port to go down,
 * 2. give the proxy application a moment to respawn it by itself,
 * 3. otherwise relaunch it with the exact command line that was captured earlier.
 */
export async function restartProxyProcess(options: RestartProxyOptions): Promise<RestartProxyResult> {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? defaultRunner;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const isAlive = options.isAlive ?? ((pid, name) => defaultIsAlive(pid, name, platform, run));
  const kill = options.kill ?? ((pid) => defaultKill(pid, platform, run, sleep));
  const spawnProcess = options.spawn ?? defaultSpawn;
  const waitStopMs = options.waitStopMs ?? 3000;
  const waitRespawnMs = options.waitRespawnMs ?? 4000;
  const waitStartMs = options.waitStartMs ?? 12000;
  const pollMs = options.pollMs ?? 400;

  const waitFor = async (predicate: () => Promise<boolean>, timeoutMs: number): Promise<boolean> => {
    const deadline = now() + timeoutMs;
    for (;;) {
      if (await predicate().catch(() => false)) return true;
      if (now() >= deadline) return false;
      await sleep(pollMs);
    }
  };

  if (options.owner.pid !== undefined && (await isAlive(options.owner.pid, options.owner.name))) {
    const killed = await kill(options.owner.pid, options.owner.name);
    if (!killed.ok) {
      return { ok: false, action: 'failed', message: '无法结束代理核心进程' + (killed.error ? '（' + killed.error + '）' : '') + '，请手动重启代理。' };
    }
    const stopped = await waitFor(async () => !(await options.isListening()), waitStopMs);
    if (!stopped) {
      return { ok: false, action: 'failed', message: '代理端口 ' + options.port + ' 仍在监听，未能停止代理核心进程，请手动重启代理。' };
    }
  }

  if (await waitFor(options.isListening, waitRespawnMs)) {
    return { ok: true, action: 'respawned', message: '代理核心已由代理程序自动重新拉起，端口 ' + options.port + ' 恢复监听。' };
  }

  if (!options.owner.path) {
    return { ok: false, action: 'failed', message: '未记录代理程序路径，无法自动重新打开代理，请手动启动。' };
  }
  const spawned = await spawnProcess(options.owner.path, options.owner.args);
  if (!spawned.ok) {
    return { ok: false, action: 'failed', message: '重新启动代理失败' + (spawned.error ? '（' + spawned.error + '）' : '') + '，请手动启动代理。' };
  }
  if (await waitFor(options.isListening, waitStartMs)) {
    return { ok: true, action: 'relaunched', message: '已重新启动代理核心，端口 ' + options.port + ' 恢复监听。' };
  }
  return { ok: false, action: 'failed', message: '代理已重新启动，但端口 ' + options.port + ' 在 ' + Math.round(waitStartMs / 1000) + ' 秒内未恢复监听。' };
}
