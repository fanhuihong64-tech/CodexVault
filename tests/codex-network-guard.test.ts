import { describe, expect, it } from 'vitest';
import { CodexNetworkGuard } from '../src/main/vault/codex-network-guard';
import type { CodexNetworkGuardEvent, NetworkCause, NetworkProbeResult } from '../src/shared/types';

const NOW = Date.parse('2026-12-21T03:00:00.000Z');
const PROXY_URL = 'http://127.0.0.1:7890';

function probe(overrides: Partial<NetworkProbeResult> = {}): NetworkProbeResult {
  const base: NetworkProbeResult = {
    checkedAt: new Date(NOW).toISOString(),
    cause: 'healthy',
    severity: 'ok',
    title: '网络正常',
    detail: '代理与 Codex 后端链路均可用。',
    advice: '无需处理。',
    target: 'https://codex-cloud-backend.chatgpt.com/',
    proxy: {
      configured: true,
      url: PROXY_URL,
      source: 'windows',
      listening: true,
      owner: { pid: 26176, name: 'FlClashCore.exe', path: 'D:\\Program Files\\FlClash\\FlClashCore.exe' }
    },
    dns: { ok: true, addresses: ['1.2.3.4'] },
    viaProxy: { ok: true, status: 401, latencyMs: 800 },
    direct: { probed: false, ok: false },
    codex: { running: true, reconnectCount: 0, reconnectActive: false }
  };
  return { ...base, ...overrides };
}

function reconnectProbe(nowMs: number, overrides: Partial<NetworkProbeResult> = {}): NetworkProbeResult {
  return probe({
    cause: 'codex-reconnect',
    severity: 'warn',
    title: '代理链路正常，但 Codex 仍在重连',
    detail: '经代理访问正常，但 Codex 日志仍有未恢复的重连记录。',
    advice: '可「应用代理并重启 Codex」。',
    codex: {
      running: true,
      reconnectCount: 3,
      reconnectActive: true,
      lastReconnectAt: new Date(nowMs - 5_000).toISOString(),
      lastReconnectMessage: 'Client network socket disconnected before secure TLS connection was established'
    },
    ...overrides
  });
}

function harness() {
  const events: CodexNetworkGuardEvent[] = [];
  const repairs: NetworkProbeResult[] = [];
  const proxyRestarts: NetworkProbeResult[] = [];
  const dnsFlushes: number[] = [];
  const envSyncs: Array<{ enabled: boolean; cause: NetworkCause }> = [];
  let current = probe();
  let settings = { autoRepairCodexNetwork: true, autoRestartProxy: true, codexGlobalProxyEnv: true };
  let nowMs = NOW;
  let repairFails = false;
  let repairEnvApplied: boolean | undefined = true;
  let proxyRestartResult = { ok: true, message: '已重新启动代理核心，端口 7890 恢复监听。' };
  const guard = new CodexNetworkGuard({
    intervalMs: 60_000,
    startupDelayMs: 60_000,
    confirmTicks: 2,
    now: () => new Date(nowMs),
    probe: async () => current,
    getSettings: () => settings,
    repairCodex: async (value) => {
      repairs.push(value);
      if (repairFails) throw new Error('Codex 正在运行且无法关闭');
      return {
        message: '已应用系统代理 127.0.0.1:7890 并重启 Codex',
        ...(repairEnvApplied === false ? { envApplied: false } : { envApplied: true })
      };
    },
    restartProxy: async (value) => {
      proxyRestarts.push(value);
      return proxyRestartResult;
    },
    flushDns: async () => {
      dnsFlushes.push(nowMs);
      return { ok: true };
    },
    syncUserEnv: async (value, enabled) => {
      envSyncs.push({ enabled, cause: value.cause });
      return { changed: false };
    },
    onEvent: (event) => events.push(event)
  });
  return {
    guard,
    events,
    repairs,
    proxyRestarts,
    dnsFlushes,
    envSyncs,
    setProbe(value: NetworkProbeResult) {
      current = value;
    },
    setSettings(patch: Partial<typeof settings>) {
      settings = { ...settings, ...patch };
    },
    advance(ms: number) {
      nowMs += ms;
    },
    getNow() {
      return nowMs;
    },
    setRepairFails(value: boolean) {
      repairFails = value;
    },
    setRepairEnvApplied(value: boolean | undefined) {
      repairEnvApplied = value;
    }
  };
}

describe('CodexNetworkGuard restart protection', () => {
  it('skips automatic Codex and proxy restarts while a voice or Skydive session is active', async () => {
    const events: CodexNetworkGuardEvent[] = [];
    const repairs: number[] = [];
    const proxyRestarts: number[] = [];
    let nowMs = NOW;
    const guard = new CodexNetworkGuard({
      intervalMs: 60_000,
      startupDelayMs: 60_000,
      confirmTicks: 1,
      now: () => new Date(nowMs),
      probe: async () => reconnectProbe(nowMs),
      getSettings: () => ({ autoRepairCodexNetwork: true, autoRestartProxy: true, codexGlobalProxyEnv: false }),
      repairCodex: async () => {
        repairs.push(1);
        return { message: 'repaired' };
      },
      restartProxy: async () => {
        proxyRestarts.push(1);
        return { ok: true, message: 'restarted' };
      },
      flushDns: async () => ({ ok: true }),
      syncUserEnv: async () => ({ changed: false }),
      isRestartBlocked: async () => ({ blocked: true, reason: '检测到正在运行的 Skydive 会话' }),
      onEvent: (event) => events.push(event)
    });

    await guard.tick();
    expect(repairs).toHaveLength(0);
    expect(events.some((event) => event.type === 'needs-repair' && event.message.includes('Skydive'))).toBe(true);

    await guard.tick();
    expect(proxyRestarts).toHaveLength(0);
  });
});

describe('CodexNetworkGuard (self-adjusting)', () => {
  it('stays silent on a healthy probe and keeps the user environment in sync', async () => {
    const h = harness();
    await h.guard.tick();
    expect(h.events).toHaveLength(0);
    expect(h.envSyncs).toEqual([{ enabled: true, cause: 'healthy' }]);
    expect(h.repairs).toHaveLength(0);
    expect(h.proxyRestarts).toHaveLength(0);
  });

  it('restarts the proxy automatically when the proxy port is down, and only notifies when disabled', async () => {
    const h = harness();
    h.setProbe(probe({ cause: 'proxy-down', severity: 'danger', title: '系统代理未启动', detail: '没有进程监听。', proxy: { configured: true, url: PROXY_URL, listening: false } }));
    await h.guard.tick();
    expect(h.proxyRestarts).toHaveLength(1);
    expect(h.events.map((event) => event.type)).toEqual(['proxy-restarting', 'proxy-restarted']);

    const off = harness();
    off.setSettings({ autoRestartProxy: false });
    off.setProbe(probe({ cause: 'proxy-down', severity: 'danger', proxy: { configured: true, url: PROXY_URL, listening: false } }));
    await off.guard.tick();
    await off.guard.tick();
    expect(off.proxyRestarts).toHaveLength(0);
    expect(off.events.filter((event) => event.type === 'proxy-down')).toHaveLength(1);
  });

  it('restarts a running proxy only after two consecutive upstream failures and honours the cooldown', async () => {
    const h = harness();
    h.setProbe(
      probe({
        cause: 'proxy-upstream',
        severity: 'danger',
        title: '代理可达但连不上 Codex 后端',
        viaProxy: { ok: false, error: 'socket hang up' },
        direct: { probed: true, ok: false, error: 'timeout' }
      })
    );
    await h.guard.tick();
    expect(h.proxyRestarts).toHaveLength(0);
    expect(h.events.some((event) => event.type === 'proxy-degraded')).toBe(true);
    await h.guard.tick();
    expect(h.proxyRestarts).toHaveLength(1);

    h.advance(20_000);
    await h.guard.tick();
    await h.guard.tick();
    expect(h.proxyRestarts).toHaveLength(1);

    h.advance(11 * 60_000);
    await h.guard.tick();
    await h.guard.tick();
    expect(h.proxyRestarts).toHaveLength(2);
  });

  it('flushes DNS once per cooldown when name resolution fails', async () => {
    const h = harness();
    h.setProbe(probe({ cause: 'dns', severity: 'warn', title: 'DNS 解析异常', dns: { ok: false, error: 'ENOTFOUND' } }));
    await h.guard.tick();
    await h.guard.tick();
    expect(h.dnsFlushes).toHaveLength(1);
    h.advance(11 * 60_000);
    await h.guard.tick();
    expect(h.dnsFlushes).toHaveLength(2);

    const off = harness();
    off.setSettings({ autoRepairCodexNetwork: false });
    off.setProbe(probe({ cause: 'dns', severity: 'warn', dns: { ok: false } }));
    await off.guard.tick();
    expect(off.dnsFlushes).toHaveLength(0);
    expect(off.events.some((event) => event.type === 'needs-repair')).toBe(true);
  });

  it('repairs Codex after two confirmed reconnect ticks and then reports upstream flapping', async () => {
    const h = harness();
    h.setProbe(reconnectProbe(h.getNow()));
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);
    expect(h.events.some((event) => event.type === 'auto-repaired')).toBe(true);

    h.advance(5 * 60_000 + 20_000);
    h.setProbe(reconnectProbe(h.getNow()));
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);
    expect(h.events.some((event) => event.type === 'upstream-flap')).toBe(true);

    h.advance(11 * 60_000);
    h.setProbe(reconnectProbe(h.getNow()));
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(2);
  });

  it('never reports upstream flapping when the repair failed to inject the proxy environment', async () => {
    const h = harness();
    h.setRepairEnvApplied(false);
    h.setProbe(reconnectProbe(h.getNow()));
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);
    expect(h.events.some((event) => event.type === 'upstream-flap')).toBe(false);
    expect(h.events.some((event) => event.type === 'needs-repair' && event.message.includes('未能注入代理环境变量'))).toBe(true);

    // Because the failed repair must not open the 10-minute upstream window, a fresh reconnect wave can be repaired again.
    h.advance(20_000);
    h.setProbe(reconnectProbe(h.getNow()));
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(2);
    expect(h.events.some((event) => event.type === 'upstream-flap')).toBe(false);
  });

  it('only notifies once when auto repair is disabled', async () => {
    const h = harness();
    h.setSettings({ autoRepairCodexNetwork: false });
    h.setProbe(reconnectProbe(h.getNow()));
    await h.guard.tick();
    await h.guard.tick();
    h.advance(20_000);
    h.setProbe(reconnectProbe(h.getNow()));
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);
    expect(h.events.filter((event) => event.type === 'needs-repair')).toHaveLength(1);
  });

  it('ignores stale reconnect logs, a stopped Codex and logs older than a manual repair', async () => {
    const h = harness();
    h.setProbe(
      reconnectProbe(h.getNow(), {
        codex: { running: true, reconnectCount: 3, reconnectActive: true, lastReconnectAt: new Date(h.getNow() - 10 * 60_000).toISOString() }
      })
    );
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);

    h.setProbe(
      reconnectProbe(h.getNow(), {
        codex: { running: false, reconnectCount: 3, reconnectActive: true, lastReconnectAt: new Date(h.getNow() - 1_000).toISOString() }
      })
    );
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);

    h.guard.noteRepair();
    h.setProbe(
      reconnectProbe(h.getNow(), {
        codex: { running: true, reconnectCount: 3, reconnectActive: true, lastReconnectAt: new Date(h.getNow() - 60_000).toISOString() }
      })
    );
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(0);

    // A manual repair also starts the upstream window: only fresh failures after it (and after the window) are repaired.
    h.advance(11 * 60_000);
    h.setProbe(reconnectProbe(h.getNow()));
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);
  });

  it('reports a failed repair and announces recovery when the cause clears', async () => {
    const h = harness();
    h.setRepairFails(true);
    h.setProbe(reconnectProbe(h.getNow()));
    await h.guard.tick();
    await h.guard.tick();
    expect(h.repairs).toHaveLength(1);
    expect(h.events.some((event) => event.type === 'needs-repair' && event.message.includes('无法关闭'))).toBe(true);

    h.setProbe(probe());
    await h.guard.tick();
    expect(h.events.some((event) => event.type === 'recovered')).toBe(true);
  });
});
