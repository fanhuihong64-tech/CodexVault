import type { QuotaSnapshot, QuotaWindow } from './types';

const PLAN_NAMES: Record<string, string> = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
  education: 'Edu',
  enterprise_edu: 'Enterprise Edu',
  self_serve_business_usage_based: 'Business',
  team_usage_based: 'Team',
  unknown: '未知套餐'
};

export function normalizePlan(value?: string | null): string | undefined {
  if (!value) return undefined;
  const raw = String(value).trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === 'chatgptplusplan') return 'plus';
  if (raw === 'chatgptproplan') return 'pro';
  if (raw === 'chatgptfreeplan') return 'free';
  if (raw === 'chatgptgoplan') return 'go';
  if (raw === 'chatgptteamplan') return 'team';
  if (raw === 'chatgptbusinessplan') return 'business';
  if (raw === 'chatgptenterpriseplan') return 'enterprise';
  return raw.replace(/^chatgpt/, '').replace(/plan$/, '') || raw;
}

export function planLabel(value?: string | null): string {
  const key = normalizePlan(value);
  if (!key) return '未知套餐';
  if (PLAN_NAMES[key]) return PLAN_NAMES[key];
  return key
    .split(/[_-]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function isPaidPlan(value?: string | null): boolean {
  const key = normalizePlan(value);
  return !!key && !['free', 'unknown'].includes(key);
}

export function windowLabel(seconds: number | undefined, kind = 'primary'): string {
  if (!seconds || seconds <= 0) {
    return kind === 'secondary' ? '周期窗口' : kind === 'primary' ? '主额度窗口' : '额度窗口';
  }
  if (seconds === 18000) return '5 小时窗口';
  if (seconds === 604800) return '每周窗口';
  if (seconds === 2592000) return '每月窗口';
  if (seconds === 86400) return '每日窗口';
  if (seconds % 86400 === 0) return `${seconds / 86400} 天窗口`;
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时窗口`;
  if (seconds % 60 === 0) return `${seconds / 60} 分钟窗口`;
  return `${seconds} 秒窗口`;
}

export function windowShortLabel(seconds: number | undefined, kind: string): string {
  if (seconds === 18000) return '5H';
  if (seconds === 604800) return '7D';
  if (seconds === 2592000) return '30D';
  if (seconds === 86400) return '24H';
  const label = windowLabel(seconds, kind);
  return label.replace(/窗口$/, '').toUpperCase();
}

export function allWindows(quota: QuotaSnapshot | undefined): QuotaWindow[] {
  if (!quota) return [];
  const list: QuotaWindow[] = [];
  if (quota.primary) list.push(quota.primary);
  if (quota.secondary) list.push(quota.secondary);
  if (quota.codeReview) list.push(...quota.codeReview.windows);
  for (const extra of quota.additional ?? []) list.push(...extra.windows);
  return list;
}

export function lowestRemaining(quota: QuotaSnapshot | undefined): number | null {
  if (!quota) return null;
  const core = [quota.primary, quota.secondary].filter(Boolean) as QuotaWindow[];
  const pool = core.length ? core : allWindows(quota);
  if (!pool.length) return null;
  return Math.min(...pool.map((w) => w.remainingPercent));
}

export function isLowQuota(quota: QuotaSnapshot | undefined, threshold: number): boolean {
  if (!quota) return false;
  if (quota.limitReached) return true;
  const remaining = lowestRemaining(quota);
  return remaining !== null && remaining <= threshold;
}

export function authStatusLabel(status: string, authMode?: string): string {
  if (authMode === 'api_key') return 'API Key · 不适用';
  switch (status) {
    case 'ok':
      return '凭证有效';
    case 'reauth':
      return '需重新登录';
    case 'error':
      return '同步异常';
    case 'idle':
      return '等待首次查询';
    default:
      return '状态未知';
  }
}
