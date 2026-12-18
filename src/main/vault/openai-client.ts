export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type OpenAIErrorCode = 'auth' | 'rate_limit' | 'server' | 'network' | 'timeout' | 'http' | 'format';

export class OpenAIRequestError extends Error {
  readonly code: OpenAIErrorCode;
  readonly status?: number;
  readonly retryable: boolean;
  readonly oauthError?: string;
  readonly refreshStage: boolean;

  constructor(
    message: string,
    code: OpenAIErrorCode,
    options: { status?: number; retryable?: boolean; oauthError?: string; refreshStage?: boolean } = {}
  ) {
    super(message);
    this.name = 'OpenAIRequestError';
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.oauthError = options.oauthError;
    this.refreshStage = options.refreshStage ?? false;
  }
}

export interface AuthTokens {
  accessToken: string;
  accountId?: string;
}

export interface TokenRefreshResult {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
}

export interface OpenAIClientOptions {
  fetchImpl?: FetchLike;
  chatgptBaseUrl?: string;
  authBaseUrl?: string;
  clientId?: string;
  userAgent?: string;
  timeoutMs?: number;
}

export const DEFAULT_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const DEFAULT_TIMEOUT_MS = 15_000;

function trimBase(value: string): string {
  return value.replace(/\/+$/, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Minimal OpenAI / ChatGPT backend client used for Codex OAuth accounts.
 * Endpoints are the same ones Codex CLI and the Codex desktop app call; they are undocumented
 * and may change, so responses are parsed defensively.
 */
export class OpenAIClient {
  private readonly fetchImpl: FetchLike;
  private readonly chatgptBaseUrl: string;
  private readonly authBaseUrl: string;
  private readonly clientId: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;

  constructor(options: OpenAIClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.chatgptBaseUrl = trimBase(
      options.chatgptBaseUrl ?? process.env.CODEXVAULT_CHATGPT_BASE_URL ?? 'https://chatgpt.com'
    );
    this.authBaseUrl = trimBase(
      options.authBaseUrl ?? process.env.CODEXVAULT_AUTH_BASE_URL ?? 'https://auth.openai.com'
    );
    this.clientId = options.clientId ?? process.env.CODEXVAULT_OAUTH_CLIENT_ID ?? DEFAULT_CLIENT_ID;
    this.userAgent =
      options.userAgent ??
      `codex_cli_rs/0.110.0 (CodexVault/1.0.0; ${process.platform}; ${process.arch})`;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private authHeaders(tokens: AuthTokens): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${tokens.accessToken}`,
      Accept: 'application/json',
      'User-Agent': this.userAgent,
      originator: 'codex_cli_rs',
      'Cache-Control': 'no-cache'
    };
    if (tokens.accountId) headers['ChatGPT-Account-Id'] = tokens.accountId;
    return headers;
  }

  private async rawFetch(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } catch (err) {
      const error = err as { name?: string; message?: string; code?: string; cause?: { code?: string } };
      const causeCode = error.cause?.code ?? error.code ?? '';
      if (error.name === 'AbortError' || causeCode === 'ABORT_ERR' || /abort/i.test(error.message ?? '')) {
        throw new OpenAIRequestError(`Request timed out after ${this.timeoutMs}ms`, 'timeout', { retryable: true });
      }
      throw new OpenAIRequestError(
        `Network request failed${causeCode ? ` (${causeCode})` : ''}: ${error.message ?? 'unknown error'}`,
        'network',
        { retryable: true }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async readJson(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text.trim()) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new OpenAIRequestError('Upstream response is not valid JSON', 'format', { status: response.status });
    }
  }

  private async throwForStatus(response: Response, body: unknown, label: string): Promise<never> {
    const status = response.status;
    const snippet = isRecord(body)
      ? String(body.error_description ?? (isRecord(body.error) ? body.error.message ?? body.error.code : body.error) ?? body.detail ?? body.message ?? '').slice(0, 160)
      : '';
    if (status === 401 || status === 403) {
      throw new OpenAIRequestError(`${label} rejected the credential (HTTP ${status})`, 'auth', { status });
    }
    if (status === 429) {
      throw new OpenAIRequestError(`${label} rate limited (HTTP 429)`, 'rate_limit', { status, retryable: true });
    }
    if (status >= 500) {
      throw new OpenAIRequestError(`${label} is temporarily unavailable (HTTP ${status})`, 'server', { status, retryable: true });
    }
    throw new OpenAIRequestError(
      `${label} returned HTTP ${status}${snippet ? `: ${snippet}` : ''}`,
      'http',
      { status, retryable: status === 408 }
    );
  }

  async refreshTokens(refreshToken: string): Promise<TokenRefreshResult> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: this.clientId,
      refresh_token: refreshToken
    });
    const response = await this.rawFetch(`${this.authBaseUrl}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': this.userAgent
      },
      body: body.toString()
    });
    const json = await this.readJson(response);
    if (!response.ok) {
      const oauthError = isRecord(json) && typeof json.error === 'string' ? json.error : undefined;
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new OpenAIRequestError(
          `Token refresh rejected (HTTP ${response.status}${oauthError ? `: ${oauthError}` : ''})`,
          'auth',
          { status: response.status, oauthError, refreshStage: true }
        );
      }
      await this.throwForStatus(response, json, 'OAuth token endpoint');
    }
    if (!isRecord(json) || typeof json.access_token !== 'string' || !json.access_token) {
      throw new OpenAIRequestError('Token refresh response did not include access_token', 'format', { refreshStage: true });
    }
    const result: TokenRefreshResult = { accessToken: json.access_token };
    if (typeof json.refresh_token === 'string' && json.refresh_token) result.refreshToken = json.refresh_token;
    if (typeof json.id_token === 'string' && json.id_token) result.idToken = json.id_token;
    return result;
  }

  /** Builds the OAuth PKCE authorize URL that Codex CLI opens in the browser. */
  buildAuthorizeUrl(params: { redirectUri: string; codeChallenge: string; state: string }): string {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: params.redirectUri,
      scope: 'openid profile email offline_access',
      code_challenge: params.codeChallenge,
      code_challenge_method: 'S256',
      id_token_add_organizations: 'true',
      codex_cli_simplified_flow: 'true',
      state: params.state
    });
    return `${this.authBaseUrl}/oauth/authorize?${query.toString()}`;
  }

  /** Exchanges an authorization code (captured on the localhost callback) for tokens. */
  async exchangeAuthorizationCode(params: { code: string; codeVerifier: string; redirectUri: string }): Promise<TokenRefreshResult> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: params.redirectUri,
      client_id: this.clientId,
      code_verifier: params.codeVerifier
    });
    const response = await this.rawFetch(`${this.authBaseUrl}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': this.userAgent
      },
      body: body.toString()
    });
    const json = await this.readJson(response);
    if (!response.ok) {
      const oauthError = isRecord(json) && typeof json.error === 'string' ? json.error : undefined;
      throw new OpenAIRequestError(
        `OAuth code exchange rejected (HTTP ${response.status}${oauthError ? `: ${oauthError}` : ''})`,
        response.status === 400 || response.status === 401 || response.status === 403 ? 'auth' : 'http',
        { status: response.status, oauthError }
      );
    }
    if (!isRecord(json) || typeof json.access_token !== 'string' || !json.access_token) {
      throw new OpenAIRequestError('Token response did not include access_token', 'format');
    }
    const result: TokenRefreshResult = { accessToken: json.access_token };
    if (typeof json.refresh_token === 'string' && json.refresh_token) result.refreshToken = json.refresh_token;
    if (typeof json.id_token === 'string' && json.id_token) result.idToken = json.id_token;
    return result;
  }

  async fetchUsage(tokens: AuthTokens): Promise<unknown> {
    const url = `${this.chatgptBaseUrl}/backend-api/wham/usage`;
    const response = await this.rawFetch(url, { method: 'GET', headers: this.authHeaders(tokens) });
    const json = await this.readJson(response);
    if (!response.ok) await this.throwForStatus(response, json, 'Codex usage endpoint');
    return json;
  }

  async fetchAccountsCheck(tokens: AuthTokens): Promise<unknown> {
    const url = `${this.chatgptBaseUrl}/backend-api/accounts/check/v4-2023-04-27`;
    const response = await this.rawFetch(url, { method: 'GET', headers: this.authHeaders(tokens) });
    const json = await this.readJson(response);
    if (!response.ok) await this.throwForStatus(response, json, 'ChatGPT accounts endpoint');
    return json;
  }

  async fetchResetCredits(tokens: AuthTokens): Promise<unknown> {
    const url = `${this.chatgptBaseUrl}/backend-api/wham/rate-limit-reset-credits`;
    const response = await this.rawFetch(url, { method: 'GET', headers: this.authHeaders(tokens) });
    const json = await this.readJson(response);
    if (!response.ok) await this.throwForStatus(response, json, 'Codex reset-credit endpoint');
    return json;
  }
}
