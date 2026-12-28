import { useState, useId } from 'react';
import { formatDateTime, formatTokens } from '../lib';
import type { FusionBucket } from '../types';

export function curve(coords: number[][]) {
  return coords
    .map(([x, y], i) => {
      if (!i) return 'M' + x + ' ' + y;
      const [px, py] = coords[i - 1],
        mid = (px + x) / 2;
      return ' C' + mid + ' ' + py + ' ' + mid + ' ' + y + ' ' + x + ' ' + y;
    })
    .join('');
}

export function Chart({ data, days }: { data: FusionBucket[]; days: boolean }) {
  const [hover, set] = useState<number | null>(null);
  const id = useId();
  if (data.length < 2 || !data.some((d) => d.total > 0)) return <div className="blankplot">暂无分时用量</div>;
  const peak = Math.max(...data.map((d) => d.total), 1);
  const index = hover == null ? data.length - 1 : Math.min(hover, data.length - 1);
  const point = data[index];
  const coords = data.map((d, i) => [(i * 600) / (data.length - 1), 114 - (d.total / peak) * 103]);
  const path = curve(coords);
  const [x, y] = coords[index];
  return (
    <div className="chart">
      <div
        className="plot"
        tabIndex={0}
        role="slider"
        aria-label="各时段 Token 用量"
        aria-valuemin={1}
        aria-valuemax={data.length}
        aria-valuenow={index + 1}
        aria-valuetext={formatDateTime(point.start) + ' ' + point.total}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            set(Math.max(0, Math.min(data.length - 1, index + (e.key === 'ArrowLeft' ? -1 : 1))));
          }
        }}
        onBlur={() => set(null)}
        onPointerMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          set(Math.max(0, Math.round(((e.clientX - b.left) / b.width) * (data.length - 1))));
        }}
        onPointerLeave={() => set(null)}
      >
        <svg viewBox="0 0 600 120" preserveAspectRatio="none" aria-hidden>
          <defs>
            <linearGradient id={id} x2="0" y2="1">
              <stop stopColor="currentColor" stopOpacity=".27" />
              <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
            </linearGradient>
            <linearGradient id={id + '-stroke'}>
              <stop stopColor="var(--plot-start, var(--blue))" />
              <stop offset=".54" stopColor="currentColor" />
              <stop offset="1" stopColor="currentColor" />
            </linearGradient>
          </defs>
          {[12, 46, 80, 114].map((v) => (
            <path key={v} stroke="var(--line)" strokeDasharray="4 5" d={'M0 ' + v + 'h600'} />
          ))}
          <path d={path + ' L600 120 L0 120Z'} fill={'url(#' + id + ')'} />
          <path
            d={path}
            stroke={'url(#' + id + '-stroke)'}
            strokeLinecap="round"
            strokeWidth="2.6"
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <i
          className={hover == null && point.total > 0 ? 'latest' : undefined}
          style={{ left: x / 6 + '%', top: y / 1.2 + '%' }}
        />
        {hover != null && (
          <div className="tip" style={{ left: Math.max(17, Math.min(83, x / 6)) + '%' }}>
            {formatDateTime(point.start).slice(5)} · {formatTokens(point.total)}
          </div>
        )}
      </div>
      <footer>
        {Array.from({ length: 5 }, (_, i) => {
          const t = data[Math.round(((data.length - 1) * i) / 4)].start;
          return <span key={i}>{days ? formatDateTime(t).slice(5, 10) : formatDateTime(t).slice(-5)}</span>;
        })}
      </footer>
    </div>
  );
}
