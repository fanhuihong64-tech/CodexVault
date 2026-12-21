import { describe, expect, it } from 'vitest';
import {
  relaunchFromCommandLine,
  restartProxyProcess,
  toOwnerRecord,
  tokenizeCommandLine,
  type ProxyOwnerRecord
} from '../src/main/vault/proxy-process';

const OWNER: ProxyOwnerRecord = {
  pid: 26176,
  name: 'FlClashCore.exe',
  path: 'D:\\Program Files\\FlClash\\FlClashCore.exe',
  args: ['\\\\.\\pipe\\FlClashCore_abc'],
  capturedAt: '2026-12-21T03:00:00.000Z'
};

function options(overrides: Partial<Parameters<typeof restartProxyProcess>[0]> = {}) {
  const spawned: Array<{ exe: string; args: string[] }> = [];
  let listening = true;
  const base: Parameters<typeof restartProxyProcess>[0] = {
    owner: OWNER,
    port: 7890,
    platform: 'win32',
    isListening: async () => listening,
    isAlive: async () => true,
    kill: async () => {
      listening = false;
      return { ok: true };
    },
    spawn: async (exe, args) => {
      spawned.push({ exe, args });
      listening = true;
      return { ok: true };
    },
    sleep: async () => undefined,
    waitStopMs: 50,
    waitRespawnMs: 50,
    waitStartMs: 50,
    pollMs: 1,
    ...overrides
  };
  return { base, spawned, setListening(value: boolean) { listening = value; } };
}

describe('proxy process control', () => {
  it('tokenizes Windows command lines and derives relaunch arguments', () => {
    const tokens = tokenizeCommandLine('"D:\\Program Files\\FlClash\\FlClashCore.exe" \\\\.\\pipe\\FlClashCore_abc');
    expect(tokens).toEqual(['D:\\Program Files\\FlClash\\FlClashCore.exe', '\\\\.\\pipe\\FlClashCore_abc']);
    expect(relaunchFromCommandLine('C:\\core.exe --flag "a b"')).toEqual({ exe: 'C:\\core.exe', args: ['--flag', 'a b'] });
    expect(relaunchFromCommandLine('   ')).toBeUndefined();
    expect(toOwnerRecord({ pid: 5, name: 'core.exe', commandLine: '"C:\\Program Files\\core.exe" --x' }, new Date('2026-12-21T03:00:00.000Z'))).toMatchObject({
      path: 'C:\\Program Files\\core.exe',
      args: ['--x'],
      pid: 5
    });
    expect(toOwnerRecord({ name: 'core.exe' }, new Date())).toBeUndefined();
  });

  it('lets the proxy application respawn the core on its own when possible', async () => {
    let calls = 0;
    const { base, spawned } = options({
      isListening: async () => {
        calls += 1;
        return calls >= 2;
      }
    });
    const result = await restartProxyProcess(base);
    expect(result.ok).toBe(true);
    expect(result.action).toBe('respawned');
    expect(spawned).toHaveLength(0);
  });

  it('relaunches the core with the captured command line when it does not come back', async () => {
    const { base, spawned } = options();
    const result = await restartProxyProcess(base);
    expect(result.ok).toBe(true);
    expect(result.action).toBe('relaunched');
    expect(spawned).toEqual([{ exe: OWNER.path, args: OWNER.args }]);
  });

  it('fails when the core cannot be stopped or has no recorded path', async () => {
    const stuck = options({ kill: async () => ({ ok: false, error: '拒绝访问' }) });
    const stuckResult = await restartProxyProcess(stuck.base);
    expect(stuckResult.ok).toBe(false);
    expect(stuckResult.message).toContain('无法结束代理核心进程');

    const noPath = options({ owner: { ...OWNER, path: '' } });
    const noPathResult = await restartProxyProcess(noPath.base);
    expect(noPathResult.ok).toBe(false);
    expect(noPathResult.message).toContain('未记录代理程序路径');
  });
});
