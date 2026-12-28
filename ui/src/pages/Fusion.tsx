import { useState } from 'react';
import { RefreshCw, Download, Search, Copy } from 'lucide-react';
import { Tabs, Heading, IconButton } from '../components/UI';
import { Chart } from '../components/Chart';
import { analytics, useResource } from '../hooks/useResource';
import { tauri } from '../api';
import { cn, errorMessage, formatTokens, formatDurationMinutes, formatDateTime } from '../lib';
import type { FusionShare } from '../types';

const periods = ['24 小时', '7 天', '30 天'] as const;
const tabs = ['用量分布', '最近会话', '额度预测'] as const;

function Shares({ title, rows }: { title: string; rows: FusionShare[] }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {rows.length ? (
        rows.map((row) => (
          <div className="share" key={row.key} title={row.detail}>
            <strong className="ellipsis">{row.label}</strong>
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
export function FusionPage({ revision }: { revision?: number }) {
  const [period, choose] = useState<(typeof periods)[number]>(periods[0]),
    [tab, select] = useState<(typeof tabs)[number]>(tabs[0]);
  const [q, set] = useState(''),
    [syncing, sync] = useState(false),
    [note, report] = useState('');
  const {
    data: d,
    error,
    loading,
    reload,
  } = useResource(analytics, [24, 168, 720][periods.indexOf(period)], revision, 60000);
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
      {error && <div className="notice">{error}</div>}
      {loading && !d && <div className="skeleton" />}
      {d && (
        <>
          <section className="card analysis">
            <div className="stats">
              {[
                ['总 Token', formatTokens(d.totals.tokens)],
                ['输入', formatTokens(d.totals.input)],
                ['输出', formatTokens(d.totals.output)],
                ['推理', formatTokens(d.totals.reasoning)],
                ['缓存命中', Math.round(d.totals.cacheHitRate * 100) + '%'],
              ].map(([k, v]) => (
                <div key={k}>
                  <small>{k}</small>
                  <strong>{v}</strong>
                </div>
              ))}
            </div>
            <Chart data={d.timeline} days={period !== periods[0]} />
          </section>
          <div className="between">
            <Tabs options={tabs} value={tab} onChange={select} label="分析维度" />
            <small>
              {d.sources.rolloutFiles} 份会话日志 · {d.sources.usageEvents} 条用量记录
              {d.sources.truncatedFiles ? ' · 含截取样本' : ''}
            </small>
          </div>
          {tab === tabs[0] && (
            <div className="grid thirds">
              <Shares
                title="账户"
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
                  <input
                    placeholder="搜索会话、项目或模型"
                    value={q}
                    onChange={(e) => set(e.target.value)}
                  />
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
                      {[s.project, s.gitBranch, s.model, s.accountName, s.source]
                        .filter(Boolean)
                        .join(' · ')}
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
                <h2>{d.burn.accountName || '当前账户'} · 预计耗尽</h2>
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
