import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { HistorySummary } from '../../shared/types';
import type { SecretPayload } from './credential';

const MAX_COUNT = 5000;
const TRACKED_FILES = [
  'state_5.sqlite',
  'thread_history_1.sqlite',
  'session_index.jsonl',
  '.codex-global-state.json',
  '.codex-global-state.sqlite',
  'config.toml'
] as const;

export interface HistoryInspection extends HistorySummary {
  tracked: Record<string, string>;
}

/** The Codex home shared by the Codex desktop app and CLI on this machine. */
export function resolveSharedCodexHome(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.CODEX_HOME?.trim();
  return resolve(fromEnv || join(homedir(), '.codex'));
}

export function resolveSharedAuthPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveSharedCodexHome(env), 'auth.json');
}

async function countFiles(dir: string): Promise<number> {
  const stack = [dir];
  let count = 0;
  while (stack.length && count < MAX_COUNT) {
    const current = stack.pop() as string;
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (count >= MAX_COUNT) break;
      if (entry.isDirectory()) stack.push(join(current, entry.name));
      else count += 1;
    }
  }
  return count;
}

async function statSignature(filePath: string): Promise<string> {
  try {
    const info = await fs.stat(filePath);
    return info.isFile() ? `${info.size}:${Math.round(info.mtimeMs)}` : 'not-a-file';
  } catch {
    return 'missing';
  }
}

/**
 * Inspect the local Codex history layer without ever opening or modifying it.
 * Used before/after an account switch to prove chat history files stayed intact.
 */
export async function inspectHistory(codexHome: string): Promise<HistoryInspection> {
  const [sessionFiles, archivedFiles] = await Promise.all([
    countFiles(join(codexHome, 'sessions')),
    countFiles(join(codexHome, 'archived_sessions'))
  ]);
  const tracked: Record<string, string> = {};
  for (const name of TRACKED_FILES) {
    tracked[name] = await statSignature(join(codexHome, name));
  }
  return {
    codexHome,
    sessionFiles,
    archivedFiles,
    threadDatabasePresent: tracked['state_5.sqlite'] !== 'missing',
    configPresent: tracked['config.toml'] !== 'missing',
    tracked
  };
}

export function historySummary(inspection: HistoryInspection): HistorySummary {
  return {
    codexHome: inspection.codexHome,
    sessionFiles: inspection.sessionFiles,
    archivedFiles: inspection.archivedFiles,
    threadDatabasePresent: inspection.threadDatabasePresent,
    configPresent: inspection.configPresent
  };
}

export function historyEquals(before: HistoryInspection, after: HistoryInspection): boolean {
  if (
    before.sessionFiles !== after.sessionFiles ||
    before.archivedFiles !== after.archivedFiles ||
    before.threadDatabasePresent !== after.threadDatabasePresent ||
    before.configPresent !== after.configPresent
  ) {
    return false;
  }
  return TRACKED_FILES.every((name) => before.tracked[name] === after.tracked[name]);
}

/** Keys CodexVault owns; everything else in auth.json belongs to the installed Codex build and is preserved. */
const MANAGED_AUTH_KEYS = new Set(['OPENAI_API_KEY', 'tokens', 'last_refresh']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Builds the auth.json content for an account switch.
 * `base` is the current auth.json object: fields the installed Codex added (auth_mode and anything newer)
 * are carried over so a switch never strips capabilities from the running build.
 */
export function serializeCodexAuth(
  secret: SecretPayload,
  fallbackAccountId: string | undefined,
  lastRefresh: string,
  base?: unknown
): string {
  const tokens: Record<string, string> = {};
  if (secret.idToken) tokens.id_token = secret.idToken;
  if (secret.accessToken) tokens.access_token = secret.accessToken;
  if (secret.refreshToken) tokens.refresh_token = secret.refreshToken;
  const accountId = secret.accountId ?? fallbackAccountId;
  if (accountId) tokens.account_id = accountId;
  const root: Record<string, unknown> = {};
  if (isRecord(base)) {
    for (const [key, value] of Object.entries(base)) {
      if (!MANAGED_AUTH_KEYS.has(key)) root[key] = value;
    }
  }
  root.OPENAI_API_KEY = null;
  root.tokens = tokens;
  root.last_refresh = lastRefresh;
  return JSON.stringify(root, null, 2) + '\n';
}

/** Atomic replace with rollback-friendly semantics: the old file is only replaced after the temp file is complete. */
export async function atomicWriteFile(filePath: string, content: string, mode = 0o600): Promise<void> {
  await fs.mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.codexvault-${process.pid}-${Date.now()}.tmp`;
  await fs.writeFile(tmp, content, { encoding: 'utf8', mode });
  try {
    await fs.rename(tmp, filePath);
  } catch (err) {
    // Windows can refuse to rename over a file held by another process; remove and retry once.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
      await fs.rm(filePath, { force: true });
      await fs.rename(tmp, filePath);
    } else {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }
  try {
    await fs.chmod(filePath, mode);
  } catch {
    // best effort on Windows
  }
}
