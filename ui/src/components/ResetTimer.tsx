import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Calibration } from '../types';
import { formatDateTime } from '../lib';

// All timers share a wall clock. Re-sample after sleep instead of counting ticks.
const listeners = new Set<() => void>();
let handle: number | undefined;
let sampled = Date.now();
function tick() {
  window.clearTimeout(handle);
  if (document.hidden || !listeners.size) return;
  sampled = Date.now();
  listeners.forEach((update) => update());
  handle = window.setTimeout(tick, 1000 - (sampled % 1000) + 5);
}
function subscribe(update: () => void) {
  listeners.add(update);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('pageshow', tick);
    tick();
  }
  return () => {
    listeners.delete(update);
    if (!listeners.size) {
      window.clearTimeout(handle);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('pageshow', tick);
    }
  };
}
const now = () => sampled;
export const useWallTime = () => useSyncExternalStore(subscribe, now);
export const QuotaClock = createContext<Calibration | null>(null);
export function calibratedTime(local: number, calibration?: Calibration | null) {
  if (
    !calibration ||
    local < calibration.sampledMs ||
    local >= calibration.expiresMs ||
    !Number.isFinite(calibration.offsetMs) ||
    Math.abs(calibration.offsetMs) > 86400000
  )
    return local;
  return local + calibration.offsetMs;
}
export function useQuotaTime() {
  return calibratedTime(useWallTime(), useContext(QuotaClock));
}
const two = (value: number) => String(value).padStart(2, '0');
export function resetClock(end: number, at: number) {
  if (!Number.isFinite(end) || end <= 0) return null;
  const seconds = Math.max(0, Math.ceil((end - at) / 1000));
  const days = Math.floor(seconds / 86400);
  const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
    .map(two)
    .join(':');
  return { seconds, days, clock };
}

export function ResetTimer({
  reset,
  windowSeconds,
  hero = false,
}: {
  reset?: string;
  windowSeconds?: number;
  hero?: boolean;
}) {
  const end = Date.parse(reset || '');
  if (!Number.isFinite(end) || end <= 0) return <span className="reset-clock unknown">重置时间未知</span>;
  return <Clock end={end} reset={reset!} windowSeconds={windowSeconds} hero={hero} />;
}

function Clock({
  end,
  reset,
  windowSeconds,
  hero,
}: {
  end: number;
  reset: string;
  windowSeconds?: number;
  hero: boolean;
}) {
  const { seconds, days, clock } = resetClock(end, useQuotaTime())!;
  const fraction = windowSeconds && windowSeconds > 0 ? Math.min(1, seconds / windowSeconds) : undefined;
  const label = seconds ? (days ? days + ' 天 ' : '') + clock + ' 后重置' : '已到重置时间，等待最新额度';
  return (
    <time
      className={'reset-clock' + (hero ? ' hero-clock' : '') + (!seconds ? ' waiting' : '')}
      role="timer"
      dateTime={reset}
      aria-label={label}
      title={'重置时间 · ' + formatDateTime(reset)}
    >
      {hero && (
        <svg viewBox="0 0 24 24" aria-hidden>
          <circle cx="12" cy="12" r="9" strokeOpacity=".26" />
          {fraction != null && (
            <circle
              cx="12"
              cy="12"
              r="9"
              pathLength="1"
              strokeDasharray={fraction + ' 1'}
              transform="rotate(-90 12 12)"
            />
          )}
          <path d="M12 7.5v4.7l3 1.9" />
        </svg>
      )}
      {seconds ? (
        <>
          {days > 0 && <span className="clock-day">{days}天</span>}
          <span className="clock-digits">
            {hero ? (
              <>
                {clock.slice(0, 6)}
                <span key={clock} className="clock-seconds">
                  {clock.slice(6)}
                </span>
              </>
            ) : (
              clock
            )}
          </span>
          {hero && <span className="clock-label">后重置</span>}
        </>
      ) : (
        '等待更新'
      )}
    </time>
  );
}
