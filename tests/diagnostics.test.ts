import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appendDiagnostic,
  clearDiagnostics,
  getDiagnosticsSummary,
  readAppErrors,
  redactDiagnosticText,
  scanCodexLogs
} from '../src/main/vault/diagnostics';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function envFor(root: string): NodeJS.ProcessEnv {
  return { LOCALAPPDATA: root, CODEX_HOME: join(root, '.codex'), PATH: '' };
}

describe('diagnostics & Codex error monitoring', () => {
  it('redacts secrets before writing diagnostic entries', () => {
    const text = redactDiagnosticText('Authorization: Bearer abcdefghijklmnop sk-abcdefghijklmnop eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLWFkZGE');
    expect(text).not.toContain('sk-abcdefghijklmnop');
    expect(text).not.toContain('eyJhbGciOi');
    expect(text).toContain('Bearer [redacted]');
  });

  it('appends, reads and caps app diagnostic entries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexvault-diag-'));
    dirs.push(root);
    await appendDiagnostic(root, { scope: 'main', message: '第一条错误' });
    await appendDiagnostic(root, { scope: 'renderer', message: '第二条错误', detail: 'stack sk-abcdefghijklmnop' });
    const raw = await readFile(join(root, 'logs', 'diagnostics.jsonl'), 'utf8');
    expect(raw).not.toContain('sk-abcdefghijklmnop');
    const entries = await readAppErrors(root);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ scope: 'renderer', message: '第二条错误' });
    expect(entries[1]).toMatchObject({ scope: 'main', message: '第一条错误' });
  });

  it('scans the newest Codex desktop logs for error/fatal entries only', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexvault-codexlog-'));
    dirs.push(root);
    const logDir = join(root, 'Codex', 'Logs', '2026', '12', '18');
    await mkdir(logDir, { recursive: true });
    const logFile = join(logDir, 'codex-desktop-test.log');
    await writeFile(
      logFile,
      [
        '2026-12-18T01:00:00.000Z info [App] started connectionError=null',
        '2026-12-18T01:00:01.000Z warn [App] slow response',
        '2026-12-18T01:00:02.000Z error [AppServer] websocket failed token=sk-abcdefghijklmnop',
        '2026-12-18T01:00:03.000Z fatal [Runtime] worker crashed',
        '2026-12-18T01:00:04.000Z info [App] healthy'
      ].join('\n'),
      'utf8'
    );
    await writeFile(logFile + '.extra', 'ignored', 'utf8');
    const scanned = await scanCodexLogs(envFor(root));
    expect(scanned.available).toBe(true);
    expect(scanned.errorCount).toBe(2);
    expect(scanned.noiseCount).toBe(0);
    expect(scanned.errors[0]).toMatchObject({ level: 'fatal', message: '[Runtime] worker crashed' });
    expect(scanned.errors[1].message).not.toContain('sk-abcdefghijklmnop');

    const missing = await scanCodexLogs({ LOCALAPPDATA: join(root, 'nope'), CODEX_HOME: join(root, 'nope-codex'), PATH: '' });
    expect(missing).toEqual({
      available: false,
      errorCount: 0,
      noiseCount: 0,
      errors: [],
      reconnects: { count: 0, active: false }
    });

    const summary = await getDiagnosticsSummary(root, envFor(root));
    expect(summary.codexLogAvailable).toBe(true);
    expect(summary.codexErrorCount).toBe(2);
    expect(summary.codexNoiseCount).toBe(0);
    expect(summary.codexErrors).toHaveLength(2);
    expect(summary.logFile).toContain('diagnostics.jsonl');
    expect(summary.codexErrors[0].detail).toContain('worker crashed');
    expect(summary.codexReconnects).toEqual({ count: 0, active: false });
    expect(summary.codexEnvironment?.logSources).toEqual({ sqlite: false, text: true });
    expect(summary.codexEnvironment?.cli).toEqual({ available: false });
    expect(summary.codexEnvironment?.desktop).toBeUndefined();
  });

  it('summarizes durable Codex reconnect loops and clears them with the diagnostics baseline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexvault-reconnect-'));
    dirs.push(root);
    const logDir = join(root, 'Codex', 'Logs', '2026', '12', '21');
    await mkdir(logDir, { recursive: true });
    const logFile = join(logDir, 'codex-desktop-reconnect.log');
    await writeFile(
      logFile,
      [
        '2026-12-21T02:00:00.000Z info [AppServerConnection] app_server_connection.state_changed cause=post_initialize_connection_state hostId=durable initialized=true next=connected previous=connecting',
        '2026-12-21T02:00:05.000Z error [AppServerConnection] app_server_connection.websocket_error connectionId=2 errorCode=ECONNRESET hostKind=durable message="Client network socket disconnected before secure TLS connection was established" transport=websocket',
        '2026-12-21T02:00:05.100Z warning [AppServerConnection] app_server_connection.connection_failed_before_ready hostId=durable errorMessage="Client network socket disconnected before secure TLS connection was established"',
        '2026-12-21T02:00:05.200Z info [AppServerConnection] app_server_connection.reconnect_scheduled baseDelayMs=1000 delayMs=1348 hostId=durable reconnectAttempt=1',
        '2026-12-21T02:00:10.000Z error [AppServerConnection] app_server_connection.websocket_error connectionId=3 errorCode=ECONNRESET hostKind=durable message="Client network socket disconnected before secure TLS connection was established" transport=websocket',
        '2026-12-21T02:00:10.200Z info [AppServerConnection] app_server_connection.reconnect_scheduled baseDelayMs=2000 delayMs=3560 hostId=durable reconnectAttempt=2'
      ].join('\n') + '\n',
      'utf8'
    );
    const env = envFor(root);
    const summary = await getDiagnosticsSummary(root, env);
    expect(summary.codexErrorCount).toBe(2);
    expect(summary.codexReconnects?.count).toBe(2);
    expect(summary.codexReconnects?.active).toBe(true);
    expect(summary.codexReconnects?.lastAt).toBe('2026-12-21T02:00:10.200Z');
    expect(summary.codexReconnects?.lastMessage).toContain('Client network socket disconnected');
    expect(summary.codexReconnects?.lastConnectedAt).toBe('2026-12-21T02:00:00.000Z');

    // A later successful durable connection marks the loop as recovered while keeping the historical count.
    await writeFile(
      logFile,
      '2026-12-21T02:00:30.000Z info [AppServerConnection] app_server_connection.state_changed cause=post_initialize_connection_state hostId=durable initialized=true next=connected previous=connecting\n',
      { encoding: 'utf8', flag: 'a' }
    );
    const recovered = await getDiagnosticsSummary(root, env);
    expect(recovered.codexReconnects?.count).toBe(2);
    expect(recovered.codexReconnects?.active).toBe(false);

    const cleared = await clearDiagnostics(root, env, new Date('2026-12-21T02:01:00.000Z'));
    expect(cleared.codexReconnects).toEqual({ count: 0, active: false });
    expect(cleared.codexErrorCount).toBe(0);

    await writeFile(
      logFile,
      '2026-12-21T02:01:30.000Z info [AppServerConnection] app_server_connection.reconnect_scheduled hostId=durable reconnectAttempt=3\n',
      { encoding: 'utf8', flag: 'a' }
    );
    const after = await getDiagnosticsSummary(root, env);
    expect(after.codexReconnects?.count).toBe(1);
    expect(after.codexReconnects?.active).toBe(true);
  });

  it('clears app diagnostics and acknowledges current Codex errors while still surfacing newer ones', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexvault-diag-clear-'));
    dirs.push(root);
    const logDir = join(root, 'Codex', 'Logs');
    await mkdir(logDir, { recursive: true });
    const logFile = join(logDir, 'codex.log');
    await writeFile(
      logFile,
      [
        '2026-12-18T01:00:02.000Z error [AppServer] old websocket failure',
        '2026-12-18T01:00:03.000Z fatal [Runtime] old worker crash'
      ].join('\n') + '\n',
      'utf8'
    );
    const env = envFor(root);
    await appendDiagnostic(root, { scope: 'main', message: '旧的异常' }, new Date('2026-12-18T01:00:01.000Z'));
    const before = await getDiagnosticsSummary(root, env);
    expect(before.codexErrorCount).toBe(2);
    expect(before.appErrors).toHaveLength(1);

    const cleared = await clearDiagnostics(root, env, new Date('2026-12-18T01:00:03.500Z'));
    expect(cleared.codexErrorCount).toBe(0);
    expect(cleared.codexErrors).toEqual([]);
    expect(cleared.appErrors).toEqual([]);
    expect(cleared.codexClearedAt).toBe('2026-12-18T01:00:03.500Z');
    expect(await readAppErrors(root)).toEqual([]);

    await writeFile(logFile, '2026-12-18T01:00:05.000Z error [AppServer] fresh failure\n', { encoding: 'utf8', flag: 'a' });
    const after = await getDiagnosticsSummary(root, env);
    expect(after.codexErrorCount).toBe(1);
    expect(after.codexErrors[0]).toMatchObject({ level: 'error', message: '[AppServer] fresh failure' });
    // Explicit limit still works for callers that want a compact list.
    const limited = await scanCodexLogs(env, 1);
    expect(limited.errors).toHaveLength(1);
  });

  it('merges sqlite logs with text logs and keeps noise groups out of the alarm count', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexvault-diag-sqlite-'));
    dirs.push(root);
    const home = join(root, '.codex');
    await mkdir(home, { recursive: true });
    const logDir = join(root, 'Codex', 'Logs');
    await mkdir(logDir, { recursive: true });
    await writeFile(
      join(logDir, 'codex.log'),
      [
        '2026-12-24T10:00:01.000Z error [electron-message-handler] [desktop-notifications][global-error] error="ResizeObserver loop completed with undelivered notifications."',
        '2026-12-24T10:00:02.000Z error [wsl] error retrieving eligible distro code=other elapsedMs=3197'
      ].join('\n') + '\n',
      'utf8'
    );
    const sqlite = await import('node:sqlite');
    const db = new sqlite.DatabaseSync(join(home, 'logs_2.sqlite'));
    db.exec(
      'CREATE TABLE logs (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, ts_nanos INTEGER NOT NULL, level TEXT NOT NULL, target TEXT NOT NULL, feedback_log_body TEXT, module_path TEXT, file TEXT, line INTEGER, thread_id TEXT, process_uuid TEXT, estimated_bytes INTEGER NOT NULL DEFAULT 0)'
    );
    const insert = db.prepare(
      'INSERT INTO logs (ts, ts_nanos, level, target, feedback_log_body, module_path, file, line, thread_id, process_uuid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insert.run(
      Math.floor(Date.parse('2026-12-24T09:00:00.000Z') / 1000),
      0,
      'ERROR',
      'codex_models_manager::manager',
      'failed to refresh available models: request timed out',
      null,
      null,
      null,
      null,
      'pid:1'
    );
    insert.run(
      Math.floor(Date.parse('2026-12-24T09:10:00.000Z') / 1000),
      0,
      'WARN',
      'codex_skills::interface',
      'skills/list benign warning',
      null,
      null,
      null,
      null,
      'pid:1'
    );
    db.close();

    const summary = await getDiagnosticsSummary(root, envFor(root));
    expect(summary.codexLogAvailable).toBe(true);
    expect(summary.codexErrorCount).toBe(2);
    expect(summary.codexNoiseCount).toBe(2);
    expect(summary.codexErrors.map((entry) => entry.noise)).toEqual([false, false, true, true]);
    expect(summary.codexErrors[0]).toMatchObject({ ruleId: 'text/wsl-distro', category: 'environment' });
    expect(summary.codexErrors[1]).toMatchObject({ ruleId: 'sqlite/models-refresh-timeout', occurrences: 1 });
    expect(summary.codexEnvironment?.logSources).toEqual({ sqlite: true, text: true });
  });

  it('reads core log rows from logs_2.sqlite and reports realtime health', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexvault-sqlitelog-'));
    dirs.push(root);
    const codexHome = join(root, 'codex-home');
    await mkdir(codexHome, { recursive: true });
    const sqlite = await import('node:sqlite');
    const db = new sqlite.DatabaseSync(join(codexHome, 'logs_2.sqlite'));
    db.exec('CREATE TABLE logs (id INTEGER PRIMARY KEY, ts INTEGER, level TEXT, target TEXT, feedback_log_body TEXT, file TEXT, line INTEGER)');
    const insert = db.prepare('INSERT INTO logs VALUES (?, ?, ?, ?, ?, ?, ?)');
    const nowSec = Math.floor(Date.now() / 1000);
    insert.run(1, nowSec - 30, 'ERROR', 'codex_api::endpoint::responses_websocket', 'span noise: failed to connect to Responses WebSocket stage=Unknown', 'responses_websocket.rs', 904);
    insert.run(2, nowSec - 20, 'ERROR', 'codex_core::realtime_conversation', 'failed to start realtime conversation: stream disconnected before completion', 'realtime_conversation.rs', 1707);
    insert.run(3, nowSec - 10, 'INFO', 'codex_api::endpoint::responses_websocket', 'connecting to wss://chatgpt.com/backend-api/codex/responses', 'responses_websocket.rs', 884);
    db.close();

    const env = { LOCALAPPDATA: root, CODEX_HOME: codexHome, PATH: '' };
    const summary = await getDiagnosticsSummary(root, env);
    expect(summary.codexLogAvailable).toBe(true);
    expect(summary.codexErrorCount).toBe(2);
    expect(summary.codexReconnects?.count).toBe(1);
    expect(summary.codexReconnects?.active).toBe(false);
    expect(summary.codexRealtime?.voiceFailures).toBe(1);
    expect(summary.codexRealtime?.streamFailures).toBe(1);
    expect(summary.codexSources?.some((source) => source.key === 'sqlite' && source.available)).toBe(true);
    expect(summary.codexErrors.map((entry) => entry.ruleId)).toEqual(['sqlite/realtime-voice', 'sqlite/responses-websocket-connect']);

    const cleared = await clearDiagnostics(root, env, new Date());
    expect(cleared.codexErrorCount).toBe(0);
    expect(cleared.codexReconnects).toEqual({ count: 0, active: false });
  });
});
