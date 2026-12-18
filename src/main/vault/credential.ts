import { normalizePlan } from '../../shared/format';
import { extractTokenIdentity, tokenExpiryMs, tokenHint } from './jwt';
import type { AuthMode, LoginSecret } from '../../shared/types';

export interface SecretPayload {
  accessToken?: string;
  refreshToken?: string;
  idToken?: string;
  accountId?: string;
  apiKey?: string;
  /** Email/password/TOTP material for login-type accounts; encrypted with the tokens. */
  login?: LoginSecret;
}

export interface ParsedCredential {
  payload: SecretPayload;
  authMode: AuthMode;
  lastRefresh?: string;
}

export interface CredentialMetadata {
  authMode: AuthMode;
  email?: string;
  name?: string;
  accountId?: string;
  planType?: string;
  userId?: string;
  tokenHint: string;
  tokenExpiresAt?: string;
  hasRefreshToken: boolean;
  subscriptionStartAt?: string;
  subscriptionActiveUntil?: string;
  subscriptionCheckedAt?: string;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cleanToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed;
}

function cleanAccountId(value: unknown): string | undefined {
  const raw = cleanToken(value);
  if (!raw) return undefined;
  // Account IDs are opaque identifiers; strip whitespace and reject ridiculously long values.
  if (raw.length > 256) return undefined;
  return raw;
}

export function parseAuthJson(raw: string): ParseResult<ParsedCredential> {
  const text = (raw ?? '').trim();
  if (!text) return { ok: false, error: '凭证内容为空，请粘贴 auth.json 或选择文件。' };
  if (text.length > 1_000_000) return { ok: false, error: '凭证文件过大（超过 1 MB），已拒绝读取。' };
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return { ok: false, error: '不是有效的 JSON，请检查是否完整复制了 auth.json。' };
  }
  if (!isRecord(root)) return { ok: false, error: '凭证格式无效：根节点应为 JSON 对象。' };

  const nested = isRecord(root.tokens) ? root.tokens : isRecord(root.auth) && isRecord(root.auth.tokens) ? root.auth.tokens : {};
  const accessToken = cleanToken(nested.access_token ?? root.access_token);
  const refreshToken = cleanToken(nested.refresh_token ?? root.refresh_token);
  const idToken = cleanToken(nested.id_token ?? root.id_token);
  const accountId = cleanAccountId(nested.account_id ?? root.account_id);
  const apiKey = cleanToken(root.OPENAI_API_KEY ?? nested.api_key ?? root.api_key);
  const lastRefreshRaw = root.last_refresh ?? nested.last_refresh;
  const lastRefresh = typeof lastRefreshRaw === 'string' && lastRefreshRaw.trim() ? lastRefreshRaw.trim() : undefined;

  if (!accessToken && !apiKey) {
    return {
      ok: false,
      error: '未找到 OAuth 访问令牌（tokens.access_token）或 API Key（OPENAI_API_KEY）。请确认这是 Codex 的 auth.json。'
    };
  }

  const payload: SecretPayload = {};
  if (accessToken) {
    payload.accessToken = accessToken;
    if (refreshToken) payload.refreshToken = refreshToken;
    if (idToken) payload.idToken = idToken;
    if (accountId) payload.accountId = accountId;
    return { ok: true, value: { payload, authMode: 'oauth', lastRefresh } };
  }

  if (apiKey) payload.apiKey = apiKey;
  return { ok: true, value: { payload, authMode: 'api_key', lastRefresh } };
}

export function parseManualFields(input: {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  accountId?: string;
}): ParseResult<ParsedCredential> {
  const accessToken = cleanToken(input.accessToken);
  if (!accessToken) return { ok: false, error: '请填写访问令牌（Access Token）。' };
  if (accessToken.length > 100_000) return { ok: false, error: '访问令牌过长，请检查是否粘贴了多余内容。' };
  const payload: SecretPayload = { accessToken };
  const refreshToken = cleanToken(input.refreshToken);
  const idToken = cleanToken(input.idToken);
  const accountId = cleanAccountId(input.accountId);
  if (refreshToken) {
    if (refreshToken.length > 100_000) return { ok: false, error: '刷新令牌过长，请检查输入。' };
    payload.refreshToken = refreshToken;
  }
  if (idToken) payload.idToken = idToken;
  if (accountId) payload.accountId = accountId;

  if (!refreshToken && !idToken) {
    const exp = tokenExpiryMs(accessToken);
    if (exp !== null && exp < Date.now()) {
      return {
        ok: false,
        error: '该访问令牌已经过期，且未提供刷新令牌。请提供有效的 Access Token 或同时填写 Refresh Token。'
      };
    }
  }
  return { ok: true, value: { payload, authMode: 'oauth' } };
}

export function describeCredential(
  payload: SecretPayload,
  authMode: AuthMode,
  identityInput?: { accountId?: string; accessToken?: string; idToken?: string }
): CredentialMetadata {
  const accessToken = identityInput?.accessToken ?? payload.accessToken;
  const idToken = identityInput?.idToken ?? payload.idToken;
  const identity = extractTokenIdentity({
    accessToken,
    idToken,
    accountId: identityInput?.accountId ?? payload.accountId
  });
  const metadata: CredentialMetadata = {
    authMode,
    tokenHint: tokenHint(accessToken ?? payload.apiKey),
    hasRefreshToken: !!payload.refreshToken
  };
  if (identity.email) metadata.email = identity.email;
  if (identity.name) metadata.name = identity.name;
  if (identity.accountId) metadata.accountId = identity.accountId;
  if (identity.planType) metadata.planType = normalizePlan(identity.planType);
  if (identity.userId) metadata.userId = identity.userId;
  if (identity.tokenExpiresAt) metadata.tokenExpiresAt = identity.tokenExpiresAt;
  if (identity.subscriptionStartAt) metadata.subscriptionStartAt = identity.subscriptionStartAt;
  if (identity.subscriptionActiveUntil) metadata.subscriptionActiveUntil = identity.subscriptionActiveUntil;
  if (identity.subscriptionCheckedAt) metadata.subscriptionCheckedAt = identity.subscriptionCheckedAt;
  return metadata;
}

export function maskAccountId(accountId?: string): string {
  if (!accountId) return '未提供';
  if (accountId.length <= 10) return accountId;
  return `${accountId.slice(0, 4)}…${accountId.slice(-4)}`;
}

export function displayNameOf(account: { label?: string; name?: string; email?: string }): string {
  if (account.label && account.label.trim()) return account.label.trim();
  if (account.name && account.name.trim()) return account.name.trim();
  if (account.email && account.email.trim()) return account.email.trim();
  return 'Codex 账户';
}
