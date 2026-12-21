import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { NetworkCleanupStep, NetworkProbeResult } from '../../shared/types';

const execFileAsync = promisify(execFile);

export type CommandRunner = (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

export interface NetworkCleanupDeps {
  platform: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  flushDns?: () => Promise<{ ok: boolean; detail?: string }>;
  resetAppState?: () => Promise<{ ok: boolean; detail?: string }>;
  restartProxy?: (probe: NetworkProbeResult) => Promise<{ ok: boolean; message: string; skipped?: boolean }>;
  probe: () => Promise<NetworkProbeResult>;
}

export interface NetworkCleanupOutcome {
  ok: boolean;
  message: string;
  steps: NetworkCleanupStep[];
  probe: NetworkProbeResult;
}

const defaultRunner: CommandRunner = async (command, args) => {
  const { stdout, stderr } = await execFileAsync(command, args, { timeout: 8000, maxBuffer: 256 * 1024, windowsHide: true });
  return { stdout, stderr };
};

export async function flushDnsCache(platform: NodeJS.Platform, run: CommandRunner = defaultRunner): Promise<{ ok: boolean; detail?: string }> {
  try {
    if (platform === 'win32') {
      const { stdout } = await run('ipconfig.exe', ['/flushdns']);
      const line = stdout.split(/\r?\n/).find((item) => item.trim());
      return { ok: true, ...(line ? { detail: line.trim() } : {}) };
    }
    if (platform === 'darwin') {
      await run('dscacheutil', ['-flushcache']);
      return { ok: true, detail: '已刷新 DNS 缓存' };
    }
    await run('resolvectl', ['flush-caches']);
    return { ok: true, detail: '已刷新 DNS 缓存' };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * One-click network residue cleanup: DNS cache, CodexVault's own network state, and the proxy core process.
 * No system-wide stack reset (Winsock / TCP-IP) is performed.
 */
export async function runNetworkCleanup(deps: NetworkCleanupDeps): Promise<NetworkCleanupOutcome> {
  const env = deps.env ?? process.env;
  const steps: NetworkCleanupStep[] = [];

  if (env.CODEXVAULT_SKIP_DNS_FLUSH === '1') {
    steps.push({ key: 'dns', label: '刷新 DNS 缓存', ok: true, skipped: true, detail: '已跳过（测试模式）' });
  } else {
    const dns = await (deps.flushDns ?? (() => flushDnsCache(deps.platform)))().catch((err: unknown) => ({
      ok: false,
      detail: err instanceof Error ? err.message : String(err)
    }));
    steps.push({ key: 'dns', label: '刷新 DNS 缓存', ok: dns.ok, ...(dns.detail ? { detail: dns.detail } : {}) });
  }

  if (deps.resetAppState) {
    const reset = await deps.resetAppState().catch((err: unknown) => ({
      ok: false,
      detail: err instanceof Error ? err.message : String(err)
    }));
    steps.push({ key: 'app-state', label: '重置本应用网络状态', ok: reset.ok, ...(reset.detail ? { detail: reset.detail } : {}) });
  } else {
    steps.push({ key: 'app-state', label: '重置本应用网络状态', ok: true, skipped: true, detail: '无需处理' });
  }

  if (env.CODEXVAULT_DISABLE_PROXY_CONTROL === '1' || !deps.restartProxy) {
    steps.push({ key: 'proxy', label: '重新打开代理核心', ok: true, skipped: true, detail: '已禁用代理控制（测试模式）' });
  } else {
    const before = await deps.probe().catch(() => undefined);
    if (!before || !before.proxy.configured) {
      steps.push({ key: 'proxy', label: '重新打开代理核心', ok: true, skipped: true, detail: '系统未配置代理' });
    } else {
      const restarted = await deps.restartProxy(before).catch((err: unknown) => ({
        ok: false,
        message: err instanceof Error ? err.message : String(err)
      }));
      steps.push({ key: 'proxy', label: '重新打开代理核心', ok: restarted.ok, ...(restarted.message ? { detail: restarted.message } : {}) });
    }
  }

  const probe = await deps.probe();
  steps.push({ key: 'recheck', label: '重新检测网络', ok: true, detail: probe.title });

  const failed = steps.filter((step) => !step.skipped && !step.ok);
  const ok = failed.length === 0 && probe.severity !== 'danger';
  const summary = steps.map((step) => step.label + (step.skipped ? '（跳过）' : step.ok ? ' ✓' : ' ✗')).join(' · ');
  const message = ok
    ? '已清理网络残留，当前网络正常：' + summary
    : failed.length
      ? '部分清理步骤失败：' + summary
      : '已完成清理，但当前仍有问题：' + probe.title + '（' + summary + '）';
  return { ok, message, steps, probe };
}
