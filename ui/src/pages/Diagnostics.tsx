import { useState } from 'react';
import { RefreshCw, CheckCircle2, Search, ListRestart } from 'lucide-react';
import { Heading, Tabs, EmptyState, Pill } from '../components/UI';
import type { DiagnosticsSummary } from '../types';
import { cn, categoryLabel, formatDateTime } from '../lib';
const tabs = ['待处理', '已折叠', '应用日志', '数据源'] as const;
export function DiagnosticsPage({
  diagnostics: d,
  refreshing,
  clearing,
  onRefresh,
  onClear,
}: {
  diagnostics: DiagnosticsSummary | null;
  refreshing: boolean;
  clearing: boolean;
  onRefresh: () => void;
  onClear: () => void;
}) {
  const [tab, choose] = useState<(typeof tabs)[number]>('待处理'),
    [query, set] = useState('');
  const errors = d?.codexErrors.filter(
    (e) =>
      !!e.noise === (tab === '已折叠') &&
      [e.title, e.category, e.message, e.cause, e.ruleId]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  return (
    <div className="page">
      <Heading title="诊断">
        <button className="btn" title="折叠此刻之前的旧错误" disabled={clearing || !d} onClick={onClear}>
          <ListRestart size={16} />
          重置基线
        </button>
        <button className="btn btn--primary" disabled={refreshing} onClick={onRefresh}>
          <RefreshCw size={16} className={cn(refreshing && 'spin')} />
          重新扫描
        </button>
      </Heading>
      {!d ? (
        <div className="skeleton">等待读取诊断日志…</div>
      ) : (
        <>
          <section className="stats card">
            {[
              ['错误', d.codexErrorCount],
              ['重连', d.codexReconnects?.count],
              ['语音失败', d.codexRealtime?.voiceFailures],
              ['流式失败', d.codexRealtime?.streamFailures],
              ['已折叠', d.codexNoiseCount],
            ].map(([k, v]) => (
              <div key={k}>
                <small>{k}</small>
                <strong>{v ?? '—'}</strong>
              </div>
            ))}
          </section>
          <div className="between">
            <Tabs options={tabs} value={tab} onChange={choose} label="诊断分类" />
            <small>扫描于 {formatDateTime(d.checkedAt)}</small>
          </div>
          <section className="card">
            {tab === '数据源' ? (
              <>
                <h2>日志来源</h2>
                {d.codexSources?.map((src) => (
                  <div key={src.key} className="line">
                    <div className="grow">
                      <strong>{src.label}</strong>
                      <p>{src.path}</p>
                      <small>{src.detail}</small>
                    </div>
                    <Pill tone={src.available ? 'ok' : 'neutral'}>{src.available ? '可用' : '未找到'}</Pill>
                  </div>
                ))}
                <p>{d.logFile}</p>
              </>
            ) : tab === '应用日志' ? (
              d.appErrors.length ? (
                d.appErrors.map((e, i) => (
                  <details key={i}>
                    <summary>
                      {e.scope} · {formatDateTime(e.at)}
                    </summary>
                    <pre>
                      {e.message} {e.detail}
                    </pre>
                  </details>
                ))
              ) : (
                <p>暂无应用错误</p>
              )
            ) : (
              <>
                <label className="search">
                  <Search size={16} />
                  <input
                    aria-label="搜索日志"
                    placeholder="搜索错误或关键词"
                    value={query}
                    onChange={(e) => set(e.target.value)}
                  />
                </label>
                {errors?.length ? (
                  errors.map((e, i) => (
                    <details key={(e.id || e.message) + i}>
                      <summary>
                        <Pill tone={e.level === 'ERROR' ? 'danger' : 'warn'}>
                          {categoryLabel(e.category) || e.level}
                        </Pill>{' '}
                        {e.title || e.message.slice(0, 90)} · {e.occurrences || 1} 次
                      </summary>
                      <small>
                        {formatDateTime(e.lastAt || e.at)} · {e.source || e.file}
                      </small>
                      <p>{e.cause}</p>
                      <strong>{e.suggestion}</strong>
                      <pre>{[e.message, e.detail, ...(e.samples || [])].filter(Boolean).join('\n')}</pre>
                    </details>
                  ))
                ) : (
                  <EmptyState
                    icon={<CheckCircle2 />}
                    title={
                      query ? '没有匹配的日志' : d.codexLogAvailable ? '暂无记录' : '未找到 Codex 日志'
                    }
                  />
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
