import { promises as fs, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CodexLogSource } from '../../shared/types';

/** Microsoft Store builds redirect %LOCALAPPDATA% into the package container. */
export function storeLogRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const local = env.LOCALAPPDATA?.trim();
  if (!local) return [];
  const packages = join(local, 'Packages');
  const roots: string[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(packages);
  } catch {
    return roots;
  }
  for (const dir of entries) {
    if (!/^OpenAI\.Codex_/i.test(dir) || /PrimaryRuntime/i.test(dir)) continue;
    roots.push(join(packages, dir, 'LocalCache', 'Local', 'Codex', 'Logs'));
  }
  return roots;
}

/** Every desktop log directory CodexVault should scan (Store container first, then the unpackaged path). */
export function desktopLogRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const local = env.LOCALAPPDATA?.trim();
  const roots = storeLogRoots(env);
  if (local) roots.push(join(local, 'Codex', 'Logs'));
  return roots;
}

export function resolveCodexHomeForLogs(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.CODEX_HOME?.trim();
  return fromEnv || join(homedir(), '.codex');
}

/** Newest Codex core log database (logs_2.sqlite, or any logs_*.sqlite the build created). */
export async function resolveSqliteLogPath(codexHome: string): Promise<string | undefined> {
  const preferred = join(codexHome, 'logs_2.sqlite');
  try {
    const info = await fs.stat(preferred);
    if (info.isFile()) return preferred;
  } catch {
    // fall through to the glob
  }
  try {
    const entries = await fs.readdir(codexHome);
    const candidates: Array<{ path: string; mtime: number }> = [];
    for (const name of entries) {
      if (!/^logs_\d+\.sqlite$/i.test(name)) continue;
      const full = join(codexHome, name);
      try {
        const info = await fs.stat(full);
        if (info.isFile()) candidates.push({ path: full, mtime: info.mtimeMs });
      } catch {
        // ignore
      }
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    return candidates[0]?.path;
  } catch {
    return undefined;
  }
}

async function collectLogFiles(dir: string, depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > 4) return out;
  let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await collectLogFiles(full, depth + 1, out);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.log')) out.push(full);
  }
  return out;
}

/** Newest desktop log files across every known root. */
export async function collectDesktopLogFiles(
  env: NodeJS.ProcessEnv = process.env,
  maxFiles = 4
): Promise<Array<{ file: string; mtime: number }>> {
  const withTimes: Array<{ file: string; mtime: number }> = [];
  for (const root of desktopLogRoots(env)) {
    for (const file of await collectLogFiles(root)) {
      try {
        const info = await fs.stat(file);
        withTimes.push({ file, mtime: info.mtimeMs });
      } catch {
        // ignore disappearing files
      }
    }
  }
  withTimes.sort((a, b) => b.mtime - a.mtime);
  return withTimes.slice(0, maxFiles);
}

export interface SqliteLogRow {
  id: number;
  ts: number;
  level: string;
  target: string;
  body: string;
  file?: string;
  line?: number;
}

export interface SqliteLogScan {
  available: boolean;
  path?: string;
  rows: SqliteLogRow[];
  maxId: number;
  error?: string;
}

interface SqliteStatement {
  all(...params: unknown[]): unknown[];
  get?(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const SQLITE_WINDOW_ROWS = 6000;
const SQLITE_MAX_ROWS = 2000;

/** Reads the newest core log rows (read-only, bounded) from the Codex log database. */
export async function readSqliteLogRows(
  codexHome: string,
  options: { sinceId?: number; limit?: number } = {}
): Promise<SqliteLogScan> {
  const path = await resolveSqliteLogPath(codexHome);
  if (!path) return { available: false, rows: [], maxId: 0 };
  let db: SqliteDatabase | undefined;
  try {
    const sqlite = (await import('node:sqlite')) as unknown as {
      DatabaseSync?: new (path: string, options?: { readOnly?: boolean }) => SqliteDatabase;
    };
    if (!sqlite.DatabaseSync) return { available: false, rows: [], maxId: 0, path };
    db = new sqlite.DatabaseSync(path, { readOnly: true });
    const maxRow = db.prepare('SELECT MAX(id) AS maxId FROM logs').get?.() as { maxId?: unknown } | undefined;
    const maxId = Number(maxRow?.maxId ?? 0);
    const windowStart = Math.max(0, maxId - SQLITE_WINDOW_ROWS);
    const sinceId = Math.max(options.sinceId ?? 0, windowStart);
    const limit = Math.max(1, Math.min(options.limit ?? SQLITE_MAX_ROWS, SQLITE_MAX_ROWS));
    const rows = db
      .prepare(
        "SELECT id, ts, level, target, feedback_log_body AS body, file, line FROM logs WHERE id > ? AND (level IN ('ERROR','WARN','FATAL','CRITICAL') OR target LIKE '%responses_websocket%' OR target LIKE '%realtime%' OR target LIKE '%remote_control%') ORDER BY id DESC LIMIT ?"
      )
      .all(sinceId, limit) as SqliteLogRow[];
    return { available: true, path, rows, maxId };
  } catch (err) {
    return {
      available: false,
      rows: [],
      maxId: 0,
      ...(path ? { path } : {}),
      error: err instanceof Error ? err.message : String(err)
    };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

export interface NativeAppState {
  name: string;
  pid: number;
  startedAt?: string;
  exited: boolean;
}

/** Parses `[native-app] Native app started|exited name=<name> pid=<pid>` lines from desktop logs. */
export function parseNativeAppEvents(text: string): NativeAppState[] {
  const states = new Map<string, NativeAppState>();
  for (const rawLine of text.split(/\r?\n/)) {
    const match = /^(\d{4}-\d{2}-\d{2}T\S+)\s+\w+\s+\[native-app\]\s+Native app (started|exited)\b(.*)$/.exec(rawLine.trim());
    if (!match) continue;
    const nameMatch = /\bname=([^\s]+)/.exec(match[3] ?? '');
    const pidMatch = /\bpid=(\d+)/.exec(match[3] ?? '');
    if (!nameMatch || !pidMatch) continue;
    const name = nameMatch[1];
    const pid = Number(pidMatch[1]);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    const key = name + '#' + pid;
    const previous = states.get(key);
    states.set(key, {
      name,
      pid,
      ...(match[2] === 'started' ? { startedAt: match[1] } : previous?.startedAt ? { startedAt: previous.startedAt } : {}),
      exited: match[2] === 'exited'
    });
  }
  return [...states.values()];
}

/** Availability of every log location CodexVault knows about. */
export async function describeCodexLogSources(
  env: NodeJS.ProcessEnv = process.env,
  codexHome: string = resolveCodexHomeForLogs(env)
): Promise<CodexLogSource[]> {
  const sources: CodexLogSource[] = [];
  const store = storeLogRoots(env);
  for (const root of store) {
    let available = false;
    try {
      available = (await fs.stat(root)).isDirectory();
    } catch {
      available = false;
    }
    sources.push({
      key: 'store',
      label: 'Store 应用日志',
      path: root,
      available,
      ...(available ? {} : { detail: '容器内暂无日志目录；当前 Store 版把桌面日志写入下方「Codex 桌面日志」' })
    });
  }
  const local = env.LOCALAPPDATA?.trim();
  if (local) {
    // Store builds of this Codex version write their Electron logs to %LOCALAPPDATA%\Codex\Logs
    // (the MSIX package container is redirected there), so this is a current path, not a legacy one.
    const desktop = join(local, 'Codex', 'Logs');
    let available = false;
    try {
      available = (await fs.stat(desktop)).isDirectory();
    } catch {
      available = false;
    }
    sources.push({ key: 'legacy', label: 'Codex 桌面日志', path: desktop, available });
  }
  const sqlitePath = await resolveSqliteLogPath(codexHome);
  sources.push({
    key: 'sqlite',
    label: '核心日志数据库',
    path: sqlitePath ?? join(codexHome, 'logs_2.sqlite'),
    available: Boolean(sqlitePath),
    ...(sqlitePath ? {} : { detail: '未找到 logs_2.sqlite' })
  });
  return sources;
}
