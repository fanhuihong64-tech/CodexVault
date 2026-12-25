import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import type {
  CodexErrorEntry,
  CodexLogSource,
  CodexRealtimeSummary,
  CodexReconnectSummary,
  DiagnosticEntry,
  DiagnosticsSummary
} from '../../shared/types';
import {
  collectDesktopLogFiles,
  describeCodexLogSources,
  parseNativeAppEvents,
  readSqliteLogRows,
  resolveCodexHomeForLogs,
  type NativeAppState,
  type SqliteLogRow
} from './codex-logs';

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

export interface CodexClearedState {
  clearedAt?: string;
  /** Highest core-log row id that was acknowledged by the last cleanup. */
  sqliteMaxId?: number;
}

export async function readCodexClearedState(dataDir: string): Promise<CodexClearedState> {
  try {
    const raw = JSON.parse(await fs.readFile(codexClearedPath(dataDir), 'utf8')) as { clearedAt?: unknown; sqliteMaxId?: unknown };
    const state: CodexClearedState = {};
    if (typeof raw.clearedAt === 'string' && Number.isFinite(Date.parse(raw.clearedAt))) state.clearedAt = raw.clearedAt;
    if (typeof raw.sqliteMaxId === 'number' && Number.isFinite(raw.sqliteMaxId) && raw.sqliteMaxId >= 0) state.sqliteMaxId = raw.sqliteMaxId;
    return state;
  } catch {
    return {};
  }
}

/** Reads the timestamp before which Codex log errors were acknowledged and hidden from summaries. */
export async function readCodexClearedAt(dataDir: string): Promise<string | undefined> {
  return (await readCodexClearedState(dataDir)).clearedAt;
}

function tailOf(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  return text.slice(-maxBytes);
}

function emptyReconnectSummary(): CodexReconnectSummary {
  return { count: 0, active: false };
}

function emptyRealtimeSummary(available: boolean): CodexRealtimeSummary {
  return { available, voiceFailures: 0, streamFailures: 0 };
}

function lineTimestamp(line: string): { iso: string; ms: number } | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\S+)/.exec(line);
  if (!match) return null;
  const ms = Date.parse(match[1]);
  return Number.isFinite(ms) ? { iso: match[1], ms } : null;
}

function extractQuoted(line: string, key: string): string | undefined {
  const match = new RegExp(key + '="([^"]+)"').exec(line);
  return match?.[1] ? redactDiagnosticText(match[1]).slice(0, 300) : undefined;
}

export interface ScanCodexLogsOptions {
  /** Codex home that holds logs_2.sqlite (defaults to CODEX_HOME or ~/.codex). */
  codexHome?: string;
  /** Ignore core-log rows at or below this id (acknowledged by a previous cleanup). */
  sqliteSinceId?: number;
  maxFiles?: number;
}

export interface CodexSignalScan {
  available: boolean;
  errorCount: number;
  errors: CodexErrorEntry[];
  reconnects: CodexReconnectSummary;
  realtime: CodexRealtimeSummary;
  nativeApps: NativeAppState[];
  sqliteMaxId: number;
}

const VOICE_LINE = /Voice chat took too long to start|Failed to start realtime|avatar-overlay-realtime.*error/i;
const STREAM_SQLITE = /failed to connect to Responses WebSocket|stream connection failed|error sending request for url|tls handshake eof|prewarm setup failed|reconnect_attempt=/i;
const VOICE_SQLITE = /failed to start realtime conversation|stream disconnected before completion/i;

function rowIso(row: SqliteLogRow): { iso: string; ms: number } | null {
  const ms = Number(row.ts) * 1000;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return { iso: new Date(ms).toISOString(), ms };
}

/**
 * Collects every Codex signal CodexVault understands: desktop log files (Store container and the legacy path)
 * plus the core log database the new builds write.
 */
async function collectCodexSignals(
  env: NodeJS.ProcessEnv,
  limit: number,
  sinceIso: string | undefined,
  options: ScanCodexLogsOptions
): Promise<CodexSignalScan> {
  const codexHome = options.codexHome ?? resolveCodexHomeForLogs(env);
  const sinceMs = sinceIso ? Date.parse(sinceIso) : NaN;
  const files = await collectDesktopLogFiles(env, options.maxFiles ?? MAX_CODEX_FILES);
  const sqlite = await readSqliteLogRows(codexHome, {
    ...(options.sqliteSinceId !== undefined ? { sinceId: options.sqliteSinceId } : {})
  });

  let errorCount = 0;
  const collected: CodexErrorEntry[] = [];
  let scheduledCount = 0;
  let websocketErrorCount = 0;
  let sqliteStreamFailures = 0;
  let voiceFailures = 0;
  const nativeApps: NativeAppState[] = [];
  const reconnectState: {
    lastAt: { iso: string; ms: number } | null;
    lastMessage?: string;
    lastConnectedAt: { iso: string; ms: number } | null;
  } = { lastAt: null, lastConnectedAt: null };
  const realtimeState: { lastAt: { iso: string; ms: number } | null; lastMessage?: string } = { lastAt: null };

  const noteReconnect = (time: { iso: string; ms: number } | null, message?: string): void => {
    if (!time) return;
    if (!reconnectState.lastAt || time.ms >= reconnectState.lastAt.ms) {
      reconnectState.lastAt = time;
      if (message) reconnectState.lastMessage = message;
    }
  };
  const noteRealtime = (time: { iso: string; ms: number } | null, message?: string): void => {
    if (!time) return;
    if (!realtimeState.lastAt || time.ms >= realtimeState.lastAt.ms) {
      realtimeState.lastAt = time;
      if (message) realtimeState.lastMessage = message;
    }
  };

  const levelPattern = /^(\d{4}-\d{2}-\d{2}T\S+)\s+(error|fatal|critical|crit)\b\s*(.*)$/i;
  for (const item of files) {
    let text = '';
    try {
      text = tailOf(await fs.readFile(item.file, 'utf8'), 256 * 1024);
    } catch {
      continue;
    }
    nativeApps.push(...parseNativeAppEvents(text));
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const time = lineTimestamp(line);
      const beforeBaseline = time && Number.isFinite(sinceMs) && time.ms <= sinceMs;
      if (time && !beforeBaseline) {
        // Durable app-server reconnect telemetry: count scheduled reconnect cycles (one per failed attempt).
        if (line.includes('app_server_connection.reconnect_scheduled')) {
          scheduledCount += 1;
          noteReconnect(time);
        } else if (line.includes('app_server_connection.websocket_error')) {
          websocketErrorCount += 1;
          const msg = extractQuoted(line, 'message');
          noteReconnect(time, msg ?? 'Codex 远程连接失败');
        } else if (line.includes('connection_failed_before_ready')) {
          const msg = extractQuoted(line, 'errorMessage') ?? extractQuoted(line, 'message');
          noteReconnect(time, msg);
        }
        if (line.includes('next=connected') && line.includes('hostId=durable')) {
          if (!reconnectState.lastConnectedAt || time.ms >= reconnectState.lastConnectedAt.ms) {
            reconnectState.lastConnectedAt = time;
          }
        }
        if (VOICE_LINE.test(line)) {
          voiceFailures += 1;
          noteRealtime(time, redactDiagnosticText(line).slice(0, 200));
        }
      }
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

  for (const row of sqlite.rows) {
    const time = rowIso(row);
    if (!time) continue;
    const body = String(row.body ?? '');
    const level = String(row.level ?? '').toLowerCase();
    const target = String(row.target ?? '');
    const isStream = STREAM_SQLITE.test(body) && (target.includes('responses') || target.includes('http_client') || target.includes('remote_control') || target.includes('startup_prewarm') || target.includes('responses_retry'));
    const isVoice = target.includes('realtime') && VOICE_SQLITE.test(body);
    if (isStream) {
      sqliteStreamFailures += 1;
      noteReconnect(time, redactDiagnosticText(body.slice(-200)));
    }
    if (isVoice) {
      voiceFailures += 1;
      noteRealtime(time, redactDiagnosticText(body.slice(-200)));
    }
    if (target.includes('responses_websocket') && level === 'info' && body.includes('wss://')) {
      if (!reconnectState.lastConnectedAt || time.ms >= reconnectState.lastConnectedAt.ms) {
        reconnectState.lastConnectedAt = time;
      }
    }
    if (level === 'error' || level === 'fatal' || level === 'critical') {
      errorCount += 1;
      if (collected.length < MAX_CODEX_SAMPLES) {
        const entry: CodexErrorEntry = {
          at: time.iso,
          level,
          message: redactDiagnosticText(body.slice(-240) || '(empty)'),
          file: target || undefined
        };
        const detail = redactDiagnosticText(body);
        if (detail && detail !== entry.message) entry.detail = detail;
        collected.push(entry);
      }
    }
  }

  collected.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const errors = collected.slice(0, limit);
  const reconnectCount = Math.max(scheduledCount, websocketErrorCount) + sqliteStreamFailures;
  const lastAt = reconnectState.lastAt;
  const lastConnectedAt = reconnectState.lastConnectedAt;
  const reconnects: CodexReconnectSummary =
    reconnectCount > 0
      ? {
          count: reconnectCount,
          active: !lastConnectedAt || (lastAt !== null && lastAt.ms > lastConnectedAt.ms)
        }
      : emptyReconnectSummary();
  if (reconnectCount > 0) {
    if (lastAt) reconnects.lastAt = lastAt.iso;
    if (reconnectState.lastMessage) reconnects.lastMessage = reconnectState.lastMessage;
    if (lastConnectedAt) reconnects.lastConnectedAt = lastConnectedAt.iso;
  }

  const available = files.length > 0 || sqlite.available;
  const realtime: CodexRealtimeSummary =
    voiceFailures > 0 || sqliteStreamFailures > 0
      ? { available, voiceFailures, streamFailures: sqliteStreamFailures }
      : emptyRealtimeSummary(available);
  if (realtime.voiceFailures > 0 || realtime.streamFailures > 0) {
    if (realtimeState.lastAt) realtime.lastAt = realtimeState.lastAt.iso;
    if (realtimeState.lastMessage) realtime.lastMessage = realtimeState.lastMessage;
    realtime.advice =
      '实时语音的媒体走 WebRTC（UDP），HTTP 代理无法承载；请使用 TUN/全局代理，并确认系统代理绕过列表未包含 OpenAI 域名。';
  }

  return { available, errorCount, errors, reconnects, realtime, nativeApps, sqliteMaxId: sqlite.maxId };
}

/**
 * Scans the newest Codex logs (Store container, legacy desktop path and the core log database) for
 * error/fatal entries and reconnect cycles. Errors at or before sinceIso are treated as acknowledged.
 */
export async function scanCodexLogs(
  env: NodeJS.ProcessEnv = process.env,
  limit = MAX_ERRORS,
  sinceIso?: string,
  options: ScanCodexLogsOptions = {}
): Promise<{ available: boolean; errorCount: number; errors: CodexErrorEntry[]; reconnects: CodexReconnectSummary }> {
  const scan = await collectCodexSignals(env, limit, sinceIso, options);
  return { available: scan.available, errorCount: scan.errorCount, errors: scan.errors, reconnects: scan.reconnects };
}

/** Latest reconnect state only (used by the background proxy guard). */
export async function readCodexReconnectState(
  env: NodeJS.ProcessEnv = process.env,
  sinceIso?: string,
  options: ScanCodexLogsOptions = {}
): Promise<CodexReconnectSummary> {
  const scan = await collectCodexSignals(env, 1, sinceIso, options);
  return scan.reconnects;
}

/** Voice / realtime channel health for the network card and diagnostics dialog. */
export async function readCodexRealtimeState(
  env: NodeJS.ProcessEnv = process.env,
  sinceIso?: string,
  options: ScanCodexLogsOptions = {}
): Promise<CodexRealtimeSummary> {
  const scan = await collectCodexSignals(env, 1, sinceIso, options);
  return scan.realtime;
}

/** Native apps (Skydive and friends) the desktop shell reported as started / exited. */
export async function readNativeAppStates(
  env: NodeJS.ProcessEnv = process.env,
  options: ScanCodexLogsOptions = {}
): Promise<NativeAppState[]> {
  const scan = await collectCodexSignals(env, 1, undefined, { ...options, maxFiles: options.maxFiles ?? 2 });
  return scan.nativeApps;
}

export async function getDiagnosticsSummary(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  options: ScanCodexLogsOptions = {}
): Promise<DiagnosticsSummary> {
  const checkedAt = new Date().toISOString();
  const [appErrors, cleared] = await Promise.all([readAppErrors(dataDir), readCodexClearedState(dataDir)]);
  const scanOptions: ScanCodexLogsOptions = {
    ...options,
    ...(cleared.sqliteMaxId !== undefined ? { sqliteSinceId: cleared.sqliteMaxId } : {})
  };
  const codex = await collectCodexSignals(env, MAX_ERRORS, cleared.clearedAt, scanOptions);
  const codexHome = options.codexHome ?? resolveCodexHomeForLogs(env);
  const sources: CodexLogSource[] = await describeCodexLogSources(env, codexHome).catch(() => []);
  const summary: DiagnosticsSummary = {
    checkedAt,
    codexLogAvailable: codex.available,
    codexErrorCount: codex.errorCount,
    codexErrors: codex.errors,
    codexReconnects: codex.reconnects,
    codexRealtime: codex.realtime,
    appErrors,
    logFile: diagnosticsLogPath(dataDir)
  };
  if (sources.length) summary.codexSources = sources;
  if (cleared.clearedAt) summary.codexClearedAt = cleared.clearedAt;
  return summary;
}

/** One-click cleanup: truncates the app diagnostic log and acknowledges all current Codex log errors. */
export async function clearDiagnostics(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
  options: ScanCodexLogsOptions = {}
): Promise<DiagnosticsSummary> {
  const clearedAt = now.toISOString();
  const codexHome = options.codexHome ?? resolveCodexHomeForLogs(env);
  const sqlite = await readSqliteLogRows(codexHome, { limit: 1 }).catch(() => ({ available: false, rows: [], maxId: 0 }));
  try {
    await fs.mkdir(join(dataDir, 'logs'), { recursive: true });
    await fs.writeFile(
      codexClearedPath(dataDir),
      JSON.stringify({ clearedAt, ...(sqlite.maxId > 0 ? { sqliteMaxId: sqlite.maxId } : {}) }, null, 2),
      'utf8'
    );
    await fs.writeFile(diagnosticsLogPath(dataDir), '', 'utf8');
  } catch {
    // Best-effort cleanup; summary below still reflects whatever remains readable.
  }
  return getDiagnosticsSummary(dataDir, env, options);
}
