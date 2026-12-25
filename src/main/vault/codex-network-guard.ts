import type { CodexNetworkGuardEvent, NetworkCause, NetworkProbeResult, Settings } from '../../shared/types';

export interface CodexNetworkGuardOptions {
  /** Probe interval while the last result was healthy. */
  healthyIntervalMs?: number;
  /** Probe interval while the last result was not healthy. */
  intervalMs?: number;
  startupDelayMs?: number;
  /** Minimum time between two user-environment synchronisations. */
  envSyncIntervalMs?: number;
  /** Consecutive checks before acting on a persistent problem (debounces transient blips). */
  confirmTicks?: number;
  /** Reconnect failures older than this are ignored. */
  recentFailureMs?: number;
  /** Minimum time between two automatic Codex restarts. */
  cooldownMs?: number;
  /** After a repair, further reconnect loops within this window are treated as upstream flapping. */
  upstreamWindowMs?: number;
  proxyCooldownMs?: number;
  maxProxyRestartsPerHour?: number;
  dnsCooldownMs?: number;
  emitThrottleMs?: number;
  now?: () => Date;
  probe: () => Promise<NetworkProbeResult>;
  getSettings: () => Pick<Settings, 'autoRepairCodexNetwork' | 'autoRestartProxy' | 'codexGlobalProxyEnv'>;
  repairCodex: (probe: NetworkProbeResult) => Promise<{ message: string; envApplied?: boolean }>;
  restartProxy: (probe: NetworkProbeResult) => Promise<{ ok: boolean; message: string }>;
  flushDns: () => Promise<{ ok: boolean; message?: string }>;
  syncUserEnv: (probe: NetworkProbeResult, enabled: boolean) => Promise<{ changed: boolean; message?: string }>;
  /** When blocked, automatic restarts are skipped so active voice / Skydive sessions are never interrupted. */
  isRestartBlocked?: () => Promise<{ blocked: boolean; reason?: string }> | { blocked: boolean; reason?: string };
  onEvent?: (event: CodexNetworkGuardEvent) => void;
  onProbe?: (probe: NetworkProbeResult) => void;
}

const DEFAULT_INTERVAL_MS = 20_000;
const DEFAULT_HEALTHY_INTERVAL_MS = 60_000;
const DEFAULT_ENV_SYNC_INTERVAL_MS = 60_000;
const DEFAULT_STARTUP_DELAY_MS = 8_000;
const DEFAULT_CONFIRM_TICKS = 2;
const DEFAULT_RECENT_FAILURE_MS = 5 * 60_000;
const DEFAULT_COOLDOWN_MS = 5 * 60_000;
const DEFAULT_UPSTREAM_WINDOW_MS = 10 * 60_000;
const DEFAULT_PROXY_COOLDOWN_MS = 10 * 60_000;
const DEFAULT_MAX_PROXY_RESTARTS_PER_HOUR = 3;
const DEFAULT_DNS_COOLDOWN_MS = 10 * 60_000;
const DEFAULT_EMIT_THROTTLE_MS = 60_000;

/**
 * Self-adjusting network guard for Codex.
 * Each tick runs the layered probe, attributes the cause and picks the matching remedy:
 * - proxy down / proxy cannot reach the backend  -> restart the proxy core (when enabled),
 * - DNS failure                                  -> flush the DNS cache,
 * - proxy healthy but Codex keeps reconnecting    -> restart Codex with the proxy environment once,
 * - still reconnecting after a repair             -> report upstream flapping and stop restarting,
 * - user-level proxy environment variables        -> kept in sync with the detected system proxy.
 */
export class CodexNetworkGuard {
  private readonly options: CodexNetworkGuardOptions;
  private readonly now: () => Date;
  private timer: NodeJS.Timeout | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private lastEnvSyncAtMs = -Infinity;
  private lastEnvEnabled: boolean | null = null;
  private lastProbe: NetworkProbeResult | null = null;
  private lastCause: NetworkCause | null = null;
  private streak = 0;
  private upstreamStreak = 0;
  private failureNotified = false;
  private lastRepairAtMs = -Infinity;
  private ignoreBeforeMs = -Infinity;
  private lastProxyRestartAtMs = -Infinity;
  private proxyRestartTimes: number[] = [];
  private lastDnsFlushAtMs = -Infinity;
  private readonly lastEmitAt = new Map<string, number>();

  constructor(options: CodexNetworkGuardOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  private get intervalMs(): number {
    return this.options.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  private get healthyIntervalMs(): number {
    return this.options.healthyIntervalMs ?? DEFAULT_HEALTHY_INTERVAL_MS;
  }

  private get envSyncIntervalMs(): number {
    return this.options.envSyncIntervalMs ?? DEFAULT_ENV_SYNC_INTERVAL_MS;
  }

  private get startupDelayMs(): number {
    return this.options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS;
  }

  private get confirmTicks(): number {
    return this.options.confirmTicks ?? DEFAULT_CONFIRM_TICKS;
  }

  private get recentFailureMs(): number {
    return this.options.recentFailureMs ?? DEFAULT_RECENT_FAILURE_MS;
  }

  private get cooldownMs(): number {
    return this.options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  }

  private get upstreamWindowMs(): number {
    return this.options.upstreamWindowMs ?? DEFAULT_UPSTREAM_WINDOW_MS;
  }

  private get proxyCooldownMs(): number {
    return this.options.proxyCooldownMs ?? DEFAULT_PROXY_COOLDOWN_MS;
  }

  private get maxProxyRestartsPerHour(): number {
    return this.options.maxProxyRestartsPerHour ?? DEFAULT_MAX_PROXY_RESTARTS_PER_HOUR;
  }

  private get dnsCooldownMs(): number {
    return this.options.dnsCooldownMs ?? DEFAULT_DNS_COOLDOWN_MS;
  }

  private emit(event: CodexNetworkGuardEvent): void {
    try {
      this.options.onEvent?.(event);
    } catch {
      // Guard events must never break monitoring.
    }
  }

  private emitThrottled(key: string, event: CodexNetworkGuardEvent): void {
    const nowMs = this.now().getTime();
    const last = this.lastEmitAt.get(key);
    if (last !== undefined && nowMs - last < (this.options.emitThrottleMs ?? DEFAULT_EMIT_THROTTLE_MS)) return;
    this.lastEmitAt.set(key, nowMs);
    this.emit(event);
  }

  /** Called after a manual repair so stale reconnect log lines from before the restart cannot trigger another repair. */
  noteRepair(at: Date = this.now()): void {
    this.lastRepairAtMs = at.getTime();
    this.ignoreBeforeMs = this.lastRepairAtMs;
    this.streak = 0;
  }

  /** Clears cached probe state after a network cleanup without touching safety cooldowns. */
  reset(): void {
    this.lastProbe = null;
    this.lastEnvSyncAtMs = -Infinity;
    this.lastEnvEnabled = null;
    this.lastCause = null;
    this.streak = 0;
    this.upstreamStreak = 0;
    this.failureNotified = false;
    this.lastEmitAt.clear();
  }

  getLastProbe(): NetworkProbeResult | null {
    return this.lastProbe;
  }

  private async restartBlockReason(): Promise<string | undefined> {
    if (!this.options.isRestartBlocked) return undefined;
    try {
      const result = await this.options.isRestartBlocked();
      return result?.blocked ? result.reason ?? '检测到活跃的语音或 Skydive 会话' : undefined;
    } catch {
      return undefined;
    }
  }

  private nextDelay(): number {
    return this.lastProbe && this.lastProbe.severity === 'ok' ? this.healthyIntervalMs : this.intervalMs;
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick()
        .catch(() => undefined)
        .finally(() => this.scheduleNext(this.nextDelay()));
    }, delayMs);
    this.timer.unref?.();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.tick()
        .catch(() => undefined)
        .finally(() => this.scheduleNext(this.nextDelay()));
    }, this.startupDelayMs);
    this.startupTimer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.reset();
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.runTick();
    } catch {
      // Monitoring is best-effort; never surface as an app error.
    } finally {
      this.ticking = false;
    }
  }

  private canRestartProxy(nowMs: number): boolean {
    if (nowMs - this.lastProxyRestartAtMs < this.proxyCooldownMs) return false;
    const recent = this.proxyRestartTimes.filter((time) => nowMs - time < 60 * 60_000);
    return recent.length < this.maxProxyRestartsPerHour;
  }

  private recordProxyRestart(nowMs: number): void {
    this.lastProxyRestartAtMs = nowMs;
    this.proxyRestartTimes = [...this.proxyRestartTimes.filter((time) => nowMs - time < 60 * 60_000), nowMs];
  }

  private async restartProxy(probe: NetworkProbeResult, nowMs: number): Promise<void> {
    this.recordProxyRestart(nowMs);
    this.emit({ type: 'proxy-restarting', message: probe.title + '，正在重新打开代理…', ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}), probe });
    const result = await this.options.restartProxy(probe).catch((err: unknown) => ({
      ok: false,
      message: err instanceof Error ? err.message : '重新打开代理失败'
    }));
    this.emit({
      type: result.ok ? 'proxy-restarted' : 'proxy-restart-failed',
      message: result.message,
      ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}),
      probe
    });
  }

  private async runTick(): Promise<void> {
    const probe = await this.options.probe().catch(() => undefined);
    if (!probe) return;
    const nowMs = this.now().getTime();
    const settings = this.options.getSettings();
    this.lastProbe = probe;
    try {
      this.options.onProbe?.(probe);
    } catch {
      // Ignore listener errors.
    }

    const envEnabled = settings.codexGlobalProxyEnv;
    if (nowMs - this.lastEnvSyncAtMs >= this.envSyncIntervalMs || this.lastEnvEnabled !== envEnabled) {
      this.lastEnvSyncAtMs = nowMs;
      this.lastEnvEnabled = envEnabled;
      const envSync: { changed: boolean; message?: string } = await this.options
        .syncUserEnv(probe, envEnabled)
        .catch(() => ({ changed: false }));
      if (envSync.changed && envSync.message) {
        this.emit({ type: 'user-env-synced', message: envSync.message, probe });
      }
    }

    const previousCause = this.lastCause;
    this.lastCause = probe.cause;

    if (probe.cause === 'proxy-down') {
      this.streak = 0;
      this.upstreamStreak = 0;
      const blockedDown = await this.restartBlockReason();
      if (blockedDown) {
        this.emitThrottled('restart-blocked', {
          type: 'needs-repair',
          message: blockedDown + '，已暂停自动重启代理。',
          ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}),
          probe
        });
        return;
      }
      if (settings.autoRestartProxy && this.canRestartProxy(nowMs)) {
        await this.restartProxy(probe, nowMs);
      } else {
        this.emitThrottled('proxy-down', { type: 'proxy-down', message: probe.title + '：' + probe.detail, ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}), probe });
      }
      return;
    }

    if (probe.cause === 'proxy-upstream') {
      this.streak = 0;
      this.upstreamStreak += 1;
      const blockedUpstream = await this.restartBlockReason();
      if (blockedUpstream) {
        this.emitThrottled('restart-blocked', {
          type: 'needs-repair',
          message: blockedUpstream + '，已暂停自动重启代理。',
          ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}),
          probe
        });
        return;
      }
      if (settings.autoRestartProxy && this.upstreamStreak >= this.confirmTicks && this.canRestartProxy(nowMs)) {
        this.upstreamStreak = 0;
        await this.restartProxy(probe, nowMs);
      } else {
        this.emitThrottled('proxy-degraded', { type: 'proxy-degraded', message: probe.title + '：' + probe.detail, ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}), probe });
      }
      return;
    }

    if (probe.cause === 'dns') {
      this.streak = 0;
      this.upstreamStreak = 0;
      if (settings.autoRepairCodexNetwork && nowMs - this.lastDnsFlushAtMs >= this.dnsCooldownMs) {
        this.lastDnsFlushAtMs = nowMs;
        const flushed = await this.options.flushDns().catch((err: unknown) => ({
          ok: false,
          message: err instanceof Error ? err.message : '刷新 DNS 失败'
        }));
        this.emit({ type: 'dns-flushed', message: flushed.ok ? 'DNS 解析异常，已自动刷新 DNS 缓存。' : 'DNS 解析异常，自动刷新失败：' + (flushed.message ?? '未知错误'), probe });
      } else {
        this.emitThrottled('needs-repair', { type: 'needs-repair', message: probe.title + '，可在首页执行「清理网络残留」后重试。', probe });
      }
      return;
    }

    if (probe.cause === 'codex-reconnect') {
      this.upstreamStreak = 0;
      if (!probe.codex.running) {
        // Nothing to restart: Codex is not running, so stale reconnect logs must not trigger a repair.
        this.streak = 0;
        return;
      }
      const blockedRepair = await this.restartBlockReason();
      if (blockedRepair) {
        this.streak = 0;
        this.emitThrottled('restart-blocked', {
          type: 'needs-repair',
          message: blockedRepair + '，已暂停自动重启 Codex。',
          probe
        });
        return;
      }
      const lastMs = probe.codex.lastReconnectAt ? Date.parse(probe.codex.lastReconnectAt) : Number.NaN;
      const recent = Number.isFinite(lastMs) && nowMs - lastMs <= this.recentFailureMs;
      const fresh = Number.isFinite(lastMs) && lastMs > this.ignoreBeforeMs;
      if (!recent || !fresh || nowMs - this.lastRepairAtMs < this.cooldownMs) {
        this.streak = 0;
        return;
      }
      this.streak += 1;
      if (this.streak < this.confirmTicks) return;
      this.streak = 0;
      if (nowMs - this.lastRepairAtMs < this.upstreamWindowMs) {
        this.emitThrottled('upstream-flap', {
          type: 'upstream-flap',
          message: '已为 Codex 注入代理环境变量并重启后仍持续重连，判定为上游波动或 Codex 自身问题，暂不再自动重启。',
          probe
        });
        return;
      }
      if (!settings.autoRepairCodexNetwork) {
        if (!this.failureNotified) {
          this.failureNotified = true;
          this.emit({ type: 'needs-repair', message: 'Codex 仍在反复重连，点击「应用代理并重启 Codex」可修复', ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}), probe });
        }
        return;
      }
      this.failureNotified = false;
      const previousRepairAtMs = this.lastRepairAtMs;
      this.lastRepairAtMs = nowMs;
      this.ignoreBeforeMs = nowMs;
      try {
        const result = await this.options.repairCodex(probe);
        if (result.envApplied === false) {
          // The restart did not carry the proxy environment: the durable WebSocket still connects
          // directly, so this is a local injection failure, never "upstream flapping". Roll back the
          // repair timestamp so the next fresh reconnect wave can be repaired again.
          this.lastRepairAtMs = previousRepairAtMs;
          this.emit({
            type: 'needs-repair',
            message: '已重启 Codex，但未能注入代理环境变量，durable WebSocket 仍会直连；请检查代理与启动方式后重试。',
            ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}),
            probe
          });
          return;
        }
        this.emit({ type: 'auto-repaired', message: result.message, ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}), probe });
      } catch (err) {
        this.emit({
          type: 'needs-repair',
          message: err instanceof Error ? err.message : '自动修复 Codex 连接失败',
          ...(probe.proxy.url ? { proxyUrl: probe.proxy.url } : {}),
          probe
        });
      }
      return;
    }

    this.streak = 0;
    this.upstreamStreak = 0;
    if (probe.cause === 'no-proxy') {
      this.emitThrottled('proxy-down', { type: 'proxy-down', message: probe.title + '：' + probe.detail, probe });
      return;
    }
    if (probe.cause === 'upstream-flap') {
      this.emitThrottled('upstream-flap', { type: 'upstream-flap', message: probe.title + '：' + probe.detail, probe });
      return;
    }
    this.failureNotified = false;
    if (previousCause && previousCause !== probe.cause && previousCause !== 'healthy' && previousCause !== 'direct-ok') {
      this.emit({ type: 'recovered', message: probe.title + '：' + probe.detail, probe });
    }
  }
}
