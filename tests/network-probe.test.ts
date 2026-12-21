import { describe, expect, it } from 'vitest';
import { classifyNetwork, parseProxyOwnerJson, parsePsOwner, proxyPortOf, runNetworkProbe } from '../src/main/vault/network-probe';

const base = {
  target: 'https://codex-cloud-backend.chatgpt.com/',
  codexRunning: false,
  reconnect: { count: 0, active: false }
};

describe('network probe attribution', () => {
  it('classifies every cause from layered facts', () => {
    expect(classifyNetwork({ ...base, proxyConfigured: false, listening: false, dnsOk: true, viaProxyOk: false, directOk: true }).cause).toBe('direct-ok');
    expect(
      classifyNetwork({ ...base, proxyConfigured: false, listening: false, dnsOk: true, viaProxyOk: false, directOk: false, directError: 'timeout' }).cause
    ).toBe('no-proxy');
    expect(
      classifyNetwork({ ...base, proxyConfigured: true, proxyUrl: 'http://127.0.0.1:7890', listening: false, dnsOk: true, viaProxyOk: false, directOk: false }).cause
    ).toBe('proxy-down');
    expect(
      classifyNetwork({
        ...base,
        proxyConfigured: true,
        proxyUrl: 'http://127.0.0.1:7890',
        listening: true,
        dnsOk: false,
        dnsError: 'ENOTFOUND',
        viaProxyOk: false,
        directOk: false
      }).cause
    ).toBe('dns');
    const upstream = classifyNetwork({
      ...base,
      proxyConfigured: true,
      proxyUrl: 'http://127.0.0.1:7890',
      listening: true,
      dnsOk: true,
      viaProxyOk: false,
      viaProxyError: 'socket hang up',
      directOk: true
    });
    expect(upstream.cause).toBe('proxy-upstream');
    expect(upstream.advice).toContain('直连');
    const reconnect = classifyNetwork({
      ...base,
      proxyConfigured: true,
      proxyUrl: 'http://127.0.0.1:7890',
      listening: true,
      dnsOk: true,
      viaProxyOk: true,
      directOk: false,
      codexRunning: true,
      reconnect: { count: 3, active: true, lastMessage: 'ECONNRESET' }
    });
    expect(reconnect.cause).toBe('codex-reconnect');
    expect(reconnect.detail).toContain('ECONNRESET');
    // A resolved reconnect loop (active=false) is healthy, and network errors are never treated as reconnects.
    expect(
      classifyNetwork({
        ...base,
        proxyConfigured: true,
        proxyUrl: 'http://127.0.0.1:7890',
        listening: true,
        dnsOk: true,
        viaProxyOk: true,
        directOk: false,
        codexRunning: true,
        reconnect: { count: 1, active: false }
      }).cause
    ).toBe('healthy');
  });

  it('parses proxy owner output from Windows and POSIX probes', () => {
    expect(
      parseProxyOwnerJson('{"pid":26176,"name":"FlClashCore.exe","path":"D:\\\\FlClash\\\\FlClashCore.exe","commandLine":"\\"D:\\\\FlClash\\\\FlClashCore.exe\\" pipe"}')
    ).toMatchObject({ pid: 26176, name: 'FlClashCore.exe' });
    expect(parseProxyOwnerJson('')).toBeUndefined();
    expect(parseProxyOwnerJson('not json')).toBeUndefined();
    expect(parsePsOwner('  1234 /usr/bin/sing-box -c /etc/sing-box.json')).toMatchObject({ pid: 1234, name: '/usr/bin/sing-box' });
    expect(parsePsOwner('')).toBeUndefined();
  });

  it('extracts the proxy port', () => {
    expect(proxyPortOf('http://127.0.0.1:7890')).toBe(7890);
    expect(proxyPortOf('http://proxy.local')).toBe(80);
    expect(proxyPortOf('https://proxy.local')).toBe(443);
    expect(proxyPortOf('socks5://127.0.0.1:1080')).toBeUndefined();
  });

  it('runs a layered probe and skips the direct probe when the proxy path works', async () => {
    const calls: string[] = [];
    const result = await runNetworkProbe({
      backendUrl: 'https://backend.test/',
      detectProxy: async () => ({ url: 'http://127.0.0.1:7890', source: 'windows' }),
      checkTcp: async () => true,
      captureOwner: async (port) => {
        calls.push('owner:' + port);
        return { pid: 1, name: 'core.exe' };
      },
      lookup: async () => ({ ok: true, addresses: ['1.1.1.1'] }),
      request: async (_url, options) => {
        calls.push(options.proxyUrl ? 'via-proxy' : 'direct');
        return options.proxyUrl ? { ok: true, status: 401, latencyMs: 120 } : { ok: false, latencyMs: 0, error: 'timeout' };
      },
      codex: { running: true, reconnects: { count: 0, active: false } },
      now: () => new Date('2026-12-21T03:00:00.000Z')
    });
    expect(result.cause).toBe('healthy');
    expect(result.proxy.owner?.name).toBe('core.exe');
    expect(result.viaProxy.status).toBe(401);
    expect(result.direct.probed).toBe(false);
    expect(calls).toContain('owner:7890');
    expect(calls).not.toContain('direct');
  });

  it('probes directly without a proxy and when the proxy path fails', async () => {
    const none = await runNetworkProbe({
      backendUrl: 'https://backend.test/',
      detectProxy: async () => undefined,
      checkTcp: async () => false,
      lookup: async () => ({ ok: true }),
      request: async (_url, options) => (options.proxyUrl ? { ok: false, latencyMs: 0, error: 'reset' } : { ok: true, status: 200, latencyMs: 50 }),
      codex: { running: false, reconnects: { count: 0, active: false } }
    });
    expect(none.cause).toBe('direct-ok');
    expect(none.direct.probed).toBe(true);

    const failing = await runNetworkProbe({
      backendUrl: 'https://backend.test/',
      detectProxy: async () => ({ url: 'http://127.0.0.1:7890', source: 'env' }),
      checkTcp: async () => true,
      lookup: async () => ({ ok: true }),
      request: async (_url, options) => (options.proxyUrl ? { ok: false, latencyMs: 0, error: 'socket hang up' } : { ok: false, latencyMs: 0, error: 'timeout' }),
      codex: { running: false, reconnects: { count: 0, active: false } }
    });
    expect(failing.cause).toBe('proxy-upstream');
    expect(failing.direct.probed).toBe(true);
  });

  it('honours the proxy override', async () => {
    const forced = await runNetworkProbe({
      proxyOverride: 'none',
      detectProxy: async () => ({ url: 'http://127.0.0.1:7890', source: 'windows' }),
      checkTcp: async () => true,
      lookup: async () => ({ ok: true }),
      request: async () => ({ ok: true, status: 200, latencyMs: 10 }),
      codex: { running: false, reconnects: { count: 0, active: false } }
    });
    expect(forced.proxy.configured).toBe(false);
    expect(forced.cause).toBe('direct-ok');
  });
});
