import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_NETWORK_FALLBACK_URL,
  DEFAULT_NETWORK_PRIMARY_URL,
  NetworkMonitor,
  resolveNetworkTargets,
  type NetworkProbeFetch
} from '../src/main/vault/network-monitor';
import type { NetworkStatus } from '../src/shared/types';

afterEach(() => {
  vi.useRealTimers();
});

describe('GPT network monitor', () => {
  it('resolves default probe targets and allows env overrides', () => {
    expect(resolveNetworkTargets({})).toEqual({
      primaryUrl: DEFAULT_NETWORK_PRIMARY_URL,
      fallbackUrl: DEFAULT_NETWORK_FALLBACK_URL
    });
    expect(
      resolveNetworkTargets({
        CODEXVAULT_NETWORK_PRIMARY_URL: 'http://127.0.0.1:9000/cdn-cgi/trace',
        CODEXVAULT_NETWORK_FALLBACK_URL: 'http://127.0.0.1:9000/auth-config'
      })
    ).toEqual({
      primaryUrl: 'http://127.0.0.1:9000/cdn-cgi/trace',
      fallbackUrl: 'http://127.0.0.1:9000/auth-config'
    });
  });

  it('reports online when the ChatGPT probe succeeds and emits updates', async () => {
    const seen: string[] = [];
    const updates: NetworkStatus[] = [];
    const fetchImpl: NetworkProbeFetch = async (url) => {
      seen.push(url);
      return new Response('fl=mock', { status: 200 });
    };
    const monitor = new NetworkMonitor({
      primaryUrl: 'https://chatgpt.com/cdn-cgi/trace',
      fallbackUrl: 'https://auth.openai.com/.well-known/openid-configuration',
      fetchImpl,
      now: () => new Date('2026-12-17T12:00:00.000Z'),
      onUpdate: (status) => updates.push(status)
    });
    expect(monitor.getStatus()).toBeNull();
    const status = await monitor.checkNow();
    expect(status.state).toBe('online');
    expect(status.target).toBe('chatgpt.com');
    expect(status.latencyMs).not.toBeNull();
    expect(status.consecutiveFailures).toBe(0);
    expect(status.checkedAt).toBe('2026-12-17T12:00:00.000Z');
    expect(seen).toEqual(['https://chatgpt.com/cdn-cgi/trace']);
    expect(updates).toHaveLength(1);
    expect(monitor.getStatus()).toEqual(status);
  });

  it('reports degraded when only the OpenAI fallback is reachable and counts failures until recovery', async () => {
    let primaryOk = false;
    let fallbackOk = true;
    const fetchImpl: NetworkProbeFetch = async (url) => {
      if (url.includes('chatgpt.com')) {
        if (!primaryOk) throw new TypeError('fetch failed');
        return new Response('fl=mock', { status: 200 });
      }
      if (!fallbackOk) throw new TypeError('fetch failed');
      return new Response('{"issuer":"mock"}', { status: 200 });
    };
    const monitor = new NetworkMonitor({
      primaryUrl: 'https://chatgpt.com/cdn-cgi/trace',
      fallbackUrl: 'https://auth.openai.com/.well-known/openid-configuration',
      fetchImpl
    });
    const degraded = await monitor.checkNow();
    expect(degraded.state).toBe('degraded');
    expect(degraded.target).toBe('auth.openai.com');
    expect(degraded.latencyMs).not.toBeNull();
    expect(degraded.consecutiveFailures).toBe(1);

    fallbackOk = false;
    const offline = await monitor.checkNow();
    expect(offline.state).toBe('offline');
    expect(offline.latencyMs).toBeNull();
    expect(offline.consecutiveFailures).toBe(2);
    expect(offline.detail).toBe('连接失败');

    primaryOk = true;
    const online = await monitor.checkNow();
    expect(online.state).toBe('online');
    expect(online.consecutiveFailures).toBe(0);
  });

  it('reports offline on timeout/abort and treats 5xx as unreachable', async () => {
    const fetchImpl: NetworkProbeFetch = async (url) => {
      if (url.includes('chatgpt.com')) {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        throw error;
      }
      return new Response('upstream error', { status: 503 });
    };
    const monitor = new NetworkMonitor({
      primaryUrl: 'https://chatgpt.com/cdn-cgi/trace',
      fallbackUrl: 'https://auth.openai.com/.well-known/openid-configuration',
      fetchImpl
    });
    const status = await monitor.checkNow();
    expect(status.state).toBe('offline');
    expect(status.detail).toBe('连接超时');
    expect(status.latencyMs).toBeNull();
  });

  it('deduplicates concurrent checks and pauses polling while hidden', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const gate: { release?: () => void } = {};
    const fetchImpl: NetworkProbeFetch = async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
      }
      return new Response('ok', { status: 200 });
    };
    let visible = false;
    const monitor = new NetworkMonitor({
      primaryUrl: 'https://chatgpt.com/cdn-cgi/trace',
      fallbackUrl: 'https://auth.openai.com/.well-known/openid-configuration',
      intervalMs: 1000,
      fetchImpl,
      shouldPoll: () => visible
    });
    monitor.start();
    const first = monitor.checkNow();
    const second = monitor.checkNow();
    expect(second).toBe(first);
    expect(calls).toBe(1);
    gate.release?.();
    await first;
    expect(monitor.getStatus()?.state).toBe('online');

    await vi.advanceTimersByTimeAsync(1500);
    expect(calls).toBe(1);
    visible = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBeGreaterThanOrEqual(2);
    monitor.stop();
    const beforeStop = calls;
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBe(beforeStop);
  });
});
