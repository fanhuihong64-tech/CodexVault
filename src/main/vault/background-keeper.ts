import type { Settings } from '../../shared/types';

export interface BackgroundKeeperService {
  renewExpiringTokens(): Promise<unknown>;
  refreshSubscriptionStatuses(): Promise<unknown>;
}

export interface BackgroundKeeperStore {
  getSettings(): Settings;
}

export interface BackgroundKeeperOptions {
  service: BackgroundKeeperService;
  store: BackgroundKeeperStore;
  tickMs?: number;
  startupDelayMs?: number;
}

/**
 * Silent background maintenance loop: renews OAuth tokens before expiry and
 * refreshes subscription / renewal / cancellation status without user-facing notifications.
 */
export class BackgroundKeeper {
  private readonly service: BackgroundKeeperService;
  private readonly store: BackgroundKeeperStore;
  private readonly tickMs: number;
  private readonly startupDelayMs: number;
  private timer: NodeJS.Timeout | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(options: BackgroundKeeperOptions) {
    this.service = options.service;
    this.store = options.store;
    this.tickMs = options.tickMs ?? 10 * 60 * 1000;
    this.startupDelayMs = options.startupDelayMs ?? 15_000;
  }

  start(): void {
    this.stopped = false;
    this.restart();
  }

  restart(): void {
    this.clearTimers();
    const settings = this.store.getSettings();
    const needTokens = settings.autoRenewTokens !== false;
    const needSubscription = settings.autoCheckSubscription !== false;
    if (this.stopped || (!needTokens && !needSubscription)) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
    this.timer.unref?.();
    this.startupTimer = setTimeout(() => {
      void this.tick();
    }, this.startupDelayMs);
    this.startupTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
  }

  private clearTimers(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
  }

  /** Runs one maintenance pass; overlapping ticks are ignored and failures never escape. */
  async tick(): Promise<void> {
    if (this.running || this.stopped) return;
    const settings = this.store.getSettings();
    const runTokens = settings.autoRenewTokens !== false;
    const runSubscription = settings.autoCheckSubscription !== false;
    if (!runTokens && !runSubscription) return;
    this.running = true;
    try {
      if (runTokens) await this.service.renewExpiringTokens().catch(() => undefined);
      if (runSubscription) await this.service.refreshSubscriptionStatuses().catch(() => undefined);
    } finally {
      this.running = false;
    }
  }
}
