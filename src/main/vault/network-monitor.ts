import type { NetworkProxyStatus, NetworkStatus } from '../../shared/types';
import { proxyHostLabel } from './codex-proxy';

export const DEFAULT_NETWORK_PRIMARY_URL = 'https://chatgpt.com/cdn-cgi/trace';
export const DEFAULT_NETWORK_FALLBACK_URL = 'https://auth.openai.com/.well-known/openid-configuration';
const DEFAULT_INTERVAL_MS = 10_000;
const DEFAULT_TIMEOUT_MS = 5_000;
const PROBE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export type NetworkProbeFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface NetworkMonitorOptions {
  primaryUrl?: string;
  fallbackUrl?: string;
  intervalMs?: number;
  timeoutMs?: number;
  fetchImpl?: NetworkProbeFetch;
  /** Optional system-proxy state probe; used to explain offline results when the proxy itself is not running. */
  resolveProxy?: () => Promise<NetworkProxyStatus>;
  now?: () => Date;
  onUpdate?: (status: NetworkStatus) => void;
  /** Polling is skipped while this returns false (e.g. the main window is hidden to the tray). */
  shouldPoll?: () => boolean;
}

export interface NetworkTargets {
  primaryUrl: string;
  fallbackUrl: string;
}

export function resolveNetworkTargets(env: NodeJS.ProcessEnv = process.env): NetworkTargets {
  const primary = (env.CODEXVAULT_NETWORK_PRIMARY_URL ?? '').trim() || DEFAULT_NETWORK_PRIMARY_URL;
  const fallback = (env.CODEXVAULT_NETWORK_FALLBACK_URL ?? '').trim() || DEFAULT_NETWORK_FALLBACK_URL;
  return { primaryUrl: primary, fallbackUrl: fallback };
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 60);
  }
}

interface ProbeOutcome {
  reachable: boolean;
  latencyMs: number | null;
  httpStatus?: number;
  error?: string;
}

async function probeUrl(
  url: string,
  timeoutMs: number,
  fetchImpl: NetworkProbeFetch
): Promise<ProbeOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': PROBE_UA,
        Accept: '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Cache-Control': 'no-cache'
      }
    });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    // Drain small responses so the socket can be reused/closed cleanly; reachability only depends on status < 500.
    await response.arrayBuffer().catch(() => undefined);
    if (response.status >= 500) {
      return { reachable: false, latencyMs, httpStatus: response.status, error: 'HTTP ' + response.status };
    }
    return { reachable: true, latencyMs, httpStatus: response.status };
  } catch (err) {
    const aborted = err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
    return { reachable: false, latencyMs: null, error: aborted ? '连接超时' : '连接失败' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Live GPT/OpenAI connectivity monitor.
 * Probes the ChatGPT endpoint first; when unreachable it tries the OpenAI auth endpoint to distinguish
 * a partial outage (degraded) from a full disconnect (offline). Polling pauses while shouldPoll() is false.
 */
export class NetworkMonitor {
  private readonly primaryUrl: string;
  private readonly fallbackUrl: string;
  private readonly intervalMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: NetworkProbeFetch;
  private readonly resolveProxy?: () => Promise<NetworkProxyStatus>;
  private readonly now: () => Date;
  private readonly onUpdate?: (status: NetworkStatus) => void;
  private readonly shouldPoll?: () => boolean;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<NetworkStatus> | null = null;
  private status: NetworkStatus | null = null;

  constructor(options: NetworkMonitorOptions = {}) {
    const targets = resolveNetworkTargets();
    this.primaryUrl = options.primaryUrl ?? targets.primaryUrl;
    this.fallbackUrl = options.fallbackUrl ?? targets.fallbackUrl;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.resolveProxy = options.resolveProxy;
    this.now = options.now ?? (() => new Date());
    this.onUpdate = options.onUpdate;
    this.shouldPoll = options.shouldPoll;
  }

  getStatus(): NetworkStatus | null {
    return this.status;
  }

  /** Clears the cached status and failure counter (used by the one-click network cleanup). */
  reset(): void {
    this.status = null;
  }

  getTargets(): NetworkTargets {
    return { primaryUrl: this.primaryUrl, fallbackUrl: this.fallbackUrl };
  }

  checkNow(): Promise<NetworkStatus> {
    if (this.inFlight) return this.inFlight;
    const task = this.runCheck().finally(() => {
      if (this.inFlight === task) this.inFlight = null;
    });
    this.inFlight = task;
    return task;
  }

  private async runCheck(): Promise<NetworkStatus> {
    const checkedAt = this.now().toISOString();
    const primary = await probeUrl(this.primaryUrl, this.timeoutMs, this.fetchImpl);
    const previousFailures = this.status?.consecutiveFailures ?? 0;
    let status: NetworkStatus;
    if (primary.reachable) {
      status = {
        state: 'online',
        latencyMs: primary.latencyMs,
        checkedAt,
        target: hostLabel(this.primaryUrl),
        detail: 'ChatGPT 可达',
        consecutiveFailures: 0
      };
    } else {
      const fallback = await probeUrl(this.fallbackUrl, this.timeoutMs, this.fetchImpl);
      const proxy = await this.resolveProxy?.().catch(() => undefined);
      if (fallback.reachable) {
        status = {
          state: 'degraded',
          latencyMs: fallback.latencyMs,
          checkedAt,
          target: hostLabel(this.fallbackUrl),
          detail: 'ChatGPT 不可达，OpenAI 登录服务可达',
          consecutiveFailures: previousFailures + 1
        };
      } else {
        const proxyDown = !!proxy && proxy.configured && !proxy.reachable;
        const proxyReady = !!proxy && proxy.configured && proxy.reachable;
        let detail = primary.error ?? fallback.error ?? '无法连接 OpenAI';
        if (proxyDown) detail = '系统代理 ' + proxyHostLabel(proxy.url ?? '') + ' 未启动，请启动代理后重试';
        else if (proxyReady) detail = '代理 ' + proxyHostLabel(proxy.url ?? '') + ' 已启动，但仍无法连接 OpenAI';
        status = {
          state: 'offline',
          latencyMs: null,
          checkedAt,
          target: hostLabel(this.primaryUrl),
          detail,
          consecutiveFailures: previousFailures + 1
        };
      }
      if (proxy) status.proxy = proxy;
    }
    this.status = status;
    this.onUpdate?.(status);
    return status;
  }

  start(): void {
    if (this.timer) return;
    void this.checkNow().catch(() => undefined);
    this.timer = setInterval(() => {
      if (this.shouldPoll && !this.shouldPoll()) return;
      void this.checkNow().catch(() => undefined);
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
