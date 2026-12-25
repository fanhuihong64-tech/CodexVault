import { BrowserWindow, session as electronSession } from 'electron';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  LoginPhase,
  LoginProgressEvent,
  LoginResult,
  LoginSecret,
  LoginStartInput,
  LoginStepKey
} from '../../shared/types';
import type { ParsedCredential, SecretPayload } from './credential';
import { OpenAIRequestError, type OpenAIClient } from './openai-client';
import type { VaultService } from './service';
import { VaultValidationError, type VaultStore } from './store';
import { generateTotp, parseTotpInput } from './totp';

const CALLBACK_PATH = '/auth/callback';
const CHROME_UA =
  process.platform === 'darwin'
    ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface LoginControllerOptions {
  client: OpenAIClient;
  service: VaultService;
  store: VaultStore;
  getParentWindow: () => BrowserWindow | null;
  onProgress?: (event: LoginProgressEvent) => void;
  now?: () => Date;
  redirectPort?: number;
  pollIntervalMs?: number;
  sessionTimeoutMs?: number;
}

interface PreparedLogin {
  login: LoginSecret;
  existingAccountId?: string;
  label?: string;
  note?: string;
}

interface ActiveLogin {
  sessionId: string;
  cancel: () => void;
}

interface ProbeResult {
  href: string;
  email: boolean;
  emailValue: string;
  password: boolean;
  passwordLength: number;
  otpCount: number;
  otpValueLength: number;
  submit: boolean;
  primary: boolean;
  hasForm: boolean;
  alerts: string;
  challenge: boolean;
  title: string;
}

type StepKind = 'email' | 'password' | 'totp' | 'consent';

const PROBE_SCRIPT = [
  '(() => {',
  '  const visible = (el) => {',
  '    if (!el) return false;',
  '    const rect = el.getBoundingClientRect();',
  '    if (rect.width <= 0 || rect.height <= 0) return false;',
  '    const style = getComputedStyle(el);',
  '    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";',
  '  };',
  '  const attr = (el, name) => (el.getAttribute(name) || "").toLowerCase();',
  '  const inputs = Array.from(document.querySelectorAll("input")).filter(visible);',
  '  const emailEl = inputs.find((el) => el.type === "email" || attr(el, "autocomplete") === "email" || attr(el, "name") === "email" || attr(el, "autocomplete") === "username") || null;',
  '  const passwordEl = inputs.find((el) => el.type === "password") || null;',
  '  const isOtp = (el) => {',
  '    if (el === emailEl || el === passwordEl) return false;',
  '    const ac = attr(el, "autocomplete");',
  '    const name = attr(el, "name");',
  '    const label = attr(el, "aria-label");',
  '    return ac === "one-time-code" || name === "code" || name === "otp" || /one-time|verification code|verify code|security code|验证码/.test(label) || (((el.inputMode || "").toLowerCase() === "numeric") && (el.maxLength === 6 || el.maxLength === 8 || el.maxLength === 1)) || (el.type === "text" && el.maxLength === 1);',
  '  };',
  '  const otpEls = inputs.filter(isOtp);',
  '  const buttons = Array.from(document.querySelectorAll("button, input[type=submit]")).filter(visible);',
  '  const enabled = buttons.filter((el) => !el.disabled && el.getAttribute("aria-disabled") !== "true");',
  '  const submitBtn = enabled.find((el) => (el.getAttribute("type") || "").toLowerCase() === "submit") || null;',
  '  const primaryBtn = enabled.find((el) => {',
  '    const text = ((el.textContent || el.value || "") + "").trim().toLowerCase();',
  '    if (/google|apple|microsoft|phone|passkey/.test(text)) return false;',
  '    return /^(continue|log in|login|sign in|next|verify|allow|authorize|approve|confirm|继续|登录|下一步|验证|授权|允许)/.test(text);',
  '  }) || null;',
  '  const alerts = Array.from(document.querySelectorAll("[role=alert], [aria-live=assertive], [data-error]")).filter(visible).map((el) => (el.textContent || "").trim()).filter((text) => text && text.length < 300).join(" | ").slice(0, 240);',
  '  const bodyText = (document.body && document.body.innerText ? document.body.innerText : "").slice(0, 3000);',
  '  const challengeEl = document.querySelector("iframe[src*=\\"challenges.cloudflare.com\\"], iframe[title*=\\"Cloudflare\\"], iframe[title*=\\"challenge\\"], iframe[src*=\\"arkoselabs\\"], iframe[src*=\\"funcaptcha\\"]");',
  '  const challenge = Boolean(challengeEl && visible(challengeEl)) || /verify you are human|just a moment|checking your browser|确认您是真人|验证您是人类|人机验证/i.test(bodyText);',
  '  return { href: location.href, email: Boolean(emailEl), emailValue: emailEl ? String(emailEl.value || "") : "", password: Boolean(passwordEl), passwordLength: passwordEl ? String(passwordEl.value || "").length : 0, otpCount: otpEls.length, otpValueLength: otpEls.reduce((total, el) => total + String(el.value || "").length, 0), submit: Boolean(submitBtn), primary: Boolean(primaryBtn), hasForm: Boolean(document.querySelector("form")), alerts, challenge, title: document.title };',
  '})()'
].join('\n');

const CLICK_SUBMIT_SCRIPT = [
  '(() => {',
  '  const visible = (el) => {',
  '    if (!el) return false;',
  '    const rect = el.getBoundingClientRect();',
  '    if (rect.width <= 0 || rect.height <= 0) return false;',
  '    const style = getComputedStyle(el);',
  '    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";',
  '  };',
  '  const buttons = Array.from(document.querySelectorAll("button, input[type=submit]")).filter(visible);',
  '  const enabled = buttons.filter((b) => !b.disabled && b.getAttribute("aria-disabled") !== "true");',
  '  const submit = enabled.find((b) => (b.getAttribute("type") || "").toLowerCase() === "submit") || null;',
  '  const primary = enabled.find((b) => {',
  '    const text = ((b.textContent || b.value || "") + "").trim().toLowerCase();',
  '    if (/google|apple|microsoft|phone|passkey/.test(text)) return false;',
  '    return /^(continue|log in|login|sign in|next|verify|allow|authorize|approve|confirm|继续|登录|下一步|验证|授权|允许)/.test(text);',
  '  }) || null;',
  '  const target = submit || primary;',
  '  if (target) { target.click(); return true; }',
  '  const form = document.querySelector("form");',
  '  if (form && typeof form.requestSubmit === "function") { form.requestSubmit(); return true; }',
  '  return false;',
  '})()'
].join('\n');

const FIELD_HELPERS = [
  '  const visible = (el) => {',
  '    if (!el) return false;',
  '    const rect = el.getBoundingClientRect();',
  '    if (rect.width <= 0 || rect.height <= 0) return false;',
  '    const style = getComputedStyle(el);',
  '    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";',
  '  };',
  '  const attr = (el, name) => (el.getAttribute(name) || "").toLowerCase();',
  '  const inputs = Array.from(document.querySelectorAll("input")).filter(visible);',
  '  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;',
  '  const fill = (el, value) => {',
  '    el.focus();',
  '    setter.call(el, value);',
  '    el.dispatchEvent(new Event("input", { bubbles: true }));',
  '    el.dispatchEvent(new Event("change", { bubbles: true }));',
  '  };'
];

function buildFillEmailScript(email: string): string {
  return [
    '(() => {',
    ...FIELD_HELPERS,
    '  const el = inputs.find((i) => i.type === "email" || attr(i, "autocomplete") === "email" || attr(i, "name") === "email" || attr(i, "autocomplete") === "username");',
    '  if (!el) return false;',
    '  fill(el, ' + JSON.stringify(email) + ');',
    '  return true;',
    '})()'
  ].join('\n');
}

function buildFillPasswordScript(password: string): string {
  return [
    '(() => {',
    ...FIELD_HELPERS,
    '  const el = inputs.find((i) => i.type === "password");',
    '  if (!el) return false;',
    '  fill(el, ' + JSON.stringify(password) + ');',
    '  return true;',
    '})()'
  ].join('\n');
}

function buildFillOtpScript(code: string): string {
  return [
    '(() => {',
    ...FIELD_HELPERS,
    '  const otp = inputs.filter((el) => {',
    '    if (el.type === "email" || el.type === "password") return false;',
    '    const ac = attr(el, "autocomplete");',
    '    const name = attr(el, "name");',
    '    const label = attr(el, "aria-label");',
    '    if (ac === "email" || ac === "username") return false;',
    '    return ac === "one-time-code" || name === "code" || name === "otp" || /one-time|verification code|verify code|security code|验证码/.test(label) || (((el.inputMode || "").toLowerCase() === "numeric") && (el.maxLength === 6 || el.maxLength === 8 || el.maxLength === 1)) || (el.type === "text" && el.maxLength === 1);',
    '  });',
    '  if (!otp.length) return 0;',
    '  const value = ' + JSON.stringify(code) + ';',
    '  if (otp.length === 1) {',
    '    fill(otp[0], value);',
    '    return 1;',
    '  }',
    '  const count = Math.min(otp.length, value.length);',
    '  for (let i = 0; i < count; i += 1) {',
    '    fill(otp[i], value.charAt(i));',
    '  }',
    '  return count;',
    '})()'
  ].join('\n');
}

function htmlPage(title: string, body: string): string {
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' +
    title +
    '</title><style>html,body{margin:0;height:100%;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f4f5f7;color:#1c2430}body{display:grid;place-items:center}main{text-align:center;padding:24px}h3{margin:0 0 8px;font-size:18px}p{margin:0;color:#5c6676;font-size:13px}</style></head><body><main><h3>' +
    title +
    '</h3><p>' +
    body +
    '</p></main></body></html>'
  );
}

function respondHtml(res: ServerResponse, status: number, title: string, body: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(htmlPage(title, body));
}

export class LoginController {
  private readonly client: OpenAIClient;
  private readonly service: VaultService;
  private readonly store: VaultStore;
  private readonly getParentWindow: () => BrowserWindow | null;
  private readonly onProgress?: (event: LoginProgressEvent) => void;
  private readonly now: () => Date;
  private readonly redirectPort: number;
  private readonly pollIntervalMs: number;
  private readonly sessionTimeoutMs: number;
  private active: ActiveLogin | null = null;

  constructor(options: LoginControllerOptions) {
    this.client = options.client;
    this.service = options.service;
    this.store = options.store;
    this.getParentWindow = options.getParentWindow;
    this.onProgress = options.onProgress;
    this.now = options.now ?? (() => new Date());
    this.redirectPort = options.redirectPort ?? 1455;
    this.pollIntervalMs = options.pollIntervalMs ?? 450;
    this.sessionTimeoutMs = options.sessionTimeoutMs ?? 10 * 60_000;
  }

  isBusy(): boolean {
    return this.active !== null;
  }

  cancel(): void {
    this.active?.cancel();
  }

  async start(input: LoginStartInput): Promise<LoginResult> {
    if (this.active) throw new VaultValidationError('已有登录流程正在进行，请先完成或取消。');
    const prep = this.prepare(input);
    const sessionId = randomUUID();
    return this.run(sessionId, prep);
  }

  /**
   * Background silent re-login used when a stored account's refresh token is no longer valid.
   * The login window stays hidden; if a human step (CAPTCHA / prompt / error) would be required,
   * the attempt is cancelled quietly and false is returned instead of showing a window.
   */
  async reloginSilently(accountId: string): Promise<boolean> {
    if (this.active) return false;
    let prep: PreparedLogin;
    try {
      prep = this.prepare({ kind: 'relogin', accountId });
    } catch {
      return false;
    }
    if (!prep.existingAccountId) return false;
    try {
      await this.run(randomUUID(), prep, { silent: true });
      return true;
    } catch {
      return false;
    }
  }

  private prepare(input: LoginStartInput): PreparedLogin {
    if (!input || typeof input !== 'object') throw new VaultValidationError('登录请求无效。');
    if (input.kind === 'add') {
      const email = typeof input.email === 'string' ? input.email.trim() : '';
      const password = typeof input.password === 'string' ? input.password : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        throw new VaultValidationError('请输入有效的邮箱地址。');
      }
      if (!password) throw new VaultValidationError('请输入密码。');
      if (password.length > 1024) throw new VaultValidationError('密码过长。');
      const login: LoginSecret = { email, password, addedAt: this.now().toISOString() };
      if (typeof input.totpSecret === 'string' && input.totpSecret.trim()) this.applyTotp(login, input.totpSecret);
      const label = typeof input.label === 'string' ? input.label.replace(/\s+/g, ' ').trim() : '';
      const note = typeof input.note === 'string' ? input.note.trim() : '';
      if (label.length > 60) throw new VaultValidationError('账户名称不能超过 60 个字符。');
      if (note.length > 500) throw new VaultValidationError('备注不能超过 500 个字符。');
      const prep: PreparedLogin = { login };
      if (label) prep.label = label;
      if (note) prep.note = note;
      return prep;
    }
    if (input.kind === 'relogin') {
      if (typeof input.accountId !== 'string' || !input.accountId) throw new VaultValidationError('账户无效。');
      const account = this.store.getAccount(input.accountId);
      if (!account) throw new VaultValidationError('账户不存在或已被移除。');
      if (account.authMode !== 'oauth') throw new VaultValidationError('该账户不支持账号登录。');
      let saved: SecretPayload;
      try {
        saved = this.store.decryptSecret(account);
      } catch (err) {
        throw new VaultValidationError(err instanceof Error ? err.message : '凭证无法解密。');
      }
      if (!saved.login) throw new VaultValidationError('该账户没有保存登录信息。');
      const login: LoginSecret = { ...saved.login };
      if (typeof input.password === 'string' && input.password) {
        if (input.password.length > 1024) throw new VaultValidationError('密码过长。');
        login.password = input.password;
      }
      if (typeof input.totpSecret === 'string' && input.totpSecret.trim()) this.applyTotp(login, input.totpSecret);
      return { login, existingAccountId: account.id };
    }
    throw new VaultValidationError('不支持的登录方式。');
  }

  private applyTotp(login: LoginSecret, raw: string): void {
    let parsed;
    try {
      parsed = parseTotpInput(raw);
    } catch (err) {
      throw new VaultValidationError(err instanceof Error ? err.message : '2FA 密钥无效。');
    }
    login.totpSecret = parsed.secret;
    login.totpDigits = parsed.digits;
    login.totpPeriod = parsed.period;
    login.totpAlgorithm = parsed.algorithm;
  }

  /** Applies the anonymous-login policy to one throwaway session. */
  private configureSession(ses: Electron.Session): void {
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', (event) => event.preventDefault());
    ses.setUserAgent(CHROME_UA, 'zh-CN,zh;q=0.9,en;q=0.8');
  }

  /** Clears every trace (cookies, storage, caches, auth cache, sockets) of a throwaway login session. */
  private async purgeSession(partition: string): Promise<void> {
    try {
      const ses = electronSession.fromPartition(partition);
      await ses.clearStorageData();
      await ses.clearCache();
      await ses.clearAuthCache();
      await ses.closeAllConnections();
      await ses.clearData();
    } catch {
      // Purging is best effort; the partition is memory-only and never persisted.
    }
  }

  private isAllowedNavigation(targetUrl: string, authorizeUrl: string, redirectUri: string): boolean {
    try {
      const target = new URL(targetUrl);
      const auth = new URL(authorizeUrl);
      const callback = new URL(redirectUri);
      if (target.origin === callback.origin && target.pathname === callback.pathname) return true;
      if (target.protocol !== 'https:') return target.origin === auth.origin;
      const host = target.hostname.toLowerCase();
      return (
        host === auth.hostname.toLowerCase() ||
        host === 'openai.com' ||
        host.endsWith('.openai.com') ||
        host === 'chatgpt.com' ||
        host.endsWith('.chatgpt.com')
      );
    } catch {
      return false;
    }
  }

  private describeLoginError(err: unknown): VaultValidationError {
    if (err instanceof VaultValidationError) return err;
    if (err instanceof OpenAIRequestError) {
      if (err.code === 'auth') return new VaultValidationError('授权已失效或登录未完成，请重试。');
      if (err.code === 'network' || err.code === 'timeout') {
        return new VaultValidationError('无法连接 OpenAI，请检查网络或系统代理后重试。');
      }
      return new VaultValidationError('获取登录凭证失败，请稍后重试。');
    }
    const message = err instanceof Error ? err.message : '';
    return new VaultValidationError(message ? '登录失败：' + message.slice(0, 140) : '登录失败，请重试。');
  }

  private run(sessionId: string, prep: PreparedLogin, runOptions: { silent?: boolean } = {}): Promise<LoginResult> {
    return new Promise<LoginResult>((resolve, reject) => {
      const silent = runOptions.silent === true;
      let settled = false;
      let win: BrowserWindow | null = null;
      let server: http.Server | null = null;
      let pollTimer: NodeJS.Timeout | null = null;
      let overallTimer: NodeJS.Timeout | null = null;
      let phase: LoginPhase | '' = '';
      let message = '';
      // Anonymous login: a fresh memory-only partition per attempt, purged after the window closes.
      const partition = 'codex-login-' + randomUUID();

      const emit = (nextPhase: LoginPhase, nextMessage?: string, nextStep?: LoginStepKey): void => {
        if (settled) return;
        if (nextPhase === phase && (nextMessage ?? '') === message) return;
        phase = nextPhase;
        message = nextMessage ?? '';
        const event: LoginProgressEvent = { sessionId, phase: nextPhase };
        if (nextMessage) event.message = nextMessage;
        if (nextStep) event.step = nextStep;
        if (!silent) this.onProgress?.(event);
      };

      const stopTimers = (): void => {
        if (pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        if (overallTimer) {
          clearTimeout(overallTimer);
          overallTimer = null;
        }
      };

      const settle = (ok: boolean, value: LoginResult | Error): void => {
        if (settled) return;
        settled = true;
        stopTimers();
        if (this.active?.sessionId === sessionId) this.active = null;
        const currentWin = win;
        win = null;
        if (currentWin && !currentWin.isDestroyed()) {
          try {
            currentWin.close();
          } catch {
            // Window may already be closing.
          }
        }
        void this.purgeSession(partition);
        const currentServer = server;
        server = null;
        if (currentServer) {
          try {
            currentServer.close();
            currentServer.closeAllConnections?.();
          } catch {
            // Server already closed.
          }
        }
        if (ok) resolve(value as LoginResult);
        else reject(value as Error);
      };

      const cancelWith = (err: VaultValidationError, nextPhase: LoginPhase = 'failed'): void => {
        if (settled) return;
        emit(nextPhase, err.message);
        settle(false, err);
      };

      this.active = {
        sessionId,
        cancel: () => cancelWith(new VaultValidationError('已取消登录。'), 'cancelled')
      };

      const codeVerifier = randomBytes(32).toString('base64url');
      const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
      const state = randomBytes(16).toString('hex');
      const redirectUri = 'http://localhost:' + this.redirectPort + CALLBACK_PATH;
      const authorizeUrl = this.client.buildAuthorizeUrl({ redirectUri, codeChallenge, state });
      let codeHandled = false;

      const completeWithCode = async (code: string): Promise<void> => {
        if (codeHandled || settled) return;
        codeHandled = true;
        if (pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        emit('exchange', '正在获取登录凭证', 'exchange');
        try {
          const tokens = await this.client.exchangeAuthorizationCode({ code, codeVerifier, redirectUri });
          if (settled) return;
          emit('saving', '正在同步账户', 'exchange');
          const payload: SecretPayload = { accessToken: tokens.accessToken };
          if (tokens.refreshToken) payload.refreshToken = tokens.refreshToken;
          if (tokens.idToken) payload.idToken = tokens.idToken;
          const parsed: ParsedCredential = { payload, authMode: 'oauth', lastRefresh: this.now().toISOString() };
          const login: LoginSecret = { ...prep.login };
          if (!login.addedAt) login.addedAt = this.now().toISOString();
          const added = await this.service.completeLogin({
            parsed,
            login,
            existingAccountId: prep.existingAccountId,
            label: prep.label,
            note: prep.note
          });
          if (settled) return;
          emit('done', added.action === 'updated' ? '已重新登录' : '登录完成', 'exchange');
          const result: LoginResult = { snapshot: added.snapshot, accountId: added.accountId, action: added.action };
          if (added.refreshError) result.refreshError = added.refreshError;
          settle(true, result);
        } catch (err) {
          if (settled) return;
          cancelWith(this.describeLoginError(err));
        }
      };

      const handleRequest = (req: IncomingMessage, res: ServerResponse): void => {
        let url: URL;
        try {
          url = new URL(req.url ?? '/', 'http://localhost:' + this.redirectPort);
        } catch {
          res.writeHead(400);
          res.end();
          return;
        }
        if (url.pathname === '/favicon.ico') {
          res.writeHead(204);
          res.end();
          return;
        }
        if (url.pathname !== CALLBACK_PATH) {
          respondHtml(res, 404, '未找到', '请返回 CodexVault。');
          return;
        }
        if ((url.searchParams.get('state') ?? '') !== state) {
          respondHtml(res, 400, '登录校验失败', '请返回 CodexVault 重新登录。');
          return;
        }
        const errorParam = url.searchParams.get('error');
        if (errorParam) {
          respondHtml(res, 200, '登录未完成', '可以关闭此窗口并返回 CodexVault。');
          if (errorParam === 'access_denied') cancelWith(new VaultValidationError('已取消登录。'), 'cancelled');
          else {
            const detail = (url.searchParams.get('error_description') ?? errorParam).slice(0, 120);
            cancelWith(new VaultValidationError('授权失败：' + detail));
          }
          return;
        }
        const code = url.searchParams.get('code');
        if (!code) {
          respondHtml(res, 400, '缺少授权码', '请返回 CodexVault 重新登录。');
          return;
        }
        respondHtml(res, 200, '登录完成', '可以关闭此窗口并返回 CodexVault。');
        void completeWithCode(code);
      };

      const startup = async (): Promise<void> => {
        emit('launch', '正在打开登录页', 'launch');
        server = http.createServer((req, res) => handleRequest(req, res));
        try {
          await new Promise<void>((resolveListen, rejectListen) => {
            const srv = server as http.Server;
            srv.once('error', (err: NodeJS.ErrnoException) => {
              if (err.code === 'EADDRINUSE') {
                rejectListen(
                  new VaultValidationError('本地回调端口 ' + this.redirectPort + ' 被占用，请关闭正在运行的 Codex 登录后重试。')
                );
              } else {
                rejectListen(new VaultValidationError('无法启动本地登录回调服务。'));
              }
            });
            srv.listen(this.redirectPort, () => resolveListen());
          });
        } catch (err) {
          cancelWith(err instanceof VaultValidationError ? err : new VaultValidationError('无法启动本地登录回调服务。'));
          return;
        }
        if (settled) return;

        const loginSession = electronSession.fromPartition(partition);
        this.configureSession(loginSession);
        const parent = this.getParentWindow();
        const loginWin = new BrowserWindow({
          width: 520,
          height: 760,
          minWidth: 420,
          minHeight: 600,
          parent: parent ?? undefined,
          show: false,
          skipTaskbar: true,
          title: 'Codex 登录',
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
        win = loginWin;
        loginWin.setMenuBarVisibility(false);
        loginWin.on('page-title-updated', (event) => event.preventDefault());
        loginWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

        const guard = (details: Electron.Event<Electron.WebContentsWillNavigateEventParams>, ...rest: unknown[]): void => {
          const targetUrl = typeof details.url === 'string' && details.url ? details.url : typeof rest[0] === 'string' ? rest[0] : '';
          if (!this.isAllowedNavigation(targetUrl, authorizeUrl, redirectUri)) {
            details.preventDefault();
            cancelWith(new VaultValidationError('登录流程跳转到了不受支持的地址，已中止。'));
          }
        };
        loginWin.webContents.on('will-navigate', guard as never);
        loginWin.webContents.on('will-redirect', guard as never);
        loginWin.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, _validatedUrl, isMainFrame) => {
          if (!isMainFrame || errorCode === -3 || settled) return;
          cancelWith(new VaultValidationError('登录页加载失败，请检查网络后重试。'));
        });
        loginWin.on('closed', () => {
          if (!settled) cancelWith(new VaultValidationError('已取消登录。'), 'cancelled');
        });

        overallTimer = setTimeout(() => {
          cancelWith(new VaultValidationError('登录超时，请重试。'));
        }, silent ? Math.min(this.sessionTimeoutMs, 120_000) : this.sessionTimeoutMs);

        const submitted = new Set<string>();
        const blocked = new Set<string>();
        let pending: { kind: StepKind; key: string; at: number } | null = null;
        let lastAlert = '';
        let lastChallenge = false;
        let submittingUntil = 0;
        let windowRevealed = false;
        let waitingRevealed = false;
        const startedAt = Date.now();

        // The login window stays hidden during automatic sign-in; reveal it only when a human is needed.
        const revealWindow = (): void => {
          if (silent) {
            cancelWith(new VaultValidationError('自动登录需要人工验证，已跳过。'));
            return;
          }
          if (windowRevealed || settled || !win || win.isDestroyed()) return;
          windowRevealed = true;
          try {
            win.show();
            win.focus();
          } catch {
            // Window may already be closing.
          }
        };
        const needManual = (nextPhase: 'manual' | 'challenge', text: string, step?: LoginStepKey): void => {
          revealWindow();
          emit(nextPhase, text, step);
        };

        const wait = (ms: number): Promise<void> => new Promise<void>((resolveWait) => setTimeout(resolveWait, ms));

        const runInPage = async <T,>(script: string, fallback: T): Promise<T> => {
          if (!win || win.isDestroyed()) return fallback;
          try {
            return (await win.webContents.executeJavaScript(script, true)) as T;
          } catch {
            return fallback;
          }
        };

        const tick = async (): Promise<void> => {
          if (settled || !win || win.isDestroyed()) return;
          const nowMs = Date.now();
          if (nowMs < submittingUntil) return;
          const probe = await runInPage<ProbeResult | null>(PROBE_SCRIPT, null);
          if (!probe || settled) return;
          const base = probe.href.split('#')[0] || probe.href;

          if (probe.challenge) {
            if (!lastChallenge) {
              lastChallenge = true;
              needManual('challenge', '请在登录窗口完成人机验证');
            }
            return;
          }
          lastChallenge = false;

          if (!probe.alerts) lastAlert = '';

          let kind: StepKind | 'wait' = 'wait';
          if (probe.password) kind = 'password';
          else if (probe.otpCount > 0) kind = 'totp';
          else if (probe.email) kind = 'email';
          else if ((probe.submit || probe.primary) && probe.hasForm) kind = 'consent';

          if (probe.alerts && probe.alerts !== lastAlert) {
            lastAlert = probe.alerts;
            const alertText = '登录页提示：' + probe.alerts.slice(0, 100);
            if (pending) {
              blocked.add(pending.key);
              const alertStep = pending.kind;
              pending = null;
              needManual('manual', alertText, alertStep);
            } else {
              needManual('manual', alertText);
            }
            return;
          }

          if (pending) {
            if (pending.kind !== kind) {
              pending = null;
            } else if (Date.now() - pending.at >= 12_000) {
              blocked.add(pending.key);
              const pendingStep = pending.kind;
              pending = null;
              needManual('manual', '登录页响应超时，请在窗口中完成操作', pendingStep);
              return;
            } else {
              return;
            }
          }

          if (kind === 'wait') {
            if (!waitingRevealed && Date.now() - startedAt > 15_000) {
              waitingRevealed = true;
              needManual('manual', '请在登录窗口中完成登录');
            }
            return;
          }

          if (kind === 'email') {
            const key = 'email@' + base;
            if (blocked.has(key)) return;
            if (probe.emailValue.trim().toLowerCase() !== prep.login.email.toLowerCase()) {
              await runInPage<boolean>(buildFillEmailScript(prep.login.email), false);
            }
            await wait(160);
            emit('email', '已填入邮箱', 'email');
            pending = { kind, key, at: Date.now() };
            submittingUntil = Date.now() + 900;
            const clicked = await runInPage<boolean>(CLICK_SUBMIT_SCRIPT, false);
            if (!clicked) {
              pending = null;
              submittingUntil = 0;
            }
            return;
          }

          if (kind === 'password') {
            const key = 'password@' + base;
            if (blocked.has(key)) return;
            if (probe.email && probe.emailValue.trim().toLowerCase() !== prep.login.email.toLowerCase()) {
              await runInPage<boolean>(buildFillEmailScript(prep.login.email), false);
            }
            if (probe.passwordLength === 0) {
              await runInPage<boolean>(buildFillPasswordScript(prep.login.password), false);
            }
            await wait(160);
            emit('password', '已填入密码', 'password');
            pending = { kind, key, at: Date.now() };
            submittingUntil = Date.now() + 900;
            const clicked = await runInPage<boolean>(CLICK_SUBMIT_SCRIPT, false);
            if (!clicked) {
              pending = null;
              submittingUntil = 0;
            }
            return;
          }

          if (kind === 'totp') {
            const key = 'totp@' + base;
            if (blocked.has(key)) return;
            if (probe.otpValueLength > 0) {
              if (submitted.has(key)) return;
              submitted.add(key);
              pending = { kind, key, at: Date.now() };
              submittingUntil = Date.now() + 900;
              const clickedExisting = await runInPage<boolean>(CLICK_SUBMIT_SCRIPT, false);
              if (!clickedExisting) {
                pending = null;
                submittingUntil = 0;
                submitted.delete(key);
              }
              return;
            }
            if (!prep.login.totpSecret) {
              needManual('manual', '需要在登录窗口中输入 2FA 验证码', 'totp');
              return;
            }
            let totp;
            try {
              totp = generateTotp(prep.login.totpSecret, {
                digits: prep.login.totpDigits,
                period: prep.login.totpPeriod,
                algorithm: prep.login.totpAlgorithm,
                nowMs: Date.now()
              });
            } catch {
              needManual('manual', '2FA 密钥无效，请在窗口中手动输入验证码', 'totp');
              return;
            }
            if (totp.remainingSeconds <= 2) return;
            const filled = await runInPage<number>(buildFillOtpScript(totp.code), 0);
            if (!filled) {
              needManual('manual', '需要在登录窗口中输入 2FA 验证码', 'totp');
              return;
            }
            await wait(160);
            emit('totp', '已生成并填入 2FA 验证码', 'totp');
            submitted.add(key);
            pending = { kind, key, at: Date.now() };
            submittingUntil = Date.now() + 900;
            const clicked = await runInPage<boolean>(CLICK_SUBMIT_SCRIPT, false);
            if (!clicked) {
              pending = null;
              submittingUntil = 0;
              submitted.delete(key);
            }
            return;
          }

          if (kind === 'consent') {
            const key = 'consent@' + base;
            if (probe.alerts || blocked.has(key) || submitted.has(key)) return;
            submitted.add(key);
            pending = { kind, key, at: Date.now() };
            emit('consent', '正在确认授权', 'consent');
            submittingUntil = Date.now() + 900;
            const clicked = await runInPage<boolean>(CLICK_SUBMIT_SCRIPT, false);
            if (!clicked) {
              pending = null;
              submittingUntil = 0;
              submitted.delete(key);
            }
          }
        };

        const scheduleTick = (): void => {
          if (settled) return;
          pollTimer = setTimeout(() => {
            void tick()
              .catch(() => undefined)
              .finally(() => {
                if (!settled) scheduleTick();
              });
          }, this.pollIntervalMs);
        };

        void loginWin.loadURL(authorizeUrl).catch((err: unknown) => {
          const text = err instanceof Error ? err.message : String(err);
          if (!settled && !/ERR_ABORTED/i.test(text)) {
            cancelWith(new VaultValidationError('无法打开登录页，请检查网络后重试。'));
          }
        });
        scheduleTick();
      };

      void startup().catch((err: unknown) => {
        if (!settled) cancelWith(this.describeLoginError(err));
      });
    });
  }
}
