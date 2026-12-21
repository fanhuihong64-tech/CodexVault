import { execFile } from 'node:child_process';
import { promises as dns } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { promisify } from 'node:util';
import type { NetworkCause, NetworkProbeResult, NetworkProxyOwner, NetworkSeverity } from '../../shared/types';
import { checkTcpReachable, detectSystemProxy, normalizeHttpProxyUrl, proxyHostLabel, type DetectSystemProxyOptions, type SystemProxyInfo } from './codex-proxy';

const execFileAsync = promisify(execFile);

export const DEFAULT_CODEX_BACKEND_URL = 'https://codex-cloud-backend.chatgpt.com/';

export interface ProbeReconnectInfo {
  count: number;
  active: boolean;
  lastAt?: string;
  lastMessage?: string;
  lastConnectedAt?: string;
}

export interface NetworkProbeInput {
  proxyConfigured: boolean;
  proxyUrl?: string;
  listening: boolean;
  dnsOk: boolean;
  dnsError?: string;
  viaProxyOk: boolean;
  viaProxyError?: string;
  directOk: boolean;
  directError?: string;
  codexRunning: boolean;
  reconnect: ProbeReconnectInfo;
  target: string;
}

export interface NetworkClassification {
  cause: NetworkCause;
  severity: NetworkSeverity;
  title: string;
  detail: string;
  advice: string;
}

export interface HttpProbeResult {
  ok: boolean;
  status?: number;
  latencyMs: number;
  error?: string;
}

export type HttpProbe = (url: string, options: { proxyUrl?: string; timeoutMs: number }) => Promise<HttpProbeResult>;
export type DnsProbe = (host: string) => Promise<{ ok: boolean; addresses?: string[]; error?: string }>;
export type OwnerProbe = (port: number) => Promise<NetworkProxyOwner | undefined>;
export type Runner = (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

const defaultRunner: Runner = async (command, args) => {
  const { stdout, stderr } = await execFileAsync(command, args, { timeout: 8000, maxBuffer: 512 * 1024, windowsHide: true });
  return { stdout, stderr };
};

/** HTTP(S) reachability probe. Any HTTP response counts as reachable (401/404 still prove the TLS tunnel works). */
export const requestStatus: HttpProbe = (url, options) =>
  new Promise((resolve) => {
    const started = Date.now();
    const proxyUrl = normalizeHttpProxyUrl(options.proxyUrl);
    const plainHttp = /^http:/i.test(url);
    const proxyEnv = proxyUrl
      ? { HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl, NO_PROXY: '' }
      : { NO_PROXY: '*', HTTPS_PROXY: '', HTTP_PROXY: '' };
    const agent: http.Agent | https.Agent = plainHttp
      ? new http.Agent({ proxyEnv })
      : new https.Agent({ proxyEnv });
    let settled = false;
    const finish = (result: Omit<HttpProbeResult, 'latencyMs'>): void => {
      if (settled) return;
      settled = true;
      agent.destroy();
      resolve({ ...result, latencyMs: Date.now() - started });
    };
    const onResponse = (response: http.IncomingMessage): void => {
      response.resume();
      finish({ ok: true, ...(response.statusCode ? { status: response.statusCode } : {}) });
    };
    const request = plainHttp
      ? http.get(url, { agent: agent as http.Agent, timeout: options.timeoutMs }, onResponse)
      : https.get(url, { agent: agent as https.Agent, timeout: options.timeoutMs }, onResponse);
    request.on('timeout', () => {
      request.destroy(new Error('连接超时'));
    });
    request.on('error', (err: unknown) => {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
  });

export const lookupHost: DnsProbe = async (host) => {
  try {
    const entries = await dns.lookup(host, { all: true });
    const addresses = entries.map((entry) => entry.address);
    return addresses.length ? { ok: true, addresses } : { ok: false, error: '未解析到地址' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
};

export function parseProxyOwnerJson(text: string): NetworkProxyOwner | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as { pid?: unknown; name?: unknown; path?: unknown; commandLine?: unknown };
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
    if (!name) return undefined;
    const owner: NetworkProxyOwner = { name };
    if (typeof parsed.pid === 'number' && Number.isFinite(parsed.pid)) owner.pid = parsed.pid;
    if (typeof parsed.path === 'string' && parsed.path.trim()) owner.path = parsed.path.trim();
    if (typeof parsed.commandLine === 'string' && parsed.commandLine.trim()) owner.commandLine = parsed.commandLine.trim();
    return owner;
  } catch {
    return undefined;
  }
}

/** Parses `ps -o pid=,comm=,args= -p <pid>` output (macOS / Linux best effort). */
export function parsePsOwner(line: string): NetworkProxyOwner | undefined {
  const trimmed = line.trim();
  if (!trimmed) return undefined;
  const match = /^(\d+)\s+(\S+)\s*(.*)$/.exec(trimmed);
  if (!match) return undefined;
  const owner: NetworkProxyOwner = { pid: Number(match[1]), name: match[2] };
  if (match[2].startsWith('/')) owner.path = match[2];
  if (match[3]) owner.commandLine = (owner.path ?? match[2]) + ' ' + match[3];
  return owner;
}

function windowsOwnerScript(port: number): string {
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    '$c = Get-NetTCPConnection -LocalPort ' + port + " -State Listen | Select-Object -First 1",
    'if ($c) {',
    '  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"',
    '  if ($p) { @{ pid = $p.ProcessId; name = $p.Name; path = $p.ExecutablePath; commandLine = $p.CommandLine } | ConvertTo-Json -Compress }',
    '}'
  ].join('; ');
}

/** Finds the process that owns the proxy listening port (Windows: PowerShell CIM, POSIX: lsof + ps). */
export async function captureProxyOwner(
  port: number,
  options: { platform?: NodeJS.Platform; run?: Runner } = {}
): Promise<NetworkProxyOwner | undefined> {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? defaultRunner;
  try {
    if (platform === 'win32') {
      const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsOwnerScript(port)]);
      return parseProxyOwnerJson(stdout);
    }
    const { stdout } = await run('lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-t']);
    const pid = Number(stdout.split(/\s+/).find((item) => item.trim()) ?? '');
    if (!Number.isFinite(pid) || pid <= 0) return undefined;
    const ps = await run('ps', ['-o', 'pid=,comm=,args=', '-p', String(pid)]);
    return parsePsOwner(ps.stdout.split(/\r?\n/)[0] ?? '');
  } catch {
    return undefined;
  }
}

export function proxyPortOf(proxyUrl: string | undefined): number | undefined {
  const normalized = normalizeHttpProxyUrl(proxyUrl);
  if (!normalized) return undefined;
  try {
    const parsed = new URL(normalized);
    if (parsed.port) return Number(parsed.port);
    return parsed.protocol === 'https:' ? 443 : 80;
  } catch {
    return undefined;
  }
}

/** Pure attribution: turns layered probe facts into a cause, severity and human-readable conclusion. */
export function classifyNetwork(input: NetworkProbeInput): NetworkClassification {
  const host = input.proxyUrl ? proxyHostLabel(input.proxyUrl) : '';
  if (!input.proxyConfigured) {
    if (input.directOk) {
      return {
        cause: 'direct-ok',
        severity: 'ok',
        title: '直连可用',
        detail: '系统未配置 HTTP(S) 代理，Codex 后端 ' + input.target + ' 可直连访问。',
        advice: '无需处理。'
      };
    }
    return {
      cause: 'no-proxy',
      severity: 'danger',
      title: '未配置代理且直连不可用',
      detail: '系统没有可用的 HTTP(S) 代理，直连 ' + input.target + ' 失败' + (input.directError ? '（' + input.directError + '）' : '') + '。',
      advice: '请先启动 VPN/代理（如 FlClash），或检查本机网络。'
    };
  }
  if (!input.listening) {
    return {
      cause: 'proxy-down',
      severity: 'danger',
      title: '系统代理未启动',
      detail: '系统代理 ' + host + ' 当前没有进程监听。',
      advice: '可一键「重新打开代理」；开启自动重启代理后守护会自动拉起。'
    };
  }
  if (!input.dnsOk) {
    return {
      cause: 'dns',
      severity: 'warn',
      title: 'DNS 解析异常',
      detail: '无法解析 ' + input.target + (input.dnsError ? '（' + input.dnsError + '）' : '') + '。',
      advice: '可执行「清理网络残留」刷新 DNS 缓存后重试。'
    };
  }
  if (!input.viaProxyOk) {
    return {
      cause: 'proxy-upstream',
      severity: 'danger',
      title: '代理可达但连不上 Codex 后端',
      detail: '经代理 ' + host + ' 访问 ' + input.target + ' 失败' + (input.viaProxyError ? '（' + input.viaProxyError + '）' : '') + '。',
      advice: input.directOk
        ? '直连当前可用，可临时关闭系统代理后重试；也可「重新打开代理」或切换节点。'
        : '代理节点或分流规则可能异常，可「重新打开代理」或切换节点后重试。'
    };
  }
  if (input.codexRunning && input.reconnect.active) {
    return {
      cause: 'codex-reconnect',
      severity: 'warn',
      title: '代理链路正常，但 Codex 仍在重连',
      detail:
        '经代理访问 ' + input.target + ' 正常，但 Codex 日志仍有未恢复的重连记录' +
        (input.reconnect.lastMessage ? '（' + input.reconnect.lastMessage + '）' : '') +
        '。',
      advice: '多为 Codex 未带代理环境启动，可「应用代理并重启 Codex」；若重启后仍重连，则属于上游波动。'
    };
  }
  return {
    cause: 'healthy',
    severity: 'ok',
    title: '网络正常',
    detail: '代理 ' + host + ' 与 Codex 后端链路均可用' + (input.codexRunning ? '，Codex 连接稳定。' : '。'),
    advice: '无需处理。'
  };
}

export interface RunNetworkProbeOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  backendUrl?: string;
  timeoutMs?: number;
  /** 'none' simulates "no system proxy"; a URL forces the proxy to probe. */
  proxyOverride?: string;
  detectProxy?: (options: DetectSystemProxyOptions) => Promise<SystemProxyInfo | undefined>;
  checkTcp?: (url: string | undefined, timeoutMs: number) => Promise<boolean>;
  request?: HttpProbe;
  lookup?: DnsProbe;
  captureOwner?: OwnerProbe;
  codex: { running: boolean; reconnects: ProbeReconnectInfo };
  now?: () => Date;
}

export async function runNetworkProbe(options: RunNetworkProbeOptions): Promise<NetworkProbeResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const target = options.backendUrl?.trim() || DEFAULT_CODEX_BACKEND_URL;
  const timeoutMs = options.timeoutMs ?? 4000;
  const request = options.request ?? requestStatus;
  const lookup = options.lookup ?? lookupHost;
  const checkTcp = options.checkTcp ?? ((url, ms) => checkTcpReachable(url, ms));
  const captureOwner = options.captureOwner ?? ((port: number) => captureProxyOwner(port, { platform }));
  let host: string;
  try {
    host = new URL(target).hostname;
  } catch {
    host = target;
  }

  let proxy: SystemProxyInfo | undefined;
  const override = options.proxyOverride?.trim();
  if (override && override.toLowerCase() !== 'none') {
    const url = normalizeHttpProxyUrl(override);
    if (url) proxy = { url, source: 'override' };
  } else if (!override) {
    proxy = await (options.detectProxy ?? detectSystemProxy)({ env, platform }).catch(() => undefined);
  }

  const listening = proxy ? await checkTcp(proxy.url, 1500).catch(() => false) : false;
  let owner: NetworkProxyOwner | undefined;
  if (proxy && listening) {
    const port = proxyPortOf(proxy.url);
    if (port) owner = await captureOwner(port).catch(() => undefined);
  }

  const dnsPromise: Promise<{ ok: boolean; addresses?: string[]; error?: string }> = lookup(host).catch(() => ({
    ok: false,
    error: 'DNS 查询失败'
  }));
  const viaProxyPromise: Promise<HttpProbeResult> = proxy
    ? request(target, { proxyUrl: proxy.url, timeoutMs }).catch((err: unknown) => ({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err)
      }))
    : Promise.resolve<HttpProbeResult>({ ok: false, latencyMs: 0 });
  const [dnsResult, viaProxy] = await Promise.all([dnsPromise, viaProxyPromise]);
  // The direct probe is only needed when no proxy is configured or the proxy path failed.
  const directProbed = !proxy || !viaProxy.ok;
  const direct: HttpProbeResult = directProbed
    ? await request(target, { timeoutMs }).catch((err: unknown): HttpProbeResult => ({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err)
      }))
    : { ok: false, latencyMs: 0 };

  const classification = classifyNetwork({
    proxyConfigured: Boolean(proxy),
    ...(proxy ? { proxyUrl: proxy.url } : {}),
    listening,
    dnsOk: dnsResult.ok,
    ...(dnsResult.error ? { dnsError: dnsResult.error } : {}),
    viaProxyOk: proxy ? viaProxy.ok : false,
    ...(viaProxy.error ? { viaProxyError: viaProxy.error } : {}),
    directOk: direct.ok,
    ...(direct.error ? { directError: direct.error } : {}),
    codexRunning: options.codex.running,
    reconnect: options.codex.reconnects,
    target
  });

  const result: NetworkProbeResult = {
    checkedAt: (options.now ?? (() => new Date()))().toISOString(),
    cause: classification.cause,
    severity: classification.severity,
    title: classification.title,
    detail: classification.detail,
    advice: classification.advice,
    target,
    proxy: { configured: Boolean(proxy), listening, ...(proxy ? { url: proxy.url, source: proxy.source } : {}), ...(owner ? { owner } : {}) },
    dns: { ok: dnsResult.ok, ...(dnsResult.addresses ? { addresses: dnsResult.addresses } : {}), ...(dnsResult.error ? { error: dnsResult.error } : {}) },
    viaProxy: { ok: proxy ? viaProxy.ok : false, ...(viaProxy.status ? { status: viaProxy.status } : {}), ...(viaProxy.latencyMs ? { latencyMs: viaProxy.latencyMs } : {}), ...(viaProxy.error ? { error: viaProxy.error } : {}) },
    direct: {
      probed: directProbed,
      ok: direct.ok,
      ...(direct.status ? { status: direct.status } : {}),
      ...(direct.latencyMs ? { latencyMs: direct.latencyMs } : {}),
      ...(direct.error ? { error: direct.error } : {})
    },
    codex: {
      running: options.codex.running,
      reconnectCount: options.codex.reconnects.count,
      reconnectActive: options.codex.reconnects.active,
      ...(options.codex.reconnects.lastAt ? { lastReconnectAt: options.codex.reconnects.lastAt } : {}),
      ...(options.codex.reconnects.lastMessage ? { lastReconnectMessage: options.codex.reconnects.lastMessage } : {}),
      ...(options.codex.reconnects.lastConnectedAt ? { lastConnectedAt: options.codex.reconnects.lastConnectedAt } : {})
    }
  };
  return result;
}
