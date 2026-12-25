import { describe, expect, it } from 'vitest';
import { classifyProcessName, isAppExecutionAlias, isPackagedAppExe, isPidAlive } from '../src/main/vault/process-detect';

describe('codex process classification', () => {
  it('tracks the new helper processes and ignores the sandbox service', () => {
    expect(classifyProcessName('ChatGPT.exe')).toBe('main');
    expect(classifyProcessName('codex.exe')).toBe('main');
    expect(classifyProcessName('codex-code-mode-host.exe')).toBe('helper');
    expect(classifyProcessName('codex-computer-use-swift.exe')).toBe('helper');
    expect(classifyProcessName('codex-windows-sandbox-service.exe')).toBeNull();
    expect(classifyProcessName('explorer.exe')).toBeNull();
  });

  it('flags executables inside a Store package directory', () => {
    expect(
      isPackagedAppExe('C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe')
    ).toBe(true);
    // App execution aliases and unpackaged installs keep working when spawned directly.
    expect(isPackagedAppExe('C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\OpenAI.Codex_2p2nqsd0c76g0\\chatgpt-desktop.exe')).toBe(false);
    expect(isPackagedAppExe('C:\\Users\\me\\AppData\\Local\\Programs\\ChatGPT\\ChatGPT.exe')).toBe(false);
    expect(isPackagedAppExe('')).toBe(false);
  });

  it('recognises AppExecutionAlias shims that keep package identity while inheriting the child environment', () => {
    expect(
      isAppExecutionAlias('C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\OpenAI.Codex_2p2nqsd0c76g0\\chatgpt-desktop.exe')
    ).toBe(true);
    expect(isAppExecutionAlias('C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\chatgpt-desktop.exe')).toBe(true);
    expect(isAppExecutionAlias('C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\codex.exe')).toBe(true);
    expect(
      isAppExecutionAlias('C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe')
    ).toBe(false);
    expect(isAppExecutionAlias('C:\\Users\\me\\AppData\\Local\\Programs\\ChatGPT\\ChatGPT.exe')).toBe(false);
    expect(isAppExecutionAlias('')).toBe(false);
  });

  it('detects a live pid and rejects a bogus one', async () => {
    expect(await isPidAlive(process.pid)).toBe(true);
    expect(await isPidAlive(0)).toBe(false);
  });
});
