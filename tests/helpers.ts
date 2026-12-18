import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CryptoProvider } from '../src/main/vault/crypto-types';

export const NOW_ISO = '2026-12-17T05:38:00.000Z';
export const NOW_MS = Date.parse(NOW_ISO);

export function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function makeJwt(payload: Record<string, unknown>): string {
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url(payload)}.signature`;
}

export function futureEpoch(seconds = 3600): number {
  return Math.floor(NOW_MS / 1000) + seconds;
}

export const ACCESS_CLAIMS = {
  email: 'lin@example.com',
  name: 'Lin Yue',
  exp: futureEpoch(),
  'https://api.openai.com/auth': {
    chatgpt_account_id: 'acct-1111-2222-3333',
    chatgpt_plan_type: 'plus',
    chatgpt_user_id: 'user-abc'
  }
};

export const ID_CLAIMS = {
  email: 'lin@example.com',
  name: 'Lin Yue',
  exp: futureEpoch(),
  chatgpt_subscription_active_start: '2026-11-08T12:00:00Z',
  chatgpt_subscription_active_until: '2027-01-08T12:00:00Z',
  'https://api.openai.com/auth': {
    chatgpt_account_id: 'acct-1111-2222-3333',
    chatgpt_plan_type: 'plus',
    chatgpt_user_id: 'user-abc'
  }
};

export function tokenBundle(overrides: Partial<{ email: string; accountId: string; plan: string; exp: number; until: string }> = {}) {
  const email = overrides.email ?? ACCESS_CLAIMS.email;
  const accountId = overrides.accountId ?? 'acct-1111-2222-3333';
  const plan = overrides.plan ?? 'plus';
  const exp = overrides.exp ?? futureEpoch();
  const accessToken = makeJwt({
    email,
    name: 'Lin Yue',
    exp,
    'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_plan_type: plan, chatgpt_user_id: 'user-abc' }
  });
  const idToken = makeJwt({
    email,
    name: 'Lin Yue',
    exp,
    chatgpt_subscription_active_start: '2026-11-08T12:00:00Z',
    chatgpt_subscription_active_until: overrides.until ?? '2027-01-08T12:00:00Z',
    'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_plan_type: plan, chatgpt_user_id: 'user-abc' }
  });
  return { accessToken, idToken, accountId, email, refreshToken: `refresh-${email}` };
}

export function authJson(tokens: { accessToken?: string; refreshToken?: string; idToken?: string; accountId?: string }) {
  return JSON.stringify(
    {
      OPENAI_API_KEY: null,
      tokens: {
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
        id_token: tokens.idToken,
        account_id: tokens.accountId
      },
      last_refresh: '2026-12-15T08:00:00Z'
    },
    null,
    2
  );
}

export class FakeCrypto implements CryptoProvider {
  readonly label = 'Test Crypto';
  available = true;
  encrypt(plain: string): string {
    return Buffer.from(`CV1:${plain}`, 'utf8').toString('base64');
  }
  isAvailable(): boolean {
    return this.available;
  }
  decrypt(cipher: string): string {
    const raw = Buffer.from(cipher, 'base64').toString('utf8');
    if (!raw.startsWith('CV1:')) throw new Error('bad cipher');
    return raw.slice(4);
  }
}

export async function makeTempDir(prefix = 'codexvault-test-'): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export function usagePayload(options: { primary?: number; secondary?: number; plan?: string; balance?: number; limitReached?: boolean } = {}) {
  const resetAt = Math.floor(NOW_MS / 1000) + 7200;
  const primary = options.primary ?? 28;
  const secondary = options.secondary ?? 46;
  return {
    plan_type: options.plan ?? 'plus',
    rate_limit: {
      primary_window: { used_percent: primary, reset_at: resetAt, limit_window_seconds: 18000 },
      secondary_window: { used_percent: secondary, reset_at: resetAt + 86_400, limit_window_seconds: 604800 },
      limit_reached: options.limitReached ?? false
    },
    code_review_rate_limit: {
      primary_window: { used_percent: 12, reset_at: resetAt + 172_800, limit_window_seconds: 604800 }
    },
    credits: { has_credits: true, unlimited: false, balance: options.balance ?? 5.39 }
  };
}

export function accountCheckPayload(accountId: string, options: { plan?: string; state?: 'active' | 'canceling' | 'past_due' | 'inactive' } = {}) {
  const state = options.state ?? 'active';
  return {
    accounts: {
      [accountId]: {
        account: { account_id: accountId, plan_type: options.plan ?? 'plus', name: 'Personal' },
        entitlement: {
          has_active_subscription: state !== 'inactive',
          expires_at: '2027-01-08T11:03:33Z',
          renews_at: '2027-01-08T12:03:33Z',
          cancels_at: state === 'canceling' ? '2027-01-08T11:03:33Z' : null,
          billing_period: 'monthly',
          is_delinquent: state === 'past_due'
        },
        last_active_subscription: { will_renew: state === 'active' }
      }
    },
    account_ordering: [accountId]
  };
}

export function resetCreditsPayload() {
  return {
    available_count: 2,
    credits: [
      { id: 'c1', status: 'available', title: 'Full reset (Weekly + 5 hr)', reset_type: 'full', granted_at: '2026-12-01T00:00:00Z', expires_at: '2027-07-18T08:38:59Z' },
      { id: 'c2', status: 'available', title: 'Full reset (Weekly + 5 hr)', granted_at: '2026-12-10T00:00:00Z', expires_at: '2027-07-27T07:50:13Z' }
    ]
  };
}
