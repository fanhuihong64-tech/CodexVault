import type { ResumeAction } from '../types';
import { useState } from 'react';
import {
  ArrowUpRight,
  CircleAlert,
  UserRoundPlus,
  ChartSpline,
  Clock3,
  CalendarDays,
  ChevronRight,
} from 'lucide-react';
import { AccountActions, Ledger, type AccountsProps } from './Accounts';
import { Heading, IconButton, Tabs } from '../components/UI';
import { Chart } from '../components/Chart';
import { useUsage } from '../hooks/useResource';
import { accountName, cn, formatTokens, initials, planLabel } from '../lib';
import type { PageKey, QuotaWindow, ResumePoint } from '../types';

import { Continuation } from '../components/Continuation';
import { ResetTimer } from '../components/ResetTimer';
import { Weave } from '../components/Weave';

function Balance({
  quota: q,
  second = false,
  threshold,
}: {
  quota?: QuotaWindow;
  second?: boolean;
  threshold: number;
}) {
  const Icon = second ? CalendarDays : Clock3;
  const v = q?.remainingPercent;
  return (
    <div className={cn('quota', v != null && v <= threshold && 'low')}>
      <span>
        <Icon size={15} />
        {q?.label.replace('窗口', '').trim() || (second ? '长期' : '短期')}剩余
      </span>
      <strong>
        {v == null ? '—' : Math.round(v)}
        {v != null && <small>%</small>}
      </strong>
      <div className="track">
        <i style={{ width: Math.max(0, Math.min(100, v ?? 0)) + '%' }} />
      </div>
      <ResetTimer hero reset={q?.resetsAt} windowSeconds={q?.windowSeconds} />
    </div>
  );
}

const ranges = ['24 小时', '7 天'] as const;
function Usage({ revision, open }: { revision?: number; open: () => void }) {
  const [range, set] = useState<(typeof ranges)[number]>('24 小时');
  const days = range === '7 天';
  const { data, error, reload } = useUsage(days ? 168 : 24, '', revision);
  return (
    <section className="card usage">
      <div className="between">
        <button className="text-link" onClick={open}>
          <ChartSpline size={18} />
          Token 用量
          <ChevronRight size={14} />
        </button>
        <Tabs options={ranges} label="时间范围" value={range} onChange={set} />
      </div>
      {error ? (
        <button className="btn" title={error} onClick={reload}>
          重新加载
        </button>
      ) : data ? (
        <>
          <div className="usage-total">
            <strong title={String(data.totals.tokens)}>{formatTokens(data.totals.tokens)}</strong>
            <span>{data.totals.sessions} 个会话</span>
          </div>
          <Chart data={data.timeline} days={days} />
        </>
      ) : (
        <div className="skeleton" />
      )}
    </section>
  );
}

export function OverviewPage(
  p: AccountsProps & {
    go: (key: PageKey) => void;
    stop:()=>void;
    resuming: boolean;
    resume: (point: ResumePoint, action: ResumeAction) => void;
  },
) {
  const s = p.snapshot,
    a = s.accounts.find((a) => a.id === s.activeAccountId),
    point = s.resumePoint;
  return (
    <div className="page">
      <Heading title="总览">
        <AccountActions {...p} />
      </Heading>
      {s.meta.loadWarning && <div className="notice">{s.meta.loadWarning}</div>}
      {a && s.runtime && !s.runtime.authMatchesActive && (
        <button className="notice" onClick={p.onAdd}>
          <CircleAlert size={16} />
          本机登录与当前账户不一致，扫描登录
          <ArrowUpRight size={15} />
        </button>
      )}
      {point && !['dismissed', 'resumed'].includes(point.status) && (
        <Continuation
          key={point.id}
          point={point}
          busy={p.resuming}
          stop={s.settings.unattended?p.stop:undefined}
          resume={p.resume}
          matches={
            point.toAccountId === s.activeAccountId && !!s.runtime?.authMatchesActive && s.runtime.tokenUsable
          }
        />
      )}
      <div className="home-grid">
        <section className="feature">
          <Weave />
          {a ? (
            <>
              <div className="between">
                <button className="plain profile" onClick={() => p.onSelect(a.id)}>
                  <span className="avatar">{initials(accountName(a))}</span>
                  <div>
                    <small>
                      {a.needsRelogin ? '需重新登录' : a.stale ? '当前账户 · 待更新' : '当前账户'}
                    </small>
                    <div>
                      <b className="ellipsis">{accountName(a)}</b>
                      <em>{planLabel(a.planType)}</em>
                    </div>
                  </div>
                </button>
                <IconButton label="当前账户详情" onClick={() => p.onSelect(a.id)}>
                  <ArrowUpRight size={19} />
                </IconButton>
              </div>
              <div className="balances">
                <Balance quota={a.quota?.primary} threshold={s.settings.lowQuotaThreshold} />
                <Balance second quota={a.quota?.secondary} threshold={s.settings.lowQuotaThreshold} />
              </div>
            </>
          ) : (
            <div className="welcome">
              <UserRoundPlus size={27} />
              <h2>{s.accounts.length ? '选择当前账户' : '连接你的 Codex'}</h2>
              <p>{s.accounts.length ? '从下方账户中选择切换。' : '导入本机登录，查看剩余额度。'}</p>
              <button className="btn" onClick={s.accounts.length ? () => p.go('accounts') : p.onAdd}>
                {s.accounts.length ? '前往账户库' : '扫描本机登录'}
                <ArrowUpRight size={16} />
              </button>
            </div>
          )}
        </section>
        <Usage revision={s.revision} open={() => p.go('fusion')} />
      </div>
      {s.accounts.length > 0 ? (
        <Ledger p={p} all={() => p.go('accounts')} />
      ) : (
        <button className="card notice" onClick={() => p.go('settings')}>
          已有加密备份？前往设置恢复
          <ChevronRight size={15} />
        </button>
      )}
    </div>
  );
}
