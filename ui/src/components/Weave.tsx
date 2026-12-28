import { memo } from 'react';

// Each fan is a single moving layer. Its strands share a fixed curve at every size.
const silk = (t: number) =>
  'M -95 ' +
  (55 + 148 * t) +
  ' C 135 ' +
  (12 + 200 * t) +
  ' 220 ' +
  (282 - 168 * t) +
  ' 350 ' +
  (101 - 58 * t) +
  ' S 510 ' +
  (162 + 92 * t) +
  ' 675 ' +
  (-15 - 235 * t);
const tide = (t: number) =>
  'M -90 ' +
  (212 + 90 * t) +
  ' C 170 ' +
  (322 - 90 * t) +
  ' 289 ' +
  (10 - 88 * t) +
  ' 426 ' +
  (74 + 75 * t) +
  ' S 551 ' +
  (60 + 178 * t) +
  ' 685 5';

export const Weave = memo(function Weave() {
  return (
    <svg className="weave" viewBox="0 0 550 280" preserveAspectRatio="none" aria-hidden="true" fill="none">
      <defs>
        <linearGradient id="silk" gradientUnits="userSpaceOnUse" x1="110" x2="552" y1="140" y2="65">
          <stop stopColor="#f4b9ff" stopOpacity="0" />
          <stop offset=".36" stopColor="#efbaff" />
          <stop offset=".68" stopColor="#fcf5ff" />
          <stop offset="1" stopColor="#85faff" />
        </linearGradient>
        <radialGradient id="glint">
          <stop stopColor="white" />
          <stop offset=".2" stopColor="#ccfaff" stopOpacity=".7" />
          <stop offset="1" stopColor="#bbdbff" stopOpacity="0" />
        </radialGradient>
      </defs>
      {[silk, tide].map((curve, layer) => (
        <g key={layer} className={layer ? 'tide' : 'silk'}>
          {Array.from({ length: 30 }, (_, i) => (
            <path
              key={i}
              d={curve((i / 29) ** 1.52)}
              stroke="url(#silk)"
              strokeOpacity={i === 0 ? 0.96 : 0.52 - i * 0.014}
              strokeWidth={i === 0 ? 1.5 : 0.85}
            />
          ))}
          <path
            className="comet"
            d={curve(0)}
            pathLength="100"
            stroke="#fff"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeDasharray=".4 99.6"
          />
        </g>
      ))}
      {[
        [252, 43],
        [308, 94],
        [361, 26],
        [395, 106],
        [474, 73],
        [532, 144],
        [290, 42],
        [445, 32],
      ].map(([cx, cy], i) => (
        <g className="glint" key={cx} style={{ animationDelay: -i * 1.7 + 's' }}>
          <circle cx={cx} cy={cy} r={i % 3 ? 5 : 11} fill="url(#glint)" />
          <circle cx={cx} cy={cy} r={i % 3 ? 1 : 2} fill="white" />
        </g>
      ))}
    </svg>
  );
});
