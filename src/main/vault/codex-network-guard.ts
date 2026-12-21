import type { CodexReconnectSummary, Settings } from '../../shared/types';
import { proxyHostLabel } from './codex-proxy';

export interface ProxyProbeState {
  configured: boolean;
  url?: string;
  reachable: boolean;
}

export type CodexNetworkGuardEventType =
  | 'proxy-down'
  | 'proxy-recovered'
  | 'needs-repair'
  | 'auto-repaired';

export interface CodexNetworkGuardEvent {
  type: CodexNetworkGuardEventType;
  message: string;
  proxyUrl?: string;
}

export interface CodexNetworkGuardOptions {
  intervalMs?: number;
  startupDelayMs?: number;
  /** Consecutive checks with an active reconnect loop before repairing (debounces transient blips). */
  confirmTicks?: number;
  /** Reconnect failures older than this are ignored. */
  recentFailureMs?: number;
  cooldownMs?: number;
  now?: () => Date;
  resolveProxy: () => Promise<ProxyProbeState>;
  readReconnects: () => Promise<Pick<CodexReconnectSummary, 'active' | 'lastAt'>>;
  isCodexRunning: () => Promise<boolean>;
  getSettings: () => Pick<Settings, 'autoRepairCodexNetwork'>;
  repair: (info: { proxyUrl: string; reason: 'auto' }) => Promise<{ message: string }>;
  onEvent?: (event: CodexNetworkGuardEvent) => void;
}

const DEFAULT_INTERVAL_MS = 15_000;
const DEFAULT_STARTUP_DELAY_MS = 8_000;
const DEFAULT_CONFIRM_TICKS = 2;
const DEFAULT_RECENT_FAILURE_MS = 5 * 60_000;
const DEFAULT_COOLDOWN_MS = 5 * 60_000;

/**
 * Watches the system proxy endpoint and Codex reconnect telemetry.
 * - Reports when the system proxy (e.g. FlClash) is not running yet.
 * - Once the proxy is reachable, if Codex keeps logging new reconnect failures (for example because it was
 *   started without proxy variables), it restarts Codex through VaultService.repairCodexNetwork() so the
 *   proxy environment is injected. Opt-out via settings.autoRepairCodexNetwork.
 */
export class CodexNetworkGuard {
  private readonly intervalMs: number;
  private readonly startupDelayMs: number;
  private readonly confirmTicks: number;
  private readonly recentFailureMs: number;
  private readonly cooldownMs: number;
  private readonly now: () => Date;
  private readonly resolveProxy: CodexNetworkGuardOptions['resolveProxy'];
  private readonly readReconnects: CodexNetworkGuardOptions['readReconnects'];
  private readonly isCodexRunning: CodexNetworkGuardOptions['isCodexRunning'];
  private readonly getSettings: CodexNetworkGuardOptions['getSettings'];
  private readonly repair: CodexNetworkGuardOptions['repair'];
  private readonly onEvent?: CodexNetworkGuardOptions['onEvent'];
  private timer: NodeJS.Timeout | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private lastProxy: ProxyProbeState | null = null;
  private streak = 0;
  private failureNotified = false;
  private lastRepairAtMs = -Infinity;
  private ignoreBeforeMs = -Infinity;

  constructor(options: CodexNetworkGuardOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.startupDelayMs = options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS;
    this.confirmTicks = options.confirmTicks ?? DEFAULT_CONFIRM_TICKS;
    this.recentFailureMs = options.recentFailureMs ?? DEFAULT_RECENT_FAILURE_MS;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.now = options.now ?? (() => new Date());
    this.resolveProxy = options.resolveProxy;
    this.readReconnects = options.readReconnects;
    this.isCodexRunning = options.isCodexRunning;
    this.getSettings = options.getSettings;
    this.repair = options.repair;
    this.onEvent = options.onEvent;
  }

  private emit(event: CodexNetworkGuardEvent): void {
    try {
      this.onEvent?.(event);
    } catch {
      // Guard events must never break monitoring.
    }
  }

  /** Called after a manual repair so stale reconnect log lines from before the restart cannot trigger another repair. */
  noteRepair(at: Date = this.now()): void {
    this.lastRepairAtMs = at.getTime();
    this.ignoreBeforeMs = this.lastRepairAtMs;
    this.streak = 0;
  }

  start(): void {
    if (this.timer) return;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.tick().catch(() => undefined);
    }, this.startupDelayMs);
    this.startupTimer.unref?.();
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.lastProxy = null;
    this.streak = 0;
    this.failureNotified = false;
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

  private async runTick(): Promise<void> {
    const proxy = await this.resolveProxy().catch((): ProxyProbeState => ({ configured: false, reachable: false }));
    const nowMs = this.now().getTime();
    const prev = this.lastProxy;
    const nextState: ProxyProbeState = { configured: proxy.configured, reachable: proxy.reachable };
    if (proxy.url) nextState.url = proxy.url;
    this.lastProxy = nextState;

    if (!proxy.configured || !proxy.url) {
      this.streak = 0;
      return;
    }
    const host = proxyHostLabel(proxy.url);
    if (!proxy.reachable) {
      this.streak = 0;
      const transitioned = !prev || prev.configured !== proxy.configured || prev.reachable !== proxy.reachable || prev.url !== proxy.url;
      if (transitioned) {
        this.failureNotified = false;
        this.emit({
          type: 'proxy-down',
          message: '系统代理 ' + host + ' 未启动，请启动 FlClash/代理',
          proxyUrl: proxy.url
        });
      }
      return;
    }
    if (prev && prev.configured && !prev.reachable) {
      this.emit({ type: 'proxy-recovered', message: '系统代理 ' + host + ' 已恢复', proxyUrl: proxy.url });
    }

    const running = await this.isCodexRunning().catch(() => false);
    if (!running) {
      this.streak = 0;
      return;
    }
    const reconnects = await this.readReconnects().catch(() => undefined);
    if (!reconnects || !reconnects.active || !reconnects.lastAt) {
      this.streak = 0;
      this.failureNotified = false;
      return;
    }
    const lastMs = Date.parse(reconnects.lastAt);
    if (
      !Number.isFinite(lastMs) ||
      nowMs - lastMs > this.recentFailureMs ||
      lastMs <= this.ignoreBeforeMs ||
      nowMs - this.lastRepairAtMs < this.cooldownMs
    ) {
      this.streak = 0;
      return;
    }
    this.streak += 1;
    if (this.streak < this.confirmTicks) return;
    this.streak = 0;
    if (!this.getSettings().autoRepairCodexNetwork) {
      if (!this.failureNotified) {
        this.failureNotified = true;
        this.emit({
          type: 'needs-repair',
          message: 'Codex 仍在反复重连，点击「应用代理并重启 Codex」可修复',
          proxyUrl: proxy.url
        });
      }
      return;
    }
    this.failureNotified = false;
    this.lastRepairAtMs = nowMs;
    this.ignoreBeforeMs = nowMs;
    try {
      const result = await this.repair({ proxyUrl: proxy.url, reason: 'auto' });
      this.emit({ type: 'auto-repaired', message: result.message, proxyUrl: proxy.url });
    } catch (err) {
      this.emit({
        type: 'needs-repair',
        message: err instanceof Error ? err.message : '自动修复 Codex 连接失败',
        proxyUrl: proxy.url
      });
    }
  }
}
