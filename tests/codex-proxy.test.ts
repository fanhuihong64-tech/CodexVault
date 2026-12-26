import { createServer, type Server } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  buildCodexLaunchEnv,
  checkTcpReachable,
  detectSystemProxy,
  mergeCodexNoProxy,
  parseWindowsProxyOverride,
  normalizeHttpProxyUrl,
  parseScutilProxy,
  parseWindowsProxyRegistry,
  parseWindowsProxyServer,
  resolveCodexLaunchConfig
} from '../src/main/vault/codex-proxy';

describe('codex system proxy detection and launch env', () => {
  it('normalizes HTTP proxy values and ignores SOCKS / invalid addresses', () => {
    expect(normalizeHttpProxyUrl('127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
    expect(normalizeHttpProxyUrl(' http://127.0.0.1:7890/ ')).toBe('http://127.0.0.1:7890');
    expect(normalizeHttpProxyUrl('https://proxy.example.com:8443/path')).toBe('https://proxy.example.com:8443');
    expect(normalizeHttpProxyUrl('socks5://127.0.0.1:1080')).toBeUndefined();
    expect(normalizeHttpProxyUrl('')).toBeUndefined();
    expect(normalizeHttpProxyUrl('not a url')).toBeUndefined();
  });

  it('parses Windows ProxyServer values in every supported format', () => {
    expect(parseWindowsProxyServer('127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
    expect(parseWindowsProxyServer('http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:1080')).toBe('http://127.0.0.1:7891');
    expect(parseWindowsProxyServer('http=127.0.0.1:7890;socks=127.0.0.1:1080')).toBe('http://127.0.0.1:7890');
    expect(parseWindowsProxyServer('socks=127.0.0.1:1080')).toBeUndefined();
  });

  it('reads ProxyEnable / ProxyServer from reg query output', () => {
    const enabled =
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\n' +
      '    ProxyEnable    REG_DWORD    0x1\n' +
      '    ProxyServer    REG_SZ    127.0.0.1:7890\n' +
      '    AutoConfigURL    REG_SZ    \n';
    expect(parseWindowsProxyRegistry(enabled)).toEqual({ url: 'http://127.0.0.1:7890', source: 'windows' });
    expect(parseWindowsProxyRegistry(enabled.replace('0x1', '0x0'))).toBeUndefined();
    expect(parseWindowsProxyRegistry('    ProxyServer    REG_SZ    127.0.0.1:7890')).toBeUndefined();
  });

  it('parses macOS scutil proxy output', () => {
    const scutil = '<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 1\n  HTTPSProxy : 127.0.0.1\n  HTTPSPort : 7890\n}\n';
    expect(parseScutilProxy(scutil)).toEqual({ url: 'http://127.0.0.1:7890', source: 'macos' });
    expect(parseScutilProxy(scutil.replace('HTTPSEnable : 1', 'HTTPSEnable : 0'))).toBeUndefined();
    const httpOnly = '<dictionary> {\n  HTTPEnable : 1\n  HTTPProxy : 127.0.0.1\n  HTTPPort : 8080\n}\n';
    expect(parseScutilProxy(httpOnly)).toEqual({ url: 'http://127.0.0.1:8080', source: 'macos' });
  });

  it('prefers the Windows system proxy over inherited managed environment variables', async () => {
    let queried = false;
    const info = await detectSystemProxy({
      platform: 'win32',
      env: { HTTPS_PROXY: 'http://10.0.0.2:8888', HTTP_PROXY: 'http://10.0.0.3:8888' },
      regQuery: async () => {
        queried = true;
        return '    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7890\n';
      }
    });
    expect(info).toEqual({ url: 'http://127.0.0.1:7890', source: 'windows' });
    expect(queried).toBe(true);
  });

  it('ignores inherited proxy variables when the Windows system proxy is disabled', async () => {
    const info = await detectSystemProxy({
      platform: 'win32',
      env: { HTTPS_PROXY: 'http://10.0.0.2:8888', NODE_USE_ENV_PROXY: '1' },
      regQuery: async () => '    ProxyEnable    REG_DWORD    0x0\n    ProxyServer    REG_SZ    127.0.0.1:7890\n'
    });
    expect(info).toBeUndefined();
  });

  it('injects HTTPS_PROXY + NODE_USE_ENV_PROXY and keeps loopback in NO_PROXY without mutating the base env', () => {
    const base: NodeJS.ProcessEnv = { PATH: 'C:\\Windows', NO_PROXY: 'localhost,127.0.0.1,::1' };
    const result = buildCodexLaunchEnv(base, '127.0.0.1:7890');
    expect(result.applied).toBe(true);
    expect(result.proxyUrl).toBe('http://127.0.0.1:7890');
    expect(result.env.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
    expect(result.env.https_proxy).toBe('http://127.0.0.1:7890');
    expect(result.env.HTTP_PROXY).toBe('http://127.0.0.1:7890');
    expect(result.env.http_proxy).toBe('http://127.0.0.1:7890');
    expect(result.env.NODE_USE_ENV_PROXY).toBe('1');
    expect(result.env.NO_PROXY).toBe('localhost,127.0.0.1,::1');
    expect(result.env.no_proxy).toBe('localhost,127.0.0.1,::1');
    expect(result.env.PATH).toBe('C:\\Windows');
    expect(base.HTTPS_PROXY).toBeUndefined();
    expect(base.NODE_USE_ENV_PROXY).toBeUndefined();
  });

  it('strips wildcard / OpenAI exclusions from NO_PROXY and adds loopback defaults', () => {
    expect(mergeCodexNoProxy('chatgpt.com,.openai.com,*')).toBe('localhost,127.0.0.1,::1');
    expect(mergeCodexNoProxy('localhost,corp.local,.chatgpt.com')).toBe('localhost,corp.local,127.0.0.1,::1');
    expect(mergeCodexNoProxy(undefined)).toBe('localhost,127.0.0.1,::1');
    const result = buildCodexLaunchEnv({}, undefined);
    expect(result.applied).toBe(false);
    expect(result.env.NODE_USE_ENV_PROXY).toBeUndefined();
  });

  it('resolves the launch config from registry output', async () => {
    const config = await resolveCodexLaunchConfig({
      platform: 'win32',
      env: { NO_PROXY: 'localhost,127.0.0.1,::1' },
      regQuery: async () => '    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7890\n'
    });
    expect(config.applied).toBe(true);
    expect(config.proxyUrl).toBe('http://127.0.0.1:7890');
    expect(config.proxySource).toBe('windows');
    expect(config.env.NODE_USE_ENV_PROXY).toBe('1');
    expect(config.env.NO_PROXY).toBe('localhost,127.0.0.1,::1');
  });

  it('keeps OS proxy bypass entries and parses ProxyOverride', () => {
    expect(parseWindowsProxyOverride('*zhihu.com;localhost;<local>;10.*')).toEqual(['*zhihu.com', 'localhost', '10.*']);
    const withOverride =
      '    ProxyEnable    REG_DWORD    0x1\n' +
      '    ProxyServer    REG_SZ    127.0.0.1:7890\n' +
      '    ProxyOverride    REG_SZ    *zhihu.com;localhost;10.*\n';
    expect(parseWindowsProxyRegistry(withOverride)).toEqual({
      url: 'http://127.0.0.1:7890',
      source: 'windows',
      bypass: ['*zhihu.com', 'localhost', '10.*']
    });
    expect(mergeCodexNoProxy('localhost', ['*.local', '10.*', 'chatgpt.com', '<local>'])).toBe(
      'localhost,*.local,10.*,127.0.0.1,::1'
    );
    const env = buildCodexLaunchEnv({}, '127.0.0.1:7890', { bypass: ['192.168.*'] });
    expect(env.env.NO_PROXY).toBe('192.168.*,localhost,127.0.0.1,::1');
  });

  it('checks proxy TCP reachability against a live local port', async () => {
    const server: Server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    const url = 'http://127.0.0.1:' + address.port;
    expect(await checkTcpReachable(url, 800)).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await checkTcpReachable(url, 500)).toBe(false);
    expect(await checkTcpReachable('socks5://127.0.0.1:1080', 300)).toBe(false);
  });
});
