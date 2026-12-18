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
    const scanned = await scanCodexLogs({ LOCALAPPDATA: root });
    expect(scanned.available).toBe(true);
    expect(scanned.errorCount).toBe(2);
    expect(scanned.errors[0]).toMatchObject({ level: 'fatal', message: '[Runtime] worker crashed' });
    expect(scanned.errors[1].message).not.toContain('sk-abcdefghijklmnop');

    const missing = await scanCodexLogs({ LOCALAPPDATA: join(root, 'nope') });
    expect(missing).toEqual({ available: false, errorCount: 0, errors: [] });

    const summary = await getDiagnosticsSummary(root, { LOCALAPPDATA: root });
    expect(summary.codexLogAvailable).toBe(true);
    expect(summary.codexErrorCount).toBe(2);
    expect(summary.codexErrors).toHaveLength(2);
    expect(summary.logFile).toContain('diagnostics.jsonl');
    expect(summary.codexErrors[0].detail).toContain('worker crashed');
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
    await appendDiagnostic(root, { scope: 'main', message: '旧的异常' }, new Date('2026-12-18T01:00:01.000Z'));
    const before = await getDiagnosticsSummary(root, { LOCALAPPDATA: root });
    expect(before.codexErrorCount).toBe(2);
    expect(before.appErrors).toHaveLength(1);

    const cleared = await clearDiagnostics(root, { LOCALAPPDATA: root }, new Date('2026-12-18T01:00:03.500Z'));
    expect(cleared.codexErrorCount).toBe(0);
    expect(cleared.codexErrors).toEqual([]);
    expect(cleared.appErrors).toEqual([]);
    expect(cleared.codexClearedAt).toBe('2026-12-18T01:00:03.500Z');
    expect(await readAppErrors(root)).toEqual([]);

    await writeFile(logFile, '2026-12-18T01:00:05.000Z error [AppServer] fresh failure\n', { encoding: 'utf8', flag: 'a' });
    const after = await getDiagnosticsSummary(root, { LOCALAPPDATA: root });
    expect(after.codexErrorCount).toBe(1);
    expect(after.codexErrors[0]).toMatchObject({ level: 'error', message: '[AppServer] fresh failure' });
    // Explicit limit still works for callers that want a compact list.
    const limited = await scanCodexLogs({ LOCALAPPDATA: root }, 1);
    expect(limited.errors).toHaveLength(1);
  });
});
