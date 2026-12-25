import type { CodexErrorEntry } from '../../../shared/types';
import type { RawCodexLogEntry } from '../types';
import { classifyCodexError } from './classify';
import type { CodexErrorClassification } from './model';
import { redactDiagnosticText } from './redact';

const DEFAULT_LIMIT = 60;
const MAX_NOISE_GROUPS = 20;
const MAX_SAMPLES = 2;

/** Strips the tracing span prefix from a SQLite log body, keeping the human message. */
export function extractHumanMessage(body: string): string {
  const trimmed = String(body ?? '').trim();
  const index = trimmed.lastIndexOf('}: ');
  if (index >= 0 && index + 3 < trimmed.length && trimmed.includes('{')) return trimmed.slice(index + 3).trim();
  return trimmed;
}

/** Replaces volatile identifiers so equivalent errors collapse into one group. */
export function normalizeCodexMessage(text: string): string {
  return String(text ?? '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '{id}')
    .replace(/\b[0-9a-f]{12,}\b/gi, '{hex}')
    .replace(/\b\d{4,}\b/g, '{n}')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function hashKey(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

const LEVEL_RANK: Record<string, number> = { warn: 1, warning: 1, error: 2, fatal: 3, critical: 3, crit: 3 };

function pickLevel(current: string, next: string): string {
  return (LEVEL_RANK[next] ?? 0) > (LEVEL_RANK[current] ?? 0) ? next : current;
}

interface ErrorGroup {
  key: string;
  classification: CodexErrorClassification;
  occurrences: number;
  firstAt: string;
  firstMs: number;
  lastAt: string;
  lastMs: number;
  level: string;
  message: string;
  source: 'sqlite' | 'text';
  target?: string;
  file?: string;
  detail?: string;
  samples: string[];
}

export interface ParseCodexErrorsOptions {
  limit?: number;
}

export interface ParsedCodexErrors {
  errorCount: number;
  noiseCount: number;
  errors: CodexErrorEntry[];
}

function compareGroups(a: ErrorGroup, b: ErrorGroup): number {
  if (b.lastMs !== a.lastMs) return b.lastMs - a.lastMs;
  if (b.occurrences !== a.occurrences) return b.occurrences - a.occurrences;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function toEntry(group: ErrorGroup): CodexErrorEntry {
  const entry: CodexErrorEntry = {
    at: group.lastAt,
    level: group.level,
    message: group.message,
    id: 'ce-' + hashKey(group.key),
    source: group.source,
    category: group.classification.category,
    ruleId: group.classification.ruleId,
    title: group.classification.title,
    occurrences: group.occurrences,
    firstAt: group.firstAt,
    lastAt: group.lastAt,
    noise: group.classification.noise,
    samples: [...group.samples]
  };
  if (group.target) entry.target = group.target;
  if (group.file) entry.file = group.file;
  if (group.detail) entry.detail = group.detail;
  if (group.classification.cause) entry.cause = group.classification.cause;
  if (group.classification.suggestion) entry.suggestion = group.classification.suggestion;
  return entry;
}

/** Classifies raw log entries, aggregates duplicates, filters noise from the alarm count and applies limits. */
export function parseCodexErrors(entries: RawCodexLogEntry[], options: ParseCodexErrorsOptions = {}): ParsedCodexErrors {
  const groups = new Map<string, ErrorGroup>();
  for (const raw of entries) {
    const classification = classifyCodexError({
      source: raw.source,
      level: raw.level,
      target: raw.target,
      message: raw.message,
      detail: raw.detail
    });
    const normalized = classification.groupBy === 'rule' ? '*' : normalizeCodexMessage(raw.message);
    const key = classification.ruleId + '\u0000' + normalized;
    const message = redactDiagnosticText(raw.message).slice(0, 480);
    const detail = raw.detail ? redactDiagnosticText(raw.detail).slice(0, 600) : undefined;
    const sampleSource = detail ?? message;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        classification,
        occurrences: 0,
        firstAt: raw.at,
        firstMs: raw.atMs,
        lastAt: raw.at,
        lastMs: raw.atMs,
        level: raw.level,
        message,
        source: raw.source,
        samples: []
      };
      if (raw.target) group.target = raw.target;
      if (raw.file) group.file = raw.file;
      if (detail) group.detail = detail;
      groups.set(key, group);
    }
    group.occurrences += 1;
    if (raw.atMs <= group.firstMs) {
      group.firstMs = raw.atMs;
      group.firstAt = raw.at;
    }
    if (raw.atMs >= group.lastMs) {
      group.lastMs = raw.atMs;
      group.lastAt = raw.at;
      group.message = message;
      group.source = raw.source;
      group.level = pickLevel(group.level, raw.level);
      if (raw.target) group.target = raw.target;
      else delete group.target;
      if (raw.file) group.file = raw.file;
      else delete group.file;
      if (detail) group.detail = detail;
    } else {
      group.level = pickLevel(group.level, raw.level);
    }
    if (group.samples.length < MAX_SAMPLES && sampleSource && !group.samples.includes(sampleSource)) {
      group.samples.push(sampleSource);
    }
  }

  let errorCount = 0;
  let noiseCount = 0;
  const realGroups: ErrorGroup[] = [];
  const noiseGroups: ErrorGroup[] = [];
  for (const group of groups.values()) {
    if (group.classification.noise) {
      noiseCount += group.occurrences;
      noiseGroups.push(group);
    } else {
      errorCount += group.occurrences;
      realGroups.push(group);
    }
  }
  realGroups.sort(compareGroups);
  noiseGroups.sort(compareGroups);
  const limit = Math.max(1, options.limit ?? DEFAULT_LIMIT);
  const realTaken = realGroups.slice(0, limit);
  const noiseTaken = noiseGroups.slice(0, Math.min(MAX_NOISE_GROUPS, limit - realTaken.length));
  return { errorCount, noiseCount, errors: [...realTaken, ...noiseTaken].map(toEntry) };
}
