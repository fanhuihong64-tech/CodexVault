import { useId } from 'react';
import { ArrowDownLeft, ArrowUpRight, BrainCircuit, Layers3, DatabaseZap } from 'lucide-react';
import { Chart, curve } from './Chart';
import { formatTokens } from '../lib';
import type { FusionOverview } from '../types';
import '../styles/metrics.css';

const metrics = [
  ['total', '总 Token', Layers3],
  ['input', '输入', ArrowDownLeft],
  ['output', '输出', ArrowUpRight],
  ['reasoning', '推理', BrainCircuit],
  ['cached', '缓存命中', DatabaseZap],
] as const;
export type Metric = (typeof metrics)[number][0];

function Sparkline({ values }: { values: number[] }) {
  const id = useId();
  const peak = Math.max(...values, 0);
  if (!peak || values.length < 2) return null;
  const line = curve(values.map((v, i) => [(i * 160) / (values.length - 1), 22 - (v / peak) * 19]));
  return (
    <svg className="sparkline" viewBox="0 0 160 28" preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".26" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".03" />
        </linearGradient>
      </defs>
      <path d={line + ' V28H0Z'} fill={'url(#' + id + ')'} />
      <path d={line} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function TokenValue({ value }: { value: number }) {
  const formatted = formatTokens(value);
  const unit = formatted.match(/[KMB]$/)?.[0] || '';
  const digits = formatted.slice(0, formatted.length - unit.length);
  return (
    <strong
      aria-hidden
      className={digits.length > 7 ? 'long-value extra-long' : digits.length > 5 ? 'long-value' : undefined}
    >
      {Array.from(digits, (digit, index) => (
        <span key={digits.length - index + ':' + digit} style={{ animationDelay: index * 32 + 'ms' }}>
          {digit}
        </span>
      ))}
      {unit && <span className="unit">{unit}</span>}
    </strong>
  );
}

interface Props {
  data: FusionOverview;
  days: boolean;
  metric: Metric;
  setMetric: (metric: Metric) => void;
}

export function UsageMetrics({ data, days, metric, setMetric }: Props) {
  const rate = data.totals.input ? Math.round(data.totals.cacheHitRate * 100) + '%' : '—';
  return (
    <section className="card analysis">
      <div className="metric-grid">
        {metrics.map(([id, label, Icon]) => {
          const value = data.totals[id === 'total' ? 'tokens' : id];
          const description =
            label + ' · ' + value.toLocaleString() + ' Token' + (id === 'cached' ? ' · ' + rate : '');
          return (
            <button
              key={id}
              data-metric={id}
              aria-pressed={metric === id}
              aria-label={description}
              title={description}
              onClick={() => setMetric(id)}
            >
              <span className="metric-label">
                <Icon size={15} strokeWidth={2.1} />
                {label}
                {id === 'cached' && <small>{rate}</small>}
              </span>
              <TokenValue value={value} />
              <Sparkline values={data.timeline.map((row) => row[id])} />
            </button>
          );
        })}
      </div>
      <div data-metric={metric} className="metric-series">
        <Chart data={data.timeline.map((row) => ({ ...row, total: row[metric] }))} days={days} />
      </div>
    </section>
  );
}
