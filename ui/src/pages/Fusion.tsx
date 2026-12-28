import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  BrainCircuit,
  ChartSpline,
  CheckCircle2,
  Cpu,
  DatabaseZap,
  FolderGit2,
  GitBranch,
  History,
  Info,
  Layers3,
  Lightbulb,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  TimerReset,
  Users,
  Zap
} from 'lucide-react';
import type {
  FusionAccount,
  FusionOverview,
  FusionSession,
  FusionShare,
  MonitorStatus,
  VaultSnapshot
} from '../types';
import { accountName, cn, errorMessage, formatDateTime, formatDurationMinutes, formatPercent, formatTokens, initials, relativeTime } from '../lib';
import { EmptyState, GlowCard, Module, Pill, SectionHead, SkeletonBlock } from '../components/Glass';
import { tauri } from '../api';

interface Props {
  snapshot: VaultSnapshot;
  monitor: MonitorStatus | null;
  clock: number;
}

const RANGES: { value: 24 | 168 | 720; label: string }[] = [
  { value: 24, label: '24 小时' },
  { value: 168, label: '7 天' },
  { value: 720, label: '30 天' }
];

function Kpi({
  icon,
  label,
  value,
  detail,
  tone = 'default'
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  detail: string;
  tone?: 'default' | 'accent' | 'success' | 'warn' | 'danger' | 'quiet';
}) {
  return (
    <GlowCard className="fusion-kpi" tone={tone}>
      <div className="fusion-kpi__top">
        <span className="fusion-kpi__icon">{icon}</span>
        <span className="eyebrow">{label}</span>
      </div>
      <strong className="fusion-kpi__value">{value}</strong>
      <small className="fusion-kpi__detail">{detail}</small>
    </GlowCard>
  );
}

function FusionTimeline({ data }: { data: FusionOverview }) {
  const { timeline, rangeHours, burn, sources, totals } = data;
  const max = Math.max(1, ...timeline.map((bucket) => bucket.total));
  const width = 720;
  const height = 190;
  const padX = 10;
  const padTop = 14;
  const padBottom = 8;
  const plotH = height - padTop - padBottom;
  const barW = (width - padX * 2) / Math.max(1, timeline.length);
  const bucketLabel = rangeHours <= 26 ? '每小时' : rangeHours <= 200 ? '每 6 小时' : '每天';
  const timeLabel = (value: string) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return rangeHours <= 26
      ? `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
      : `${date.getMonth() + 1}/${date.getDate()}`;
  };
  const quotaPoints = timeline.map((bucket, index) =>
    bucket.primaryUsed != null
      ? {
          x: padX + index * barW + barW / 2,
          y: padTop + plotH * (1 - Math.max(0, Math.min(100, bucket.primaryUsed)) / 100)
        }
      : null
  );
  let quotaPath = '';
  let pen = false;
  for (const point of quotaPoints) {
    if (!point) {
      pen = false;
      continue;
    }
    quotaPath += `${pen ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)} `;
    pen = true;
  }
  const labelIndexes = Array.from(
    new Set([
      0,
      Math.floor(timeline.length / 4),
      Math.floor(timeline.length / 2),
      Math.floor((timeline.length * 3) / 4),
      timeline.length - 1
    ])
  );

  return (
    <div className="fusion-timeline">
      <div className="fusion-chart">
        <span className="fusion-chart__max mono">峰值 {formatTokens(max)}</span>
        <span className="fusion-chart__scale mono">100%</span>
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Token 消耗与额度走势">
          {[0, 0.5, 1].map((ratio) => (
            <line
              key={ratio}
              x1={0}
              x2={width}
              y1={padTop + plotH * ratio}
              y2={padTop + plotH * ratio}
              className="fusion-grid"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {timeline.map((bucket, index) => {
            const x = padX + index * barW + barW * 0.18;
            const w = Math.max(1, barW * 0.64);
            let y = padTop + plotH;
            const segment = (value: number, className: string) => {
              const h = (value / max) * plotH;
              if (h <= 0.2) return null;
              y -= h;
              return <rect key={className} x={x} y={y} width={w} height={h} rx={1.4} className={className} />;
            };
            const uncached = Math.max(0, bucket.input - bucket.cached);
            return (
              <g key={bucket.start}>
                <title>
                  {`${formatDateTime(bucket.start)} · 共 ${formatTokens(bucket.total)} tokens · 主窗口已用 ${bucket.primaryUsed != null ? Math.round(bucket.primaryUsed) + '%' : '—'}`}
                </title>
                {segment(bucket.cached, 'fusion-bar is-cached')}
                {segment(uncached, 'fusion-bar is-input')}
                {segment(bucket.output, 'fusion-bar is-output')}
                {segment(bucket.reasoning, 'fusion-bar is-reasoning')}
              </g>
            );
          })}
          {quotaPath ? <path d={quotaPath} className="fusion-quota-line" vectorEffect="non-scaling-stroke" /> : null}
        </svg>
        <div className="fusion-chart__axis">
          {labelIndexes.map((index) => (
            <span key={index} className="mono">
              {timeLabel(timeline[index]?.start || '')}
            </span>
          ))}
        </div>
      </div>
      <div className="fusion-timeline__foot">
        <span><Activity size={13} /> 峰值 {formatTokens(max)} · {bucketLabel}</span>
        <span><TimerReset size={13} /> 主窗口已用 {burn.primaryUsed != null ? `${Math.round(burn.primaryUsed)}%` : '—'}</span>
        <span><DatabaseZap size={13} /> {sources.quotaSnapshots} 个 Codex 原生额度快照</span>
        <span className="fusion-timeline__hint">缓存命中 {formatPercent(totals.cacheHitRate * 100)}</span>
      </div>
      <div className="fusion-calibration">
        <div className="fusion-calibration__cell">
          <span>额度校准</span>
          <strong className="mono">
            {data.calibration.tokensPerPercent != null ? `1% ≈ ${formatTokens(data.calibration.tokensPerPercent)}` : '样本不足'}
          </strong>
          <small>
            {data.calibration.samples
              ? `${data.calibration.samples} 段采样 · 置信度 ${Math.round(data.calibration.confidence * 100)}%`
              : '需要同一窗口内至少两次额度快照'}
          </small>
        </div>
        <div className="fusion-calibration__cell">
          <span>剩余额度约</span>
          <strong className="mono">
            {data.calibration.estimatedTokensRemaining != null
              ? `${formatTokens(data.calibration.estimatedTokensRemaining)} tokens`
              : '—'}
          </strong>
          <small>
            {data.calibration.estimatedTokensRemaining != null ? '按校准比例估算，仅作参考' : '等待额度与用量样本'}
          </small>
        </div>
        <div className="fusion-calibration__cell">
          <span>耗尽预测</span>
          <strong>{formatDurationMinutes(data.burn.minutesToExhaustion)}</strong>
          <small>
            {data.burn.quotaPercentPerHour != null
              ? `${data.burn.quotaPercentPerHour.toFixed(1)}% / 小时`
              : '等待更多额度样本'}
          </small>
        </div>
      </div>
    </div>
  );
}

function AccountRow({ account, total }: { account: FusionAccount; total: number }) {
  const share = total > 0 ? account.tokens / total : 0;
  const primary = account.primaryRemaining;
  const secondary = account.secondaryRemaining;
  return (
    <div className={cn('fusion-account', account.active && 'is-active')}>
      <span className="avatar avatar--sm">{initials(account.name)}</span>
      <div className="fusion-account__main">
        <div className="fusion-account__title">
          <strong>{account.name}</strong>
          {account.active ? <Pill tone="ok" dot>当前</Pill> : null}
          <span className="fusion-account__plan mono">{account.planType || '—'}</span>
        </div>
        <div className="fusion-account__meta">
          <span>{formatTokens(account.tokens)} tokens</span>
          <span>{account.sessions} 个会话</span>
          <span>{account.lastActiveAt ? `${relativeTime(account.lastActiveAt)}活跃` : '暂无会话'}</span>
        </div>
        <div className="fusion-account__bars">
          <span className="fusion-account__bar">
            <i className={cn(primary != null && primary <= 15 && 'is-low')} style={{ width: `${Math.max(3, primary ?? 0)}%` }} />
          </span>
          <span className="fusion-account__bar is-secondary">
            <i className={cn(secondary != null && secondary <= 15 && 'is-low')} style={{ width: `${Math.max(3, secondary ?? 0)}%` }} />
          </span>
          <small className="mono">
            {primary != null ? Math.round(primary) : '—'}% / {secondary != null ? Math.round(secondary) : '—'}%
          </small>
        </div>
      </div>
      <span className="fusion-account__share mono">{formatPercent(share * 100)}</span>
    </div>
  );
}

function ShareBars({ items, tone }: { items: FusionShare[]; tone: 'cyan' | 'violet' }) {
  if (!items.length) {
    return <span className="fusion-share-empty">暂无数据</span>;
  }
  return (
    <div className="fusion-shares">
      {items.map((item) => (
        <div key={item.key} className="fusion-share">
          <div className="fusion-share__head">
            <span className="ellipsis">{item.label}</span>
            <strong className="mono">{formatTokens(item.tokens)}</strong>
          </div>
          <div className="fusion-share__track">
            <i className={cn('fusion-share__fill', `is-${tone}`)} style={{ width: `${Math.max(2, item.share * 100)}%` }} />
          </div>
          <div className="fusion-share__meta">
            <span className="mono">{formatPercent(item.share * 100)}</span>
            {item.detail ? <span className="mono ellipsis">{item.detail}</span> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function SessionRow({ session }: { session: FusionSession }) {
  return (
    <div className="fusion-session">
      <span className="fusion-session__icon">
        <Layers3 size={14} />
      </span>
      <div className="fusion-session__main">
        <strong>{session.title}</strong>
        <small>
          {session.project || '未归属项目'}
          {session.gitBranch ? ` · ${session.gitBranch}` : ''}
          {session.model ? ` · ${session.model}` : ''}
        </small>
      </div>
      <span className="fusion-session__account">{session.accountName || '—'}</span>
      <span className="fusion-session__tokens mono">{formatTokens(session.tokensUsed)}</span>
      <span className="fusion-session__time">{session.updatedAt ? relativeTime(session.updatedAt) : '—'}</span>
      {session.archived ? <Pill tone="neutral">归档</Pill> : null}
    </div>
  );
}

export function FusionPage({ snapshot, monitor, clock }: Props) {
  const [range, setRange] = useState<24 | 168 | 720>(24);
  const [data, setData] = useState<FusionOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const revision = snapshot.revision ?? 0;

  const load = useCallback(async (hours: number) => {
    const next = await tauri.fusionOverview(hours);
    setData(next);
    setError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const next = await tauri.fusionOverview(range);
        if (!cancelled) {
          setData(next);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [range, revision]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void tauri.fusionOverview(range).then(setData).catch(() => undefined);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [range]);

  const syncQuota = async () => {
    setSyncing(true);
    setSyncNote(null);
    try {
      const result = await tauri.fusionSyncQuota();
      setSyncNote(
        result.updated.length
          ? `已融合 ${result.updated.length} 个账户的原生额度：${result.updated.map((update) => update.accountName).join('、')}`
          : `已扫描 ${result.scanned} 个会话，额度快照无新增`
      );
      await load(range);
    } catch (err) {
      setSyncNote(errorMessage(err));
    } finally {
      setSyncing(false);
    }
  };

  const activeAccount = snapshot.accounts.find((account) => account.id === snapshot.activeAccountId) || snapshot.accounts[0];
  const activeRow = data?.accounts.find((account) => account.active) || data?.accounts[0];
  const nativePrimary = data?.burn.primaryRemaining;
  const nativeSecondary = data?.burn.secondaryRemaining;
  const primaryRemaining = nativePrimary ?? activeRow?.primaryRemaining ?? activeAccount?.quota?.primary?.remainingPercent;
  const secondaryRemaining = nativeSecondary ?? activeRow?.secondaryRemaining ?? activeAccount?.quota?.secondary?.remainingPercent;
  const heartbeat = monitor?.lastTickAt ? Math.max(0, Math.round((clock - new Date(monitor.lastTickAt).getTime()) / 1000)) : null;

  const burnTone = useMemo(() => {
    const minutes = data?.burn.minutesToExhaustion;
    if (minutes != null && minutes <= 60) return 'warn' as const;
    if (primaryRemaining != null && primaryRemaining <= 15) return 'warn' as const;
    return 'default' as const;
  }, [data?.burn.minutesToExhaustion, primaryRemaining]);

  return (
    <div className="page page--fusion">
      <SectionHead
        eyebrow="CODEX FUSION INTELLIGENCE"
        title="Codex 适配与数据融合分析"
        description="融合 Codex 会话 rollout、threads 数据库、原生额度快照与保险库账户，还原每个账户、模型与项目的 Token 消耗，并预测额度耗尽时间。"
        actions={
          <>
            <div className="segmented" role="tablist" aria-label="分析时间范围">
              {RANGES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className={cn(range === item.value && 'is-active')}
                  onClick={() => setRange(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <button type="button" className="btn btn--ghost" onClick={() => void load(range)} disabled={loading}>
              <RefreshCw size={15} className={cn(loading && 'spin')} />
              {loading ? '分析中…' : '刷新分析'}
            </button>
          </>
        }
      />

      {loading && !data ? (
        <div className="fusion-loading">
          <div className="fusion-kpis">
            {Array.from({ length: 4 }, (_, index) => (
              <GlowCard key={index} className="fusion-kpi">
                <SkeletonBlock lines={2} />
              </GlowCard>
            ))}
          </div>
          <GlowCard className="panel fusion-timeline-card">
            <SkeletonBlock lines={6} />
          </GlowCard>
        </div>
      ) : error && !data ? (
        <GlowCard className="panel">
          <EmptyState
            icon={<AlertTriangle size={24} />}
            title="融合分析暂不可用"
            description={error}
            action={<button type="button" className="btn btn--primary" onClick={() => void load(range)}>重试</button>}
          />
        </GlowCard>
      ) : data ? (
        <>
          {data.insights.length ? (
            <div className="fusion-insights">
              {data.insights.map((insight) => (
                <div key={insight.key} className={cn('fusion-insight', `is-${insight.severity}`)}>
                  <span className="fusion-insight__icon">
                    {insight.severity === 'info' ? <Lightbulb size={15} /> : insight.severity === 'danger' ? <AlertTriangle size={15} /> : <Info size={15} />}
                  </span>
                  <div className="fusion-insight__text">
                    <strong>{insight.title}</strong>
                    <span>{insight.detail}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          <div className="fusion-kpis">
            <Kpi
              icon={<Sparkles size={17} />}
              label="Token 总量"
              value={formatTokens(data.totals.tokens)}
              detail={`缓存命中 ${formatPercent(data.totals.cacheHitRate * 100)} · 输入 ${formatTokens(data.totals.input)} / 输出 ${formatTokens(data.totals.output)}`}
              tone="accent"
            />
            <Kpi
              icon={<Layers3 size={17} />}
              label="会话与账户"
              value={`${data.totals.sessions} 个会话`}
              detail={`活跃账户 ${data.totals.activeAccounts} · ${data.sources.lastRolloutAt ? `最近会话 ${relativeTime(data.sources.lastRolloutAt)}` : '暂无会话数据'}`}
            />
            <Kpi
              icon={<ShieldCheck size={17} />}
              label="Codex 原生额度"
              value={`${primaryRemaining != null ? Math.round(primaryRemaining) : '—'}% / ${secondaryRemaining != null ? Math.round(secondaryRemaining) : '—'}%`}
              detail={
                data.burn.lastSampleAt
                  ? `${data.burn.accountName || (activeAccount ? accountName(activeAccount) : '当前账户')} · 快照 ${relativeTime(data.burn.lastSampleAt)}`
                  : '等待 Codex 写入原生额度快照'
              }
              tone={primaryRemaining != null && primaryRemaining <= 15 ? 'warn' : 'success'}
            />
            <Kpi
              icon={<TimerReset size={17} />}
              label="预计耗尽"
              value={formatDurationMinutes(data.burn.minutesToExhaustion)}
              detail={`${formatTokens(data.burn.tokensPerHour ?? 0)}/小时 · ${
                data.burn.quotaPercentPerHour != null ? `${data.burn.quotaPercentPerHour.toFixed(1)}%/小时` : '额度样本不足'
              }`}
              tone={burnTone}
            />
          </div>

          <Module
            className="fusion-timeline-card"
            icon={<ChartSpline size={17} />}
            tone="cyan"
            title="Token 消耗与额度走势"
            description="堆叠柱为 Token，折线为主窗口已用百分比"
            actions={
              <div className="fusion-legend">
                <span><i className="is-cached" />缓存输入</span>
                <span><i className="is-input" />未缓存输入</span>
                <span><i className="is-output" />输出</span>
                <span><i className="is-reasoning" />推理</span>
                <span><i className="is-quota" />主窗口已用</span>
              </div>
            }
          >
            <FusionTimeline data={data} />
          </Module>

          <div className="fusion-grid-2">
            <Module
              icon={<Users size={17} />}
              tone="cyan"
              title="账户归因"
              description="Token 消耗按账户归属"
              actions={<Pill tone="info">{data.totals.activeAccounts} 个账户</Pill>}
            >
              <div className="fusion-accounts">
                {data.accounts.length ? (
                  data.accounts.map((account) => <AccountRow key={account.id} account={account} total={data.totals.tokens} />)
                ) : (
                  <span className="fusion-share-empty">暂无账户用量</span>
                )}
              </div>
            </Module>

            <Module
              icon={<BrainCircuit size={17} />}
              tone="violet"
              title="模型分布"
              description="按模型统计 Token 占比"
              actions={<Pill tone="violet">{data.models.length} 个模型</Pill>}
            >
              <ShareBars items={data.models} tone="violet" />
            </Module>
          </div>

          <div className="fusion-grid-2">
            <Module
              icon={<FolderGit2 size={17} />}
              tone="cyan"
              title="项目分布"
              description="按工作目录 / 项目归因"
              actions={
                <button type="button" className="text-link" onClick={() => void tauri.openCodexHome().catch(() => undefined)}>
                  Codex Home <ArrowUpRight size={13} />
                </button>
              }
            >
              <ShareBars items={data.projects} tone="cyan" />
            </Module>

            <Module
              className="fusion-config-card"
              icon={<Settings2 size={17} />}
              tone="violet"
              title="Codex 配置画像"
              description="config.toml 安全字段与扩展"
              actions={
                <Pill tone={data.config.present ? 'ok' : 'warn'} dot>
                  {data.config.present ? 'config.toml' : '未找到配置'}
                </Pill>
              }
            >
              <div className="fusion-config__grid">
                <div><span>模型</span><strong>{data.config.model || '—'}</strong></div>
                <div><span>推理强度</span><strong>{data.config.reasoningEffort || '—'}</strong></div>
                <div><span>沙箱</span><strong>{data.config.sandboxMode || '—'}</strong></div>
                <div><span>审批策略</span><strong>{data.config.approvalPolicy || '—'}</strong></div>
                <div><span>模型提供方</span><strong>{data.config.modelProvider || '—'}</strong></div>
                <div><span>服务层级</span><strong>{data.config.serviceTier || '—'}</strong></div>
                <div><span>CLI 版本</span><strong className="mono">{data.config.cliVersion || '—'}</strong></div>
                <div><span>启动来源</span><strong>{data.config.originator || '—'}</strong></div>
              </div>
              <div className="fusion-config__chips">
                <Pill tone="neutral">MCP {data.config.mcpServers.length}</Pill>
                {data.config.mcpServers.slice(0, 4).map((server) => (
                  <Pill key={server} tone="neutral">{server}</Pill>
                ))}
                <Pill tone="neutral">插件 {data.config.pluginCount}</Pill>
                <Pill tone="neutral">市场 {data.config.marketplaceCount}</Pill>
              </div>
              {data.config.warnings.map((warning, index) => (
                <div key={index} className="fusion-warning">
                  <AlertTriangle size={14} />
                  <span>{warning}</span>
                </div>
              ))}
            </Module>
          </div>

          <div className="fusion-grid-2 fusion-grid-2--wide">
            <Module
              className="fusion-sessions-card"
              icon={<History size={17} />}
              tone="cyan"
              title="最近会话"
              description="Codex 会话、模型与 Token 消耗"
              actions={<Pill tone="neutral">{data.sessions.length} 条</Pill>}
            >
              <div className="fusion-sessions">
                {data.sessions.length ? (
                  data.sessions.map((session) => <SessionRow key={session.id} session={session} />)
                ) : (
                  <span className="fusion-share-empty">当前范围内没有 Codex 会话</span>
                )}
              </div>
            </Module>

            <Module
              className="fusion-sources-card"
              icon={<DatabaseZap size={17} />}
              tone="emerald"
              title="数据源与融合"
              description="解析缓存与原生额度快照"
              actions={
                <Pill tone={data.sources.threadsDb ? 'ok' : 'warn'} dot>
                  {data.sources.threadsDb ? '线程库已连接' : '线程库不可用'}
                </Pill>
              }
            >
              <div className="fusion-sources">
                <div className="fusion-source"><span>Rollout 文件</span><strong className="mono">{data.sources.rolloutFiles}</strong></div>
                <div className="fusion-source"><span>用量事件</span><strong className="mono">{data.sources.usageEvents}</strong></div>
                <div className="fusion-source"><span>额度快照</span><strong className="mono">{data.sources.quotaSnapshots}</strong></div>
                <div className="fusion-source"><span>截断读取</span><strong className="mono">{data.sources.truncatedFiles}</strong></div>
                <div className="fusion-source"><span>最近会话</span><strong>{data.sources.lastRolloutAt ? relativeTime(data.sources.lastRolloutAt) : '—'}</strong></div>
                <div className="fusion-source">
                  <span>实时监测</span>
                  <strong className={monitor?.running ? 'is-ok' : monitor?.enabled ? '' : 'is-warn'}>
                    {monitor ? (monitor.running ? '同步中' : monitor.enabled ? '运行中' : '已暂停') : '—'}
                    {heartbeat != null ? ` · ${heartbeat}s 前心跳` : ''}
                  </strong>
                </div>
              </div>
              <div className="fusion-source__actions">
                <button type="button" className="btn btn--glass btn--sm" onClick={() => void syncQuota()} disabled={syncing}>
                  <RefreshCw size={13} className={cn(syncing && 'spin')} />
                  {syncing ? '融合中…' : '立即融合额度'}
                </button>
                <span className="fusion-source__note">
                  <DatabaseZap size={13} /> Codex 每回合写入 rate_limits，融合后无需等待 API 轮询
                </span>
              </div>
              {syncNote ? <div className="fusion-sync-note">{syncNote}</div> : null}
            </Module>
          </div>
        </>
      ) : null}
    </div>
  );
}
