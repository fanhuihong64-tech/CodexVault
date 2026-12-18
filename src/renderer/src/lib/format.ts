import { planLabel, windowShortLabel } from '@shared/format';
import type { AccountView, QuotaWindow } from '@shared/types';

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function parseMs(iso?: string): number {
  if (!iso) return NaN;
  return Date.parse(iso);
}

export function formatDate(iso?: string): string {
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatDateTime(iso?: string): string {
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatDateDots(iso?: string): string {
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
}

export function formatClock(iso?: string): string {
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatResetTime(iso: string | undefined, nowMs: number): string {
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return '重置时间未知';
  const target = new Date(ms);
  const now = new Date(nowMs);
  const dayStart = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((dayStart(target) - dayStart(now)) / 86_400_000);
  const clock = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
  if (dayDiff === 0) return `今天 ${clock}`;
  if (dayDiff === 1) return `明天 ${clock}`;
  if (dayDiff === -1) return `昨天 ${clock}`;
  const datePart = target.getFullYear() === now.getFullYear() ? `${target.getMonth() + 1}月${target.getDate()}日` : `${target.getFullYear()}年${target.getMonth() + 1}月${target.getDate()}日`;
  return `${datePart} ${clock}`;
}

export function relativeTime(iso: string | undefined, nowMs: number): string {
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return '尚未同步';
  const diff = nowMs - ms;
  if (diff < 45_000) return '刚刚';
  if (diff < 0) {
    const abs = Math.abs(diff);
    if (abs < 3_600_000) return `${Math.max(1, Math.round(abs / 60_000))} 分钟后`;
    if (abs < 86_400_000) return `${Math.round(abs / 3_600_000)} 小时后`;
    return formatDate(iso);
  }
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return formatDate(iso);
}

export interface Remaining {
  expired: boolean;
  ms: number;
  text: string;
}

export function remainingUntil(iso: string | undefined, nowMs: number): Remaining {
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return { expired: false, ms: 0, text: '未知' };
  const diff = ms - nowMs;
  if (diff <= 0) return { expired: true, ms: 0, text: '已到期' };
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.floor((diff % 86_400_000) / 3_600_000);
  const minutes = Math.floor((diff % 3_600_000) / 60_000);
  let text: string;
  if (days > 0) text = hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
  else if (hours > 0) text = `${hours} 小时 ${minutes} 分`;
  else text = `${Math.max(1, minutes)} 分钟`;
  return { expired: false, ms: diff, text };
}

export function remainingDays(iso: string | undefined, nowMs: number): string {
  const info = remainingUntil(iso, nowMs);
  if (info.expired) {
    const ms = parseMs(iso);
    if (!Number.isFinite(ms)) return '到期时间未知';
    const days = Math.max(1, Math.floor((nowMs - ms) / 86_400_000));
    return `已于 ${days} 天前到期`;
  }
  const days = Math.ceil(info.ms / 86_400_000);
  return `还有 ${days} 天`;
}

export function maskId(value?: string): string {
  if (!value) return '未提供';
  if (value.length <= 10) return value;
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function monogram(text: string | undefined): string {
  const raw = (text ?? '').trim();
  if (!raw) return 'C';
  const beforeAt = raw.includes('@') ? raw.split('@')[0] : raw;
  const parts = beforeAt.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2 && /^[a-zA-Z]/.test(parts[0]) && /^[a-zA-Z]/.test(parts[1])) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return beforeAt.slice(0, /^[a-zA-Z0-9]/.test(beforeAt) ? 2 : 1).toUpperCase();
}

export function avatarTone(text: string | undefined): number {
  const raw = text ?? 'codex';
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) hash = (hash * 31 + raw.charCodeAt(i)) >>> 0;
  return hash % 5;
}

export interface ExpiryInfo {
  tone: 'ok' | 'warn' | 'danger' | 'muted';
  dateLabel: string;
  relative: string;
}

export function tokenExpiryInfo(iso: string | undefined, nowMs: number): ExpiryInfo {
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return { tone: 'muted', dateLabel: '—', relative: '' };
  const diff = ms - nowMs;
  if (diff <= 0) return { tone: 'danger', dateLabel: formatDateTime(iso), relative: '已过期' };
  const info = remainingUntil(iso, nowMs);
  if (diff <= 24 * 3_600_000) return { tone: 'danger', dateLabel: formatDateTime(iso), relative: `${info.text}后到期` };
  if (diff <= 7 * 86_400_000) return { tone: 'warn', dateLabel: formatDateTime(iso), relative: `${Math.ceil(diff / 86_400_000)} 天后到期` };
  return { tone: 'ok', dateLabel: formatDateTime(iso), relative: `${Math.ceil(diff / 86_400_000)} 天后到期` };
}

export function billingPeriodLabel(value?: string): string {
  if (!value) return '未提供';
  const key = value.toLowerCase();
  if (key.includes('year') || key.includes('annual')) return '按年计费';
  if (key.includes('month')) return '按月计费';
  if (key.includes('week')) return '按周计费';
  if (key.includes('day')) return '按日计费';
  if (key.includes('quarter')) return '按季度计费';
  return value;
}

export function sourceLabel(source: string): string {
  if (source === 'local') return '本机 Codex 同步';
  if (source === 'file') return 'auth.json 文件导入';
  if (source === 'login') return '账号登录';
  return '手动填写令牌';
}

export function authModeLabel(mode: string): string {
  return mode === 'api_key' ? 'API Key' : 'ChatGPT OAuth';
}

export function planDisplay(value?: string | null): string {
  return planLabel(value);
}


export function formatDateLong(iso?: string): string {
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function countdownText(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00:00';
  const totalSeconds = Math.ceil(ms / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const clock = pad2(hours) + ':' + pad2(minutes) + ':' + pad2(seconds);
  return days > 0 ? days + ' 天 ' + clock : clock;
}

export interface ResetCountdown {
  expired: boolean;
  remainingMs: number;
  fraction: number | null;
  text: string;
}

export function resetCountdown(resetsAt: string | undefined, windowSeconds: number | undefined, nowMs: number): ResetCountdown {
  const target = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(target)) return { expired: false, remainingMs: 0, fraction: null, text: '重置时间未知' };
  const remainingMs = target - nowMs;
  const totalMs = typeof windowSeconds === 'number' && windowSeconds > 0 ? windowSeconds * 1000 : null;
  const fraction = totalMs ? Math.max(0, Math.min(1, remainingMs / totalMs)) : null;
  if (remainingMs <= 0) return { expired: true, remainingMs: 0, fraction: 0, text: '即将重置' };
  return { expired: false, remainingMs, fraction, text: countdownText(remainingMs) };
}

export function windowChipLabel(window: QuotaWindow): string {
  if (window.windowSeconds === 18000) return '5 小时';
  if (window.windowSeconds === 604800) return '每周';
  if (window.windowSeconds === 2592000) return '每月';
  if (window.windowSeconds === 86400) return '24 小时';
  return window.label.replace(/窗口$/, '') || windowShortLabel(window.windowSeconds, window.kind);
}

export function accountDisplayName(account: { label?: string; name?: string; email?: string }): string {
  return account.label?.trim() || account.name?.trim() || account.email?.trim() || 'Codex 账户';
}

export type UiTone = 'ok' | 'warn' | 'danger' | 'neutral' | 'blue';

export function accountStatusInfo(account: AccountView): { label: string; tone: UiTone } {
  if (account.authMode === 'api_key') return { label: 'API Key', tone: 'neutral' };
  if (account.status === 'reauth') return { label: '需重新登录', tone: 'danger' };
  if (account.status === 'error') return { label: account.stale ? '同步异常 · 缓存' : '同步异常', tone: 'warn' };
  if (account.status === 'idle') return { label: '等待同步', tone: 'neutral' };
  if (account.lowQuota) return { label: '额度告急', tone: 'warn' };
  if (account.stale) return { label: '缓存数据', tone: 'warn' };
  return { label: '正常', tone: 'ok' };
}

export { windowShortLabel };
