import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import type { NetworkCause, NetworkHistoryBucket, NetworkHistoryEntry, NetworkHistorySummary, NetworkProbeResult } from '../../shared/types';

const MAX_ENTRIES = 2000;
const TRIM_BYTES = 512 * 1024;

export function networkHistoryPath(dataDir: string): string {
  return join(dataDir, 'logs', 'network-history.jsonl');
}

export function toHistoryEntry(probe: NetworkProbeResult): NetworkHistoryEntry {
  const entry: NetworkHistoryEntry = {
    at: probe.checkedAt,
    cause: probe.cause,
    severity: probe.severity,
    proxyListening: probe.proxy.listening,
    viaProxyOk: probe.viaProxy.ok,
    directOk: probe.direct.ok,
    codexRunning: probe.codex.running,
    reconnectCount: probe.codex.reconnectCount,
    reconnectActive: probe.codex.reconnectActive
  };
  if (probe.viaProxy.latencyMs !== undefined) entry.viaProxyLatencyMs = probe.viaProxy.latencyMs;
  return entry;
}

function parseLine(line: string): NetworkHistoryEntry | undefined {
  const trimmed = line.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as Partial<NetworkHistoryEntry>;
    if (typeof parsed.at !== 'string' || typeof parsed.cause !== 'string') return undefined;
    return parsed as NetworkHistoryEntry;
  } catch {
    return undefined;
  }
}

export async function appendNetworkHistory(dataDir: string, entry: NetworkHistoryEntry): Promise<void> {
  const file = networkHistoryPath(dataDir);
  await fs.mkdir(dirname(file), { recursive: true });
  await fs.appendFile(file, JSON.stringify(entry) + '\n', 'utf8');
  const stat = await fs.stat(file).catch(() => undefined);
  if (stat && stat.size > TRIM_BYTES) {
    const lines = (await fs.readFile(file, 'utf8')).split(/\r?\n/).filter(Boolean);
    const kept = lines.slice(-MAX_ENTRIES);
    const tmp = file + '.tmp';
    await fs.writeFile(tmp, kept.join('\n') + '\n', 'utf8');
    await fs.rename(tmp, file).catch(async () => {
      await fs.rm(file, { force: true }).catch(() => undefined);
      await fs.rename(tmp, file).catch(() => undefined);
    });
  }
}

export async function readNetworkHistory(dataDir: string, sinceIso?: string): Promise<NetworkHistoryEntry[]> {
  const raw = await fs.readFile(networkHistoryPath(dataDir), 'utf8').catch(() => '');
  if (!raw) return [];
  const sinceMs = sinceIso ? Date.parse(sinceIso) : Number.NaN;
  const entries: NetworkHistoryEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const entry = parseLine(line);
    if (!entry) continue;
    if (Number.isFinite(sinceMs)) {
      const atMs = Date.parse(entry.at);
      if (Number.isFinite(atMs) && atMs < sinceMs) continue;
    }
    entries.push(entry);
  }
  return entries;
}

/** Aggregates probe history into per-bucket trend data for the home network card. */
export function summarizeNetworkHistory(
  entries: NetworkHistoryEntry[],
  nowMs: number,
  windowMinutes = 60,
  bucketMinutes = 1
): NetworkHistorySummary {
  const windowMs = windowMinutes * 60_000;
  const bucketMs = Math.max(1, bucketMinutes) * 60_000;
  const start = nowMs - windowMs;
  const bucketCount = Math.max(1, Math.ceil(windowMs / bucketMs));
  const buckets: NetworkHistoryBucket[] = [];
  for (let index = 0; index < bucketCount; index += 1) {
    buckets.push({ start: new Date(start + index * bucketMs).toISOString(), ok: 0, warn: 0, danger: 0 });
  }
  const byCause: Partial<Record<NetworkCause, number>> = {};
  let total = 0;
  let okCount = 0;
  let latest: NetworkHistoryEntry | undefined;
  for (const entry of entries) {
    const atMs = Date.parse(entry.at);
    if (!Number.isFinite(atMs) || atMs < start || atMs > nowMs + bucketMs) continue;
    total += 1;
    if (entry.severity === 'ok') okCount += 1;
    byCause[entry.cause] = (byCause[entry.cause] ?? 0) + 1;
    const index = Math.min(bucketCount - 1, Math.max(0, Math.floor((atMs - start) / bucketMs)));
    const bucket = buckets[index];
    if (entry.severity === 'ok') bucket.ok += 1;
    else if (entry.severity === 'warn') bucket.warn += 1;
    else bucket.danger += 1;
    if (!latest || atMs >= Date.parse(latest.at)) latest = entry;
  }
  const summary: NetworkHistorySummary = {
    windowMinutes,
    total,
    okRate: total ? Math.round((okCount / total) * 100) : 100,
    byCause,
    buckets
  };
  if (latest) summary.latest = latest;
  return summary;
}
