import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import type { CodexErrorEntry, DiagnosticEntry, DiagnosticsSummary } from '../../shared/types';

const MAX_APP_ENTRIES = 80;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_CODEX_FILES = 4;
const MAX_ERRORS = 60;
const MAX_CODEX_SAMPLES = 200;

export function redactDiagnosticText(raw: string): string {
  return String(raw ?? '')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[redacted-jwt]')
    .replace(/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[redacted-key]')
    .slice(0, 600);
}

export function diagnosticsLogPath(dataDir: string): string {
  return join(dataDir, 'logs', 'diagnostics.jsonl');
}

export function codexClearedPath(dataDir: string): string {
  return join(dataDir, 'logs', 'codex-cleared.json');
}

/** Appends one bounded, redacted diagnostic entry to logs/diagnostics.jsonl (never throws to callers). */
export async function appendDiagnostic(
  dataDir: string,
  entry: { scope: string; message: string; detail?: string },
  now: Date = new Date()
): Promise<void> {
  try {
    const file = diagnosticsLogPath(dataDir);
    await fs.mkdir(join(dataDir, 'logs'), { recursive: true });
    const record: DiagnosticEntry = {
      at: now.toISOString(),
      scope: String(entry.scope || 'app').slice(0, 40),
      message: redactDiagnosticText(entry.message || '未知错误').slice(0, 240)
    };
    if (entry.detail) record.detail = redactDiagnosticText(entry.detail);
    let lines: string[] = [];
    try {
      const existing = await fs.readFile(file, 'utf8');
      lines = existing.split(/\r?\n/).filter(Boolean);
    } catch {
      lines = [];
    }
    lines.push(JSON.stringify(record));
    if (lines.length > MAX_APP_ENTRIES) lines = lines.slice(-MAX_APP_ENTRIES);
    const text = lines.join('\n') + '\n';
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
      const trimmed = lines.slice(-Math.floor(MAX_APP_ENTRIES / 2));
      await fs.writeFile(file, trimmed.join('\n') + '\n', 'utf8');
    } else {
      await fs.writeFile(file, text, 'utf8');
    }
  } catch {
    // Diagnostics must never break the app.
  }
}

export async function readAppErrors(dataDir: string): Promise<DiagnosticEntry[]> {
  try {
    const text = await fs.readFile(diagnosticsLogPath(dataDir), 'utf8');
    const entries: DiagnosticEntry[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as DiagnosticEntry;
        if (parsed && typeof parsed.message === 'string' && typeof parsed.at === 'string') entries.push(parsed);
      } catch {
        // Skip malformed lines.
      }
    }
    return entries.slice(-12).reverse();
  } catch {
    return [];
  }
}

/** Reads the timestamp before which Codex log errors were acknowledged and hidden from summaries. */
export async function readCodexClearedAt(dataDir: string): Promise<string | undefined> {
  try {
    const raw = JSON.parse(await fs.readFile(codexClearedPath(dataDir), 'utf8')) as { clearedAt?: unknown };
    if (typeof raw.clearedAt === 'string' && Number.isFinite(Date.parse(raw.clearedAt))) return raw.clearedAt;
  } catch {
    // No baseline yet.
  }
  return undefined;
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

function tailOf(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  return text.slice(-maxBytes);
}

/**
 * Scans the newest Codex desktop logs under %LOCALAPPDATA%\Codex\Logs for error/fatal entries.
 * Errors at or before sinceIso are acknowledged/cleared and excluded from counts and details.
 */
export async function scanCodexLogs(
  env: NodeJS.ProcessEnv = process.env,
  limit = MAX_ERRORS,
  sinceIso?: string
): Promise<{ available: boolean; errorCount: number; errors: CodexErrorEntry[] }> {
  const local = env.LOCALAPPDATA?.trim();
  if (!local) return { available: false, errorCount: 0, errors: [] };
  const root = join(local, 'Codex', 'Logs');
  try {
    const stat = await fs.stat(root);
    if (!stat.isDirectory()) return { available: false, errorCount: 0, errors: [] };
  } catch {
    return { available: false, errorCount: 0, errors: [] };
  }
  const sinceMs = sinceIso ? Date.parse(sinceIso) : NaN;
  const files = await collectLogFiles(root);
  const withTimes: Array<{ file: string; mtime: number }> = [];
  for (const file of files) {
    try {
      const info = await fs.stat(file);
      withTimes.push({ file, mtime: info.mtimeMs });
    } catch {
      // ignore disappearing files
    }
  }
  withTimes.sort((a, b) => b.mtime - a.mtime);
  const newest = withTimes.slice(0, MAX_CODEX_FILES);
  let errorCount = 0;
  const collected: CodexErrorEntry[] = [];
  const levelPattern = /^(\d{4}-\d{2}-\d{2}T\S+)\s+(error|fatal|critical|crit)\b\s*(.*)$/i;
  for (const item of newest) {
    let text = '';
    try {
      text = tailOf(await fs.readFile(item.file, 'utf8'), 256 * 1024);
    } catch {
      continue;
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      const match = levelPattern.exec(line);
      if (!match) continue;
      const atMs = Date.parse(match[1]);
      if (Number.isFinite(sinceMs) && Number.isFinite(atMs) && atMs <= sinceMs) continue;
      errorCount += 1;
      if (collected.length < MAX_CODEX_SAMPLES) {
        const entry: CodexErrorEntry = {
          at: match[1],
          level: match[2].toLowerCase(),
          message: redactDiagnosticText(match[3] || '(empty)').slice(0, 480),
          file: basename(item.file)
        };
        const detail = redactDiagnosticText(line).slice(0, 600);
        if (detail && detail !== entry.message) entry.detail = detail;
        collected.push(entry);
      }
    }
  }
  collected.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const errors = collected.slice(0, limit);
  return { available: true, errorCount, errors };
}

export async function getDiagnosticsSummary(dataDir: string, env: NodeJS.ProcessEnv = process.env): Promise<DiagnosticsSummary> {
  const checkedAt = new Date().toISOString();
  const [appErrors, clearedAt] = await Promise.all([readAppErrors(dataDir), readCodexClearedAt(dataDir)]);
  const codex = await scanCodexLogs(env, MAX_ERRORS, clearedAt);
  const summary: DiagnosticsSummary = {
    checkedAt,
    codexLogAvailable: codex.available,
    codexErrorCount: codex.errorCount,
    codexErrors: codex.errors,
    appErrors,
    logFile: diagnosticsLogPath(dataDir)
  };
  if (clearedAt) summary.codexClearedAt = clearedAt;
  return summary;
}

/** One-click cleanup: truncates the app diagnostic log and acknowledges all current Codex log errors. */
export async function clearDiagnostics(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date()
): Promise<DiagnosticsSummary> {
  const clearedAt = now.toISOString();
  try {
    await fs.mkdir(join(dataDir, 'logs'), { recursive: true });
    await fs.writeFile(codexClearedPath(dataDir), JSON.stringify({ clearedAt }, null, 2), 'utf8');
    await fs.writeFile(diagnosticsLogPath(dataDir), '', 'utf8');
  } catch {
    // Best-effort cleanup; summary below still reflects whatever remains readable.
  }
  return getDiagnosticsSummary(dataDir, env);
}
