import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectCodexCapabilities,
  parseAppxPackageJson,
  readCorePathFromConfig,
  resolveCodexCorePath,
  scanBinaryMarkers,
  unknownCapabilities
} from '../src/main/vault/codex-capabilities';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('codex capability detection', () => {
  it('parses appx package json in object and array form', () => {
    expect(parseAppxPackageJson('{"Version":"26.1218.6710.0","InstallLocation":"C:\\\\pkg"}')).toEqual({
      version: '26.1218.6710.0',
      installLocation: 'C:\\pkg'
    });
    expect(parseAppxPackageJson('[{"Version":"1.0.0"}]')).toEqual({ version: '1.0.0' });
    expect(parseAppxPackageJson('not json')).toEqual({});
  });

  it('reads CODEX_CLI_PATH from config.toml and finds markers in a binary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codexvault-caps-'));
    dirs.push(dir);
    await writeFile(join(dir, 'config.toml'), "CODEX_CLI_PATH = 'C:\\\\Program Files\\\\app\\\\resources\\\\codex.exe'\n", 'utf8');
    expect(await readCorePathFromConfig(dir)).toBe('C:\\Program Files\\app\\resources\\codex.exe');

    const fakeCore = join(dir, 'codex.exe');
    await writeFile(
      fakeCore,
      'noise WinHttpGetIEProxyConfigForCurrentUser responses_websocket realtime_webrtc auth_mode network.proxy_url tail',
      'utf8'
    );
    const markers = scanBinaryMarkers(fakeCore);
    expect(markers.has('WinHttpGetIEProxyConfigForCurrentUser')).toBe(true);
    expect(markers.has('responses_websocket')).toBe(true);
    expect(markers.has('realtime_webrtc')).toBe(true);
    expect(markers.has('auth_mode')).toBe(true);

    const resolved = await resolveCodexCorePath({
      env: { CODEXVAULT_CODEX_CORE_PATH: fakeCore },
      platform: 'win32',
      codexHome: dir
    });
    expect(resolved).toBe(fakeCore);
  });

  it('reports native proxy support for a new core and caches the scan', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codexvault-caps2-'));
    dirs.push(dir);
    const fakeCore = join(dir, 'codex.exe');
    await writeFile(fakeCore, 'WinHttpGetIEProxyConfigForCurrentUser responses_websocket realtime_webrtc auth_mode', 'utf8');
    const statePath = join(dir, 'logs', 'codex-capabilities.json');
    const caps = await detectCodexCapabilities({
      env: { CODEXVAULT_CODEX_CORE_PATH: fakeCore },
      platform: 'win32',
      codexHome: dir,
      statePath,
      run: async () => ({ stdout: '{"Version":"26.1218.6710.0"}', stderr: '' })
    });
    expect(caps.detected).toBe(true);
    expect(caps.version).toBe('26.1218.6710.0');
    expect(caps.nativeSystemProxy).toBe(true);
    expect(caps.websocketTransport).toBe(true);
    expect(caps.realtimeVoice).toBe(true);
    expect(caps.authModeField).toBe(true);
    expect(caps.source).toBe('binary');

    const cached = await detectCodexCapabilities({
      env: { CODEXVAULT_CODEX_CORE_PATH: fakeCore },
      platform: 'win32',
      codexHome: dir,
      statePath,
      run: async () => ({ stdout: '', stderr: '' })
    });
    expect(cached.nativeSystemProxy).toBe(true);
  });

  it('returns an unknown capability set when no core can be found', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codexvault-caps3-'));
    dirs.push(dir);
    const caps = await detectCodexCapabilities({ env: {}, platform: 'win32', codexHome: dir, run: async () => ({ stdout: '', stderr: '' }) });
    expect(caps.detected).toBe(false);
    expect(caps.nativeSystemProxy).toBe(false);
    expect(unknownCapabilities().source).toBe('unknown');
  });
});
