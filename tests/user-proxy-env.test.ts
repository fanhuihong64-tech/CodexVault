import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyUserProxyEnv,
  buildUserProxyEnv,
  clearUserProxyEnv,
  isUserEnvSupported,
  parseRegEnvironment,
  readUserProxyEnv,
  userEnvMatches,
  type EnvRunner
} from '../src/main/vault/user-proxy-env';
import { makeTempDir, removeDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

function fakeRegistry(initial: Record<string, string>) {
  const values: Record<string, string> = { ...initial };
  const commands: string[][] = [];
  const run: EnvRunner = async (command, args) => {
    commands.push([command, ...args]);
    if (command !== 'reg.exe') return { stdout: '', stderr: '' };
    const verb = args[0];
    if (verb === 'query') {
      const lines = Object.entries(values).map(([key, value]) => '    ' + key + '    REG_SZ    ' + value);
      return { stdout: lines.join('\n') + (lines.length ? '\n' : ''), stderr: '' };
    }
    const name = args[3];
    if (verb === 'add') {
      values[name] = args[args.indexOf('/d') + 1];
      return { stdout: '', stderr: '' };
    }
    if (verb === 'delete') {
      delete values[name];
      return { stdout: '', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };
  return { values, commands, run };
}

describe('user-level proxy environment', () => {
  it('parses reg query output and builds the managed values', () => {
    const parsed = parseRegEnvironment('HKEY_CURRENT_USER\\Environment\n    NO_PROXY    REG_SZ    localhost,127.0.0.1,::1\n    PATH    REG_EXPAND_SZ    %USERPROFILE%\\bin\n');
    expect(parsed.NO_PROXY).toBe('localhost,127.0.0.1,::1');
    expect(parsed.PATH).toBe('%USERPROFILE%\\bin');
    const desired = buildUserProxyEnv('127.0.0.1:7890', 'localhost,chatgpt.com');
    expect(desired).toEqual({
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      HTTP_PROXY: 'http://127.0.0.1:7890',
      NODE_USE_ENV_PROXY: '1',
      NO_PROXY: 'localhost,127.0.0.1,::1'
    });
    expect(userEnvMatches(desired, desired)).toBe(true);
    expect(isUserEnvSupported('win32')).toBe(true);
    expect(isUserEnvSupported('darwin')).toBe(false);
  });

  it('applies the proxy variables, keeps the original NO_PROXY and restores it on clear', async () => {
    const dir = await makeTempDir('codexvault-userenv-');
    dirs.push(dir);
    const statePath = join(dir, 'user-proxy-env.json');
    const registry = fakeRegistry({ NO_PROXY: 'localhost,127.0.0.1,::1' });
    const options = { platform: 'win32' as const, run: registry.run, statePath, now: () => new Date('2026-12-21T03:00:00.000Z') };

    const applied = await applyUserProxyEnv('http://127.0.0.1:7890', options);
    expect(applied.changed).toBe(true);
    expect(registry.values.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
    expect(registry.values.NODE_USE_ENV_PROXY).toBe('1');
    expect(registry.values.NO_PROXY).toBe('localhost,127.0.0.1,::1');
    expect(registry.commands.some((command) => command[0] === 'powershell.exe')).toBe(true);

    const again = await applyUserProxyEnv('http://127.0.0.1:7890', options);
    expect(again.changed).toBe(false);

    const cleared = await clearUserProxyEnv(options);
    expect(cleared.changed).toBe(true);
    expect(registry.values.HTTPS_PROXY).toBeUndefined();
    expect(registry.values.HTTP_PROXY).toBeUndefined();
    expect(registry.values.NODE_USE_ENV_PROXY).toBeUndefined();
    expect(registry.values.NO_PROXY).toBe('localhost,127.0.0.1,::1');
  });

  it('recreates the management record when the registry already matches the desired values', async () => {
    const dir = await makeTempDir('codexvault-userenv-state-');
    dirs.push(dir);
    const statePath = join(dir, 'user-proxy-env.json');
    const registry = fakeRegistry({
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      HTTP_PROXY: 'http://127.0.0.1:7890',
      NODE_USE_ENV_PROXY: '1',
      NO_PROXY: 'localhost,127.0.0.1,::1'
    });
    const options = { platform: 'win32' as const, run: registry.run, statePath };
    const applied = await applyUserProxyEnv('http://127.0.0.1:7890', options);
    expect(applied.changed).toBe(false);
    const cleared = await clearUserProxyEnv(options);
    expect(cleared.changed).toBe(true);
    expect(registry.values.HTTPS_PROXY).toBeUndefined();
    expect(registry.values.NODE_USE_ENV_PROXY).toBeUndefined();
  });

  it('force-clears leftover managed variables when the state file is gone', async () => {
    const registry = fakeRegistry({
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      HTTP_PROXY: 'http://127.0.0.1:7890',
      NODE_USE_ENV_PROXY: '1',
      NO_PROXY: 'localhost,127.0.0.1,::1'
    });
    const cleared = await clearUserProxyEnv({
      platform: 'win32',
      run: registry.run,
      statePath: join('missing', 'user-proxy-env.json'),
      force: true
    });
    expect(cleared.changed).toBe(true);
    expect(registry.values.HTTPS_PROXY).toBeUndefined();
    expect(registry.values.HTTP_PROXY).toBeUndefined();
    expect(registry.values.NODE_USE_ENV_PROXY).toBeUndefined();
    // Without a state file the previous NO_PROXY cannot be known, so it stays untouched.
    expect(registry.values.NO_PROXY).toBe('localhost,127.0.0.1,::1');

    const foreign = fakeRegistry({ HTTPS_PROXY: 'http://10.0.0.9:8888' });
    const untouched = await clearUserProxyEnv({
      platform: 'win32',
      run: foreign.run,
      statePath: join('missing', 'user-proxy-env.json'),
      force: true
    });
    expect(untouched.changed).toBe(false);
    expect(foreign.values.HTTPS_PROXY).toBe('http://10.0.0.9:8888');
  });

  it('does nothing without a recorded state and on unsupported platforms', async () => {
    const dir = await makeTempDir('codexvault-userenv-');
    dirs.push(dir);
    const registry = fakeRegistry({ HTTPS_PROXY: 'http://127.0.0.1:7890' });
    const cleared = await clearUserProxyEnv({ platform: 'win32', run: registry.run, statePath: join(dir, 'missing.json') });
    expect(cleared.changed).toBe(false);
    expect(registry.values.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
    expect(await readUserProxyEnv({ platform: 'darwin' })).toEqual({});
    const applied = await applyUserProxyEnv('http://127.0.0.1:7890', { platform: 'darwin' });
    expect(applied.changed).toBe(false);
  });
});
