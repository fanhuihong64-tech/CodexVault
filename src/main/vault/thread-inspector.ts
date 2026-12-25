import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { TaskCheckpoint } from '../../shared/types';
import { parseTimeToIso } from './jwt';

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Node's built-in sqlite is loaded lazily so missing modules fall back to session files safely.

interface SqliteDatabase {
  prepare(sql: string): { all(): unknown[] };
  close(): void;
}

function normalizeCodexCwd(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const stripped = value.replace(/^\\\\\?\\/, '').trim();
  return stripped || undefined;
}

async function readFromSqlite(codexHome: string): Promise<Omit<TaskCheckpoint, 'sessionFiles' | 'archivedFiles'> | undefined> {
  const dbPath = join(codexHome, 'state_5.sqlite');
  try {
    const info = await fs.stat(dbPath);
    if (!info.isFile() || info.size < 100) return undefined;
  } catch {
    return undefined;
  }

  try {
    const sqlite = (await import('node:sqlite')) as unknown as { DatabaseSync?: new (path: string, options?: { readOnly?: boolean }) => SqliteDatabase };
    if (!sqlite.DatabaseSync) return undefined;
    const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      let rows: unknown[] = [];
      const queries = [
        // Newer Codex builds add name / preview / *_at_ms columns and rank threads by recency.
        'SELECT id, title, cwd, updated_at, rollout_path, name, preview, updated_at_ms, recency_at_ms FROM threads WHERE archived = 0 ORDER BY COALESCE(recency_at_ms, updated_at_ms, updated_at * 1000) DESC LIMIT 3',
        'SELECT id, title, cwd, updated_at, rollout_path FROM threads WHERE archived = 0 ORDER BY updated_at DESC LIMIT 3',
        'SELECT id, title, cwd, updated_at, rollout_path FROM threads ORDER BY updated_at DESC LIMIT 3'
      ];
      for (const sql of queries) {
        try {
          rows = db.prepare(sql).all();
          if (rows.length) break;
        } catch {
          // Column names can vary between Codex releases; try the next query or fall back to session files.
        }
      }
      const row = rows.find(isRecord);
      if (!row) return undefined;
      const text = (value: unknown): string | undefined =>
        typeof value === 'string' && value.trim() ? value.trim() : undefined;
      const previewLine = text(row.preview)?.split(/\r?\n/)[0]?.trim();
      const title = text(row.name) ?? text(row.title) ?? (previewLine || undefined) ?? '未命名任务';
      const updatedAt = parseTimeToIso(row.recency_at_ms ?? row.updated_at_ms ?? row.updated_at);
      return {
        threadId: typeof row.id === 'string' ? row.id : String(row.id ?? ''),
        title,
        cwd: normalizeCodexCwd(row.cwd),
        updatedAt: updatedAt ?? (typeof row.updated_at === 'string' ? row.updated_at : undefined),
        rolloutPath: typeof row.rollout_path === 'string' ? row.rollout_path : undefined,
        source: 'sqlite'
      };
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

async function latestSessionFile(sessionsDir: string): Promise<Omit<TaskCheckpoint, 'sessionFiles' | 'archivedFiles'> | undefined> {
  const stack = [sessionsDir];
  let best: { path: string; mtimeMs: number } | undefined;
  let visited = 0;
  while (stack.length && visited < 4000) {
    const dir = stack.pop() as string;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (entry.isDirectory()) {
        stack.push(join(dir, entry.name));
      } else if (/\.jsonl$/i.test(entry.name)) {
        const full = join(dir, entry.name);
        try {
          const info = await fs.stat(full);
          if (!best || info.mtimeMs > best.mtimeMs) best = { path: full, mtimeMs: info.mtimeMs };
        } catch {
          // ignore unreadable files
        }
      }
    }
  }
  if (!best) return undefined;
  return {
    title: '最近 Codex 会话',
    updatedAt: new Date(best.mtimeMs).toISOString(),
    rolloutPath: best.path,
    source: 'session_file'
  };
}

/**
 * Read-only snapshot of the most recent local Codex task before an account switch.
 * Never writes to the Codex database or session files.
 */
export async function readTaskCheckpoint(input: {
  codexHome: string;
  sessionFiles: number;
  archivedFiles: number;
}): Promise<TaskCheckpoint> {
  const fromDb = await readFromSqlite(input.codexHome);
  if (fromDb) return { ...fromDb, sessionFiles: input.sessionFiles, archivedFiles: input.archivedFiles };
  const fromFile = await latestSessionFile(join(input.codexHome, 'sessions'));
  if (fromFile) return { ...fromFile, sessionFiles: input.sessionFiles, archivedFiles: input.archivedFiles };
  return {
    title: input.sessionFiles + input.archivedFiles > 0 ? '继续上次 Codex 会话' : '',
    source: 'none',
    sessionFiles: input.sessionFiles,
    archivedFiles: input.archivedFiles
  };
}

export function buildResumePrompt(input: { title: string; cwd?: string; fromName?: string; toName: string }): string {
  const lines = [
    '继续上一个任务「' + input.title + '」。',
    'Codex 账户已切换为 ' + input.toName + (input.fromName ? '（原账户：' + input.fromName + '）' : '') + '。',
    '请先读取当前项目状态，确认上次进度，然后从中断处接着完成，不要重复已经完成的工作。'
  ];
  if (input.cwd) lines.push('工作目录：' + input.cwd);
  return lines.join('\n');
}
