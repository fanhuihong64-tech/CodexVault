import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { LegacyCleanupResult, LegacyCleanupStep } from '../../shared/types';

export interface LegacyCleanupDeps {
  dataDir: string;
  /** Removes the user-level proxy variables CodexVault wrote (and restores the previous NO_PROXY). */
  clearUserEnv: () => Promise<{ changed: boolean; detail?: string }>;
  /** Moves settings to the new defaults (e.g. proxy injection off for native-proxy Codex builds). */
  migrateSettings?: () => Promise<{ changed: boolean; detail?: string }>;
  /** Optional re-probe so the result reflects the state after cleanup. */
  recheck?: () => Promise<string>;
  now?: () => Date;
}

/** Files written by earlier CodexVault versions that would confuse the new diagnostics and proxy policy. */
export const LEGACY_STATE_FILES = [
  'user-proxy-env.json',
  'network-proxy.json',
  'network-history.jsonl',
  'codex-cleared.json',
  'diagnostics.jsonl'
] as const;

/**
 * Upgrade cleanup: removes leftovers from older CodexVault versions so old and new logic cannot mix.
 * Account data (vault.json, spaces/, cloud/) and every Codex file are never touched.
 */
export async function runLegacyCleanup(deps: LegacyCleanupDeps): Promise<LegacyCleanupResult> {
  const steps: LegacyCleanupStep[] = [];
  const logsDir = join(deps.dataDir, 'logs');

  try {
    const cleared = await deps.clearUserEnv();
    steps.push({
      key: 'user-env',
      label: '还原用户级代理环境变量',
      ok: true,
      ...(cleared.changed ? {} : { skipped: true }),
      detail: cleared.detail ?? (cleared.changed ? '已移除 CodexVault 写入的代理变量' : '未发现 CodexVault 写入的代理变量')
    });
  } catch (err) {
    steps.push({
      key: 'user-env',
      label: '还原用户级代理环境变量',
      ok: false,
      detail: err instanceof Error ? err.message : String(err)
    });
  }

  const removed: string[] = [];
  const failed: string[] = [];
  for (const name of LEGACY_STATE_FILES) {
    const file = join(logsDir, name);
    try {
      await fs.rm(file, { force: true });
      removed.push(name);
    } catch (err) {
      failed.push(name + '（' + (err instanceof Error ? err.message : String(err)) + '）');
    }
  }
  steps.push({
    key: 'state-files',
    label: '清理旧状态与基线文件',
    ok: failed.length === 0,
    ...(removed.length === 0 && failed.length === 0 ? { skipped: true } : {}),
    detail: failed.length
      ? '部分文件清理失败：' + failed.join('、')
      : removed.length
        ? '已删除 ' + removed.join('、')
        : '没有需要清理的旧文件'
  });

  if (deps.migrateSettings) {
    try {
      const migrated = await deps.migrateSettings();
      steps.push({
        key: 'settings',
        label: '迁移设置默认值',
        ok: true,
        ...(migrated.changed ? {} : { skipped: true }),
        detail: migrated.detail ?? (migrated.changed ? '已更新设置' : '设置已符合新版默认值')
      });
    } catch (err) {
      steps.push({
        key: 'settings',
        label: '迁移设置默认值',
        ok: false,
        detail: err instanceof Error ? err.message : String(err)
      });
    }
  }

  if (deps.recheck) {
    try {
      const detail = await deps.recheck();
      steps.push({ key: 'recheck', label: '重新检测网络', ok: true, detail });
    } catch (err) {
      steps.push({
        key: 'recheck',
        label: '重新检测网络',
        ok: false,
        detail: err instanceof Error ? err.message : String(err)
      });
    }
  }

  const failedSteps = steps.filter((step) => !step.skipped && !step.ok);
  const ok = failedSteps.length === 0;
  const summary = steps.map((step) => step.label + (step.skipped ? '（跳过）' : step.ok ? ' ✓' : ' ✗')).join(' · ');
  return {
    ok,
    message: ok ? '已彻底清理老版本残留：' + summary : '清理过程中有步骤失败：' + summary,
    steps
  };
}
