import { describe, expect, it } from 'vitest';
import { runNetworkCleanup } from '../src/main/vault/network-cleanup';
import type { NetworkProbeResult } from '../src/shared/types';

function probe(overrides: Partial<NetworkProbeResult> = {}): NetworkProbeResult {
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
    codex: { running: false, reconnectCount: 0, reconnectActive: false },
    ...overrides
  };
}

describe('network cleanup', () => {
  it('runs DNS flush, app state reset, proxy restart and a recheck', async () => {
    const restarted: NetworkProbeResult[] = [];
    const outcome = await runNetworkCleanup({
      platform: 'win32',
      flushDns: async () => ({ ok: true, detail: 'Successfully flushed the DNS Resolver Cache.' }),
      resetAppState: async () => ({ ok: true }),
      restartProxy: async (value) => {
        restarted.push(value);
        return { ok: true, message: '已重新启动代理核心，端口 7890 恢复监听。' };
      },
      probe: async () => probe()
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.steps.map((step) => step.key)).toEqual(['dns', 'app-state', 'proxy', 'recheck']);
    expect(restarted).toHaveLength(1);
    expect(outcome.message).toContain('已清理网络残留');
  });

  it('skips DNS and proxy control in test mode', async () => {
    let dnsCalled = false;
    const outcome = await runNetworkCleanup({
      platform: 'win32',
      env: { CODEXVAULT_SKIP_DNS_FLUSH: '1', CODEXVAULT_DISABLE_PROXY_CONTROL: '1' },
      flushDns: async () => {
        dnsCalled = true;
        return { ok: true };
      },
      restartProxy: async () => ({ ok: true, message: 'ok' }),
      probe: async () => probe()
    });
    expect(dnsCalled).toBe(false);
    expect(outcome.steps.find((step) => step.key === 'dns')?.skipped).toBe(true);
    expect(outcome.steps.find((step) => step.key === 'proxy')?.skipped).toBe(true);
    expect(outcome.ok).toBe(true);
  });

  it('reports failed steps and a still-broken network', async () => {
    const outcome = await runNetworkCleanup({
      platform: 'win32',
      flushDns: async () => ({ ok: false, detail: '需要管理员权限' }),
      restartProxy: async () => ({ ok: false, message: '无法结束代理核心进程' }),
      probe: async () => probe({ cause: 'proxy-down', severity: 'danger', title: '系统代理未启动', proxy: { configured: true, url: 'http://127.0.0.1:7890', listening: false } })
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain('部分清理步骤失败');
    expect(outcome.steps.filter((step) => !step.ok).map((step) => step.key)).toEqual(['dns', 'proxy']);
  });

  it('skips the proxy step when no system proxy is configured', async () => {
    const outcome = await runNetworkCleanup({
      platform: 'win32',
      flushDns: async () => ({ ok: true }),
      restartProxy: async () => ({ ok: true, message: 'ok' }),
      probe: async () => probe({ cause: 'direct-ok', proxy: { configured: false, listening: false } })
    });
    expect(outcome.steps.find((step) => step.key === 'proxy')?.skipped).toBe(true);
  });
});
