import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CODEX_TRACKED_FILES,
  detectCodexLogCapabilities,
  resolveSharedAuthPath,
  resolveSharedCodexHome
} from '../src/main/codex/environment';
import { detectInstallations, parseCliVersion, resetInstallationCache } from '../src/main/codex/installations';

const dirs: string[] = [];
afterEach(async () => {
  resetInstallationCache();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe('codex environment & installations', () => {
  it('resolves the shared Codex home from CODEX_HOME or the user home', () => {
    const custom = join('C:', 'custom-codex');
    expect(resolveSharedCodexHome({ CODEX_HOME: custom })).toBe(custom);
    expect(resolveSharedAuthPath({ CODEX_HOME: custom })).toBe(join(custom, 'auth.json'));
    expect(resolveSharedCodexHome({})).toBe(join(homedir(), '.codex'));
  });

  it('probes log capabilities and tracks the new Codex databases', async () => {
    const root = await tempDir('codexvault-env-');
    const home = join(root, 'codex-home');
    const local = join(root, 'local');
    await mkdir(home, { recursive: true });
    await mkdir(join(local, 'Codex', 'Logs'), { recursive: true });
    expect(
      await detectCodexLogCapabilities({ env: { CODEX_HOME: home, LOCALAPPDATA: local }, platform: 'win32', home })
    ).toEqual({ sqliteLogs: false, textLogs: true });
    await writeFile(join(home, 'logs_2.sqlite'), '');
    expect(
      await detectCodexLogCapabilities({ env: { CODEX_HOME: home, LOCALAPPDATA: local }, platform: 'win32', home })
    ).toEqual({ sqliteLogs: true, textLogs: true });
    expect(
      await detectCodexLogCapabilities({
        env: { LOCALAPPDATA: join(root, 'none') },
        platform: 'win32',
        home: join(root, 'missing')
      })
    ).toEqual({ sqliteLogs: false, textLogs: false });
    expect(CODEX_TRACKED_FILES).toContain('sqlite/codex.db');
    expect(CODEX_TRACKED_FILES).toContain('turn_metadata_1.sqlite');
    expect(CODEX_TRACKED_FILES).not.toContain('logs_2.sqlite');
  });

  it('detects Store MSIX desktop and CLI installations with cached probes', async () => {
    resetInstallationCache();
    const root = await tempDir('codexvault-install-');
    const local = join(root, 'local');
    await mkdir(join(local, 'Microsoft', 'WindowsApps', 'OpenAI.Codex_2p2nqsd0c76g0'), { recursive: true });
    const cli = join(root, 'bin', 'codex.cmd');
    await mkdir(join(root, 'bin'), { recursive: true });
    await writeFile(cli, '@echo off', 'utf8');
    let msixProbes = 0;
    const env = { LOCALAPPDATA: local, CODEXVAULT_CODEX_CLI_PATH: cli };
    const deps = {
      probeMsixVersion: async () => {
        msixProbes += 1;
        return '26.1218.6710.0';
      },
      probeCliVersion: async () => 'codex-cli 0.55.0'
    };
    const first = await detectInstallations(env, 'win32', deps);
    expect(first.desktop).toMatchObject({ flavor: 'desktop-msix', version: '26.1218.6710.0' });
    expect(first.cli).toMatchObject({ available: true, path: cli, version: '0.55.0' });
    const second = await detectInstallations(env, 'win32', deps);
    expect(second).toEqual(first);
    expect(msixProbes).toBe(1);
  });

  it('reports a missing CLI and falls back to a standalone desktop build', async () => {
    resetInstallationCache();
    const root = await tempDir('codexvault-standalone-');
    const local = join(root, 'local');
    const exe = join(local, 'Programs', 'Codex', 'Codex.exe');
    await mkdir(join(local, 'Programs', 'Codex'), { recursive: true });
    await writeFile(exe, '', 'utf8');
    const snap = await detectInstallations({ LOCALAPPDATA: local, PATH: '' }, 'win32', {
      probeFileVersion: async () => '1.5.0',
      probeCliVersion: async () => undefined
    });
    expect(snap.desktop).toMatchObject({ flavor: 'desktop-standalone', path: exe, version: '1.5.0' });
    expect(snap.cli).toEqual({ available: false });
    expect(parseCliVersion('codex-cli 0.55.0\n')).toBe('0.55.0');
    expect(parseCliVersion('no version here')).toBeUndefined();
  });
});

