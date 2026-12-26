import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LEGACY_STATE_FILES, runLegacyCleanup } from '../src/main/vault/legacy-cleanup';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('legacy upgrade cleanup', () => {
  it('keeps active proxy management files out of the reset list', () => {
    expect(LEGACY_STATE_FILES).not.toContain('user-proxy-env.json');
    expect(LEGACY_STATE_FILES).not.toContain('network-proxy.json');
  });

  it('removes old state files, syncs the user environment and migrates settings', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'codexvault-legacy-'));
    dirs.push(dataDir);
    const logs = join(dataDir, 'logs');
    await mkdir(logs, { recursive: true });
    for (const name of LEGACY_STATE_FILES) {
      await writeFile(join(logs, name), 'old', 'utf8');
    }
    await writeFile(join(dataDir, 'vault.json'), '{"accounts":[]}', 'utf8');

    const result = await runLegacyCleanup({
      dataDir,
      syncUserEnv: async () => ({ changed: true, detail: '已写入代理变量' }),
      migrateSettings: async () => ({ changed: true, detail: '已开启注入开关' }),
      recheck: async () => '网络正常'
    });

    expect(result.ok).toBe(true);
    expect(result.steps.map((step) => step.key)).toEqual(['user-env', 'state-files', 'settings', 'recheck']);
    for (const name of LEGACY_STATE_FILES) {
      await expect(readFile(join(logs, name), 'utf8')).rejects.toThrow();
    }
    // Account data is never touched.
    expect(await readFile(join(dataDir, 'vault.json'), 'utf8')).toContain('accounts');
  });

  it('reports a failed step without throwing', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'codexvault-legacy2-'));
    dirs.push(dataDir);
    const result = await runLegacyCleanup({
      dataDir,
      syncUserEnv: async () => {
        throw new Error('注册表不可写');
      }
    });
    expect(result.ok).toBe(false);
    expect(result.steps[0]).toMatchObject({ key: 'user-env', ok: false });
    expect(result.message).toContain('失败');
  });
});
