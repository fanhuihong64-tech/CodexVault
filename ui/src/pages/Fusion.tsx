import { useState } from 'react';
import { RefreshCw, Download, Search, Copy, UserRound, ArrowUpRight, Activity } from 'lucide-react';
import { Tabs, Heading, IconButton } from '../components/UI';
import { UsageMetrics, type Metric } from '../components/UsageMetrics';
import { useUsage } from '../hooks/useResource';
import { tauri } from '../api';
import { accountName, cn, errorMessage, formatTokens, formatDurationMinutes, formatDateTime } from '../lib';
import type { FusionShare, AccountView } from '../types';

const periods = ['1 小时', '24 小时', '7 天', '30 天'] as const;
const tabs = ['用量分布', '最近会话', '额度预测'] as const;

function Shares({
  title,
  rows,
  onSelect,
}: {
  title: string;
  rows: FusionShare[];
  onSelect?: (id: string) => void;
}) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {rows.length ? (
        rows.map((row) => (
          <div className="share" key={row.key} title={row.detail}>
            {onSelect && !row.key.startsWith('unknown') ? (
              <button className="account-drill" onClick={() => onSelect(row.key)}>
                <strong className="ellipsis">{row.label}</strong>
                <ArrowUpRight size={13} />
              </button>
            ) : (
              <strong className="ellipsis">{row.label}</strong>
            )}
            <span>{formatTokens(row.tokens)}</span>
            <div className="track">
              <i style={{ width: Math.min(100, row.share * 100) + '%' }} />
            </div>
          </div>
        ))
      ) : (
        <p>暂无数据</p>
      )}
    </section>
  );
}
export function FusionPage({
  revision,
  accounts,
  activeId,
}: {
  revision?: number;
  accounts: AccountView[];
  activeId?: string | null;
}) {
  const [metric, setMetric] = useState<Metric>('total');
  const [filter, setFilter] = useState('');
  const scope = accounts.some((a) => a.id === filter) ? filter : '';
  const [period, choose] = useState<(typeof periods)[number]>(periods[1]),
    [tab, select] = useState<(typeof tabs)[number]>(tabs[0]);
  const [q, set] = useState(''),
    [syncing, sync] = useState(false),
    [note, report] = useState('');
  const {
    data: d,
    error,
    loading,
    reload,
  } = useUsage([1, 24, 168, 720][periods.indexOf(period)], scope, revision);
  const syncNow = async () => {
    sync(true);
    try {
      const result = await tauri.fusionSyncQuota();
      report('扫描 ' + result.scanned + ' 个会话，更新 ' + result.updated.length + ' 个账户');
      reload();
    } catch (e) {
      report(errorMessage(e));
    } finally {
      sync(false);
    }
  };
  const rows = d?.sessions.filter((s) =>
    [s.title, s.model, s.project, s.accountName].join(' ').toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <div className="page">
      <Heading title="用量分析">
        <Tabs options={periods} value={period} onChange={choose} label="分析范围" />
        <IconButton label="刷新分析" className="btn" disabled={loading} onClick={reload}>
          <RefreshCw size={16} className={cn(loading && 'spin')} />
        </IconButton>
      </Heading>
      <div className="usage-toolbar">
        <label className="scope-select">
          <UserRound size={15} />
          <select aria-label="统计账户" value={scope} onChange={(e) => setFilter(e.target.value)}>
            <option value="">全部账户</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a)}
                {activeId === a.id ? ' · 当前' : ''}
                {a.spaceId ? ' · ' + a.spaceId : ''}
              </option>
            ))}
          </select>
        </label>
        {scope && (
          <button className="text-link" onClick={() => setFilter('')}>
            清除筛选
          </button>
        )}
        <span className="grow" />
        {d && (
          <small className="live-reading" title="本地日志变动时刷新，统计按会话归属估算">
            <Activity size={14} />近 1 小时 <b>{formatTokens(d.sources.lastHourTokens ?? 0)}</b> ·{' '}
            {formatDateTime(d.generatedAt).slice(-5)} 更新
          </small>
        )}
      </div>
      {error && <div className="notice">{error}</div>}
      {loading && !d && <div className="skeleton" />}
      {d && (
        <>
          <UsageMetrics
            metric={metric}
            setMetric={setMetric}
            data={d}
            days={period === periods[2] || period === periods[3]}
          />
          <div className="between">
            <Tabs options={tabs} value={tab} onChange={select} label="分析维度" />
            <small title="按会话创建者归属。推理已包含在输出中，缓存已包含在输入中。线程回退可能包含更早的累计用量。">
              {d.sources.usageEvents === 0 && d.totals.tokens > 0
                ? '线程累计估算 · '
                : d.sources.estimatedFiles
                  ? '含旧版估算 · '
                  : '本地采样 · '}
              {d.sources.rolloutFiles} 份会话日志 · {d.sources.usageEvents} 条用量记录
              {d.sources.truncatedFiles ? ' · 含截取样本' : ''}
            </small>
          </div>
          {tab === tabs[0] && (
            <div className="grid thirds">
              <Shares
                title="账户"
                onSelect={scope ? undefined : setFilter}
                rows={d.accounts.map((a) => ({
                  key: a.id,
                  label: a.name,
                  tokens: a.tokens,
                  share: a.tokens / Math.max(1, d.totals.tokens),
                  detail: a.sessions + ' 个会话',
                }))}
              />
              <Shares title="模型" rows={d.models} />
              <Shares title="项目" rows={d.projects} />
            </div>
          )}
          {tab === tabs[1] && (
            <section className="card">
              <div className="between">
                <label className="search">
                  <Search size={16} />
                  <input placeholder="搜索会话、项目或模型" value={q} onChange={(e) => set(e.target.value)} />
                </label>
                <small role="status">{note || rows?.length + ' 个会话'}</small>
              </div>
              {rows?.map((s) => (
                <div key={s.id} className="line">
                  <div className="grow">
                    <strong className="ellipsis" title={s.title}>
                      {s.archived ? '[归档] ' : ''}
                      {s.title}
                    </strong>
                    <small className="ellipsis" title={s.cwd}>
                      {[s.project, s.gitBranch, s.model, s.accountName, s.source].filter(Boolean).join(' · ')}
                    </small>
                  </div>
                  <span>{formatTokens(s.tokensUsed)}</span>
                  <small>{formatDateTime(s.updatedAt)}</small>
                  <IconButton
                    label="复制会话 ID"
                    onClick={() =>
                      navigator.clipboard.writeText(s.id).then(
                        () => report('已复制会话 ID'),
                        () => report('复制失败'),
                      )
                    }
                  >
                    <Copy size={15} />
                  </IconButton>
                </div>
              ))}
            </section>
          )}
          {tab === tabs[2] && (
            <section className="card">
              <div className="between">
                <h2>
                  {d.burn.accountName ||
                    (scope ? accountName(accounts.find((a) => a.id === scope)!) : '当前账户')}{' '}
                  · 预计耗尽
                </h2>
                <button className="btn" onClick={syncNow} disabled={syncing}>
                  <Download size={15} />
                  同步原生额度
                </button>
              </div>
              {note && <p>{note}</p>}
              <div className="stats">
                {[
                  ['剩余时长', formatDurationMinutes(d.burn.minutesToExhaustion)],
                  ['每小时消耗', d.burn.tokensPerHour == null ? '—' : formatTokens(d.burn.tokensPerHour)],
                  [
                    '预估剩余 Token',
                    d.calibration.estimatedTokensRemaining == null
                      ? '—'
                      : formatTokens(d.calibration.estimatedTokensRemaining),
                  ],
                  ['校准样本', d.calibration.samples],
                ].map(([k, v]) => (
                  <div key={k}>
                    <small>{k}</small>
                    <strong>{v}</strong>
                  </div>
                ))}
              </div>
              {d.insights.map((i) => (
                <details key={i.key}>
                  <summary>{i.title}</summary>
                  <p>{i.detail}</p>
                </details>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}
