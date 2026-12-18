import { isPaidPlan, normalizePlan, windowLabel } from '../../shared/format';
import type {
  AdditionalLimit,
  CreditsInfo,
  QuotaSnapshot,
  QuotaWindow,
  ResetCredit,
  ResetCreditsSnapshot,
  SubscriptionSnapshot,
  SubscriptionState
} from '../../shared/types';
import { parseTimeToIso } from './jwt';

export class QuotaFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuotaFormatError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pickNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function pickBool(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1) return true;
  if (value === 'false' || value === 0) return false;
  return undefined;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value * 10) / 10));
}

function parseWindow(raw: unknown, kind: string): QuotaWindow | undefined {
  if (!isRecord(raw)) return undefined;
  const usedRaw = pickNumber(raw.used_percent ?? raw.usedPercent ?? raw.used_percentage ?? raw.utilization);
  if (usedRaw === undefined) return undefined;
  const usedPercent = clampPercent(usedRaw);
  const remainingPercent = clampPercent(100 - usedPercent);
  const windowSeconds = pickNumber(raw.limit_window_seconds ?? raw.window_seconds ?? raw.window_duration_seconds);
  const resetsAt = parseTimeToIso(raw.reset_at ?? raw.resets_at ?? raw.reset_time ?? raw.resetsAt);
  const limitReached = pickBool(raw.limit_reached ?? raw.limitReached);

  const window: QuotaWindow = {
    kind,
    label: windowLabel(windowSeconds, kind),
    usedPercent,
    remainingPercent
  };
  if (windowSeconds !== undefined && windowSeconds > 0) window.windowSeconds = windowSeconds;
  if (resetsAt) window.resetsAt = resetsAt;
  if (limitReached !== undefined) window.limitReached = limitReached;
  return window;
}

export function normalizeUsageResponse(raw: unknown, fetchedAt: string): QuotaSnapshot {
  if (!isRecord(raw)) throw new QuotaFormatError('额度响应不是有效的 JSON 对象');
  if (raw.error && !raw.rate_limit && !raw.rate_limits) {
    const message = isRecord(raw.error) ? pickString(raw.error.message) : pickString(raw.error);
    throw new QuotaFormatError(message ?? '额度接口返回错误');
  }
  const hasKnownKey = ['plan_type', 'rate_limit', 'rate_limits', 'credits', 'code_review_rate_limit', 'additional_rate_limits'].some(
    (key) => key in raw
  );
  if (!hasKnownKey) throw new QuotaFormatError('额度响应格式无法识别');

  const rate = isRecord(raw.rate_limit) ? raw.rate_limit : isRecord(raw.rate_limits) ? raw.rate_limits : {};
  const primary = parseWindow(rate.primary_window ?? rate.primary ?? raw.primary_window, 'primary');
  const secondary = parseWindow(rate.secondary_window ?? rate.secondary ?? raw.secondary_window, 'secondary');

  let codeReview: QuotaSnapshot['codeReview'];
  if (isRecord(raw.code_review_rate_limit)) {
    const reviewRaw = raw.code_review_rate_limit;
    const windows = [
      parseWindow(reviewRaw.primary_window ?? reviewRaw.primary, 'code_review_primary'),
      parseWindow(reviewRaw.secondary_window ?? reviewRaw.secondary, 'code_review_secondary')
    ].filter(Boolean) as QuotaWindow[];
    const limitReached = pickBool(reviewRaw.limit_reached ?? reviewRaw.limitReached);
    if (windows.length || limitReached !== undefined) {
      codeReview = { windows };
      if (limitReached !== undefined) codeReview.limitReached = limitReached;
    }
  }

  const additional: AdditionalLimit[] = [];
  const extrasRaw = Array.isArray(raw.additional_rate_limits)
    ? raw.additional_rate_limits
    : Array.isArray(raw.additional_limits)
      ? raw.additional_limits
      : [];
  extrasRaw.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const name = pickString(entry.name, entry.limit_name, entry.title, entry.metered_feature, entry.id) ?? `附加额度 ${index + 1}`;
    const id = pickString(entry.id, entry.metered_feature, entry.limit_name, entry.name) ?? `extra-${index}`;
    const rateObj = isRecord(entry.rate_limit) ? entry.rate_limit : entry;
    const windows = [
      parseWindow(rateObj.primary_window ?? rateObj.primary, `additional:${id}:primary`),
      parseWindow(rateObj.secondary_window ?? rateObj.secondary, `additional:${id}:secondary`)
    ].filter(Boolean) as QuotaWindow[];
    const limitReached = pickBool(entry.limit_reached ?? entry.limitReached ?? rateObj.limit_reached);
    if (!windows.length && limitReached === undefined) return;
    const extra: AdditionalLimit = { id, name, windows };
    if (limitReached !== undefined) extra.limitReached = limitReached;
    additional.push(extra);
  });

  let credits: CreditsInfo | undefined;
  if (isRecord(raw.credits)) {
    const source = raw.credits;
    const hasCredits = pickBool(source.has_credits ?? source.hasCredits) ?? false;
    const unlimited = pickBool(source.unlimited) ?? false;
    const balance = pickNumber(source.balance ?? source.available_balance ?? source.remaining);
    if (hasCredits || unlimited || balance !== undefined) {
      credits = { hasCredits, unlimited };
      if (balance !== undefined) credits.balance = balance;
    }
  }

  const isExhausted = (window?: QuotaWindow): boolean =>
    !!window && (window.limitReached === true || window.usedPercent >= 100 || window.remainingPercent <= 0);
  const limitReached =
    pickBool(rate.limit_reached ?? rate.limitReached ?? raw.limit_reached ?? raw.limitReached) === true ||
    isExhausted(primary) ||
    isExhausted(secondary) ||
    codeReview?.limitReached === true ||
    !!codeReview?.windows.some(isExhausted) ||
    additional.some((extra) => extra.limitReached === true || extra.windows.some(isExhausted));

  const quota: QuotaSnapshot = {
    additional,
    limitReached,
    fetchedAt
  };
  const planType = normalizePlan(pickString(raw.plan_type, raw.plan, raw.planType));
  if (planType) quota.planType = planType;
  if (primary) quota.primary = primary;
  if (secondary) quota.secondary = secondary;
  if (codeReview) quota.codeReview = codeReview;
  if (credits) quota.credits = credits;
  return quota;
}

export function normalizeResetCredits(raw: unknown, fetchedAt: string): ResetCreditsSnapshot {
  if (!isRecord(raw)) throw new QuotaFormatError('重置券响应格式无法识别');
  const listRaw = raw.credits ?? raw.reset_credits ?? raw.items ?? raw.data;
  if (listRaw !== undefined && !Array.isArray(listRaw)) throw new QuotaFormatError('重置券响应格式无法识别');
  const credits: ResetCredit[] = [];
  for (const item of (listRaw as unknown[] | undefined) ?? []) {
    if (!isRecord(item)) continue;
    const id = pickString(item.id, item.credit_id) ?? `credit-${credits.length}`;
    const status = (pickString(item.status) ?? 'unknown').toLowerCase();
    const credit: ResetCredit = { id, status };
    const title = pickString(item.title, item.name);
    const description = pickString(item.description);
    const resetType = pickString(item.reset_type, item.resetType);
    const grantedAt = parseTimeToIso(item.granted_at ?? item.grantedAt);
    const expiresAt = parseTimeToIso(item.expires_at ?? item.expiresAt);
    if (title) credit.title = title;
    if (description) credit.description = description;
    if (resetType) credit.resetType = resetType;
    if (grantedAt) credit.grantedAt = grantedAt;
    if (expiresAt) credit.expiresAt = expiresAt;
    credits.push(credit);
  }
  const availableRaw = pickNumber(raw.available_count ?? raw.availableCount);
  if (availableRaw === undefined && listRaw === undefined) throw new QuotaFormatError('重置券响应缺少可用数量');
  const availableCount = Math.max(0, Math.round(availableRaw ?? credits.filter((credit) => credit.status === 'available').length));
  return { availableCount, credits, fetchedAt };
}

export interface ClaimSubscriptionInput {
  planType?: string;
  subscriptionStartAt?: string;
  subscriptionActiveUntil?: string;
  subscriptionCheckedAt?: string;
}

/** Build a conservative fallback subscription view from OAuth token claims. */
export function subscriptionFromClaims(input: ClaimSubscriptionInput, checkedAt: string): SubscriptionSnapshot | undefined {
  if (!input.subscriptionActiveUntil && !input.subscriptionStartAt) return undefined;
  const planType = normalizePlan(input.planType);
  const startAt = parseTimeToIso(input.subscriptionStartAt);
  const untilAt = parseTimeToIso(input.subscriptionActiveUntil);
  if (!startAt && !untilAt) return undefined;
  const nowMs = Date.parse(checkedAt);
  const untilMs = untilAt ? Date.parse(untilAt) : NaN;
  const isFuture = Number.isFinite(untilMs) && untilMs > nowMs;
  const subscription: SubscriptionSnapshot = {
    // Token claims are snapshots captured at sign-in and are not updated on renewal.
    state: isFuture ? 'active' : 'unknown',
    source: 'id_token',
    checkedAt
  };
  if (planType) subscription.planType = planType;
  if (startAt) subscription.activeStartAt = startAt;
  if (untilAt) subscription.expiresAt = untilAt;
  return subscription;
}

interface WorkspaceEntry {
  key?: string;
  node: Record<string, unknown>;
}

function collectWorkspaces(raw: Record<string, unknown>): WorkspaceEntry[] {
  const entries: WorkspaceEntry[] = [];
  const visit = (key: string | undefined, value: unknown): void => {
    if (!isRecord(value)) return;
    const looksLikeWorkspace =
      isRecord(value.account) ||
      isRecord(value.entitlement) ||
      isRecord(value.last_active_subscription) ||
      Array.isArray(value.entitlements) ||
      typeof value.plan_type === 'string';
    if (looksLikeWorkspace) entries.push({ key, node: value });
    if (isRecord(value.accounts)) {
      for (const [childKey, child] of Object.entries(value.accounts)) visit(childKey, child);
    } else if (Array.isArray(value.accounts)) {
      value.accounts.forEach((child, index) => visit(String(index), child));
    }
  };
  if (isRecord(raw.accounts)) {
    for (const [key, value] of Object.entries(raw.accounts)) visit(key, value);
  } else if (Array.isArray(raw.accounts)) {
    raw.accounts.forEach((value, index) => visit(String(index), value));
  } else if (looksLikeWorkspaceRoot(raw)) {
    entries.push({ node: raw });
  }
  return entries;
}

function looksLikeWorkspaceRoot(raw: Record<string, unknown>): boolean {
  return isRecord(raw.account) || isRecord(raw.entitlement) || isRecord(raw.last_active_subscription);
}

export interface AccountCheckResult {
  subscription?: SubscriptionSnapshot;
  planType?: string;
}

function workspaceIds(entry: WorkspaceEntry): string[] {
  const account = isRecord(entry.node.account) ? entry.node.account : {};
  const ids = [
    pickString(account.account_id, account.id, account.workspace_id),
    pickString(entry.node.account_id, entry.node.workspace_id, entry.node.id),
    entry.key
  ].filter((value): value is string => !!value);
  return ids.map((value) => value.trim().toLowerCase());
}

/**
 * Parse /backend-api/accounts/check/v4-2023-04-27.
 * Only the workspace matching the credential's account_id is trusted.
 */
export function parseAccountCheck(raw: unknown, accountId: string | undefined, checkedAt: string): AccountCheckResult {
  if (!isRecord(raw)) return {};
  const entries = collectWorkspaces(raw);
  const target = accountId?.trim().toLowerCase();
  let chosen: WorkspaceEntry | undefined;

  if (target) {
    chosen = entries.find((entry) => workspaceIds(entry).includes(target));
  } else {
    const ordering = raw.account_ordering;
    if (Array.isArray(ordering) && ordering.length) {
      for (const orderedId of ordering) {
        if (typeof orderedId !== 'string') continue;
        const match = entries.find((entry) => workspaceIds(entry).includes(orderedId.toLowerCase()));
        if (match) {
          chosen = match;
          break;
        }
      }
    }
    chosen = chosen ?? entries.find((entry) => isRecord(entry.node.entitlement)) ?? entries[0];
  }

  if (!chosen) return {};

  const node = chosen.node;
  const account = isRecord(node.account) ? node.account : {};
  const entitlement = isRecord(node.entitlement) ? node.entitlement : {};
  const lastSub = isRecord(node.last_active_subscription) ? node.last_active_subscription : {};
  const entList = Array.isArray(node.entitlements) ? node.entitlements.filter(isRecord) : [];
  const firstEnt = entList[0] ?? {};

  const subscriptionInfo = isRecord(node.subscription) ? node.subscription : {};
  const planType = normalizePlan(
    pickString(
      account.plan_type,
      node.plan_type,
      entitlement.subscription_plan,
      firstEnt.subscription_plan,
      lastSub.subscription_plan,
      entitlement.plan_type,
      subscriptionInfo.plan_type,
      subscriptionInfo.plan,
      subscriptionInfo.subscription_plan,
      raw.plan_type
    )
  );

  const expiresAt = parseTimeToIso(
    entitlement.expires_at ??
      firstEnt.expires_at ??
      entitlement.active_until ??
      entitlement.current_period_end ??
      lastSub.expires_at ??
      lastSub.active_until ??
      entitlement.ends_at ??
      subscriptionInfo.expires_at ??
      subscriptionInfo.current_period_end ??
      subscriptionInfo.active_until ??
      subscriptionInfo.ends_at
  );
  const renewsAt = parseTimeToIso(
    entitlement.renews_at ??
      firstEnt.renews_at ??
      entitlement.next_renewal_at ??
      entitlement.current_period_end ??
      lastSub.renews_at ??
      subscriptionInfo.renews_at ??
      subscriptionInfo.next_renewal_at ??
      subscriptionInfo.current_period_end ??
      subscriptionInfo.next_billing_at
  );
  const cancelsAt = parseTimeToIso(
    entitlement.cancels_at ??
      firstEnt.cancels_at ??
      lastSub.cancels_at ??
      entitlement.cancel_at ??
      entitlement.canceled_at ??
      entitlement.cancelled_at ??
      firstEnt.cancel_at ??
      lastSub.canceled_at ??
      subscriptionInfo.cancels_at ??
      subscriptionInfo.cancel_at ??
      subscriptionInfo.canceled_at ??
      subscriptionInfo.cancelled_at
  );
  const billingPeriod = pickString(
    entitlement.billing_period,
    entitlement.billing_cycle,
    firstEnt.billing_period,
    lastSub.billing_period,
    entitlement.interval,
    subscriptionInfo.billing_period,
    subscriptionInfo.billing_cycle,
    subscriptionInfo.interval
  );
  const rawStatus = (
    pickString(
      subscriptionInfo.status,
      entitlement.status,
      firstEnt.status,
      lastSub.status
    ) ?? ''
  ).toLowerCase();
  const statusPastDue = /past[_ -]?due|unpaid|delinquent|payment[_ -]?failed/.test(rawStatus);
  const statusCanceled = /cancel|ended|terminated/.test(rawStatus);
  const hasActiveSubscription = pickBool(
    entitlement.has_active_subscription ??
      firstEnt.has_active_subscription ??
      lastSub.has_active_subscription ??
      entitlement.has_active ??
      subscriptionInfo.has_active_subscription ??
      subscriptionInfo.active
  );
  const isDelinquent = pickBool(
    entitlement.is_delinquent ??
      firstEnt.is_delinquent ??
      lastSub.is_delinquent ??
      subscriptionInfo.is_delinquent
  );
  const cancelAtPeriodEnd = pickBool(
    entitlement.cancel_at_period_end ??
      firstEnt.cancel_at_period_end ??
      lastSub.cancel_at_period_end ??
      subscriptionInfo.cancel_at_period_end
  );
  const explicitWillRenew = pickBool(
    lastSub.will_renew ??
      lastSub.auto_renew ??
      entitlement.will_renew ??
      entitlement.auto_renew ??
      firstEnt.will_renew ??
      firstEnt.auto_renew ??
      subscriptionInfo.will_renew ??
      subscriptionInfo.auto_renew
  );
  const willRenew =
    explicitWillRenew !== undefined
      ? explicitWillRenew
      : cancelAtPeriodEnd === true || statusCanceled
        ? false
        : cancelAtPeriodEnd === false && (isPaidPlan(planType) || rawStatus === 'active')
          ? true
          : undefined;
  const activeStartAt = parseTimeToIso(
    entitlement.active_start ??
      entitlement.current_period_start ??
      entitlement.starts_at ??
      firstEnt.active_start ??
      lastSub.active_start ??
      lastSub.started_at ??
      subscriptionInfo.active_start ??
      subscriptionInfo.current_period_start ??
      subscriptionInfo.starts_at ??
      subscriptionInfo.started_at
  );

  const hasAnySubscriptionInfo =
    !!expiresAt ||
    !!renewsAt ||
    !!cancelsAt ||
    hasActiveSubscription !== undefined ||
    isDelinquent !== undefined ||
    willRenew !== undefined ||
    !!billingPeriod ||
    !!rawStatus ||
    cancelAtPeriodEnd !== undefined;

  if (!hasAnySubscriptionInfo && !planType) return {};

  const nowMs = Date.parse(checkedAt);
  const expiresMs = expiresAt ? Date.parse(expiresAt) : NaN;
  const paid = isPaidPlan(planType);
  const expiresPast = Number.isFinite(expiresMs) && expiresMs < nowMs;
  let state: SubscriptionState = 'unknown';

  if (isDelinquent || statusPastDue) state = 'past_due';
  else if (hasActiveSubscription === false || (statusCanceled && expiresPast)) state = 'inactive';
  else if (statusCanceled || (cancelsAt && willRenew !== true) || (willRenew === false && (paid || hasActiveSubscription === true))) {
    state = 'canceling';
  } else if (hasActiveSubscription === true) {
    state = expiresPast && willRenew !== true ? 'inactive' : 'active';
  } else if (paid) {
    state = expiresPast && willRenew !== true ? 'inactive' : 'active';
  } else if (planType === 'free') state = 'inactive';
  else if (expiresAt || renewsAt) state = 'active';

  const subscription: SubscriptionSnapshot = {
    state,
    source: 'billing',
    checkedAt
  };
  if (planType) subscription.planType = planType;
  if (expiresAt) subscription.expiresAt = expiresAt;
  if (renewsAt) subscription.renewsAt = renewsAt;
  if (cancelsAt) subscription.cancelsAt = cancelsAt;
  if (activeStartAt) subscription.activeStartAt = activeStartAt;
  if (billingPeriod) subscription.billingPeriod = billingPeriod;
  if (willRenew !== undefined) subscription.willRenew = willRenew;
  if (hasActiveSubscription !== undefined) subscription.hasActiveSubscription = hasActiveSubscription;
  if (isDelinquent !== undefined) subscription.isDelinquent = isDelinquent;

  const result: AccountCheckResult = { subscription };
  if (planType) result.planType = planType;
  return result;
}
