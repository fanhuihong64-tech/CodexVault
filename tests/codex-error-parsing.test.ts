import { describe, expect, it } from 'vitest';
import type { RawCodexLogEntry } from '../src/main/codex/types';
import { classifyCodexError } from '../src/main/codex/errors/classify';
import { extractHumanMessage, normalizeCodexMessage, parseCodexErrors } from '../src/main/codex/errors/aggregate';

function entry(partial: Partial<RawCodexLogEntry> & Pick<RawCodexLogEntry, 'source' | 'level' | 'message' | 'at'>): RawCodexLogEntry {
  return { atMs: Date.parse(partial.at), ...partial };
}

describe('codex error parsing', () => {
  it('classifies observed new-Codex sqlite and text errors into rules', () => {
    expect(
      classifyCodexError({
        source: 'sqlite',
        level: 'error',
        target: 'codex_models_manager::manager',
        message: 'failed to refresh available models: request timed out'
      })
    ).toMatchObject({ ruleId: 'sqlite/models-refresh-timeout', category: 'network', noise: false });

    expect(
      classifyCodexError({
        source: 'sqlite',
        level: 'error',
        target: 'rmcp::transport::worker',
        message:
          'worker quit with fatal: Transport channel closed, when Client(HandshakeHttpRequest(HttpRequest("http/request failed: error sending request for url (https://chatgpt.com/backend-api/ps/mcp)")))'
      })
    ).toMatchObject({ ruleId: 'sqlite/mcp-transport-closed', category: 'mcp', noise: false });

    expect(
      classifyCodexError({
        source: 'sqlite',
        level: 'error',
        target: 'codex_core::session',
        message: 'Failed to create session: thread-store conflict: thread 01a29db4 already has'
      })
    ).toMatchObject({ ruleId: 'sqlite/thread-store-conflict', category: 'thread', noise: false });

    expect(
      classifyCodexError({
        source: 'sqlite',
        level: 'error',
        target: 'codex_core::session::session',
        message: 'failed to initialize thread persistence: something else'
      })
    ).toMatchObject({ ruleId: 'sqlite/thread-resume-failed', category: 'thread', noise: false });

    expect(
      classifyCodexError({ source: 'sqlite', level: 'error', target: 'codex_core::tools::router', message: 'exec_command failed' })
    ).toMatchObject({ ruleId: 'sqlite/tool-router', category: 'tool', noise: false });

    expect(
      classifyCodexError({
        source: 'sqlite',
        level: 'error',
        target: 'statsig_client::adapters::evaluations::http_evaluations_adapter',
        message: 'Statsig network request failed'
      })
    ).toMatchObject({ noise: true, category: 'telemetry' });

    expect(
      classifyCodexError({ source: 'sqlite', level: 'error', target: 'codex_memories_write::phase2', message: 'Phase 2 no changes' })
    ).toMatchObject({ noise: true });

    expect(
      classifyCodexError({ source: 'sqlite', level: 'warn', target: 'codex_core::responses_retry', message: 'retry scheduled' })
    ).toMatchObject({ ruleId: 'sqlite/responses-retry', noise: false, category: 'network' });

    expect(
      classifyCodexError({
        source: 'sqlite',
        level: 'warn',
        target: 'codex_core_plugins::manager',
        message: 'failed to refresh remote installed plugins cache error=failed to send'
      })
    ).toMatchObject({ ruleId: 'sqlite/plugin-catalog-failed', noise: false });

    const unknownWarn = classifyCodexError({
      source: 'sqlite',
      level: 'warn',
      target: 'codex_skills::interface',
      message: 'something benign'
    });
    expect(unknownWarn).toMatchObject({ ruleId: 'sqlite/warn-default', noise: true, category: 'runtime' });
    expect(unknownWarn.title).toBe('WARN · codex_skills::interface');

    expect(
      classifyCodexError({
        source: 'text',
        level: 'error',
        target: 'electron-message-handler',
        message: '[electron-message-handler] [desktop-notifications][global-error] error="ResizeObserver loop completed with undelivered notifications."'
      })
    ).toMatchObject({ ruleId: 'text/resize-observer', noise: true, category: 'ui' });

    expect(
      classifyCodexError({
        source: 'text',
        level: 'error',
        target: 'wsl',
        message: '[wsl] error retrieving eligible distro code=other elapsedMs=3197'
      })
    ).toMatchObject({ ruleId: 'text/wsl-distro', noise: false, category: 'environment' });

    expect(
      classifyCodexError({ source: 'text', level: 'error', target: 'Runtime', message: '[Runtime] worker crashed' })
    ).toMatchObject({ ruleId: 'text/unknown', noise: false, category: 'unknown' });
  });

  it('extracts human messages and normalizes volatile identifiers', () => {
    expect(
      extractHumanMessage(
        'app_server.request{otel.name="thread/resume"}:thread_spawn{otel.name="thread_spawn"}: Failed to create session: thread-store conflict'
      )
    ).toBe('Failed to create session: thread-store conflict');
    expect(extractHumanMessage('plain message')).toBe('plain message');
    expect(normalizeCodexMessage('thread 01a29db4-003e-7b31-8745-fa850f531922 request 123456 abcd1234ef567890')).toBe(
      'thread {id} request {n} {hex}'
    );
  });

  it('aggregates entries into groups, separates noise, redacts secrets and applies limits', () => {
    const entries: RawCodexLogEntry[] = [
      entry({
        source: 'sqlite',
        level: 'error',
        target: 'codex_models_manager::manager',
        message: 'failed to refresh available models: request timed out',
        at: '2026-12-24T04:00:00.000Z'
      }),
      entry({
        source: 'sqlite',
        level: 'error',
        target: 'codex_models_manager::manager',
        message: 'failed to refresh available models: request timed out',
        at: '2026-12-24T04:10:00.000Z'
      }),
      entry({
        source: 'sqlite',
        level: 'error',
        target: 'codex_models_manager::manager',
        message: 'failed to refresh available models: request timed out',
        at: '2026-12-24T04:20:00.000Z'
      }),
      entry({
        source: 'sqlite',
        level: 'error',
        target: 'codex_core::session',
        message: 'Failed to create session: thread-store conflict: thread 01a29db4-003e-7b31-8745-fa850f531922',
        at: '2026-12-24T05:00:00.000Z'
      }),
      entry({
        source: 'sqlite',
        level: 'error',
        target: 'codex_core::session::session',
        message: 'Failed to create session: thread-store conflict: thread 01a29db5-f6c7-7b62-9922-d0f3b10e0c92',
        at: '2026-12-24T05:05:00.000Z'
      }),
      entry({
        source: 'sqlite',
        level: 'warn',
        target: 'codex_skills::interface',
        message: 'skills/list warning token sk-abcdefghijklmnop',
        at: '2026-12-24T05:10:00.000Z'
      }),
      entry({
        source: 'text',
        level: 'error',
        target: 'electron-message-handler',
        message: 'ResizeObserver loop completed with undelivered notifications.',
        detail: '2026-12-24T05:20:00.000Z error token=sk-abcdefghijklmnop',
        at: '2026-12-24T05:20:00.000Z'
      })
    ];
    const parsed = parseCodexErrors(entries);
    expect(parsed.errorCount).toBe(5);
    expect(parsed.noiseCount).toBe(2);
    expect(parsed.errors).toHaveLength(4);
    expect(parsed.errors.map((item) => item.noise)).toEqual([false, false, true, true]);
    expect(parsed.errors[0]).toMatchObject({
      ruleId: 'sqlite/thread-store-conflict',
      title: '线程存储冲突',
      category: 'thread',
      occurrences: 2,
      firstAt: '2026-12-24T05:00:00.000Z',
      lastAt: '2026-12-24T05:05:00.000Z',
      at: '2026-12-24T05:05:00.000Z'
    });
    expect(parsed.errors[0].id).toMatch(/^ce-[0-9a-f]{8}$/);
    expect(parsed.errors[0].suggestion).toBeTruthy();
    expect(parsed.errors[1]).toMatchObject({
      ruleId: 'sqlite/models-refresh-timeout',
      occurrences: 3,
      firstAt: '2026-12-24T04:00:00.000Z',
      lastAt: '2026-12-24T04:20:00.000Z'
    });
    expect(parsed.errors[2]).toMatchObject({ noise: true, ruleId: 'text/resize-observer', occurrences: 1 });
    expect(parsed.errors[3]).toMatchObject({ noise: true, ruleId: 'sqlite/warn-default', occurrences: 1 });
    expect(JSON.stringify(parsed)).not.toContain('sk-abcdefghijklmnop');

    const limited = parseCodexErrors(entries, { limit: 2 });
    expect(limited.errors).toHaveLength(2);
    expect(limited.errors.every((item) => item.noise === false)).toBe(true);
    expect(limited.errorCount).toBe(5);
    expect(limited.noiseCount).toBe(2);

    const mixed = parseCodexErrors(entries, { limit: 3 });
    expect(mixed.errors).toHaveLength(3);
    expect(mixed.errors[2].noise).toBe(true);
  });

  it('collapses known rules with varying retry text into one group', () => {
    const parsed = parseCodexErrors([
      entry({ source: 'sqlite', level: 'warn', target: 'codex_core::responses_retry', message: 'retry attempt 1 delay=2000ms', at: '2026-12-24T06:00:00.000Z' }),
      entry({ source: 'sqlite', level: 'warn', target: 'codex_core::responses_retry', message: 'retry attempt 2 delay=4000ms', at: '2026-12-24T06:01:00.000Z' }),
      entry({ source: 'text', level: 'error', target: 'wsl', message: '[wsl] error retrieving eligible distro code=other elapsedMs=3197', at: '2026-12-24T06:02:00.000Z' }),
      entry({ source: 'text', level: 'error', target: 'wsl', message: '[wsl] error retrieving eligible distro code=timeout elapsedMs=57', at: '2026-12-24T06:03:00.000Z' })
    ]);
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors[0]).toMatchObject({ ruleId: 'text/wsl-distro', occurrences: 2 });
    expect(parsed.errors[1]).toMatchObject({ ruleId: 'sqlite/responses-retry', occurrences: 2 });
    expect(parsed.errorCount).toBe(4);
  });
});
