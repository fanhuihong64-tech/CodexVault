import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendNetworkHistory, networkHistoryPath, readNetworkHistory, summarizeNetworkHistory, toHistoryEntry } from '../src/main/vault/network-history';
import type { NetworkProbeResult } from '../src/shared/types';
import { makeTempDir, removeDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

function probe(overrides: Partial<NetworkProbeResult>): NetworkProbeResult {
  return {
    checkedAt: '2026-12-21T03:00:00.000Z',
    cause: 'healthy',
    severity: 'ok',
    title: '网络正常',
    detail: '',
    advice: '',
    target: 'https://codex-cloud-backend.chatgpt.com/',
    proxy: { configured: true, url: 'http://127.0.0.1:7890', listening: true },
    dns: { ok: true },
    viaProxy: { ok: true, status: 401, latencyMs: 800 },
    direct: { probed: false, ok: false },
    codex: { running: true, reconnectCount: 0, reconnectActive: false },
    ...overrides
  };
}

describe('network history', () => {
  it('appends, reads and summarizes probe history', async () => {
    const dir = await makeTempDir('codexvault-nethistory-');
    dirs.push(dir);
    await appendNetworkHistory(dir, toHistoryEntry(probe({ checkedAt: '2026-12-21T02:58:00.000Z' })));
    await appendNetworkHistory(
      dir,
      toHistoryEntry(
        probe({
          checkedAt: '2026-12-21T02:59:00.000Z',
          cause: 'proxy-down',
          severity: 'danger',
          proxy: { configured: true, url: 'http://127.0.0.1:7890', listening: false },
          viaProxy: { ok: false }
        })
      )
    );
    await appendNetworkHistory(dir, toHistoryEntry(probe({ checkedAt: '2026-12-21T03:00:00.000Z', severity: 'warn', cause: 'codex-reconnect' })));
    await fs.appendFile(networkHistoryPath(dir), 'not json\n', 'utf8');

    const entries = await readNetworkHistory(dir);
    expect(entries).toHaveLength(3);
    const recent = await readNetworkHistory(dir, '2026-12-21T02:59:30.000Z');
    expect(recent).toHaveLength(1);

    const summary = summarizeNetworkHistory(entries, Date.parse('2026-12-21T03:00:30.000Z'), 60, 1);
    expect(summary.total).toBe(3);
    expect(summary.okRate).toBe(33);
    expect(summary.byCause['proxy-down']).toBe(1);
    expect(summary.buckets).toHaveLength(60);
    expect(summary.buckets.reduce((total, bucket) => total + bucket.ok + bucket.warn + bucket.danger, 0)).toBe(3);
    expect(summary.latest?.cause).toBe('codex-reconnect');
  });

  it('returns an empty summary when there is no history', async () => {
    const dir = await makeTempDir('codexvault-nethistory-');
    dirs.push(dir);
    expect(await readNetworkHistory(dir)).toEqual([]);
    const summary = summarizeNetworkHistory([], Date.parse('2026-12-21T03:00:00.000Z'));
    expect(summary.total).toBe(0);
    expect(summary.okRate).toBe(100);
    expect(summary.latest).toBeUndefined();
  });
});
