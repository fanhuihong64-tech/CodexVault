import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { LegacyCleanupResult, LegacyCleanupStep } from '../../shared/types';

export interface LegacyCleanupDeps {
  dataDir: string;
  /** Keeps the user-level proxy variables in sync with the detected system proxy (durable WS needs them). */
  syncUserEnv: () => Promise<{ changed: boolean; detail?: string }>;
  /** Moves settings to the current defaults (env proxy injection on for the Electron durable WebSocket). */
  migrateSettings?: () => Promise<{ changed: boolean; detail?: string }>;
  /** Optional re-probe so the result reflects the state after cleanup. */
  recheck?: () => Promise<string>;
  now?: () => Date;
}

/**
 * Reset-only state files. Active proxy management files (user-proxy-env.json / network-proxy.json)
 * are intentionally excluded: v1.6.3 still reads and updates them on every launch and proxy change.
 */
export const LEGACY_STATE_FILES = [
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
    const synced = await deps.syncUserEnv();
    steps.push({
      key: 'user-env',
      label: '同步用户级代理环境变量',
      ok: true,
      ...(synced.changed ? {} : { skipped: true }),
      detail: synced.detail ?? (synced.changed ? '已写入用户级代理环境变量' : '用户级代理环境变量已是目标状态')
    });
  } catch (err) {
    steps.push({
      key: 'user-env',
      label: '同步用户级代理环境变量',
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
