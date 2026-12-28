import { useEffect, useRef, useState } from 'react';
import type { AccountView, QuotaWindow } from './types';

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return String(Math.round(value));
}

export function formatPercent(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function formatDurationMinutes(minutes?: number): string {
  if (minutes == null || !Number.isFinite(minutes)) return '—';
  if (minutes <= 0) return '即将耗尽';
  if (minutes < 60) return `${Math.round(minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

/** Eases a number toward its target so quota jumps read like a live meter. */
export function useAnimatedNumber(target: number, duration = 700): number {
  const [value, setValue] = useState(target);
  const fromRef = useRef(target);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const from = fromRef.current;
    if (from === target) return;
    const started = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(from + (target - from) * eased);
      if (t < 1) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        fromRef.current = target;
      }
    };
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      fromRef.current = target;
    };
  }, [target, duration]);

  return value;
}

export function accountName(account: AccountView): string {
  return account.label?.trim() || account.name?.trim() || account.email?.trim() || '未命名账户';
}

export function initials(name: string): string {
  const clean = name.trim();
  if (!clean) return 'CV';
  const parts = clean.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function maskEmail(email?: string): string {
  if (!email) return '未绑定邮箱';
  const [name, domain] = email.split('@');
  if (!domain) return email;
  if (name.length <= 2) return name[0] + '••@' + domain;
  return name.slice(0, 2) + '•••@' + domain;
}

export function formatDate(value?: string, fallback = '—'): string {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
}

export function formatDateTime(value?: string, fallback = '—'): string {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${formatDate(value)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function relativeTime(value?: string): string {
  if (!value) return '—';
  const ms = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(ms)) return '—';
  if (ms < 0) {
    const ahead = Math.abs(ms);
    if (ahead < 3_600_000) return `${Math.max(1, Math.round(ahead / 60_000))} 分钟后`;
    if (ahead < 86_400_000) return `${Math.round(ahead / 3_600_000)} 小时后`;
    return `${Math.round(ahead / 86_400_000)} 天后`;
  }
  if (ms < 60_000) return '刚刚';
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} 分钟前`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} 小时前`;
  return `${Math.round(ms / 86_400_000)} 天前`;
}

export function planLabel(plan?: string): string {
  switch ((plan || '').toLowerCase()) {
    case 'plus':
      return 'Plus';
    case 'pro':
      return 'Pro';
    case 'team':
      return 'Team';
    case 'free':
      return 'Free';
    case 'enterprise':
      return 'Enterprise';
    default:
      return plan ? plan.toUpperCase() : 'Codex';
  }
}

export function accountStatusLabel(status: string): string {
  switch (status) {
    case 'ok':
      return '同步正常';
    case 'reauth':
      return '需要重新登录';
    case 'error':
      return '同步异常';
    case 'idle':
      return '待同步';
    default:
      return status;
  }
}

export function subscriptionLabel(state?: string, willRenew?: boolean): string {
  switch (state) {
    case 'active':
      return willRenew === false ? '生效中 · 将到期' : '生效中 · 自动续费';
    case 'canceling':
      return '生效中 · 已关闭续费';
    case 'past_due':
      return '扣费异常';
    case 'inactive':
      return '已失效';
    default:
      return '会员状态待同步';
  }
}

export function quotaWindows(account: AccountView): QuotaWindow[] {
  const out: QuotaWindow[] = [];
  if (account.quota?.primary) out.push(account.quota.primary);
  if (account.quota?.secondary) out.push(account.quota.secondary);
  return out;
}

export function sourceLabel(source: string): string {
  switch (source) {
    case 'local':
      return '本机导入';
    case 'login':
      return 'OAuth 登录';
    case 'file':
      return '文件导入';
    case 'manual':
      return '手动添加';
    default:
      return source;
  }
}

export function causeLabel(cause: string): string {
  switch (cause) {
    case 'healthy':
      return '链路健康';
    case 'direct-ok':
      return '直连可用';
    case 'codex-reconnect':
      return 'Codex 重连';
    case 'proxy-upstream':
      return '代理上游异常';
    case 'proxy-down':
      return '代理未启动';
    case 'dns':
      return 'DNS 异常';
    case 'no-proxy':
      return '缺少代理';
    default:
      return cause;
  }
}

export function categoryLabel(category?: string): string {
  switch (category) {
    case 'network':
      return '网络';
    case 'environment':
      return '环境';
    case 'mcp':
      return 'MCP';
    case 'thread':
      return '会话';
    case 'tool':
      return '工具';
    case 'storage':
      return '存储';
    case 'ui':
      return '界面';
    case 'runtime':
      return '运行时';
    case 'noise':
      return '噪声';
    default:
      return '未知';
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return '操作失败，请重试。';
}