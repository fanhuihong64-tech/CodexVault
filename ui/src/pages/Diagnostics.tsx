import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BellRing,
  Bug,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clock3,
  Database,
  FileText,
  FolderGit2,
  Gauge,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Trash2,
  WifiOff
} from 'lucide-react';
import type { DiagnosticsSummary, VaultSnapshot } from '../types';
import { categoryLabel, cn, formatDateTime, relativeTime } from '../lib';
import { EmptyState, GlowCard, Pill, SectionHead } from '../components/Glass';

interface Props {
  diagnostics: DiagnosticsSummary | null;
  snapshot: VaultSnapshot;
  refreshing: boolean;
  clearing: boolean;
  onRefresh: () => void;
  onClear: () => void;
}

function severityTone(level: string): 'danger' | 'warn' | 'info' {
  if (level === 'fatal' || level === 'critical' || level === 'error') return 'danger';
  if (level === 'warn' || level === 'warning') return 'warn';
  return 'info';
}

export function DiagnosticsPage({ diagnostics, snapshot, refreshing, clearing, onRefresh, onClear }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showNoise, setShowNoise] = useState(false);

  const realErrors = useMemo(() => (diagnostics?.codexErrors || []).filter((e) => !e.noise), [diagnostics]);
  const noiseErrors = useMemo(() => (diagnostics?.codexErrors || []).filter((e) => e.noise), [diagnostics]);
  const errorCount = diagnostics?.codexErrorCount ?? 0;
  const noiseCount = diagnostics?.codexNoiseCount ?? 0;
  const reconnect = diagnostics?.codexReconnects;
  const env = diagnostics?.codexEnvironment;
  const realtime = diagnostics?.codexRealtime;

  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderError = (entry: (typeof realErrors)[number], index: number, noise = false) => {
    const key = (entry.id || entry.ruleId || entry.message) + ':' + index;
    const open = expanded.has(key);
    const occ = entry.occurrences ?? 1;
    return (
      <div key={key} className={cn('error-entry', noise && 'is-noise', `error-entry--${severityTone(entry.level)}`)}>
        <button type="button" className="error-entry__head" onClick={() => toggle(key)}>
          <span className="error-entry__chevron">{open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</span>
          <span className="error-entry__icon">
            {noise ? <CircleDot size={15} /> : entry.level === 'error' || entry.level === 'fatal' ? <AlertCircle size={16} /> : <AlertTriangle size={16} />}
          </span>
          <span className="error-entry__main">
            <span className="error-entry__title">
              <strong>{entry.title || entry.message}</strong>
              <Pill tone={noise ? 'neutral' : severityTone(entry.level)}>×{occ}</Pill>
              <Pill tone="neutral">{categoryLabel(entry.category)}</Pill>
            </span>
            <span className="error-entry__meta">
              <span>{formatDateTime(entry.lastAt || entry.at)}</span>
              <span>{relativeTime(entry.lastAt || entry.at)}</span>
              {entry.file ? <span className="mono">{entry.file}</span> : null}
            </span>
          </span>
        </button>
        {open ? (
          <div className="error-entry__body">
            {entry.cause ? (
              <div className="error-block">
                <span>原因</span>
                <p>{entry.cause}</p>
              </div>
            ) : null}
            {entry.suggestion ? (
              <div className="error-block error-block--action">
                <span>建议</span>
                <p>{entry.suggestion}</p>
              </div>
            ) : null}
            <div className="error-block">
              <span>原始样本</span>
              {entry.samples?.length ? (
                <div className="error-samples">
                  {entry.samples.map((sample, i) => (
                    <pre key={i} className="mono">{sample}</pre>
                  ))}
                </div>
              ) : (
                <pre className="mono">{entry.detail || entry.message}</pre>
              )}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="page page--diagnostics">
      <SectionHead
        eyebrow="DIAGNOSTICS LAB"
        title="诊断与报错归因"
        description="同时读取 Codex 桌面日志与核心日志数据库，按规则分组、折叠噪声，并区分本地代理注入问题与上游波动。"
        actions={
          <>
            <button type="button" className="btn btn--ghost" onClick={onRefresh} disabled={refreshing}>
              <RefreshCw size={15} className={cn(refreshing && 'spin')} />
              {refreshing ? '扫描中…' : '重新扫描'}
            </button>
            <button type="button" className="btn btn--ghost" onClick={onClear} disabled={clearing || !diagnostics}>
              <Trash2 size={15} />
              {clearing ? '清理中…' : '清理诊断基线'}
            </button>
          </>
        }
      />

      <div className="diag-metrics">
        <GlowCard tone={errorCount > 0 ? 'warn' : 'success'} className="diag-metric">
          <span className="diag-metric__icon">{errorCount > 0 ? <Bug size={18} /> : <CheckCircle2 size={18} />}</span>
          <div>
            <strong>{errorCount}</strong>
            <span>待处理错误</span>
            <small>{diagnostics?.codexClearedAt ? '基线 ' + relativeTime(diagnostics.codexClearedAt) : '全量日志窗口'}</small>
          </div>
        </GlowCard>
        <GlowCard className="diag-metric">
          <span className="diag-metric__icon"><Sparkles size={18} /></span>
          <div>
            <strong>{noiseCount}</strong>
            <span>已折叠噪声</span>
            <small>不计入告警数量</small>
          </div>
        </GlowCard>
        <GlowCard tone={reconnect?.active ? 'danger' : 'default'} className="diag-metric">
          <span className="diag-metric__icon">{reconnect?.active ? <WifiOff size={18} /> : <ShieldCheck size={18} />}</span>
          <div>
            <strong>{reconnect?.count ?? 0}</strong>
            <span>durable 重连</span>
            <small>{reconnect?.active ? '仍在重连' : '当前无活动循环'}</small>
          </div>
        </GlowCard>
        <GlowCard className="diag-metric">
          <span className="diag-metric__icon"><BellRing size={18} /></span>
          <div>
            <strong>{realtime?.voiceFailures ?? 0}</strong>
            <span>实时语音失败</span>
            <small>{realtime?.streamFailures ?? 0} 次流式通道异常</small>
          </div>
        </GlowCard>
      </div>

      <div className="diag-top-grid">
        <GlowCard className="panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">CODEX ENVIRONMENT</span>
              <h3><Database size={16} /> 环境与日志来源</h3>
            </div>
            <Pill tone={diagnostics?.codexLogAvailable ? 'ok' : 'warn'} dot>
              {diagnostics?.codexLogAvailable ? '日志可用' : '等待日志'}
            </Pill>
          </div>
          <div className="environment-grid">
            <div className="env-fact">
              <span className="env-fact__icon"><FolderGit2 size={16} /></span>
              <div>
                <span>Codex 桌面版</span>
                <strong>{env?.desktop?.version || snapshot.runtime?.activeAccountName ? env?.desktop?.version || 'Store / MSIX' : '未检测到'}</strong>
                <small>{env?.desktop?.flavor || 'desktop-msix'}</small>
              </div>
            </div>
            <div className="env-fact">
              <span className="env-fact__icon"><Database size={16} /></span>
              <div>
                <span>核心日志数据库</span>
                <strong>{env?.logSources.sqlite ? 'logs_2.sqlite 已连接' : '未找到'}</strong>
                <small>{env?.logSources.text ? '桌面文本日志已连接' : '无桌面文本日志'}</small>
              </div>
            </div>
            <div className="env-fact">
              <span className="env-fact__icon"><Gauge size={16} /></span>
              <div>
                <span>Codex Home</span>
                <strong className="mono ellipsis">{env?.codexHome || snapshot.meta.codexHome}</strong>
                <small>{snapshot.meta.history?.sessionFiles ?? 0} 个会话文件 · {snapshot.meta.history?.archivedFiles ?? 0} 个归档</small>
              </div>
            </div>
          </div>
          <div className="source-list">
            {(diagnostics?.codexSources || []).map((source) => (
              <div key={source.key + source.path} className={cn('source-row', source.available && 'is-available')}>
                <span className="source-row__dot" />
                <div className="source-row__text">
                  <strong>{source.label}</strong>
                  <span className="mono ellipsis">{source.path}</span>
                </div>
                <Pill tone={source.available ? 'ok' : 'neutral'}>{source.available ? '可用' : '未找到'}</Pill>
              </div>
            ))}
          </div>
        </GlowCard>

        <GlowCard className={cn('panel reconnect-detail-card', reconnect?.active && 'is-alert')}>
          <div className="panel__head">
            <div>
              <span className="eyebrow">RECONNECT TIMELINE</span>
              <h3><WifiOff size={16} /> 远程连接状态</h3>
            </div>
            <Pill tone={reconnect?.active ? 'danger' : 'ok'} dot>
              {reconnect?.active ? '仍在重连' : reconnect?.count ? '已恢复' : '稳定'}
            </Pill>
          </div>
          <div className="timeline">
            <div className="timeline-item is-done">
              <span className="timeline-item__dot" />
              <div>
                <strong>最近重连</strong>
                <small>{reconnect?.lastAt ? formatDateTime(reconnect.lastAt) : '无活动重连记录'}</small>
              </div>
            </div>
            <div className="timeline-item is-done">
              <span className="timeline-item__dot" />
              <div>
                <strong>最近一次 durable 连接成功</strong>
                <small>{reconnect?.lastConnectedAt ? formatDateTime(reconnect.lastConnectedAt) : '暂未捕获成功标记'}</small>
              </div>
            </div>
            <div className="timeline-item">
              <span className="timeline-item__dot" />
              <div>
                <strong>代理防线</strong>
                <small>durable WebSocket 需要 NODE_USE_ENV_PROXY=1 + HTTPS_PROXY / HTTP_PROXY</small>
              </div>
            </div>
          </div>
          {reconnect?.lastMessage ? (
            <div className="reconnect-detail-message">
              <span>最近错误消息</span>
              <pre className="mono">{reconnect.lastMessage}</pre>
            </div>
          ) : null}
          <div className="diag-file">
            <FileText size={13} />
            <span className="mono ellipsis">{diagnostics?.logFile || 'logs/diagnostics.jsonl'}</span>
          </div>
        </GlowCard>
      </div>

      <div className="diagnostics-list-grid">
        <GlowCard className="panel error-panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">ERROR GROUPS</span>
              <h3><Bug size={16} /> 报错归因</h3>
            </div>
            <Pill tone={errorCount > 0 ? 'warn' : 'ok'}>{realErrors.length} 组 · {errorCount} 次</Pill>
          </div>
          {realErrors.length === 0 ? (
            <EmptyState icon={<CheckCircle2 size={24} />} title="没有待处理错误" description="当前扫描窗口内未发现需要处理的 Codex 错误。" />
          ) : (
            <div className="error-list">{realErrors.map((entry, i) => renderError(entry, i, false))}</div>
          )}
        </GlowCard>

        <GlowCard className="panel noise-panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">FILTERED SIGNALS</span>
              <h3><CircleDot size={16} /> 噪声与 WARN</h3>
            </div>
            <button type="button" className="text-link" onClick={() => setShowNoise((v) => !v)}>
              {showNoise ? '收起' : '展开'} <Pill tone="neutral">{noiseCount}</Pill>
            </button>
          </div>
          <p className="noise-panel__desc">
            ResizeObserver、插件 icon 路径、shell snapshot、未命中规则的 WARN 默认归入噪声，不参与错误告警计数。
          </p>
          {showNoise ? (
            noiseErrors.length ? (
              <div className="error-list">{noiseErrors.map((entry, i) => renderError(entry, i, true))}</div>
            ) : (
              <div className="noise-empty"><Sparkles size={15} /> 没有可展开的噪声分组</div>
            )
          ) : (
            <div className="noise-preview">
              <span className="noise-preview__num">{noiseCount}</span>
              <span>条噪声已折叠</span>
            </div>
          )}
          {diagnostics?.appErrors?.length ? (
            <div className="app-error-block">
              <span className="eyebrow">APP EXCEPTIONS</span>
              {diagnostics.appErrors.slice(0, 4).map((err, i) => (
                <div key={i} className="app-error-row">
                  <AlertCircle size={14} />
                  <div>
                    <strong>{err.message}</strong>
                    <small>{err.scope} · {formatDateTime(err.at)}</small>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          <div className="scan-foot">
            <Clock3 size={13} />
            最近扫描 {diagnostics?.checkedAt ? relativeTime(diagnostics.checkedAt) : '—'}
            <span>·</span>
            <ScanSearch size={13} />
            本地规则引擎
          </div>
        </GlowCard>
      </div>
    </div>
  );
}