import { normalizePlan } from '../../shared/format';

export type Claims = Record<string, unknown>;

export interface TokenIdentity {
  email?: string;
  name?: string;
  accountId?: string;
  planType?: string;
  userId?: string;
  tokenExpiresAt?: string;
  subscriptionStartAt?: string;
  subscriptionActiveUntil?: string;
  subscriptionCheckedAt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Decode a JWT or JWE payload without verifying its signature. Claims are informational only. */
export function decodeJwtPayload(token?: string | null): Claims | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseTimeToIso(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime()) && date.getUTCFullYear() >= 2000 && date.getUTCFullYear() <= 2100) {
      return date.toISOString();
    }
    return undefined;
  }
  if (typeof value === 'string') {
    const raw = value.trim();
    if (!raw) return undefined;
    if (/^\d+(?:\.\d+)?$/.test(raw)) return parseTimeToIso(Number(raw));
    const date = new Date(raw);
    if (!Number.isNaN(date.getTime()) && date.getUTCFullYear() >= 2000 && date.getUTCFullYear() <= 2100) {
      return date.toISOString();
    }
  }
  return undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function authClaims(claims: Claims | null): Claims {
  if (!claims) return {};
  const urls = ['https://api.openai.com/auth', 'https://api.openai.com/profile', 'auth'];
  for (const key of urls) {
    if (isRecord(claims[key])) return claims[key] as Claims;
  }
  return {};
}

function defaultOrganizationId(claims: Claims | null): string | undefined {
  if (!claims) return undefined;
  const roots = [claims, authClaims(claims)];
  for (const root of roots) {
    const orgs = root.organizations;
    if (Array.isArray(orgs)) {
      const records = orgs.filter(isRecord);
      const preferred = records.find((org) => org.is_default === true) ?? records[0];
      const id = firstString(preferred?.id, preferred?.organization_id);
      if (id) return id;
    }
  }
  return undefined;
}

export function extractTokenIdentity(input: {
  accessToken?: string;
  idToken?: string;
  accountId?: string;
}): TokenIdentity {
  const idClaims = decodeJwtPayload(input.idToken);
  const accessClaims = decodeJwtPayload(input.accessToken);
  const idAuth = authClaims(idClaims);
  const accessAuth = authClaims(accessClaims);

  const accountId =
    firstString(
      input.accountId,
      idAuth.chatgpt_account_id,
      accessAuth.chatgpt_account_id,
      idClaims?.chatgpt_account_id,
      accessClaims?.chatgpt_account_id
    ) ?? defaultOrganizationId(idClaims) ?? defaultOrganizationId(accessClaims);

  const email = firstString(
    idClaims?.email,
    accessClaims?.email,
    idAuth.email,
    accessAuth.email,
    isRecord(idClaims?.['https://api.openai.com/profile']) ? (idClaims?.['https://api.openai.com/profile'] as Claims).email : undefined
  );
  const name = firstString(
    idClaims?.name,
    accessClaims?.name,
    idClaims?.preferred_username,
    accessClaims?.preferred_username
  );
  const planType = normalizePlan(
    firstString(
      idAuth.chatgpt_plan_type,
      accessAuth.chatgpt_plan_type,
      idClaims?.chatgpt_plan_type,
      accessClaims?.chatgpt_plan_type
    )
  );
  const userId = firstString(idAuth.chatgpt_user_id, accessAuth.chatgpt_user_id, idClaims?.chatgpt_user_id, accessClaims?.chatgpt_user_id);
  const tokenExpiresAt =
    parseTimeToIso(accessClaims?.exp) ?? parseTimeToIso(idClaims?.exp);

  const pickSubscriptionClaim = (key: string): unknown =>
    idClaims?.[key] ?? idAuth[key] ?? accessClaims?.[key] ?? accessAuth[key];

  const subscriptionStartAt = parseTimeToIso(pickSubscriptionClaim('chatgpt_subscription_active_start'));
  const subscriptionActiveUntil = parseTimeToIso(pickSubscriptionClaim('chatgpt_subscription_active_until'));
  const subscriptionCheckedAt = parseTimeToIso(pickSubscriptionClaim('chatgpt_subscription_last_checked'));

  const identity: TokenIdentity = {};
  if (email) identity.email = email;
  if (name) identity.name = name;
  if (accountId) identity.accountId = accountId;
  if (planType) identity.planType = planType;
  if (userId) identity.userId = userId;
  if (tokenExpiresAt) identity.tokenExpiresAt = tokenExpiresAt;
  if (subscriptionStartAt) identity.subscriptionStartAt = subscriptionStartAt;
  if (subscriptionActiveUntil) identity.subscriptionActiveUntil = subscriptionActiveUntil;
  if (subscriptionCheckedAt) identity.subscriptionCheckedAt = subscriptionCheckedAt;
  return identity;
}

export function tokenExpiryMs(token?: string | null): number | null {
  const claims = decodeJwtPayload(token);
  const exp = claims?.exp;
  if (typeof exp === 'number' && Number.isFinite(exp)) return exp * 1000;
  return null;
}

export function tokenHint(token?: string | null): string {
  const value = (token ?? '').trim();
  if (!value) return '••••';
  return value.slice(-4);
}
