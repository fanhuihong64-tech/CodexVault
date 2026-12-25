import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  describeCodexLogSources,
  desktopLogRoots,
  parseNativeAppEvents,
  readSqliteLogRows,
  resolveSqliteLogPath,
  storeLogRoots
} from '../src/main/vault/codex-logs';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('codex log sources', () => {
  it('finds the Store container log root and the legacy path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexvault-logs-'));
    dirs.push(root);
    await mkdir(join(root, 'Packages', 'OpenAI.Codex_2p2nqsd0c76g0', 'LocalCache', 'Local', 'Codex', 'Logs'), { recursive: true });
    await mkdir(join(root, 'Packages', 'OpenAI.CodexPrimaryRuntime.v26_1', 'LocalCache'), { recursive: true });

    const store = storeLogRoots({ LOCALAPPDATA: root });
    expect(store).toHaveLength(1);
    expect(store[0]).toContain('OpenAI.Codex_2p2nqsd0c76g0');
    expect(desktopLogRoots({ LOCALAPPDATA: root })).toHaveLength(2);

    const sources = await describeCodexLogSources({ LOCALAPPDATA: root }, root);
    expect(sources.find((source) => source.key === 'store')?.label).toBe('Store 应用日志');
    expect(sources.find((source) => source.key === 'legacy')?.label).toBe('Codex 桌面日志');
  });

  it('parses native app start / exit events', () => {
    const text = [
      '2026-12-24T06:28:03.414Z info [native-app] Native app started mode=open name=Skydive pid=17524',
      '2026-12-24T06:46:03.488Z info [native-app] Native app exited name=Skydive pid=17524'
    ].join('\n');
    const states = parseNativeAppEvents(text);
    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({ name: 'Skydive', pid: 17524, exited: true });
    expect(parseNativeAppEvents('unrelated line')).toEqual([]);
  });

  it('reads the newest core log rows from logs_2.sqlite', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexvault-logs2-'));
    dirs.push(root);
    const sqlite = await import('node:sqlite');
    const dbPath = join(root, 'logs_2.sqlite');
    const db = new sqlite.DatabaseSync(dbPath);
    db.exec('CREATE TABLE logs (id INTEGER PRIMARY KEY, ts INTEGER, level TEXT, target TEXT, feedback_log_body TEXT, file TEXT, line INTEGER)');
    const insert = db.prepare('INSERT INTO logs VALUES (?, ?, ?, ?, ?, ?, ?)');
    insert.run(1, 1798094520, 'ERROR', 'codex_api::endpoint::responses_websocket', 'failed to connect to Responses WebSocket stage=Unknown', 'a.rs', 904);
    insert.run(2, 1798094521, 'INFO', 'codex_app_server::outgoing_message', 'noise', 'b.rs', 1);
    db.close();

    expect(await resolveSqliteLogPath(root)).toBe(dbPath);
    const scan = await readSqliteLogRows(root);
    expect(scan.available).toBe(true);
    expect(scan.maxId).toBe(2);
    expect(scan.rows.some((row) => row.target.includes('responses_websocket'))).toBe(true);

    const sources = await describeCodexLogSources({ LOCALAPPDATA: root }, root);
    expect(sources.find((source) => source.key === 'sqlite')?.available).toBe(true);
    const desktop = sources.find((source) => source.key === 'legacy');
    expect(desktop?.label).toBe('Codex 桌面日志');
    expect(desktop?.label).not.toContain('旧路径');
  });

  it('reports a missing log database without throwing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codexvault-logs3-'));
    dirs.push(root);
    await writeFile(join(root, 'placeholder.txt'), 'x', 'utf8');
    const scan = await readSqliteLogRows(root);
    expect(scan.available).toBe(false);
    expect(scan.rows).toEqual([]);
  });
});
