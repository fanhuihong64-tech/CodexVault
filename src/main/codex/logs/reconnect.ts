import type { CodexReconnectSummary } from '../../../shared/types';
import { redactDiagnosticText } from '../errors/redact';

export interface ReconnectPatternSet {
  id: 'app-server-durable' | 'desktop-pubsub';
  scheduled: string[];
  errors: string[];
  failedBeforeReady: string[];
  isConnected: (line: string) => boolean;
}

/**
 * Durable app-server telemetry is the primary backend channel; desktop pubsub is the newer
 * Electron renderer channel and is only used as a fallback when no durable markers exist.
 */
export const RECONNECT_PATTERNS: ReconnectPatternSet[] = [
  {
    id: 'app-server-durable',
    scheduled: ['app_server_connection.reconnect_scheduled'],
    errors: ['app_server_connection.websocket_error'],
    failedBeforeReady: ['connection_failed_before_ready'],
    isConnected: (line) => line.includes('next=connected') && line.includes('hostId=durable')
  },
  {
    id: 'desktop-pubsub',
    scheduled: ['chatgpt_pubsub_reconnect_scheduled'],
    errors: ['chatgpt_pubsub_transport_closed'],
    failedBeforeReady: [],
    isConnected: (line) => line.includes('chatgpt_pubsub_topic_subscribed')
  }
];

interface LineTime {
  iso: string;
  ms: number;
}

function lineTimestamp(line: string): LineTime | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\S+)/.exec(line);
  if (!match) return null;
  const ms = Date.parse(match[1]);
  return Number.isFinite(ms) ? { iso: match[1], ms } : null;
}

export function extractQuotedValue(line: string, key: string): string | undefined {
  const match = new RegExp(key + '="([^"]+)"').exec(line);
  return match?.[1] ? redactDiagnosticText(match[1]).slice(0, 300) : undefined;
}

interface CollectedState {
  markersSeen: boolean;
  scheduled: number;
  errors: number;
  lastAt: LineTime | null;
  lastMessage?: string;
  lastConnectedAt: LineTime | null;
}

function collect(lines: string[], sinceMs: number | undefined, set: ReconnectPatternSet): CollectedState {
  const state: CollectedState = { markersSeen: false, scheduled: 0, errors: 0, lastAt: null, lastConnectedAt: null };
  const hasSince = typeof sinceMs === 'number' && Number.isFinite(sinceMs);
  const note = (time: LineTime, message?: string): void => {
    if (!state.lastAt || time.ms >= state.lastAt.ms) {
      state.lastAt = time;
      if (message) state.lastMessage = message;
    }
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const time = lineTimestamp(line);
    if (!time) continue;
    if (hasSince && time.ms <= (sinceMs as number)) continue;
    if (set.scheduled.some((marker) => line.includes(marker))) {
      state.scheduled += 1;
      state.markersSeen = true;
      note(time);
    } else if (set.errors.some((marker) => line.includes(marker))) {
      state.errors += 1;
      state.markersSeen = true;
      const message = extractQuotedValue(line, 'message');
      note(time, message ?? 'Codex 远程连接失败');
    } else if (set.failedBeforeReady.some((marker) => line.includes(marker))) {
      state.markersSeen = true;
      const message = extractQuotedValue(line, 'errorMessage') ?? extractQuotedValue(line, 'message');
      note(time, message);
    }
    if (set.isConnected(line)) {
      state.markersSeen = true;
      if (!state.lastConnectedAt || time.ms >= state.lastConnectedAt.ms) state.lastConnectedAt = time;
    }
  }
  return state;
}

/** Summarizes reconnect loops from scanned text-log lines (durable primary, pubsub fallback). */
export function summarizeReconnect(lines: string[], sinceMs?: number): CodexReconnectSummary {
  const durable = collect(lines, sinceMs, RECONNECT_PATTERNS[0]);
  const chosen = durable.markersSeen
    ? durable
    : (() => {
        const pubsub = collect(lines, sinceMs, RECONNECT_PATTERNS[1]);
        return pubsub.markersSeen ? pubsub : null;
      })();
  if (!chosen) return { count: 0, active: false };
  const count = Math.max(chosen.scheduled, chosen.errors);
  const lastAt = chosen.lastAt;
  const lastConnectedAt = chosen.lastConnectedAt;
  const summary: CodexReconnectSummary = {
    count,
    active: count > 0 && (!lastConnectedAt || (lastAt !== null && lastAt.ms > lastConnectedAt.ms))
  };
  if (lastAt) {
    summary.lastAt = lastAt.iso;
    if (chosen.lastMessage) summary.lastMessage = chosen.lastMessage;
  }
  if (lastConnectedAt) summary.lastConnectedAt = lastConnectedAt.iso;
  return summary;
}
