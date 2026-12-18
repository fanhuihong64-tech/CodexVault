import { BrowserWindow, session as electronSession } from 'electron';
import { randomUUID } from 'node:crypto';
import type { CloudProgressEvent } from '../../shared/types';
import { hasLanzouSession, normalizeLanzouBaseUrl, type LanzouCookie } from './lanzou-client';
import { VaultValidationError } from './store';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HOST_SUFFIXES = [
  'woozooo.com',
  'lanzou.com',
  'lanzoui.com',
  'lanzoux.com',
  'lanzouw.com',
  'lanzouo.com',
  'lanzoup.com',
  'lanzouq.com',
  'lanrar.com'
];

export interface LanzouControllerOptions {
  baseUrl?: string;
  getParentWindow: () => BrowserWindow | null;
  onProgress?: (event: CloudProgressEvent) => void;
  loginTimeoutMs?: number;
  pollIntervalMs?: number;
}

interface LoginProbe {
  href: string;
  username: boolean;
  usernameValue: string;
  password: boolean;
  passwordLength: number;
  submit: boolean;
  verify: boolean;
  alert: string;
}

const PROBE_SCRIPT = [
  '(() => {',
  '  const visible = (el) => {',
  '    if (!el) return false;',
  '    const rect = el.getBoundingClientRect();',
  '    if (rect.width <= 0 || rect.height <= 0) return false;',
  '    const style = getComputedStyle(el);',
  '    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";',
  '  };',
  '  const attr = (el, n) => (el.getAttribute(n) || "").toLowerCase();',
  '  const inputs = Array.from(document.querySelectorAll("input")).filter(visible);',
  '  const username = inputs.find((i) => i.id === "username" || attr(i, "name") === "username" || /用户名|账号/.test(i.getAttribute("placeholder") || "")) || null;',
  '  const password = inputs.find((i) => i.type === "password" || i.id === "password") || null;',
  '  const submit = inputs.find((i) => i.type === "submit" || i.id === "s3") || Array.from(document.querySelectorAll("button[type=submit]")).find(visible) || null;',
  '  const verifyEls = Array.from(document.querySelectorAll("input[id*=verycode], input[id*=verify], input[name*=verycode], img[src*=code], img[src*=captcha], [class*=geetest], [class*=captcha], [class*=slider], [id*=captcha], [id*=verifycode]")).filter(visible);',
  '  const alert = Array.from(document.querySelectorAll("[role=alert], .alert, .error, .tips, .layui-layer-content")).filter(visible).map((el) => (el.textContent || "").trim()).filter((t) => t && t.length < 200).join(" | ").slice(0, 160);',
  '  return { href: location.href, username: Boolean(username), usernameValue: username ? String(username.value || "") : "", password: Boolean(password), passwordLength: password ? String(password.value || "").length : 0, submit: Boolean(submit), verify: verifyEls.length > 0, alert };',
  '})()'
].join('\n');

const CLICK_SCRIPT = [
  '(() => {',
  '  const visible = (el) => {',
  '    if (!el) return false;',
  '    const rect = el.getBoundingClientRect();',
  '    if (rect.width <= 0 || rect.height <= 0) return false;',
  '    const style = getComputedStyle(el);',
  '    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";',
  '  };',
  '  const buttons = Array.from(document.querySelectorAll("input[type=submit], button[type=submit], #s3")).filter(visible);',
  '  const target = buttons.find((el) => !el.disabled) || document.querySelector("#s3");',
  '  if (target) { target.click(); return true; }',
  '  const form = document.querySelector("form");',
  '  if (form && typeof form.requestSubmit === "function") { form.requestSubmit(); return true; }',
  '  return false;',
  '})()'
].join('\n');

function buildFillScript(username: string, password: string): string {
  return [
    '(() => {',
    '  const visible = (el) => {',
    '    if (!el) return false;',
    '    const rect = el.getBoundingClientRect();',
    '    if (rect.width <= 0 || rect.height <= 0) return false;',
    '    const style = getComputedStyle(el);',
    '    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";',
    '  };',
    '  const attr = (el, n) => (el.getAttribute(n) || "").toLowerCase();',
    '  const inputs = Array.from(document.querySelectorAll("input")).filter(visible);',
    '  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;',
    '  const fill = (el, value) => {',
    '    el.focus();',
    '    setter.call(el, value);',
    '    el.dispatchEvent(new Event("input", { bubbles: true }));',
    '    el.dispatchEvent(new Event("change", { bubbles: true }));',
    '  };',
    '  const usernameEl = inputs.find((i) => i.id === "username" || attr(i, "name") === "username" || /用户名|账号/.test(i.getAttribute("placeholder") || ""));',
    '  const passwordEl = inputs.find((i) => i.type === "password" || i.id === "password");',
    '  let filled = 0;',
    '  if (usernameEl) { fill(usernameEl, ' + JSON.stringify(username) + '); filled += 1; }',
    '  if (passwordEl) { fill(passwordEl, ' + JSON.stringify(password) + '); filled += 1; }',
    '  return filled;',
    '})()'
  ].join('\n');
}

async function runInPage<T>(win: BrowserWindow | null, script: string, fallback: T): Promise<T> {
  if (!win || win.isDestroyed()) return fallback;
  try {
    return (await win.webContents.executeJavaScript(script, true)) as T;
  } catch {
    return fallback;
  }
}

function wait(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * Drives the Lanzou login page inside a hidden Electron window (revealed only when verification or manual help is needed)
 * and also opens share pages once so their JS challenge cookies can be collected.
 */
export class LanzouController {
  private readonly baseUrl: string;
  private readonly getParentWindow: () => BrowserWindow | null;
  private readonly onProgress?: (event: CloudProgressEvent) => void;
  private readonly loginTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private active: { cancel: () => void } | null = null;

  constructor(options: LanzouControllerOptions) {
    this.baseUrl = normalizeLanzouBaseUrl(options.baseUrl);
    this.getParentWindow = options.getParentWindow;
    this.onProgress = options.onProgress;
    this.loginTimeoutMs = options.loginTimeoutMs ?? 300_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 450;
  }

  isBusy(): boolean {
    return this.active !== null;
  }

  cancel(): void {
    this.active?.cancel();
  }

  private emit(phase: string, message?: string): void {
    const event: CloudProgressEvent = { phase };
    if (message) event.message = message;
    this.onProgress?.(event);
  }

  /** Anonymous login: every attempt uses its own throwaway session and is purged afterwards. */
  private configureSession(ses: Electron.Session): void {
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', (event) => event.preventDefault());
    ses.setUserAgent(UA, 'zh-CN,zh;q=0.9,en;q=0.8');
  }

  private async purgeSession(partition: string): Promise<void> {
    try {
      const ses = electronSession.fromPartition(partition);
      await ses.clearStorageData();
      await ses.clearCache();
      await ses.clearAuthCache();
      await ses.closeAllConnections();
      await ses.clearData();
    } catch {
      // Memory-only partition; purge failures are ignored.
    }
  }

  private isAllowed(url: string): boolean {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      const base = new URL(this.baseUrl);
      if (parsed.origin === base.origin) return true;
      if (parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase();
      return HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith('.' + suffix));
    } catch {
      return false;
    }
  }

  private async readCookies(ses: Electron.Session): Promise<LanzouCookie[]> {
    const all = await ses.cookies.get({});
    const baseHost = new URL(this.baseUrl).hostname.toLowerCase();
    const result: LanzouCookie[] = [];
    for (const cookie of all) {
      const domain = (cookie.domain || '').toLowerCase();
      const bare = domain.replace(/^\./, '');
      const isBase = bare === baseHost;
      const isLanzouHost = HOST_SUFFIXES.some((suffix) => bare === suffix || bare.endsWith('.' + suffix));
      if (!isBase && !isLanzouHost) continue;
      result.push({ name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path });
    }
    return result;
  }

  login(username: string, password: string): Promise<LanzouCookie[]> {
    if (this.active) return Promise.reject(new VaultValidationError('已有蓝奏云连接正在进行。'));
    const user = (username ?? '').trim();
    if (!user) return Promise.reject(new VaultValidationError('请输入蓝奏云账号。'));
    if (!password) return Promise.reject(new VaultValidationError('请输入蓝奏云密码。'));
    return new Promise<LanzouCookie[]>((resolve, reject) => {
      let settled = false;
      let win: BrowserWindow | null = null;
      let pollTimer: NodeJS.Timeout | null = null;
      let overallTimer: NodeJS.Timeout | null = null;
      let revealed = false;
      let submitted = false;
      let submittedAt = 0;
      let manualShown = false;
      let verifyRevealed = false;
      let lastRevealMessage = '';
      const startedAt = Date.now();
      let cancel: () => void = () => undefined;
      const partition = 'codex-lanzou-' + randomUUID();
      const session = electronSession.fromPartition(partition);

      const finish = (cookies?: LanzouCookie[], err?: VaultValidationError): void => {
        if (settled) return;
        settled = true;
        if (pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        if (overallTimer) {
          clearTimeout(overallTimer);
          overallTimer = null;
        }
        if (this.active && this.active.cancel === cancel) this.active = null;
        const current = win;
        win = null;
        if (current && !current.isDestroyed()) {
          try {
            current.close();
          } catch {
            // Window may already be closing.
          }
        }
        void this.purgeSession(partition);
        if (err) {
          this.emit('failed', err.message);
          reject(err);
        } else {
          this.emit('done', '已连接蓝奏云');
          resolve(cookies ?? []);
        }
      };
      cancel = (): void => finish(undefined, new VaultValidationError('已取消蓝奏云登录。'));
      this.active = { cancel };

      const reveal = (message: string, phase: 'verify' | 'manual' = 'manual'): void => {
        if (settled || !win || win.isDestroyed()) return;
        const first = !revealed;
        const changed = message !== lastRevealMessage;
        // Only pull focus when the window is first revealed or the prompt actually changes,
        // so the user can interact with the verification page without it stealing focus every poll.
        if (!first && !changed) return;
        try {
          if (first) {
            revealed = true;
            win.setSkipTaskbar(false);
            win.show();
          }
          lastRevealMessage = message;
          win.focus();
          try {
            win.moveTop();
          } catch {
            // moveTop is best-effort on some Linux window managers.
          }
        } catch {
          // Ignore focus errors while the window is closing.
        }
        this.emit(phase, message);
      };

      void (async () => {
        this.configureSession(session);
        this.emit('launch', '正在连接蓝奏云');
        const parent = this.getParentWindow();
        const w = new BrowserWindow({
          width: 960,
          height: 720,
          minWidth: 720,
          minHeight: 520,
          parent: parent ?? undefined,
          show: false,
          skipTaskbar: true,
          title: '蓝奏云登录',
          autoHideMenuBar: true,
          backgroundColor: '#FFFFFF',
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            spellcheck: false,
            backgroundThrottling: false,
            partition
          }
        });
        win = w;
        w.setMenuBarVisibility(false);
        w.on('page-title-updated', (event) => event.preventDefault());
        w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        const guard = (details: Electron.Event<Electron.WebContentsWillNavigateEventParams>, ...rest: unknown[]): void => {
          const target = typeof details.url === 'string' && details.url ? details.url : typeof rest[0] === 'string' ? rest[0] : '';
          if (!this.isAllowed(target)) {
            details.preventDefault();
            finish(undefined, new VaultValidationError('蓝奏云登录跳转到了不受支持的地址。'));
          }
        };
        w.webContents.on('will-navigate', guard as never);
        w.webContents.on('will-redirect', guard as never);
        w.webContents.on('did-fail-load', (_event, errorCode, _desc, _url, isMainFrame) => {
          if (!isMainFrame || errorCode === -3 || settled) return;
          finish(undefined, new VaultValidationError('无法打开蓝奏云登录页，请检查网络。'));
        });
        w.on('closed', () => {
          if (!settled) finish(undefined, new VaultValidationError('已取消蓝奏云登录。'));
        });
        overallTimer = setTimeout(() => {
          finish(undefined, new VaultValidationError('蓝奏云登录超时，请重试。'));
        }, this.loginTimeoutMs);

        const tick = async (): Promise<void> => {
          if (settled || !win || win.isDestroyed()) return;
          const cookies = await this.readCookies(session).catch(() => [] as LanzouCookie[]);
          if (hasLanzouSession(cookies)) {
            finish(cookies);
            return;
          }
          const probe = await runInPage<LoginProbe | null>(win, PROBE_SCRIPT, null);
          if (!probe || settled) return;
          if (probe.verify) {
            if (!verifyRevealed) {
              verifyRevealed = true;
              reveal('请在登录窗口完成蓝奏云验证', 'verify');
            }
            return;
          }
          if (probe.alert) {
            if (!manualShown && (!submitted || Date.now() - submittedAt > 2500)) {
              manualShown = true;
              reveal('蓝奏云提示：' + probe.alert);
            }
            return;
          }
          if (probe.username && probe.password) {
            if (submitted) {
              if (Date.now() - submittedAt > 15_000 && !manualShown) {
                manualShown = true;
                reveal('请在登录窗口完成登录');
              }
              return;
            }
            await runInPage<number>(win, buildFillScript(user, password), 0);
            await wait(160);
            submitted = true;
            submittedAt = Date.now();
            await runInPage<boolean>(win, CLICK_SCRIPT, false);
            this.emit('submit', '正在登录蓝奏云');
            return;
          }
          if (Date.now() - startedAt > 12_000 && !manualShown) {
            manualShown = true;
            reveal('请在登录窗口完成登录');
          }
        };

        const schedule = (): void => {
          if (settled) return;
          pollTimer = setTimeout(() => {
            void tick()
              .catch(() => undefined)
              .finally(() => {
                if (!settled) schedule();
              });
          }, this.pollIntervalMs);
        };

        void w.loadURL(this.baseUrl + '/account.php?action=login').catch((err: unknown) => {
          const text = err instanceof Error ? err.message : String(err);
          if (!settled && !/ERR_ABORTED/i.test(text)) {
            finish(undefined, new VaultValidationError('无法打开蓝奏云登录页，请检查网络。'));
          }
        });
        schedule();
      })().catch((err: unknown) => {
        if (!settled) finish(undefined, err instanceof Error && err.message ? new VaultValidationError(err.message) : new VaultValidationError('蓝奏云登录失败。'));
      });
    });
  }

  /** Opens a share page or download jump page once in a hidden window so its JS challenge (acw_sc__v2) runs, then returns the cookies. */
  solveSharePage(url: string): Promise<LanzouCookie[]> {
    return new Promise<LanzouCookie[]>((resolve) => {
      let done = false;
      let w: BrowserWindow | null = null;
      let fallbackTimer: NodeJS.Timeout | null = null;
      let finishTimer: NodeJS.Timeout | null = null;
      let partition = '';
      let session: Electron.Session | null = null;
      const controller = this;

      function finish(cookies: LanzouCookie[]): void {
        if (done) return;
        done = true;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (finishTimer) clearTimeout(finishTimer);
        const current = w;
        w = null;
        if (current && !current.isDestroyed()) {
          try {
            current.close();
          } catch {
            // Ignore close failure.
          }
        }
        if (partition) void controller.purgeSession(partition);
        resolve(cookies);
      }

      async function doneWith(): Promise<void> {
        const cookies = session ? await controller.readCookies(session).catch(() => [] as LanzouCookie[]) : [];
        finish(cookies);
      }

      try {
        partition = 'codex-lanzou-share-' + randomUUID();
        session = electronSession.fromPartition(partition);
        this.configureSession(session);
        const parent = this.getParentWindow();
        const share = new BrowserWindow({
          width: 900,
          height: 680,
          parent: parent ?? undefined,
          show: false,
          skipTaskbar: true,
          title: '蓝奏云',
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            spellcheck: false,
            backgroundThrottling: false,
            partition
          }
        });
        w = share;
        share.on('page-title-updated', (event) => event.preventDefault());
        share.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        const guard = (details: Electron.Event<Electron.WebContentsWillNavigateEventParams>, ...rest: unknown[]): void => {
          const target = typeof details.url === 'string' && details.url ? details.url : typeof rest[0] === 'string' ? rest[0] : '';
          if (!this.isAllowed(target)) {
            details.preventDefault();
            // Keep cookies already set by the challenge page instead of discarding them.
            void doneWith();
          }
        };
        share.webContents.on('will-navigate', guard as never);
        share.webContents.on('will-redirect', guard as never);
        share.webContents.on('did-fail-load', (_event, errorCode, _desc, _url, isMainFrame) => {
          if (isMainFrame && errorCode !== -3) void doneWith();
        });
        share.webContents.on('did-finish-load', () => {
          if (finishTimer) clearTimeout(finishTimer);
          finishTimer = setTimeout(() => {
            void doneWith();
          }, 1800);
        });
        fallbackTimer = setTimeout(() => {
          void doneWith();
        }, 12_000);
        void share.loadURL(url).catch(() => finish([]));
      } catch {
        finish([]);
      }
    });
  }
}
