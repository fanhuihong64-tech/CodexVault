import { WindowStart, type WindowProps } from '../components/WindowStart';
import { ResetTimer } from '../components/ResetTimer';
import { useState } from 'react';
import {
  ArrowRightLeft,
  ChevronRight,
  Plus,
  RefreshCw,
  Search,
  UsersRound,
  Ellipsis,
  Clock3,
} from 'lucide-react';
import {
  accountName,
  accountStatusLabel,
  cn,
  formatDateTime,
  initials,
  planLabel,
  relativeTime,
} from '../lib';
import { Heading, IconButton, Tabs, EmptyState, Pill } from '../components/UI';
import type { AccountView, QuotaWindow, VaultSnapshot } from '../types';

export interface AccountsProps {
  snapshot: VaultSnapshot;
  refreshingAll: boolean;
  refreshingIds: Set<string>;
  onRefresh: () => void;
  onOne: (id: string) => void;
  onSelect: (id: string) => void;
  onSwitch: (id: string) => void;
  onAdd: () => void;
}
export function AccountActions(p: AccountsProps) {
  return (
    <>
      <IconButton
        className="btn"
        label="刷新全部额度"
        onClick={p.onRefresh}
        disabled={p.refreshingAll || !!p.refreshingIds.size || !p.snapshot.accounts.length}
      >
        <RefreshCw size={16} className={cn(p.refreshingAll && 'spin')} />
      </IconButton>
      <button className="btn btn--primary" onClick={p.onAdd}>
        <Plus size={17} />
        添加账户
      </button>
    </>
  );
}
export function Identity({ account: a, active = false }: { account: AccountView; active?: boolean }) {
  const name = accountName(a);
  const hue = [248, 180, 25, 330, 209][Array.from(a.id).reduce((s, c) => s + c.charCodeAt(0), 0) % 5];
  return (
    <div className="identity">
      <span className="avatar" style={{ '--h': hue } as React.CSSProperties}>
        {initials(name)}
      </span>
      <div>
        <strong>
          <span className="ellipsis" title={name}>
            {name}
          </span>
          {active && <em>当前</em>}
        </strong>
        <small className="ellipsis">{a.email && a.email !== name ? a.email : a.spaceId}</small>
      </div>
    </div>
  );
}
export function Meter({
  quota,
  threshold,
  secondary = false,
}: {
  quota?: QuotaWindow;
  threshold: number;
  secondary?: boolean;
}) {
  const value = quota?.remainingPercent;
  return (
    <div
      className={cn('meter', secondary && 'second', value != null && value <= threshold && 'low')}
      title={quota ? quota.label + ' · ' + formatDateTime(quota.resetsAt) + ' 重置' : '暂无数据'}
    >
      <div className="track">
        <i style={{ width: Math.min(100, Math.max(0, value ?? 0)) + '%' }} />
      </div>
      <b>{value == null ? '—' : Math.round(value) + '%'}</b>
    </div>
  );
}
function Status({ a }: { a: AccountView }) {
  const reauth = a.needsRelogin || a.status === 'reauth';
  const label = reauth
    ? '需重登'
    : a.status === 'error'
      ? '异常'
      : a.status !== 'ok'
        ? accountStatusLabel(a.status)
        : a.stale
          ? '待更新'
          : a.lowQuota
            ? '低额度'
            : '正常';
  return (
    <Pill dot tone={reauth || a.status === 'error' ? 'danger' : label === '正常' ? 'ok' : 'warn'}>
      {label}
    </Pill>
  );
}
function Switch({ p, a }: { p: AccountsProps; a: AccountView }) {
  const can =
    a.id !== p.snapshot.activeAccountId && a.authMode === 'oauth' && !a.needsRelogin && a.status !== 'reauth';
  return (
    <button
      className={cn('btn btn--sm', can && 'switch-btn')}
      onClick={() => (can ? p.onSwitch(a.id) : p.onSelect(a.id))}
    >
      {can ? (
        <>
          <ArrowRightLeft size={14} />
          切换
        </>
      ) : (
        <>
          详情
          <ChevronRight size={14} />
        </>
      )}
    </button>
  );
}
export function Ledger({ p, all }: { p: AccountsProps; all: () => void }) {
  const rows = [...p.snapshot.accounts]
    .sort((a, b) => Number(b.id === p.snapshot.activeAccountId) - Number(a.id === p.snapshot.activeAccountId))
    .slice(0, 6);
  const threshold = p.snapshot.settings.lowQuotaThreshold;
  return (
    <section className="ledger card">
      <header>
        <h2>
          账户概览 <span className="count">{p.snapshot.accounts.length}</span>
        </h2>
        <button onClick={all} className="text-link">
          查看全部 <ChevronRight size={15} />
        </button>
      </header>
      <div className="ledger-row labels">
        <span>账户</span>
        <span>套餐</span>
        <span>短期剩余</span>
        <span>长期剩余</span>
        <span>状态</span>
        <span>操作</span>
      </div>
      {rows.map((a) => (
        <div className="ledger-row" key={a.id} onClick={() => p.onSelect(a.id)}>
          <button className="plain" aria-label={'查看 ' + accountName(a)}>
            <Identity account={a} active={p.snapshot.activeAccountId === a.id} />
          </button>
          <span className="plan ellipsis" title={planLabel(a.planType)}>
            {a.authMode === 'api_key' ? 'API' : planLabel(a.planType)}
          </span>
          <Meter quota={a.quota?.primary} threshold={threshold} />
          <Meter secondary quota={a.quota?.secondary} threshold={threshold} />
          <Status a={a} />
          <div onClick={(e) => e.stopPropagation()}>
            <Switch p={p} a={a} />
          </div>
        </div>
      ))}
    </section>
  );
}
const filters = ['全部', '正常', '低额度', '需处理'] as const;
export function matches(a: AccountView, q: string, filter: (typeof filters)[number]) {
  const ok = a.status === 'ok' && !a.stale && !a.needsRelogin;
  return (
    (filter === '全部' || (filter === '正常' ? ok && !a.lowQuota : filter === '低额度' ? a.lowQuota : !ok)) &&
    [accountName(a), a.note, a.spaceId, a.email, a.accountId, a.planType].some((x) =>
      x?.toLowerCase().includes(q.trim().toLowerCase()),
    )
  );
}
export function AccountsPage(p: AccountsProps & WindowProps) {
  const [q, set] = useState(''),
    [filter, choose] = useState<(typeof filters)[number]>('全部');
  const { snapshot: s } = p;
  const rows = s.accounts.filter((a) => matches(a, q, filter));
  return (
    <div className="page">
      <Heading title="账户库">
        <WindowStart {...p} shortcut />
        <AccountActions {...p} />
      </Heading>
      <div className="between">
        <label className="search">
          <Search size={16} />
          <input
            aria-label="搜索账户"
            placeholder="搜索名称、邮箱或备注"
            value={q}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <Tabs label="账户筛选" options={filters} value={filter} onChange={choose} />
      </div>
      <section className="grid accounts">
        {rows.map((a) => {
          const active = a.id === s.activeAccountId,
            busy = p.refreshingIds.has(a.id) || p.refreshingAll;
          return (
            <article key={a.id} className={cn('card account', active && 'current')}>
              <div className="between">
                <button className="plain" onClick={() => p.onSelect(a.id)}>
                  <Identity account={a} active={active} />
                </button>
                <IconButton label="账户详情" onClick={() => p.onSelect(a.id)}>
                  <Ellipsis size={18} />
                </IconButton>
              </div>
              <div className="between">
                <span>
                  {planLabel(a.planType)} · {a.spaceId}
                </span>
                <Status a={a} />
              </div>
              {a.authMode === 'oauth' ? (
                <>
                  {[a.quota?.primary, a.quota?.secondary].map((w, i) => (
                    <div className="balance" key={i}>
                      <span>{w?.label.replace('窗口', '') || (i ? '长期' : '短期')}</span>
                      <Meter threshold={s.settings.lowQuotaThreshold} quota={w} secondary={!!i} />
                      <small>
                        <ResetTimer reset={w?.resetsAt} />
                      </small>
                    </div>
                  ))}
                </>
              ) : (
                <p>API Key · 仅保管</p>
              )}
              {a.note && (
                <p className="ellipsis" title={a.note}>
                  {a.note}
                </p>
              )}
              <footer>
                <small>
                  <Clock3 size={14} />
                  {a.lastSyncedAt ? relativeTime(a.lastSyncedAt) + '同步' : '尚未同步'}
                </small>
                {a.authMode === 'oauth' && (
                  <IconButton label="刷新额度" disabled={busy} onClick={() => p.onOne(a.id)}>
                    <RefreshCw size={15} className={cn(busy && 'spin')} />
                  </IconButton>
                )}
                <Switch a={a} p={p} />
              </footer>
            </article>
          );
        })}
      </section>
      {!rows.length && (
        <EmptyState
          icon={<UsersRound />}
          title={s.accounts.length ? '没有匹配的账户' : '还没有账户'}
          action={
            s.accounts.length ? (
              <button
                className="btn"
                onClick={() => {
                  set('');
                  choose('全部');
                }}
              >
                清空筛选
              </button>
            ) : (
              <button className="btn btn--primary" onClick={p.onAdd}>
                添加账户
              </button>
            )
          }
        />
      )}
    </div>
  );
}
