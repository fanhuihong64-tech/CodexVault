import { describe, expect, it } from 'vitest';
import {
  normalizeResetCredits,
  normalizeUsageResponse,
  parseAccountCheck,
  QuotaFormatError,
  subscriptionFromClaims
} from '../src/main/vault/quota';
import { accountCheckPayload, NOW_ISO, NOW_MS, resetCreditsPayload, usagePayload } from './helpers';

describe('normalizeUsageResponse', () => {
  it('maps primary, secondary, code review, additional limits and credits', () => {
    const raw = usagePayload({ primary: 28, secondary: 46, balance: 5.39 }) as unknown as Record<string, unknown>;
    raw.additional_rate_limits = [
      { limit_name: 'GPT-5 Codex Spark', rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 86400, reset_at: Math.floor(NOW_MS / 1000) + 3600 } } }
    ];
    const quota = normalizeUsageResponse(raw, NOW_ISO);
    expect(quota.planType).toBe('plus');
    expect(quota.primary?.label).toBe('5 小时窗口');
    expect(quota.primary?.usedPercent).toBe(28);
    expect(quota.primary?.remainingPercent).toBe(72);
    expect(quota.secondary?.label).toBe('每周窗口');
    expect(quota.secondary?.remainingPercent).toBe(54);
    expect(quota.codeReview?.windows).toHaveLength(1);
    expect(quota.additional).toHaveLength(1);
    expect(quota.additional[0].name).toBe('GPT-5 Codex Spark');
    expect(quota.additional[0].windows[0].remainingPercent).toBe(90);
    expect(quota.credits).toEqual({ hasCredits: true, unlimited: false, balance: 5.39 });
    expect(quota.limitReached).toBe(false);
    expect(quota.fetchedAt).toBe(NOW_ISO);
  });

  it('clamps percentages and marks 100% used as limitReached', () => {
    const raw = usagePayload({ primary: 100, secondary: 0, limitReached: false });
    const quota = normalizeUsageResponse(raw, NOW_ISO);
    expect(quota.primary?.remainingPercent).toBe(0);
    expect(quota.primary?.usedPercent).toBe(100);
    expect(quota.limitReached).toBe(true);
    expect(quota.secondary?.remainingPercent).toBe(100);

    const over = usagePayload({ primary: 130, secondary: -10 });
    const clamped = normalizeUsageResponse(over, NOW_ISO);
    expect(clamped.primary?.usedPercent).toBe(100);
    expect(clamped.secondary?.usedPercent).toBe(0);
  });

  it('handles a missing secondary window and unlimited credits', () => {
    const raw: Record<string, unknown> = {
      plan_type: 'go',
      rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 2592000, reset_at: Math.floor(NOW_MS / 1000) + 100 } },
      credits: { has_credits: false, unlimited: true }
    };
    const quota = normalizeUsageResponse(raw, NOW_ISO);
    expect(quota.secondary).toBeUndefined();
    expect(quota.primary?.label).toBe('每月窗口');
    expect(quota.credits?.unlimited).toBe(true);
  });

  it('throws QuotaFormatError for malformed or error payloads', () => {
    expect(() => normalizeUsageResponse(null, NOW_ISO)).toThrow(QuotaFormatError);
    expect(() => normalizeUsageResponse({}, NOW_ISO)).toThrow(QuotaFormatError);
    expect(() => normalizeUsageResponse({ error: { message: 'bad things' } }, NOW_ISO)).toThrow(/bad things/);
  });
});

describe('normalizeResetCredits', () => {
  it('normalizes available count and credit details', () => {
    const snapshot = normalizeResetCredits(resetCreditsPayload(), NOW_ISO);
    expect(snapshot.availableCount).toBe(2);
    expect(snapshot.credits).toHaveLength(2);
    expect(snapshot.credits[0].expiresAt).toBe('2027-07-18T08:38:59.000Z');
    expect(snapshot.credits[0].title).toContain('Full reset');
  });

  it('derives available count from statuses when omitted', () => {
    const snapshot = normalizeResetCredits(
      { credits: [{ id: 'a', status: 'available' }, { id: 'b', status: 'used' }] },
      NOW_ISO
    );
    expect(snapshot.availableCount).toBe(1);
  });

  it('throws for junk', () => {
    expect(() => normalizeResetCredits(null, NOW_ISO)).toThrow(QuotaFormatError);
    expect(() => normalizeResetCredits({ available: 2 }, NOW_ISO)).toThrow(QuotaFormatError);
  });
});

describe('parseAccountCheck', () => {
  const accountId = 'acct-1111-2222-3333';

  it('selects the workspace matching the credential account id and parses an active subscription', () => {
    const raw = accountCheckPayload(accountId);
    (raw.accounts as Record<string, unknown>)['other-workspace'] = {
      account: { account_id: 'someone-else', plan_type: 'free' },
      entitlement: { has_active_subscription: false, expires_at: '2020-01-01T00:00:00Z' },
      last_active_subscription: { will_renew: false }
    };
    const result = parseAccountCheck(raw, accountId, NOW_ISO);
    expect(result.planType).toBe('plus');
    expect(result.subscription?.source).toBe('billing');
    expect(result.subscription?.state).toBe('active');
    expect(result.subscription?.expiresAt).toBe('2027-01-08T11:03:33.000Z');
    expect(result.subscription?.renewsAt).toBe('2027-01-08T12:03:33.000Z');
    expect(result.subscription?.willRenew).toBe(true);
    expect(result.subscription?.hasActiveSubscription).toBe(true);
    expect(result.subscription?.billingPeriod).toBe('monthly');
  });

  it('refuses to use another workspace when the account id does not match', () => {
    const result = parseAccountCheck(accountCheckPayload('another-account'), accountId, NOW_ISO);
    expect(result.planType).toBeUndefined();
    expect(result.subscription).toBeUndefined();
  });

  it('classifies canceling, past due and inactive subscriptions', () => {
    const canceling = parseAccountCheck(accountCheckPayload(accountId, { state: 'canceling' }), accountId, NOW_ISO);
    expect(canceling.subscription?.state).toBe('canceling');
    expect(canceling.subscription?.willRenew).toBe(false);
    expect(canceling.subscription?.cancelsAt).toBe('2027-01-08T11:03:33.000Z');

    const pastDue = parseAccountCheck(accountCheckPayload(accountId, { state: 'past_due' }), accountId, NOW_ISO);
    expect(pastDue.subscription?.state).toBe('past_due');
    expect(pastDue.subscription?.isDelinquent).toBe(true);

    const inactive = parseAccountCheck(accountCheckPayload(accountId, { state: 'inactive' }), accountId, NOW_ISO);
    expect(inactive.subscription?.state).toBe('inactive');
    expect(inactive.subscription?.hasActiveSubscription).toBe(false);
  });

  it('handles free plans without payment info as inactive and does not invent an expiry', () => {
    const raw = { accounts: { x: { account: { account_id: accountId, plan_type: 'free' }, entitlement: {} } } };
    const result = parseAccountCheck(raw, accountId, NOW_ISO);
    expect(result.planType).toBe('free');
    expect(result.subscription?.state).toBe('inactive');
    expect(result.subscription?.expiresAt).toBeUndefined();
  });

  it('handles top-level workspace shapes and missing ids', () => {
    const raw = {
      account: { account_id: 'a1', plan_type: 'pro' },
      entitlement: { has_active_subscription: true, expires_at: 1799999999, billing_period: 'yearly' },
      last_active_subscription: { will_renew: true }
    };
    const result = parseAccountCheck(raw, undefined, NOW_ISO);
    expect(result.planType).toBe('pro');
    expect(result.subscription?.state).toBe('active');
    expect(result.subscription?.billingPeriod).toBe('yearly');
    expect(result.subscription?.expiresAt).toBeTruthy();
  });

  it('reads nested subscription status, auto-renew and cancel-at-period-end fields', () => {
    const nested = {
      accounts: {
        [accountId]: {
          account: { account_id: accountId, plan_type: 'plus' },
          subscription: {
            status: 'active',
            current_period_start: '2026-12-08T00:00:00Z',
            current_period_end: '2027-01-08T00:00:00Z',
            cancel_at_period_end: true
          }
        }
      }
    };
    const canceling = parseAccountCheck(nested, accountId, NOW_ISO);
    expect(canceling.subscription).toMatchObject({
      state: 'canceling',
      willRenew: false,
      expiresAt: '2027-01-08T00:00:00.000Z',
      activeStartAt: '2026-12-08T00:00:00.000Z',
      source: 'billing'
    });

    const pastDue = parseAccountCheck(
      {
        accounts: {
          [accountId]: {
            account: { account_id: accountId, plan_type: 'plus' },
            subscription: { status: 'past_due', auto_renew: false, current_period_end: '2027-01-08T00:00:00Z' }
          }
        }
      },
      accountId,
      NOW_ISO
    );
    expect(pastDue.subscription?.state).toBe('past_due');
    expect(pastDue.subscription?.willRenew).toBe(false);

    const canceledPast = parseAccountCheck(
      {
        accounts: {
          [accountId]: {
            account: { account_id: accountId, plan_type: 'plus' },
            subscription: { status: 'canceled', current_period_end: '2026-12-01T00:00:00Z' }
          }
        }
      },
      accountId,
      NOW_ISO
    );
    expect(canceledPast.subscription?.state).toBe('inactive');
  });

  it('returns an empty result for non-objects', () => {
    expect(parseAccountCheck(null, accountId, NOW_ISO)).toEqual({});
    expect(parseAccountCheck('nope', accountId, NOW_ISO)).toEqual({});
  });
});

describe('subscriptionFromClaims', () => {
  it('marks future claim dates as active and past claim dates as unknown', () => {
    const future = subscriptionFromClaims(
      { planType: 'plus', subscriptionStartAt: '2026-11-08T00:00:00Z', subscriptionActiveUntil: '2027-01-08T00:00:00Z' },
      NOW_ISO
    );
    expect(future?.source).toBe('id_token');
    expect(future?.state).toBe('active');
    expect(future?.expiresAt).toBe('2027-01-08T00:00:00.000Z');

    const stale = subscriptionFromClaims({ planType: 'plus', subscriptionActiveUntil: '2026-10-10T00:00:00Z' }, NOW_ISO);
    expect(stale?.state).toBe('unknown');
    expect(subscriptionFromClaims({ planType: 'plus' }, NOW_ISO)).toBeUndefined();
  });
});
