import { describe, expect, it } from 'vitest';
import {
  CodexNetworkGuard,
  type CodexNetworkGuardEvent,
  type ProxyProbeState
} from '../src/main/vault/codex-network-guard';
import type { CodexReconnectSummary } from '../src/shared/types';

const NOW = Date.parse('2026-12-21T03:00:00.000Z');

function harness() {
  const events: CodexNetworkGuardEvent[] = [];
  const repairs: Array<{ proxyUrl: string; reason: string }> = [];
  let proxy: ProxyProbeState = { configured: true, url: 'http://127.0.0.1:7890', reachable: false };
  let running = true;
  let reconnects: Pick<CodexReconnectSummary, 'active' | 'lastAt'> = {
    active: true,
    lastAt: '2026-12-21T02:59:50.000Z'
  };
  let autoRepair = true;
  let nowMs = NOW;
  let failRepair = false;
  const guard = new CodexNetworkGuard({
    intervalMs: 60_000,
    startupDelayMs: 60_000,
    confirmTicks: 2,
    now: () => new Date(nowMs),
    resolveProxy: async () => proxy,
    readReconnects: async () => reconnects,
    isCodexRunning: async () => running,
    getSettings: () => ({ autoRepairCodexNetwork: autoRepair }),
    repair: async (info) => {
      repairs.push(info);
      if (failRepair) throw new Error('Codex 正在运行且无法关闭');
      return { message: '已应用系统代理 127.0.0.1:7890 并重启 Codex' };
    },
    onEvent: (event) => events.push(event)
  });
  return {
    guard,
    events,
    repairs,
    setProxy(value: ProxyProbeState) {
      proxy = value;
    },
    setRunning(value: boolean) {
      running = value;
    },
    setReconnects(value: Pick<CodexReconnectSummary, 'active' | 'lastAt'>) {
      reconnects = value;
    },
    setAutoRepair(value: boolean) {
      autoRepair = value;
    },
    advance(ms: number) {
      nowMs += ms;
    },
    setNow(ms: number) {
      nowMs = ms;
    },
    getNow() {
      return nowMs;
    },
    setFailRepair(value: boolean) {
      failRepair = value;
    }
  };
}

describe('CodexNetworkGuard', () => {
  it('reports a stopped system proxy once and never repairs while it is down', async () => {
    const h = harness();
    await h.guard.tick();
    await h.guard.tick();
    expect(h.events.filter((event) => event.type === 'proxy-down')).toHaveLength(1);
    expect(h.events[0].message).toContain('系统代理 127.0.0.1:7890 未启动');
    expect(h.repairs).toHaveLength(0);
  });

  it('auto-repairs a running Codex after the proxy recovers and reconnect failures persist', async () => {
    const h = harness();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);
    h.setProxy({ configured: true, url: 'http://127.0.0.1:7890', reachable: true });
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);
    expect(h.events.some((event) => event.type === 'proxy-recovered')).toBe(true);
    h.advance(15_000);
    h.setReconnects({ active: true, lastAt: new Date(NOW + 10_000).toISOString() });
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);
    expect(h.repairs[0]).toEqual({ proxyUrl: 'http://127.0.0.1:7890', reason: 'auto' });
    expect(h.events.some((event) => event.type === 'auto-repaired')).toBe(true);

    // Old reconnect lines (before the repair) must not trigger another restart.
    h.advance(15_000);
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);
  });

  it('switches to a one-click notice instead of restarting when auto repair is disabled', async () => {
    const h = harness();
    h.setProxy({ configured: true, url: 'http://127.0.0.1:7890', reachable: true });
    h.setAutoRepair(false);
    await h.guard.tick();
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);
    expect(h.events.filter((event) => event.type === 'needs-repair')).toHaveLength(1);
    expect(h.events.find((event) => event.type === 'needs-repair')?.message).toContain('应用代理并重启 Codex');
  });

  it('ignores recovered sessions, stale failures and a stopped Codex', async () => {
    const h = harness();
    h.setProxy({ configured: true, url: 'http://127.0.0.1:7890', reachable: true });
    h.setReconnects({ active: false, lastAt: new Date(NOW - 5_000).toISOString() });
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);

    h.setReconnects({ active: true, lastAt: new Date(NOW - 10 * 60_000).toISOString() });
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);

    h.setReconnects({ active: true, lastAt: new Date(NOW - 1_000).toISOString() });
    h.setRunning(false);
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);

    h.setRunning(true);
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);
  });

  it('reports a failed repair without throwing and honours noteRepair for manual fixes', async () => {
    const h = harness();
    h.setProxy({ configured: true, url: 'http://127.0.0.1:7890', reachable: true });
    h.setFailRepair(true);
    await h.guard.tick();
    h.advance(15_000);
    h.setReconnects({ active: true, lastAt: new Date(NOW + 10_000).toISOString() });
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);
    expect(h.events.some((event) => event.type === 'needs-repair' && event.message.includes('无法关闭'))).toBe(true);

    // A manual repair stamps the cutoff: log lines older than the repair are ignored, newer ones count again.
    h.advance(6 * 60_000);
    h.guard.noteRepair();
    h.setFailRepair(false);
    h.setReconnects({ active: true, lastAt: new Date(h.getNow() - 60_000).toISOString() });
    await h.guard.tick();
    h.advance(15_000);
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);

    // After the cooldown, a fresh reconnect failure (newer than the manual repair) triggers another auto-repair.
    h.advance(5 * 60_000);
    h.setReconnects({ active: true, lastAt: new Date(h.getNow() - 5_000).toISOString() });
    await h.guard.tick();
    h.advance(15_000);
    await h.guard.tick();
    expect(h.repairs).toHaveLength(2);
    expect(h.events.some((event) => event.type === 'auto-repaired')).toBe(true);
  });
});
