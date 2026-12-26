import { execFile } from 'node:child_process';
import { connect } from 'node:net';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface SystemProxyInfo {
  url: string;
  source: 'env' | 'windows' | 'macos' | 'override';
  /** Hosts / ranges the OS proxy already bypasses; preserved when CodexVault has to inject a proxy. */
  bypass?: string[];
}

export interface CodexLaunchConfig {
  env: NodeJS.ProcessEnv;
  applied: boolean;
  proxyUrl?: string;
  proxySource?: SystemProxyInfo['source'];
}

export interface DetectSystemProxyOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  regQuery?: () => Promise<string>;
  scutil?: () => Promise<string>;
}

/** Normalizes an HTTP(S) proxy address; SOCKS proxies are intentionally ignored (Node's proxyEnv only routes HTTP(S) proxies). */
export function normalizeHttpProxyUrl(raw?: string | null): string | undefined {
  const value = (raw ?? '').trim();
  if (!value) return undefined;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : 'http://' + value;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    if (!parsed.hostname) return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/** Parses the Windows ProxyServer value ("host:port" or "http=...;https=...;socks=..."). */
export function parseWindowsProxyServer(raw?: string | null): string | undefined {
  const value = (raw ?? '').trim();
  if (!value) return undefined;
  if (!value.includes('=')) return normalizeHttpProxyUrl(value);
  const entries = new Map<string, string>();
  for (const part of value.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    entries.set(part.slice(0, index).trim().toLowerCase(), part.slice(index + 1).trim());
  }
  for (const key of ['https', 'http']) {
    const found = normalizeHttpProxyUrl(entries.get(key));
    if (found) return found;
  }
  return undefined;
}

/** Parses the Windows ProxyOverride bypass list ("*zhihu.com;localhost;10.*;<local>"). */
export function parseWindowsProxyOverride(raw?: string | null): string[] {
  return (raw ?? '')
    .split(/[;,]/)
    .map((item) => item.trim())
    .filter((item) => item && item.toLowerCase() !== '<local>');
}

/** Parses `reg query ... "Internet Settings"` output; returns the proxy only when ProxyEnable is on. */
export function parseWindowsProxyRegistry(stdout: string): SystemProxyInfo | undefined {
  const enableMatch = /^\s*ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)\s*$/im.exec(stdout);
  if (!enableMatch) return undefined;
  if (parseInt(enableMatch[1], 16) === 0) return undefined;
  const serverMatch = /^\s*ProxyServer\s+REG_SZ\s+(.+?)\s*$/im.exec(stdout);
  const url = parseWindowsProxyServer(serverMatch?.[1]);
  if (!url) return undefined;
  const overrideMatch = /^\s*ProxyOverride\s+REG_SZ\s+(.+?)\s*$/im.exec(stdout);
  const bypass = parseWindowsProxyOverride(overrideMatch?.[1]);
  return { url, source: 'windows', ...(bypass.length ? { bypass } : {}) };
}

/** Parses macOS `scutil --proxy` output (HTTP/HTTPS proxies only). */
export function parseScutilProxy(stdout: string): SystemProxyInfo | undefined {
  const map = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9]+)\s*:\s*(.+?)\s*$/.exec(line);
    if (match) map.set(match[1], match[2]);
  }
  const pick = (proto: 'HTTPS' | 'HTTP'): string | undefined => {
    if (map.get(proto + 'Enable') !== '1') return undefined;
    const host = map.get(proto + 'Proxy');
    if (!host) return undefined;
    const port = map.get(proto + 'Port');
    return normalizeHttpProxyUrl(port ? host + ':' + port : host);
  };
  const url = pick('HTTPS') ?? pick('HTTP');
  return url ? { url, source: 'macos' } : undefined;
}

async function defaultWindowsRegistry(): Promise<string> {
  const { stdout } = await execFileAsync(
    'reg.exe',
    ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
    { timeout: 3000, maxBuffer: 256 * 1024, windowsHide: true }
  );
  return stdout;
}

async function defaultScutil(): Promise<string> {
  const { stdout } = await execFileAsync('scutil', ['--proxy'], { timeout: 3000, maxBuffer: 64 * 1024 });
  return stdout;
}

/**
 * Detects the HTTP(S) proxy that should carry Codex traffic: explicit proxy environment variables first,
 * then the Windows system proxy registry / macOS scutil system proxy.
 */
export async function detectSystemProxy(options: DetectSystemProxyOptions = {}): Promise<SystemProxyInfo | undefined> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  // On Windows the OS proxy registry is authoritative. CodexVault writes user-level proxy
  // variables itself, so preferring inherited process env would let a stale managed value
  // shadow later proxy changes (or survive after the system proxy was disabled).
  if (platform === 'win32') {
    try {
      const stdout = await (options.regQuery ?? defaultWindowsRegistry)();
      return parseWindowsProxyRegistry(stdout);
    } catch {
      // Registry unavailable: fall through to explicit environment variables.
    }
  }
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'] as const) {
    const url = normalizeHttpProxyUrl(env[key]);
    if (url) return { url, source: 'env' };
  }
  if (platform === 'darwin') {
    try {
      const stdout = await (options.scutil ?? defaultScutil)();
      return parseScutilProxy(stdout);
    } catch {
      // scutil unavailable: treat as no system proxy.
    }
  }
  return undefined;
}

/**
 * NO_PROXY for the Codex child process: keep localhost exceptions, add the usual loopback entries,
 * and drop wildcard / OpenAI entries so an inherited NO_PROXY cannot defeat the injected proxy.
 */
export function mergeCodexNoProxy(raw?: string | null, extra?: string[]): string {
  const parts: string[] = [];
  const push = (value: string): void => {
    if (!parts.some((item) => item.toLowerCase() === value.toLowerCase())) parts.push(value);
  };
  const keep = (value: string): boolean => {
    const lower = value.toLowerCase().replace(/^\./, '');
    return !(
      lower === '*' ||
      lower === '<local>' ||
      lower === 'chatgpt.com' ||
      lower.endsWith('.chatgpt.com') ||
      lower === 'openai.com' ||
      lower.endsWith('.openai.com')
    );
  };
  for (const item of (raw ?? '').split(',')) {
    const value = item.trim();
    if (value && keep(value)) push(value);
  }
  // Local-network bypasses from the OS proxy must survive, otherwise LAN / Skydive / local-executor traffic breaks.
  for (const item of extra ?? []) {
    const value = item.trim();
    if (value && keep(value)) push(value);
  }
  for (const required of ['localhost', '127.0.0.1', '::1']) push(required);
  return parts.join(',');
}

/**
 * Builds the environment for a Codex child process so its Node-based durable WebSocket
 * (wss://codex-cloud-backend.chatgpt.com) and Rust/Node children route through the system proxy.
 * Codex only enables proxy routing for that WebSocket when NODE_USE_ENV_PROXY=1 and HTTPS_PROXY is set.
 */
export function buildCodexLaunchEnv(
  baseEnv: NodeJS.ProcessEnv,
  proxyUrl?: string | null,
  options: { bypass?: string[] } = {}
): CodexLaunchConfig {
  const url = normalizeHttpProxyUrl(proxyUrl);
  if (!url) return { env: { ...baseEnv }, applied: false };
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  env.HTTPS_PROXY = url;
  env.https_proxy = url;
  env.HTTP_PROXY = url;
  env.http_proxy = url;
  env.NODE_USE_ENV_PROXY = '1';
  const noProxy = mergeCodexNoProxy(baseEnv.NO_PROXY ?? baseEnv.no_proxy, options.bypass);
  env.NO_PROXY = noProxy;
  env.no_proxy = noProxy;
  return { env, applied: true, proxyUrl: url };
}

export async function resolveCodexLaunchConfig(
  options: DetectSystemProxyOptions & { env: NodeJS.ProcessEnv }
): Promise<CodexLaunchConfig> {
  const info = await detectSystemProxy(options).catch(() => undefined);
  const config = buildCodexLaunchEnv(options.env, info?.url, info?.bypass ? { bypass: info.bypass } : {});
  if (config.proxyUrl && info) config.proxySource = info.source;
  return config;
}

/** TCP reachability check for a local/system proxy endpoint (returns true when a connection can be opened). */
export function checkTcpReachable(proxyUrl: string | undefined, timeoutMs = 1200): Promise<boolean> {
  const url = normalizeHttpProxyUrl(proxyUrl);
  if (!url) return Promise.resolve(false);
  let host: string;
  let port: number;
  try {
    const parsed = new URL(url);
    host = parsed.hostname;
    port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  } catch {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let settled = false;
    const socket = connect({ host, port });
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    timer.unref?.();
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export function proxyHostLabel(proxyUrl: string): string {
  try {
    return new URL(proxyUrl).host;
  } catch {
    return proxyUrl;
  }
}
