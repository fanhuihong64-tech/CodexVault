import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOGIN_PAGE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'mock-login.html');

const DAY = 86_400_000;
const HOUR = 3_600_000;

function b64url(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function makeJwt(payload) {
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url(payload)}.fixturesig`;
}

/**
 * Local mock of the Codex / ChatGPT endpoints used by CodexVault.
 * Used only by the end-to-end smoke test; never contacts the network.
 */
export async function startMockOpenAI({ now = Date.now() } = {}) {
  const nowSec = Math.floor(now / 1000);
  const loginPageTemplate = readFileSync(LOGIN_PAGE_PATH, 'utf8');
  const iso = (offsetMs) => new Date(now + offsetMs).toISOString();

  const local = {
    key: 'local',
    accountId: 'acct-local-9c1f2b7e-4a30',
    email: 'lin.yue@studio.dev',
    name: 'Lin Yue',
    plan: 'plus',
    usage: { primaryUsed: 28, secondaryUsed: 46, balance: 5.39, extra: true },
    sub: {
      state: 'active',
      expiresAt: iso(22 * DAY + 3 * HOUR),
      renewsAt: iso(22 * DAY + 3 * HOUR),
      startAt: iso(-8 * DAY),
      period: 'monthly',
      willRenew: true
    },
    credits: [
      {
        id: 'rst-local-1',
        status: 'available',
        title: 'Full reset (Weekly + 5 hr)',
        description: '重置 5 小时与每周额度窗口',
        reset_type: 'full',
        granted_at: iso(-2 * DAY),
        expires_at: iso(12 * DAY)
      },
      {
        id: 'rst-local-2',
        status: 'available',
        title: 'Full reset (Weekly + 5 hr)',
        reset_type: 'full',
        granted_at: iso(-1 * DAY),
        expires_at: iso(27 * DAY)
      }
    ]
  };

  const ops = {
    key: 'ops',
    accountId: 'acct-ops-7e4c1d92-b810',
    email: 'ops@studio.dev',
    name: 'Studio Ops',
    plan: 'pro',
    usage: { primaryUsed: 86, secondaryUsed: 63, balance: 0, extra: false },
    sub: {
      state: 'canceling',
      expiresAt: iso(6 * DAY),
      renewsAt: iso(6 * DAY),
      startAt: iso(-24 * DAY),
      period: 'monthly',
      willRenew: false
    },
    credits: []
  };

  const login = {
    key: 'login',
    accountId: 'acct-login-5d2a8c41-9f03',
    email: 'cody.login@studio.dev',
    name: 'Cody Login',
    plan: 'plus',
    usage: { primaryUsed: 55, secondaryUsed: 40, balance: 0, extra: false },
    sub: {
      state: 'active',
      expiresAt: iso(18 * DAY + 5 * HOUR),
      renewsAt: iso(18 * DAY + 5 * HOUR),
      startAt: iso(-12 * DAY),
      period: 'monthly',
      willRenew: true
    },
    credits: []
  };

  const batchOne = {
    key: 'batch1',
    accountId: 'acct-batch-4f8e2a10-6c55',
    email: 'batch.one@studio.dev',
    name: 'Batch One',
    plan: 'plus',
    usage: { primaryUsed: 30, secondaryUsed: 25, balance: 0, extra: false },
    sub: {
      state: 'active',
      expiresAt: iso(20 * DAY),
      renewsAt: iso(20 * DAY),
      startAt: iso(-10 * DAY),
      period: 'monthly',
      willRenew: true
    },
    credits: []
  };

  const batchTwo = {
    key: 'batch2',
    accountId: 'acct-batch-9b1c6d77-2e48',
    email: 'batch.two@studio.dev',
    name: 'Batch Two',
    plan: 'pro',
    usage: { primaryUsed: 10, secondaryUsed: 20, balance: 0, extra: false },
    sub: {
      state: 'active',
      expiresAt: iso(25 * DAY),
      renewsAt: iso(25 * DAY),
      startAt: iso(-5 * DAY),
      period: 'monthly',
      willRenew: true
    },
    credits: []
  };

  const loginCredentials = {
    email: login.email,
    password: 'Vault#Test2026',
    totpSecret: 'KRSXG5CTMVRXEZLUKNSWY3TF'
  };
  const batchCredentials = [
    { email: batchOne.email, password: 'Batch#One2026', totpSecret: 'MFRGGZDFMZTWQ2LK', accountId: batchOne.accountId },
    { email: batchTwo.email, password: 'Batch#Two2026', totpSecret: 'KZXW6YTBOI2GK3DUMVZXG5DJ', accountId: batchTwo.accountId }
  ];

  const authNs = (account) => ({
    chatgpt_account_id: account.accountId,
    chatgpt_plan_type: account.plan,
    chatgpt_user_id: `user-${account.key}`
  });

  const localExpiredAccess = makeJwt({
    email: local.email,
    name: local.name,
    exp: nowSec - 3600,
    'https://api.openai.com/auth': authNs(local)
  });
  const localIdToken = makeJwt({
    email: local.email,
    name: local.name,
    exp: nowSec + 30 * 24 * 3600,
    chatgpt_subscription_active_start: local.sub.startAt,
    chatgpt_subscription_active_until: local.sub.expiresAt,
    'https://api.openai.com/auth': authNs(local)
  });
  const opsIdToken = makeJwt({
    email: ops.email,
    name: ops.name,
    exp: nowSec + 30 * 24 * 3600,
    chatgpt_subscription_active_start: ops.sub.startAt,
    chatgpt_subscription_active_until: ops.sub.expiresAt,
    'https://api.openai.com/auth': authNs(ops)
  });
  const makeIdToken = (account) =>
    makeJwt({
      email: account.email,
      name: account.name,
      exp: nowSec + 30 * 24 * 3600,
      chatgpt_subscription_active_start: account.sub.startAt,
      chatgpt_subscription_active_until: account.sub.expiresAt,
      'https://api.openai.com/auth': authNs(account)
    });

  const loginUsers = [
    { account: login, password: loginCredentials.password, accessToken: 'login-access-1', refreshToken: 'login-refresh-1', idToken: makeIdToken(login) },
    { account: batchOne, password: batchCredentials[0].password, accessToken: 'batch1-access-1', refreshToken: 'batch1-refresh-1', idToken: makeIdToken(batchOne) },
    { account: batchTwo, password: batchCredentials[1].password, accessToken: 'batch2-access-1', refreshToken: 'batch2-refresh-1', idToken: makeIdToken(batchTwo) }
  ];
  const loginUsersByEmail = new Map(loginUsers.map((user) => [user.account.email.toLowerCase(), user]));

  const manualAccess = 'manual-access-token';
  const tokens = new Map();
  // The expired local access token is intentionally NOT accepted: the app must refresh it first.
  tokens.set('local-access-refreshed', local);
  tokens.set(manualAccess, ops);

  const refreshMap = new Map([
    ['local-refresh-1', local],
    ['manual-refresh-1', ops]
  ]);
  for (const user of loginUsers) {
    tokens.set(user.accessToken, user.account);
    refreshMap.set(user.refreshToken, user.account);
  }
  const authCodes = new Map();

  const log = [];
  const counts = { usage: 0, accountsCheck: 0, resetCredits: 0, refresh: 0, exchange: 0, authorize: 0 };
  let port = 0;

  function send(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store'
    });
    res.end(payload);
  }

  function loginPageHtml(params) {
    const accounts = {};
    for (const user of loginUsers) accounts[user.account.email.toLowerCase()] = { password: user.password };
    const expected = {
      accounts,
      redirect: params.redirectUri,
      state: params.state,
      code: params.code
    };
    return loginPageTemplate.replace('__EXPECTED__', JSON.stringify(expected));
  }

  function authorize(req) {
    const auth = req.headers.authorization ?? '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    const account = tokens.get(token);
    if (!account) return null;
    const headerAccount = req.headers['chatgpt-account-id'];
    if (headerAccount && headerAccount !== account.accountId) return null;
    return account;
  }

  function usageBody(account) {
    const u = account.usage;
    return {
      plan_type: account.plan,
      rate_limit: {
        primary_window: {
          used_percent: u.primaryUsed,
          reset_at: nowSec + Math.round((3.6 * HOUR) / 1000),
          limit_window_seconds: 18000
        },
        secondary_window: {
          used_percent: u.secondaryUsed,
          reset_at: nowSec + Math.round((4.1 * DAY) / 1000),
          limit_window_seconds: 604800
        },
        limit_reached: false
      },
      code_review_rate_limit: {
        primary_window: {
          used_percent: 5,
          reset_at: nowSec + Math.round((5.2 * DAY) / 1000),
          limit_window_seconds: 604800
        }
      },
      additional_rate_limits: u.extra
        ? [
            {
              limit_name: 'GPT-5 Codex Spark',
              metered_feature: 'codex_spark',
              rate_limit: {
                primary_window: {
                  used_percent: 18,
                  reset_at: nowSec + Math.round((19 * HOUR) / 1000),
                  limit_window_seconds: 86400
                }
              }
            }
          ]
        : [],
      credits: { has_credits: u.balance > 0, unlimited: false, balance: u.balance }
    };
  }

  function accountCheckBody(account) {
    const s = account.sub;
    const workspace = {
      account: {
        account_id: account.accountId,
        plan_type: account.plan,
        name: account.name,
        is_deactivated: false
      },
      entitlement: {
        has_active_subscription: s.state !== 'inactive',
        expires_at: s.expiresAt,
        renews_at: s.renewsAt,
        cancels_at: s.state === 'canceling' ? s.expiresAt : null,
        current_period_start: s.startAt,
        billing_period: s.period,
        is_delinquent: s.state === 'past_due'
      },
      last_active_subscription: {
        will_renew: s.willRenew,
        subscription_plan: account.plan
      }
    };
    return {
      accounts: {
        'other-workspace': {
          account: { account_id: 'other-account-id', plan_type: 'free', name: 'Other workspace' },
          entitlement: { has_active_subscription: false, expires_at: iso(-30 * DAY), billing_period: 'monthly' },
          last_active_subscription: { will_renew: false }
        },
        [account.accountId]: workspace
      },
      account_ordering: ['other-workspace', account.accountId]
    };
  }

  function resetCreditsBody(account) {
    return {
      available_count: account.credits.filter((credit) => credit.status === 'available').length,
      credits: account.credits
    };
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const entry = { method: req.method, path: url.pathname, account: null, ok: false };
    log.push(entry);

    if (req.method === 'GET' && url.pathname === '/oauth/authorize') {
      counts.authorize += 1;
      const redirectUri = url.searchParams.get('redirect_uri') ?? '';
      const state = url.searchParams.get('state') ?? '';
      const challenge = url.searchParams.get('code_challenge') ?? '';
      if (
        url.searchParams.get('client_id') !== 'app_EMoamEEZ73f0CkXaXp7hrann' ||
        !/^http:\/\/localhost:\d+\/auth\/callback$/.test(redirectUri) ||
        !challenge ||
        !state
      ) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('invalid authorize request');
        return;
      }
      const code = 'login-code-' + randomUUID();
      authCodes.set(code, { challenge, redirectUri, state, email: null });
      entry.account = 'login-page';
      entry.ok = true;
      const page = loginPageHtml({ redirectUri, state, code });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(page);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/mock-login/complete') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(raw);
        } catch {
          body = {};
        }
        const pendingAuth = authCodes.get(String(body.code ?? ''));
        const email = String(body.email ?? '').toLowerCase();
        if (!pendingAuth || !loginUsersByEmail.has(email)) {
          send(res, 400, { error: 'invalid_login' });
          return;
        }
        pendingAuth.email = email;
        entry.account = 'login-page';
        entry.ok = true;
        send(res, 200, { ok: true });
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/oauth/token') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        const params = new URLSearchParams(raw);
        const grantType = params.get('grant_type');
        if (grantType === 'authorization_code') {
          counts.exchange += 1;
          const pendingAuth = authCodes.get(params.get('code') ?? '');
          const verifier = params.get('code_verifier') ?? '';
          const derived = createHash('sha256').update(verifier).digest('base64url');
          if (
            !pendingAuth ||
            pendingAuth.challenge !== derived ||
            pendingAuth.redirectUri !== params.get('redirect_uri') ||
            params.get('client_id') !== 'app_EMoamEEZ73f0CkXaXp7hrann'
          ) {
            send(res, 400, { error: 'invalid_grant', error_description: 'authorization code or verifier is invalid' });
            return;
          }
          authCodes.delete(params.get('code') ?? '');
          const user = loginUsersByEmail.get(String(pendingAuth.email ?? '').toLowerCase()) ?? loginUsers[0];
          entry.account = user.account.key;
          entry.ok = true;
          tokens.set(user.accessToken, user.account);
          refreshMap.set(user.refreshToken, user.account);
          send(res, 200, {
            access_token: user.accessToken,
            refresh_token: user.refreshToken,
            id_token: user.idToken,
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'openid profile email'
          });
          return;
        }
        counts.refresh += 1;
        const refreshToken = params.get('refresh_token') ?? '';
        const account = refreshMap.get(refreshToken);
        if (grantType !== 'refresh_token' || params.get('client_id') !== 'app_EMoamEEZ73f0CkXaXp7hrann' || !account) {
          send(res, 400, { error: 'invalid_grant', error_description: 'refresh token is invalid' });
          return;
        }
        entry.account = account.key;
        entry.ok = true;
        const nextToken =
          account.key === 'local'
            ? 'local-access-refreshed'
            : account.key === 'ops'
              ? 'ops-access-refreshed'
              : account.key + '-access-refreshed';
        tokens.set(nextToken, account);
        send(res, 200, {
          access_token: nextToken,
          refresh_token: account.key + '-refresh-rotated',
          token_type: 'Bearer',
          expires_in: 3600
        });
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/cdn-cgi/trace') {
      entry.ok = true;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('fl=mock\nh=127.0.0.1\n');
      return;
    }

    if (req.method === 'GET' && url.pathname === '/auth-config') {
      entry.ok = true;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ issuer: 'https://auth.openai.test' }));
      return;
    }

    const account = authorize(req);
    if (!account) {
      send(res, 401, { error: { message: 'invalid or expired token', code: 'invalid_token' } });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/backend-api/wham/usage') {
      counts.usage += 1;
      entry.account = account.key;
      entry.ok = true;
      send(res, 200, usageBody(account));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/backend-api/accounts/check/v4-2023-04-27') {
      counts.accountsCheck += 1;
      entry.account = account.key;
      entry.ok = true;
      send(res, 200, accountCheckBody(account));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/backend-api/wham/rate-limit-reset-credits') {
      counts.resetCredits += 1;
      entry.account = account.key;
      entry.ok = true;
      send(res, 200, resetCreditsBody(account));
      return;
    }

    send(res, 404, { error: { message: 'not found' } });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 0;

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    local,
    ops,
    login,
    batchOne,
    batchTwo,
    loginCredentials,
    batchCredentials,
    fixtures: {
      localAuthJson: JSON.stringify(
        {
          OPENAI_API_KEY: null,
          tokens: {
            access_token: localExpiredAccess,
            refresh_token: 'local-refresh-1',
            id_token: localIdToken,
            account_id: local.accountId
          },
          last_refresh: iso(-9 * DAY)
        },
        null,
        2
      ),
      manualAccess,
      manualRefresh: 'manual-refresh-1',
      manualIdToken: opsIdToken
    },
    log,
    counts,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      })
  };
}
