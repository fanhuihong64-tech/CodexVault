import { ExternalLink } from 'lucide-react';
import { USAGE_PAGE_URL } from '@shared/constants';
import { normalizePlan, planLabel } from '@shared/format';
import type { AccountView } from '@shared/types';
import type { UiTone } from '../lib/format';
import {
  billingPeriodLabel,
  formatDate,
  formatDateLong,
  relativeTime,
  remainingUntil
} from '../lib/format';

interface SubscriptionCardProps {
  account: AccountView;
  now: number;
}

interface SubView {
  chip: string;
  tone: UiTone;
  heading: string;
  dateIso?: string;
  headline?: string;
}

function resolveView(account: AccountView): SubView {
  const sub = account.subscription;
  const plan = normalizePlan(account.planType ?? sub?.planType);
  const paidPlan = !!plan && !['free', 'unknown'].includes(plan);

  if (plan === 'free' && (!sub || sub.state === 'inactive' || sub.source === 'none' || sub.state === 'unknown')) {
    return { chip: 'Free', tone: 'neutral', heading: '当前套餐', headline: 'Free 套餐' };
  }
  if (!sub || sub.source === 'none') {
    return { chip: '未获取', tone: 'neutral', heading: '会员有效期', headline: '—' };
  }

  const dateIso = sub.state === 'canceling' ? sub.cancelsAt ?? sub.expiresAt ?? sub.renewsAt : sub.expiresAt ?? sub.cancelsAt ?? sub.renewsAt;
  switch (sub.state) {
    case 'active':
      return {
        chip: sub.source === 'id_token' ? '令牌声明' : '生效中',
        tone: sub.source === 'id_token' ? 'warn' : 'ok',
        heading: sub.expiresAt ? '会员有效期至' : sub.renewsAt ? '下次续费日' : '会员有效期',
        dateIso,
        headline: '—'
      };
    case 'canceling':
      return { chip: '已关闭续费', tone: 'warn', heading: '会员到期日', dateIso, headline: '—' };
    case 'past_due':
      return { chip: '扣款异常', tone: 'danger', heading: '会员有效期至', dateIso, headline: '—' };
    case 'inactive':
      return {
        chip: '已失效',
        tone: 'danger',
        heading: '订阅已结束',
        dateIso,
        headline: '无有效订阅'
      };
    default:
      return {
        chip: sub.source === 'id_token' ? '声明待校准' : '待确认',
        tone: sub.source === 'id_token' ? 'warn' : 'neutral',
        heading: sub.source === 'id_token' ? '声明有效期' : '会员有效期',
        dateIso,
        headline: '—'
      };
  }
}

export function SubscriptionCard({ account, now }: SubscriptionCardProps) {
  const sub = account.subscription;
  const plan = normalizePlan(account.planType ?? sub?.planType);

  if (account.authMode === 'api_key') {
    return (
      <section className="card">
        <div className="card-head">
          <h2>会员</h2>
        </div>
        <div className="empty-block">
          <strong>API Key 不适用</strong>
        </div>
      </section>
    );
  }

  const view = resolveView(account);
  const countdown = view.dateIso ? remainingUntil(view.dateIso, now) : null;
  const startMs = sub?.source === 'billing' && sub.activeStartAt ? Date.parse(sub.activeStartAt) : NaN;
  const endMs = sub?.source === 'billing' && view.dateIso ? Date.parse(view.dateIso) : NaN;
  const validPeriod = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;
  const elapsed = validPeriod ? Math.min(100, Math.max(0, Math.round(((now - startMs) / (endMs - startMs)) * 100))) : 0;

  const sourceTitle = sub?.source === 'billing' ? '账单接口' : sub?.source === 'id_token' ? '令牌声明' : '未获取';
  const openUsage = (): void => {
    void window.codexvault.openExternal(USAGE_PAGE_URL).catch(() => undefined);
  };

  return (
    <section className={'card' + (account.stale ? ' is-stale' : '')}>
      <div className="card-head">
        <h2>会员</h2>
        <span className={'state-pill state-pill--' + view.tone}>{view.chip}</span>
      </div>

      <div className="sub-plan">ChatGPT {planLabel(plan)}</div>
      <span className="sub-label">{view.heading}</span>
      {view.dateIso ? (
        <div className="sub-date-row">
          <span className="sub-date">{formatDateLong(view.dateIso)}</span>
          {countdown && (
            <span className={'sub-countdown' + (countdown.expired ? ' is-expired' : '')}>
              {countdown.expired ? '已到期' : '还有 ' + Math.ceil(countdown.ms / 86_400_000) + ' 天'}
            </span>
          )}
        </div>
      ) : (
        <div className="sub-date-row">
          <span className="sub-date sub-date--none">{view.headline ?? '—'}</span>
        </div>
      )}

      {validPeriod && (
        <div className="sub-period">
          <div className="bar">
            <i
              className={'bar__fill ' + (sub?.state === 'past_due' ? 'bar__fill--danger' : 'bar__fill--blue')}
              style={{ width: Math.max(2, elapsed) + '%' }}
            />
          </div>
          <div className="sub-period__dates">
            <span>{formatDate(sub?.activeStartAt)}</span>
            <span>{elapsed}% 已过</span>
            <span>{formatDate(view.dateIso)}</span>
          </div>
        </div>
      )}

      <dl className="facts-grid">
        <div>
          <dt>{sub?.willRenew === false ? '续费状态' : '下次续费日'}</dt>
          <dd>
            {sub?.willRenew === false
              ? sub.cancelsAt || sub.expiresAt
                ? '已关闭 · ' + formatDate(sub.cancelsAt ?? sub.expiresAt)
                : '已关闭续费'
              : sub?.renewsAt
                ? formatDate(sub.renewsAt)
                : '—'}
          </dd>
        </div>
        <div>
          <dt>自动续费</dt>
          <dd>{sub?.willRenew === true ? '开启' : sub?.willRenew === false ? '已关闭' : '未知'}</dd>
        </div>
        <div>
          <dt>计费周期</dt>
          <dd>{billingPeriodLabel(sub?.billingPeriod)}</dd>
        </div>
        <div>
          <dt>数据来源</dt>
          <dd>{sourceTitle}{sub ? ' · ' + relativeTime(sub.checkedAt, now) : ''}</dd>
        </div>
      </dl>

      <button className="card-link" onClick={openUsage}>
        查看用量面板
        <ExternalLink size={13} />
      </button>
    </section>
  );
}
