import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Activity, ArrowUpRight, Gauge as GaugeIcon, Radio, TimerReset } from 'lucide-react';
import type { MonitorStatus, QuotaHistory, QuotaWindow } from '../types';
import { cn, relativeTime, useAnimatedNumber } from '../lib';
import { Pill } from './Glass';

export function compactCount(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value >= 100_000) return `${Math.round(value / 1000)}k`;
  if (value >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function formatCountdown(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms <= 0) return '即将刷新';
  const total = Math.ceil(ms / 1000);
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

/** Reports the last change of a quota reading so the UI can flash a +/- delta. */
export function useDelta(value: number | undefined): { delta: number; key: number } {
  const previous = useRef<number | undefined>(undefined);
  const [state, setState] = useState({ delta: 0, key: 0 });
  useEffect(() => {
    if (value == null || !Number.isFinite(value)) return;
    if (previous.current != null && value !== previous.current) {
      const delta = value - previous.current;
      setState((prev) => ({ delta, key: prev.key + 1 }));
    }
    previous.current = value;
  }, [value]);
  return state;
}

export function countdownMs(value: string | undefined, now: number): number {
  if (!value) return Number.NaN;
  const at = new Date(value).getTime();
  if (!Number.isFinite(at)) return Number.NaN;
  return at - now;
}

/** "12 秒后刷新" style label that never produces "即将刷新后刷新". */
export function refreshDueText(dueAt: string | undefined, now: number): string {
  const ms = countdownMs(dueAt, now);
  if (!Number.isFinite(ms)) return '—';
  return ms <= 0 ? '即将刷新' : `${formatCountdown(ms)}后刷新`;
}

function clockLabel(value: string, withDate = false): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return withDate ? `${date.getMonth() + 1}/${date.getDate()} ${time}` : time;
}

function sameCalendarDay(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return true;
  const a = new Date(left);
  const b = new Date(right);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

interface TrendPath {
  line: string;
  area: string;
  lastX: number;
  lastY: number;
  first: number;
  last: number;
}

function trendPath(values: number[], width = 320, height = 84, pad = 6): TrendPath | null {
  if (values.length < 2) return null;
  const xs = values.map((_, i) => pad + (i * (width - pad * 2)) / (values.length - 1));
  const ys = values.map((v) => pad + (height - pad * 2) * (1 - Math.max(0, Math.min(100, v)) / 100));
  const line = xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${ys[i].toFixed(2)}`).join(' ');
  const area = `${line} L${xs[xs.length - 1].toFixed(2)} ${height} L${xs[0].toFixed(2)} ${height} Z`;
  return {
    line,
    area,
    lastX: xs[xs.length - 1],
    lastY: ys[ys.length - 1],
    first: values[0],
    last: values[values.length - 1]
  };
}

/** Sparkline of recorded quota readings. `compact` renders a bare line for cards. */
export function QuotaTrend({
  history,
  primaryLabel = '5 小时窗口',
  secondaryLabel = '每周窗口',
  compact = false,
  tone = 'cyan',
  action
}: {
  history: QuotaHistory | null;
  primaryLabel?: string;
  secondaryLabel?: string;
  compact?: boolean;
  tone?: 'cyan' | 'violet' | 'amber';
  action?: ReactNode;
}) {
  const gradientId = useId().replace(/:/g, '');
  const points = history?.points ?? [];
  const width = compact ? 160 : 320;
  const height = compact ? 44 : 84;
  const primary = trendPath(
    points.map((p) => p.primary).filter((v): v is number => typeof v === 'number'),
    width,
    height
  );
  const secondary = trendPath(
    points.map((p) => p.secondary).filter((v): v is number => typeof v === 'number'),
    width,
    height
  );
  const hasData = Boolean(primary || secondary);
  const first = points[0]?.at;
  const last = points[points.length - 1]?.at;
  const spanMs = first && last ? new Date(last).getTime() - new Date(first).getTime() : 0;
  const spanText = spanMs >= 3_600_000 ? `近 ${Math.round(spanMs / 3_600_000)} 小时` : spanMs > 0 ? `近 ${Math.max(1, Math.round(spanMs / 60_000))} 分钟` : '刚刚';

  if (compact) {
    return (
      <div
        className={cn('quota-trend', `quota-trend--${tone}`, 'is-compact')}
        title={
          hasData
            ? `主窗口 ${primary ? `${Math.round(primary.last)}%` : '—'} · 周期窗口 ${secondary ? `${Math.round(secondary.last)}%` : '—'} · ${points.length} 次刷新`
            : undefined
        }
      >
        {hasData ? (
          <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="额度走势">
            {primary ? <path d={primary.line} className="quota-trend__line quota-trend__line--primary" vectorEffect="non-scaling-stroke" /> : null}
            {secondary ? (
              <path d={secondary.line} className="quota-trend__line quota-trend__line--secondary" vectorEffect="non-scaling-stroke" strokeDasharray="3 3" />
            ) : null}
          </svg>
        ) : (
          <span className="quota-trend__empty">暂无走势</span>
        )}
      </div>
    );
  }

  const delta = (path: TrendPath | null) => {
    if (!path) return null;
    const change = path.last - path.first;
    if (Math.abs(change) < 0.5) return <em className="quota-trend__delta is-flat">持平</em>;
    return (
      <em className={cn('quota-trend__delta', change > 0 ? 'is-up' : 'is-down')}>
        {change > 0 ? '+' : ''}
        {Math.round(change)}%
      </em>
    );
  };

  return (
    <div className={cn('quota-trend', `quota-trend--${tone}`)}>
      <div className="quota-trend__head">
        <span className="quota-trend__title">额度走势</span>
        <span className="quota-trend__head-right">
          <span className="quota-trend__meta mono">
            {points.length ? `${spanText} · ${points.length} 次刷新` : '刷新后开始记录'}
          </span>
          {action ? <span className="quota-trend__action">{action}</span> : null}
        </span>
      </div>
      <div className="quota-trend__plot">
        {hasData ? (
          <>
            <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="额度走势">
              <defs>
                <linearGradient id={`tg-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="currentColor" stopOpacity="0.26" />
                  <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
              </defs>
              {[6, height / 2, height - 6].map((y) => (
                <line key={y} x1="0" x2={width} y1={y} y2={y} className="quota-trend__grid" vectorEffect="non-scaling-stroke" />
              ))}
              {primary ? (
                <>
                  <path d={primary.area} fill={`url(#tg-${gradientId})`} />
                  <path d={primary.line} className="quota-trend__line quota-trend__line--primary" vectorEffect="non-scaling-stroke" />
                </>
              ) : null}
              {secondary ? (
                <path d={secondary.line} className="quota-trend__line quota-trend__line--secondary" vectorEffect="non-scaling-stroke" strokeDasharray="3 3" />
              ) : null}
              {points.map((point, index) => {
                const x = points.length > 1 ? (index / (points.length - 1)) * width : width / 2;
                return (
                  <rect
                    key={`${point.at}-${index}`}
                    x={Math.max(0, x - 5)}
                    y={0}
                    width={10}
                    height={height}
                    fill="transparent"
                    className="quota-trend__hit"
                  >
                    <title>
                      {`${clockLabel(point.at)} · 主 ${point.primary != null ? `${Math.round(point.primary)}%` : '—'} · 周 ${point.secondary != null ? `${Math.round(point.secondary)}%` : '—'}`}
                    </title>
                  </rect>
                );
              })}
            </svg>
            {primary ? (
              <span
                className="quota-trend__dot quota-trend__dot--primary"
                style={{ left: `${(primary.lastX / width) * 100}%`, top: `${(primary.lastY / height) * 100}%` }}
              />
            ) : null}
            {secondary ? (
              <span
                className="quota-trend__dot quota-trend__dot--secondary"
                style={{ left: `${(secondary.lastX / width) * 100}%`, top: `${(secondary.lastY / height) * 100}%` }}
              />
            ) : null}
            <span className="quota-trend__scale mono">100%</span>
            <span className="quota-trend__scale quota-trend__scale--mid mono">50%</span>
            <span className="quota-trend__scale quota-trend__scale--zero mono">0</span>
          </>
        ) : (
          <div className="quota-trend__placeholder">
            <Activity size={14} />
            刷新后开始记录额度走势
          </div>
        )}
      </div>
      <div className="quota-trend__legend">
        <span>
          <i className="quota-trend__swatch is-primary" />
          {primaryLabel}
          <strong className="mono">{primary ? `${Math.round(primary.last)}%` : '—'}</strong>
          {delta(primary)}
        </span>
        <span>
          <i className="quota-trend__swatch is-secondary" />
          {secondaryLabel}
          <strong className="mono">{secondary ? `${Math.round(secondary.last)}%` : '—'}</strong>
          {delta(secondary)}
        </span>
      </div>
      {first && last ? (
        <div className="quota-trend__axis-row mono">
          <span>{clockLabel(first, !sameCalendarDay(first, last))}</span>
          <span className="quota-trend__axis-mid">额度采样时间</span>
          <span>{clockLabel(last)}</span>
        </div>
      ) : null}
    </div>
  );
}

/** Circular countdown used in the titlebar and the live monitor panel. */
export function LiveRing({
  dueAt,
  intervalSecs,
  now,
  size = 34,
  active = false,
  label
}: {
  dueAt?: string;
  intervalSecs?: number;
  now: number;
  size?: number;
  active?: boolean;
  label?: string;
}) {
  const remaining = countdownMs(dueAt, now);
  const interval = Math.max(1, intervalSecs ?? 60) * 1000;
  const fraction = Number.isFinite(remaining) ? Math.max(0, Math.min(1, remaining / interval)) : 0;
  const stroke = Math.max(2, size * 0.085);
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const total = Number.isFinite(remaining) ? Math.max(0, Math.ceil(remaining / 1000)) : null;
  return (
    <span
      className={cn('live-ring', active && 'is-active', !dueAt && 'is-idle')}
      style={{ width: size, height: size }}
      title={label ? `${label} · ${total === null ? '未排程' : formatCountdown(remaining)}` : undefined}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={radius} className="live-ring__track" strokeWidth={stroke} fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          className="live-ring__value"
          strokeWidth={stroke}
          fill="none"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - fraction)}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="live-ring__text mono">{total === null ? '–' : total >= 60 ? `${Math.ceil(total / 60)}m` : `${total}`}</span>
    </span>
  );
}

/** Horizontal quota bar with reset countdown and the moving position inside the window. */
export function QuotaFlow({
  quota,
  now,
  tone = 'cyan',
  compact = false,
  threshold
}: {
  quota: QuotaWindow;
  now: number;
  tone?: 'cyan' | 'violet';
  compact?: boolean;
  threshold?: number;
}) {
  const remaining = useAnimatedNumber(Math.max(0, Math.min(100, quota.remainingPercent)));
  const resetsAt = quota.resetsAt ? new Date(quota.resetsAt).getTime() : Number.NaN;
  const left = Number.isFinite(resetsAt) ? resetsAt - now : Number.NaN;
  const cycle = quota.windowSeconds ? quota.windowSeconds * 1000 : Number.NaN;
  const elapsedFraction = Number.isFinite(cycle) && Number.isFinite(left) ? Math.max(0, Math.min(1, 1 - left / cycle)) : null;
  const low = remaining <= 15;
  return (
    <div className={cn('quota-flow', `quota-flow--${tone}`, low && 'is-low', compact && 'is-compact')}>
      <div className="quota-flow__head">
        <span className="quota-flow__label">{quota.label}</span>
        <span className="quota-flow__value mono">
          <strong>{Math.round(remaining)}%</strong> 剩余
        </span>
      </div>
      <div
        className="quota-flow__track"
        role="progressbar"
        aria-valuenow={Math.round(remaining)}
        aria-valuemin={0}
        aria-valuemax={100}
        title={`${quota.label} · 剩余 ${Math.round(remaining)}%${Number.isFinite(left) ? ` · ${formatCountdown(left)}后重置` : ''}`}
      >
        <i className="quota-flow__fill" style={{ width: `${Math.max(2, remaining)}%` }} />
        {elapsedFraction !== null ? <i className="quota-flow__cursor" style={{ left: `${elapsedFraction * 100}%` }} /> : null}
        {threshold != null && threshold > 0 ? (
          <i
            className="quota-flow__threshold"
            style={{ left: `${Math.min(100, Math.max(0, threshold))}%` }}
            title={`低额度预警阈值 ${Math.round(threshold)}%`}
          />
        ) : null}
      </div>
      <div className="quota-flow__foot">
        <span>已用 {Math.round(100 - remaining)}%</span>
        <span>{Number.isFinite(left) ? `${formatCountdown(left)}后重置` : '重置时间未知'}</span>
      </div>
    </div>
  );
}

/** The live telemetry card: countdown to the next refresh and per-account lanes. */
export function MonitorPanel({
  monitor,
  now,
  onOpenSettings
}: {
  monitor: MonitorStatus | null;
  now: number;
  onOpenSettings: () => void;
}) {
  const active = monitor?.accounts.find((a) => a.id === monitor.activeAccountId) || monitor?.accounts.find((a) => a.live);
  const running = monitor?.running ?? false;
  const enabled = monitor?.enabled ?? false;
  const nextLabel = active?.nextRefreshAt
    ? formatCountdown(countdownMs(active.nextRefreshAt, now))
    : monitor?.intervalSecs
      ? formatCountdown(monitor.intervalSecs * 1000)
      : '手动';
  const nextMs = active?.nextRefreshAt ? countdownMs(active.nextRefreshAt, now) : Number.NaN;
  const durations = (monitor?.recentDurationsMs ?? []).slice(-12);
  const peakDuration = Math.max(1, ...durations);

  return (
    <div className="monitor-card">
      <div className="monitor-card__head">
        <div>
          <span className="eyebrow">REALTIME QUOTA MONITOR</span>
          <h3>
            <Radio size={15} /> 额度实时监测
          </h3>
        </div>
        <div className="monitor-card__head-pills">
          {monitor?.lastActivityAt && now - new Date(monitor.lastActivityAt).getTime() <= 15_000 ? (
            <Pill tone="violet" dot>会话活跃</Pill>
          ) : null}
          <Pill tone={!enabled ? 'neutral' : running ? 'info' : 'ok'} dot>
            {!enabled ? '已暂停' : running ? '同步中' : '实时运行'}
          </Pill>
        </div>
      </div>

      <div className="monitor-card__pulse">
        <LiveRing
          dueAt={active?.nextRefreshAt}
          intervalSecs={active?.intervalSecs ?? monitor?.liveIntervalSecs}
          now={now}
          size={74}
          active={Boolean(active?.live) || running}
          label="下次刷新"
        />
        <div className="monitor-card__pulse-text">
          <span className="monitor-card__pulse-label">{active?.live ? '快车道 · 下次刷新' : '下次额度刷新'}</span>
          <strong className="mono">{nextLabel}</strong>
          <small>
            {active?.live
              ? `Codex 运行中，当前账户每 ${monitor?.liveIntervalSecs ?? 60}s 同步一次`
              : monitor?.codexRunning
                ? 'Codex 运行中，当前账户将进入快车道'
                : `常规间隔 ${monitor?.intervalSecs ? Math.round(monitor.intervalSecs / 60) : 5} 分钟`}
          </small>
          {Number.isFinite(nextMs) && nextMs <= 0 ? <small className="monitor-card__pulse-hint">正在等待后端推送本次刷新结果</small> : null}
        </div>
      </div>

      <div className="monitor-card__stats">
        <div>
          <GaugeIcon size={13} />
          <span>上次刷新耗时</span>
          <strong className="mono">{monitor?.lastRefreshDurationMs != null ? `${monitor.lastRefreshDurationMs} ms` : '—'}</strong>
          {durations.length ? (
            <span className="monitor-durations" aria-label="最近刷新耗时">
              {durations.map((duration, index) => (
                <i
                  key={index}
                  className={cn(index === durations.length - 1 && 'is-latest')}
                  style={{ height: `${Math.max(2, Math.round((duration / peakDuration) * 12))}px` }}
                  title={`${duration} ms`}
                />
              ))}
            </span>
          ) : null}
        </div>
        <div>
          <TimerReset size={13} />
          <span>监测心跳</span>
          <strong className="mono">{monitor ? `${compactCount(monitor.tickCount)} ticks` : '—'}</strong>
        </div>
        <div>
          <Activity size={13} />
          <span>上次刷新</span>
          <strong>{monitor?.lastRefreshAt ? relativeTime(monitor.lastRefreshAt) : '—'}</strong>
        </div>
      </div>

      <div className="monitor-card__accounts">
        {(monitor?.accounts || []).map((account) => {
          const remaining = countdownMs(account.nextRefreshAt, now);
          const primary = account.primaryRemaining;
          const secondary = account.secondaryRemaining;
          const quotaTitle =
            primary != null || secondary != null
              ? `主窗口 ${primary != null ? Math.round(primary) + '%' : '—'} · 周期窗口 ${secondary != null ? Math.round(secondary) + '%' : '—'}`
              : undefined;
          return (
            <div key={account.id} className={cn('monitor-account', account.live && 'is-live', account.inFlight && 'is-busy')}>
              <span className="monitor-account__dot" />
              <span className="monitor-account__name">
                <strong>{account.name}</strong>
                <small>
                  {account.lastError
                    ? account.lastError
                    : account.inFlight
                      ? '正在同步额度…'
                      : account.live
                        ? '实时快车道'
                        : account.intervalSecs
                          ? `每 ${Math.round(account.intervalSecs / 60)} 分钟`
                          : '仅手动刷新'}
                </small>
              </span>
              {primary != null || secondary != null ? (
                <span className="monitor-account__bars" title={quotaTitle} aria-label={quotaTitle}>
                  <i
                    className={cn('is-primary', primary != null && primary <= 15 && 'is-low')}
                    style={{ '--w': `${Math.max(4, primary ?? 0)}%` } as CSSProperties}
                  />
                  <i
                    className={cn('is-secondary', secondary != null && secondary <= 15 && 'is-low')}
                    style={{ '--w': `${Math.max(4, secondary ?? 0)}%` } as CSSProperties}
                  />
                </span>
              ) : null}
              {account.inFlight ? (
                <span className="monitor-account__spinner" aria-label="同步中" />
              ) : (
                <span className="monitor-account__next mono">
                  {Number.isFinite(remaining) ? formatCountdown(remaining) : '—'}
                </span>
              )}
            </div>
          );
        })}
        {!monitor?.accounts.length ? <span className="monitor-card__empty">暂无 OAuth 账户参与监测</span> : null}
      </div>

      <button type="button" className="monitor-card__link" onClick={onOpenSettings}>
        调整实时监测间隔 <ArrowUpRight size={13} />
      </button>
    </div>
  );
}

/** Compact monitor body used inside the overview module grid. */
export function MonitorSummary({ monitor, now }: { monitor: MonitorStatus | null; now: number }) {
  const active = monitor?.accounts.find((a) => a.id === monitor.activeAccountId) || monitor?.accounts.find((a) => a.live);
  const running = monitor?.running ?? false;
  const nextLabel = active?.nextRefreshAt
    ? formatCountdown(countdownMs(active.nextRefreshAt, now))
    : monitor?.intervalSecs
      ? formatCountdown(monitor.intervalSecs * 1000)
      : '手动';
  const accounts = (monitor?.accounts || []).slice(0, 4);
  return (
    <div className="monitor-summary">
      <div className="monitor-summary__pulse">
        <LiveRing
          dueAt={active?.nextRefreshAt}
          intervalSecs={active?.intervalSecs ?? monitor?.liveIntervalSecs}
          now={now}
          size={64}
          active={Boolean(active?.live) || running}
          label="下次刷新"
        />
        <div className="monitor-summary__pulse-text">
          <span>{active?.live ? '快车道 · 下次刷新' : '下次额度刷新'}</span>
          <strong className="mono">{nextLabel}</strong>
          <small>
            {active?.live
              ? `每 ${monitor?.liveIntervalSecs ?? 60}s 同步`
              : monitor?.codexRunning
                ? 'Codex 运行中，将进入快车道'
                : `常规 ${monitor?.intervalSecs ? Math.round(monitor.intervalSecs / 60) : 5} 分钟`}
          </small>
        </div>
      </div>
      <div className="monitor-summary__stats">
        <div>
          <span>刷新耗时</span>
          <strong className="mono">{monitor?.lastRefreshDurationMs != null ? `${monitor.lastRefreshDurationMs} ms` : '—'}</strong>
        </div>
        <div>
          <span>上次刷新</span>
          <strong>{monitor?.lastRefreshAt ? relativeTime(monitor.lastRefreshAt) : '—'}</strong>
        </div>
      </div>
      <div className="monitor-summary__accounts">
        {accounts.map((account) => {
          const remaining = countdownMs(account.nextRefreshAt, now);
          const primary = account.primaryRemaining;
          const secondary = account.secondaryRemaining;
          return (
            <div key={account.id} className={cn('monitor-row', account.live && 'is-live')}>
              <span className="monitor-row__dot" />
              <span className="monitor-row__name">
                <strong>{account.name}</strong>
                <small>{account.live ? '实时快车道' : account.intervalSecs ? `每 ${Math.round(account.intervalSecs / 60)} 分钟` : '仅手动'}</small>
              </span>
              <span className="monitor-row__bars" title={primary != null || secondary != null ? `主 ${primary != null ? Math.round(primary) + '%' : '—'} · 周 ${secondary != null ? Math.round(secondary) + '%' : '—'}` : undefined}>
                <i className={cn('is-primary', primary != null && primary <= 15 && 'is-low')} style={{ '--w': `${Math.max(4, primary ?? 0)}%` } as CSSProperties} />
                <i className={cn('is-secondary', secondary != null && secondary <= 15 && 'is-low')} style={{ '--w': `${Math.max(4, secondary ?? 0)}%` } as CSSProperties} />
              </span>
              <span className="monitor-row__next mono">{Number.isFinite(remaining) ? formatCountdown(remaining) : '—'}</span>
            </div>
          );
        })}
        {!accounts.length ? <span className="monitor-summary__empty">暂无 OAuth 账户参与监测</span> : null}
      </div>
    </div>
  );
}
