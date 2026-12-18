interface ResetRingProps {
  fraction: number | null;
  size?: number;
  stroke?: number;
  tone?: 'blue' | 'teal' | 'danger' | 'muted';
}

/** Circular countdown indicator: the arc shrinks as the quota window reset approaches. */
export function ResetRing({ fraction, size = 18, stroke = 2.4, tone = 'blue' }: ResetRingProps) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const value = fraction === null ? 0 : Math.max(0, Math.min(1, fraction));
  const offset = circumference * (1 - value);
  return (
    <span className={'energy-ring energy-ring--' + tone} style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size} height={size} viewBox={'0 0 ' + size + ' ' + size}>
        <circle className="energy-ring__track" cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke} />
        <circle
          className="energy-ring__value"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference.toFixed(2)}
          strokeDashoffset={offset.toFixed(2)}
          transform={'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')'}
        />
      </svg>
    </span>
  );
}
