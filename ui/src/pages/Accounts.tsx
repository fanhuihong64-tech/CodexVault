import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpRight, Check, CircleDollarSign, Clock3, Plus, RefreshCw, Search, ShieldAlert, Sparkles, UserRound, Wrench } from 'lucide-react';
import type { AccountView, MonitorAccountStatus, MonitorStatus, QuotaHistory, VaultSnapshot } from '../types';
import { accountName, accountStatusLabel, cn, formatDate, initials, planLabel, relativeTime, sourceLabel } from '../lib';
import { EmptyState, GlowCard, Gauge, Pill, SectionHead } from '../components/Glass';
import { QuotaTrend, refreshDueText } from '../components/Live';
import { tauri } from '../api';

interface Props {
  snapshot: VaultSnapshot;
  monitor: MonitorStatus | null;
  clock: number;
  refreshingIds: Set<string>;
  refreshingAll: boolean;
  switchingId: string | null;
  onRefreshOne: (id: string) => void;
  onRefreshAll: () => void;
  onAdd: () => void;
  onSelect: (id: string) => void;
  onSwitch: (id: string) => void;
}

type Filter = 'all' | 'ok' | 'low' | 'reauth';

function AccountCard({
  account,
  active,
  refreshing,
  switching,
  lane,
  history,
  now,
  onRefresh,
  onSelect,
  onSwitch
}: {
  account: AccountView;
  active: boolean;
  refreshing: boolean;
  switching: boolean;
  lane: MonitorAccountStatus | null;
  history: QuotaHistory | null;
  now: number;
  onRefresh: () => void;
  onSelect: () => void;
  onSwitch: () => void;
}) {
  const name = accountName(account);
  const primary = account.quota?.primary;
  const secondary = account.quota?.secondary;
  const isApi = account.authMode === 'api_key';

  return (
    <GlowCard tone={active ? 'accent' : account.status === 'reauth' ? 'danger' : account.lowQuota ? 'warn' : 'default'} interactive className={cn('account-card', active && 'is-active')}>
      <div className="account-card__top">
        <div className="account-card__identity">
          <span className="avatar">{initials(name)}</span>
          <div>
            <h3>{name}</h3>
            <p>{account.email || account.accountId || '未绑定邮箱'}</p>
          </div>
        </div>
        <div className="account-card__badges">
          {active ? <Pill tone="ok" dot>当前</Pill> : null}
          {account.status === 'reauth' ? <Pill tone="danger">需重登</Pill> : account.lowQuota ? <Pill tone="warn">低额度</Pill> : null}
          <Pill tone="neutral">{isApi ? 'API KEY' : planLabel(account.planType)}</Pill>
        </div>
      </div>

      <div className="account-card__body">
        {isApi ? (
          <div className="api-key-figure">
            <CircleDollarSign size={24} />
            <div>
              <strong>API Key 凭证</strong>
              <span>仅保存与加密，不参与 OAuth 额度刷新</span>
            </div>
          </div>
        ) : (
          <div className="account-card__gauges">
            <Gauge
              value={primary?.remainingPercent ?? 0}
              label={primary ? primary.label.replace('窗口', '') : '主额度'}
              sublabel={primary?.resetsAt ? relativeTime(primary.resetsAt) + '重置' : '待同步'}
              size="md"
              tone={(primary?.remainingPercent ?? 0) <= 15 ? 'amber' : 'cyan'}
              live={Boolean(lane?.live)}
            />
            <Gauge
              value={secondary?.remainingPercent ?? 0}
              label={secondary ? secondary.label.replace('窗口', '') : '周期额度'}
              sublabel={secondary?.resetsAt ? relativeTime(secondary.resetsAt) + '重置' : '待同步'}
              size="md"
              tone={(secondary?.remainingPercent ?? 0) <= 15 ? 'amber' : 'violet'}
              live={Boolean(lane?.live)}
            />
          </div>
        )}

        {account.note ? <p className="account-card__note">{account.note}</p> : null}

        {history && history.points.length > 1 ? (
          <div className="account-card__trend">
            <QuotaTrend history={history} compact tone={account.lowQuota ? 'amber' : 'cyan'} />
            <span className="account-card__trend-label">
              额度走势 · {history.points.length} 次刷新
            </span>
          </div>
        ) : null}

        <div className="account-card__meta">
          <div>
            <span>隔离空间</span>
            <strong className="mono">{account.spaceId}</strong>
          </div>
          <div>
            <span>凭证状态</span>
            <strong className={account.status === 'ok' ? 'is-ok' : account.status === 'reauth' ? 'is-danger' : 'is-warn'}>{accountStatusLabel(account.status)}</strong>
          </div>
          <div>
            <span>下次刷新</span>
            <strong>
              {lane?.inFlight ? '同步中…' : lane?.nextRefreshAt ? refreshDueText(lane.nextRefreshAt, now) : lane?.live ? '快车道' : '—'}
            </strong>
          </div>
          <div>
            <span>来源</span>
            <strong>{sourceLabel(account.source)}</strong>
          </div>
        </div>

        {account.statusMessage ? (
          <div className={cn('account-card__notice', account.status === 'reauth' && 'is-danger')}>
            <AlertTriangle size={14} />
            <span>{account.statusMessage}</span>
          </div>
        ) : null}
      </div>

      <div className="account-card__foot">
        <button type="button" className="btn btn--ghost btn--sm" onClick={onRefresh} disabled={refreshing || isApi}>
          <RefreshCw size={13} className={cn(refreshing && 'spin')} />
          {refreshing ? '刷新中' : '刷新额度'}
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onSelect}>
          详情
        </button>
        {active ? (
          <span className="account-card__current">
            <Check size={14} /> 正在使用
          </span>
        ) : (
          <button type="button" className="btn btn--primary btn--sm" onClick={onSwitch} disabled={switching || account.needsRelogin || isApi}>
            {switching ? '切换中…' : '设为当前'}
            {!switching ? <ArrowUpRight size={13} /> : null}
          </button>
        )}
      </div>
    </GlowCard>
  );
}

export function AccountsPage({ snapshot, monitor, clock, refreshingIds, refreshingAll, switchingId, onRefreshOne, onRefreshAll, onAdd, onSelect, onSwitch }: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [histories, setHistories] = useState<Record<string, QuotaHistory>>({});
  const historyKey = snapshot.accounts.map((a) => `${a.id}:${a.lastSyncedAt ?? ''}`).join('|');

  useEffect(() => {
    let cancelled = false;
    const targets = snapshot.accounts.filter((a) => a.authMode === 'oauth').slice(0, 12);
    void Promise.all(
      targets.map((account) =>
        tauri
          .quotaHistory(account.id)
          .then((history) => [account.id, history] as const)
          .catch(() => null)
      )
    ).then((results) => {
      if (cancelled) return;
      const next: Record<string, QuotaHistory> = {};
      for (const result of results) {
        if (result) next[result[0]] = result[1];
      }
      setHistories(next);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyKey]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.accounts.filter((account) => {
      if (filter === 'ok' && account.status !== 'ok') return false;
      if (filter === 'low' && !account.lowQuota) return false;
      if (filter === 'reauth' && account.status !== 'reauth') return false;
      if (!q) return true;
      return [accountName(account), account.email, account.accountId, account.spaceId, account.planType].some((value) => (value || '').toLowerCase().includes(q));
    });
  }, [snapshot.accounts, query, filter]);

  const okCount = snapshot.accounts.filter((a) => a.status === 'ok').length;
  const lowCount = snapshot.accounts.filter((a) => a.lowQuota).length;
  const reauthCount = snapshot.accounts.filter((a) => a.status === 'reauth').length;

  return (
    <div className="page">
      <SectionHead
        eyebrow="ACCOUNT VAULT"
        title="账户与隔离空间"
        description={`${snapshot.accounts.length} 个账户 · ${okCount} 个同步正常 · 每个账户拥有独立加密凭证空间`}
        actions={
          <>
            <button type="button" className="btn btn--ghost" onClick={onRefreshAll} disabled={refreshingAll || snapshot.accounts.length === 0}>
              <RefreshCw size={15} className={cn(refreshingAll && 'spin')} />
              {refreshingAll ? '刷新中…' : '刷新全部'}
            </button>
            <button type="button" className="btn btn--primary" onClick={onAdd}>
              <Plus size={15} />
              添加账户
            </button>
          </>
        }
      />

      <div className="toolbar glass-card">
        <div className="search-box">
          <Search size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索名称、邮箱、空间编号…" aria-label="搜索账户" />
        </div>
        <div className="segmented" role="tablist" aria-label="账户筛选">
          <button type="button" className={cn(filter === 'all' && 'is-active')} onClick={() => setFilter('all')}>
            全部 <span>{snapshot.accounts.length}</span>
          </button>
          <button type="button" className={cn(filter === 'ok' && 'is-active')} onClick={() => setFilter('ok')}>
            正常 <span>{okCount}</span>
          </button>
          <button type="button" className={cn(filter === 'low' && 'is-active')} onClick={() => setFilter('low')}>
            低额度 <span>{lowCount}</span>
          </button>
          <button type="button" className={cn(filter === 'reauth' && 'is-active')} onClick={() => setFilter('reauth')}>
            需重登 <span>{reauthCount}</span>
          </button>
        </div>
      </div>

      {snapshot.accounts.length === 0 ? (
        <GlowCard className="onboarding-card">
          <EmptyState
            icon={<Sparkles size={26} />}
            title="还没有账户"
            description="扫码本机 Codex 登录、粘贴 auth.json 或手动填写令牌，开始构建你的融合凭证库。"
            action={
              <button type="button" className="btn btn--primary" onClick={onAdd}>
                <Plus size={15} /> 添加第一个账户
              </button>
            }
          />
        </GlowCard>
      ) : filtered.length === 0 ? (
        <GlowCard className="onboarding-card">
          <EmptyState icon={<Search size={24} />} title="没有匹配的账户" description="调整搜索关键词或筛选条件。" />
        </GlowCard>
      ) : (
        <div className="account-grid">
          {filtered.map((account) => (
            <AccountCard
              key={account.id}
              account={account}
              active={account.id === snapshot.activeAccountId}
              refreshing={refreshingIds.has(account.id) || refreshingAll}
              switching={switchingId === account.id}
              lane={monitor?.accounts.find((a) => a.id === account.id) || null}
              history={histories[account.id] || null}
              now={clock}
              onRefresh={() => onRefreshOne(account.id)}
              onSelect={() => onSelect(account.id)}
              onSwitch={() => onSwitch(account.id)}
            />
          ))}
        </div>
      )}

      <div className="account-footnote">
        <span><ShieldAlert size={14} /> 凭证使用本机系统安全存储加密，明文不会写入日志或云端备份。</span>
        <span><Clock3 size={14} /> 最近检查：{snapshot.runtime?.checkedAt ? formatDate(snapshot.runtime.checkedAt) + ' ' + relativeTime(snapshot.runtime.checkedAt) : '—'}</span>
        <span><Wrench size={14} /> 切换账户时保留 Codex 历史与 config.toml，仅原子替换 auth.json。</span>
        <span><UserRound size={14} /> 数据目录：{snapshot.meta.dataDir}</span>
      </div>
    </div>
  );
}