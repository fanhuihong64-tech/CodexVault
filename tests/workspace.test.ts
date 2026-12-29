import { calibratedTime, resetClock } from '../ui/src/components/ResetTimer';
import { describe, it, expect, vi } from 'vitest';
import { singleFlight, newest } from '../ui/src/hooks/useResource';
import { matches } from '../ui/src/pages/Accounts';
import { initials, formatTokens, accountName } from '../ui/src/lib';
import type { AccountView, VaultSnapshot } from '../ui/src/types';
describe('synchronization', () => {
  it('coalesces overlapping requests and separates ranges', async () => {
    const read = vi.fn(async (n: number) => n);
    const get = singleFlight(read);
    expect(await Promise.all([get(24), get(24), get(168)])).toEqual([24, 24, 168]);
    expect(read).toHaveBeenCalledTimes(2);
    await get(24);
    expect(read).toHaveBeenCalledTimes(3);
  });
  it('releases failed reads for retry', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(42);
    const get = singleFlight(read);
    await expect(get(1)).rejects.toThrow('offline');
    expect(await get(1)).toBe(42);
  });
  it('keeps newer push events over delayed command responses', () => {
    const recent = { revision: 4 } as VaultSnapshot,
      old = { revision: 1 } as VaultSnapshot;
    expect(newest(null, old)).toBe(old);
    expect(newest(recent, old)).toBe(recent);
    expect(newest(old, recent)).toBe(recent);
  });
});
describe('account display', () => {
  const a = {
    id: 'a',
    name: 'Lin Yue',
    email: 'user@example.test',
    status: 'ok',
    note: '文档',
    spaceId: 'SP-5',
  } as AccountView;
  it('searches metadata without searching credential hints', () => {
    for (const q of [' 文档 ', 'lin', '@EXAMPLE', 'sp-5']) expect(matches(a, q, '全部')).toBe(true);
    expect(matches({ ...a, tokenHint: 'private' }, 'private', '全部')).toBe(false);
  });
  it('flags stale and low accounts separately', () => {
    expect(matches({ ...a, stale: true }, '', '需处理')).toBe(true);
    expect(matches({ ...a, lowQuota: true }, '', '正常')).toBe(false);
    expect(matches({ ...a, lowQuota: true }, '', '低额度')).toBe(true);
  });
  it('handles labels made of separators', () => {
    expect(initials('--_')).toBe('CV');
    expect(initials(accountName(a))).toBe('LY');
    expect(accountName({ ...a, label: ' 研究 ' })).toBe('研究');
  });
  it('formats quota and token totals', () => {
    expect(formatTokens(1200)).toBe('1.2K');
    expect(formatTokens(1250000)).toBe('1.3M');
  });
});

describe('quota countdown', () => {
  it('keeps five-hour and weekly clocks independent and rounds the last fraction up', () => {
    const now = Date.parse('2026-12-31T23:59:59Z');
    expect(resetClock(now + 18_000_000, now)?.clock).toBe('05:00:00');
    expect(resetClock(now + 604_800_000, now)).toEqual({ seconds: 604800, days: 7, clock: '00:00:00' });
    expect(resetClock(now + 86_399_000, now)).toEqual({ seconds: 86399, days: 0, clock: '23:59:59' });
    expect(resetClock(now + 1, now)?.clock).toBe('00:00:01');
  });
  it('handles resume from sleep, missing deadlines and expired data without rolling it forward', () => {
    expect(resetClock(NaN, 3)).toBeNull();
    expect(resetClock(0, 3)).toBeNull();
    expect(resetClock(15000, 70000)?.seconds).toBe(0);
  });
});

it('uses bounded server time for quota only, expiring on sleep and rollback', () => {
  const c = { sampledMs: 5000, expiresMs: 905000, samples: 3, rttMs: 100, offsetMs: 60000 };
  expect(calibratedTime(8000, c)).toBe(68000);
  expect(calibratedTime(8000, { ...c, offsetMs: -1000 })).toBe(7000);
  for (const now of [4999, 905000, 1905000]) expect(calibratedTime(now, c)).toBe(now);
  expect(calibratedTime(8000, null)).toBe(8000);
  expect(calibratedTime(8000, { ...c, offsetMs: NaN })).toBe(8000);
});
