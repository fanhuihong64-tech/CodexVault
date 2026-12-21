import { AlertTriangle, Coins, RefreshCw, Ticket } from 'lucide-react';
import type { AccountView, QuotaWindow } from '@shared/types';
import {
  formatResetTime,
  relativeTime,
  remainingUntil,
  resetCountdown,
  windowChipLabel
} from '../lib/format';
import { ResetRing } from './ResetRing';

interface QuotaCardProps {
  account: AccountView;
  threshold: number;
  now: number;
  refreshing: boolean;
}

function round(value: number): number {
  return Number.isInteger(value) ? value : Math.round(value * 10) / 10;
}

function usd(value: number): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
  } catch {
    return '$' + value.toFixed(2);
  }
}

function Bar({ value, tone, low }: { value: number; tone: 'blue' | 'teal'; low: boolean }) {
  const cls = 'bar__fill bar__fill--' + (low ? 'danger' : tone);
  return (
    <div className="bar bar--lg">
      <i className={cls} style={{ width: Math.max(2, Math.min(100, value)) + '%' }} />
    </div>
  );
}

function WindowBlock({ window, tone, threshold, now }: { window?: QuotaWindow; tone: 'blue' | 'teal'; threshold: number; now: number }) {
  if (!window) {
    return (
      <div className="qw qw--empty">
        <span className="qw__label">{tone === 'blue' ? '5 小时额度' : '额度窗口'}</span>
        <span className="empty-value">未返回</span>
      </div>
    );
  }
  const low = window.limitReached || window.usedPercent >= 100 || window.remainingPercent <= threshold;
  const reset = window.resetsAt ? resetCountdown(window.resetsAt, window.windowSeconds, now) : null;
  return (
    <div className="qw">
      <div className="qw__head">
        <span className="qw__label">{windowChipLabel(window) + '额度'}</span>
        {low && (
          <span className="state-pill state-pill--warn">
            <AlertTriangle size={12} />
            {window.limitReached || window.usedPercent >= 100 ? '已耗尽' : '告急'}
          </span>
        )}
      </div>
      <div className="qw__value">
        <span className={'qw__pct' + (low ? ' is-low' : '')}>{round(window.remainingPercent)}%</span>
        <span className="qw__caption">剩余</span>
        <span className="qw__used">已用 {round(window.usedPercent)}%</span>
      </div>
      <Bar value={window.remainingPercent} tone={tone} low={low} />
      <div className="qw__foot">
        {window.resetsAt && reset ? (
          <>
            <ResetRing fraction={reset.fraction} size={20} stroke={2.6} tone={low ? 'danger' : tone} />
            <span className={reset.expired ? 'qw__countdown is-low' : 'qw__countdown'}>{reset.expired ? '即将重置' : reset.text}</span>
            <span>· {formatResetTime(window.resetsAt, now)} 重置</span>
          </>
        ) : (
          <span>重置时间未知</span>
        )}
      </div>
    </div>
  );
}

export function QuotaCard({ account, threshold, now, refreshing }: QuotaCardProps) {
  const quota = account.quota;
  const updated = account.lastSyncedAt ? relativeTime(account.lastSyncedAt, now) : '尚未同步';

  if (!quota) {
    const title =
      account.authMode === 'api_key'
        ? 'API Key 不查询套餐额度'
        : account.needsRelogin
          ? '凭证已失效，需要重新登录'
          : account.status === 'error'
            ? '额度同步失败'
            : '尚未获取额度';
    const body = account.authMode === 'api_key' ? undefined : account.statusMessage;
    return (
      <section className="card">
        <div className="card-head">
          <h2>额度</h2>
        </div>
        <div className="empty-block">
          <strong>{title}</strong>
          {body && <p>{body}</p>}
        </div>
      </section>
    );
  }

  const extras: Array<{ key: string; name: string; window: QuotaWindow; tone: 'blue' | 'teal' }> = [];
  (quota.codeReview?.windows ?? []).forEach((window, index) => {
    extras.push({ key: 'review-' + index, name: '代码审查 · ' + windowChipLabel(window), window, tone: 'blue' });
  });
  quota.additional.forEach((extra, extraIndex) => {
    extra.windows.forEach((window, index) => {
      extras.push({
        key: 'extra-' + extraIndex + '-' + index,
        name: extra.name + ' · ' + windowChipLabel(window),
        window,
        tone: extraIndex % 2 === 0 ? 'teal' : 'blue'
      });
    });
  });

  const credits = quota.credits;
  const creditText = credits
    ? credits.unlimited
      ? '不限量'
      : credits.hasCredits || (credits.balance ?? 0) > 0
        ? credits.balance !== undefined
          ? usd(credits.balance)
          : '已开通'
        : '未购买'
    : undefined;
  const resetAvailable = account.resetCredits?.availableCount;
  const resetList = (account.resetCredits?.credits ?? [])
    .filter((credit) => credit.status === 'available')
    .sort((a, b) => (a.expiresAt ? Date.parse(a.expiresAt) : 9e15) - (b.expiresAt ? Date.parse(b.expiresAt) : 9e15))
    .slice(0, 2);

  return (
    <section className={'card' + (account.stale ? ' is-stale' : '')}>
      <div className="card-head">
        <h2>额度</h2>
        <span className="card-head__meta">
          {refreshing && <RefreshCw size={13} className="spin" />}
          {refreshing ? '正在查询…' : '更新于 ' + updated}
        </span>
      </div>

      <div className="quota-pair">
        <WindowBlock window={quota.primary} tone="blue" threshold={threshold} now={now} />
        <div className="quota-pair__divider" />
        <WindowBlock window={quota.secondary} tone="teal" threshold={threshold} now={now} />
      </div>

      {extras.length > 0 && (
        <div className="extra-list">
          {extras.map((item) => {
            const w = item.window;
            const low = w.limitReached || w.usedPercent >= 100 || w.remainingPercent <= threshold;
            const reset = w.resetsAt ? remainingUntil(w.resetsAt, now) : null;
            return (
              <div className="extra-row" key={item.key}>
                <span className="extra-row__name">{item.name}</span>
                <div className="bar extra-row__bar">
                  <i
                    className={'bar__fill bar__fill--' + (low ? 'danger' : item.tone)}
                    style={{ width: Math.max(2, Math.min(100, w.remainingPercent)) + '%' }}
                  />
                </div>
                <span className={'extra-row__pct' + (low ? ' is-low' : '')}>{round(w.remainingPercent)}%</span>
                <span className="extra-row__reset">
                  {w.resetsAt ? formatResetTime(w.resetsAt, now) + ' 重置' : '—'}
                  {reset && !reset.expired ? ' · ' + reset.text : ''}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {(creditText !== undefined || resetAvailable !== undefined) && (
        <div className="quota-meta">
          {creditText !== undefined && (
            <span className="quota-meta__item">
              <Coins size={14} />
              补充额度 <strong>{creditText}</strong>
            </span>
          )}
          {resetAvailable !== undefined && (
            <span className="quota-meta__item">
              <Ticket size={14} />
              重置机会 <strong>{resetAvailable > 0 ? resetAvailable + ' 次可用' : '暂无可用'}</strong>
            </span>
          )}
        </div>
      )}

      {resetList.length > 0 && (
        <div className="reset-list">
          {resetList.map((credit) => {
            const remain = credit.expiresAt ? remainingUntil(credit.expiresAt, now) : null;
            return (
              <div className="reset-row" key={credit.id}>
                <span className="reset-row__dot" />
                <span className="reset-row__title">{credit.title || '额度重置券'}</span>
                <span className="reset-row__expiry">
                  {credit.expiresAt
                    ? '有效期至 ' + formatResetTime(credit.expiresAt, now) + (remain && !remain.expired ? ' · 还有 ' + remain.text : '')
                    : '未返回到期时间'}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
