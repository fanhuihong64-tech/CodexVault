import { describe, expect, it } from 'vitest';
import { AsyncResource, ProgressiveLoader } from '../src/renderer/src/lib/async-data';

describe('async data framework', () => {
  it('keeps previous data while refreshing (stale-while-revalidate) and exposes errors', async () => {
    let calls = 0;
    const gate: { release?: (value: string) => void } = {};
    const resource = new AsyncResource<string>(async () => {
      calls += 1;
      if (calls === 1) return 'first';
      return await new Promise<string>((resolve) => {
        gate.release = resolve;
      });
    });
    expect(resource.getState()).toMatchObject({ loading: false, refreshing: false });
    expect(await resource.load()).toBe('first');
    expect(resource.getState().data).toBe('first');
    const second = resource.load();
    expect(resource.getState()).toMatchObject({ data: 'first', loading: false, refreshing: true });
    const duplicate = resource.load();
    expect(duplicate).toBe(second);
    gate.release?.('second');
    expect(await second).toBe('second');
    expect(resource.getState()).toMatchObject({ data: 'second', refreshing: false });

    const failing = new AsyncResource<string>(async () => {
      throw new Error('网络异常');
    });
    await failing.load();
    expect(failing.getState()).toMatchObject({ loading: false, error: '网络异常' });
  });

  it('ignores stale responses after invalidation and supports setData', async () => {
    const gate: { release?: (value: string) => void } = {};
    const resource = new AsyncResource<string>(() => new Promise<string>((resolve) => { gate.release = resolve; }));
    const pending = resource.load();
    resource.setData('manual');
    gate.release?.('stale');
    await pending;
    expect(resource.getState().data).toBe('manual');
  });

  it('runs progressive rounds in order, records failures and respects cancellation', async () => {
    const order: string[] = [];
    const loader = new ProgressiveLoader([
      { id: 'cloud', run: async () => { order.push('cloud'); } },
      { id: 'diagnostics', run: async () => { order.push('diagnostics'); throw new Error('日志不可用'); } },
      { id: 'final', run: async () => { order.push('final'); } }
    ]);
    const seen: string[] = [];
    const result = await loader.run((progress) => seen.push(progress.round + ':' + (progress.activeId ?? 'done')));
    expect(order).toEqual(['cloud', 'diagnostics', 'final']);
    expect(result.completed).toEqual(['cloud', 'final']);
    expect(result.errors[0]).toContain('日志不可用');
    expect(seen[0]).toBe('1:cloud');
    expect(seen[seen.length - 1]).toBe('3:done');

    const cancelledOrder: string[] = [];
    let cancelled: ProgressiveLoader;
    cancelled = new ProgressiveLoader([
      { id: 'one', run: async () => { cancelledOrder.push('one'); cancelled.cancel(); } },
      { id: 'two', run: async () => { cancelledOrder.push('two'); } }
    ]);
    const outcome = await cancelled.run();
    expect(cancelledOrder).toEqual(['one']);
    expect(outcome.completed).toEqual(['one']);
  });
});
