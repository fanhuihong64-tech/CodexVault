import { describe, expect, it } from 'vitest';
import { BackgroundKeeper } from '../src/main/vault/background-keeper';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { Settings } from '../src/shared/types';

function harness(overrides: Partial<Settings> = {}) {
  const calls = { renew: 0, subscription: 0 };
  const service = {
    renewExpiringTokens: async () => {
      calls.renew += 1;
    },
    refreshSubscriptionStatuses: async () => {
      calls.subscription += 1;
    }
  };
  const store = { getSettings: (): Settings => ({ ...DEFAULT_SETTINGS, ...overrides }) };
  return { calls, service, store };
}

describe('BackgroundKeeper', () => {
  it('runs enabled maintenance passes and respects each toggle', async () => {
    const both = harness();
    await new BackgroundKeeper(both).tick();
    expect(both.calls).toEqual({ renew: 1, subscription: 1 });

    const subscriptionOnly = harness({ autoRenewTokens: false });
    await new BackgroundKeeper(subscriptionOnly).tick();
    expect(subscriptionOnly.calls).toEqual({ renew: 0, subscription: 1 });

    const tokenOnly = harness({ autoCheckSubscription: false });
    await new BackgroundKeeper(tokenOnly).tick();
    expect(tokenOnly.calls).toEqual({ renew: 1, subscription: 0 });

    const disabled = harness({ autoRenewTokens: false, autoCheckSubscription: false });
    await new BackgroundKeeper(disabled).tick();
    expect(disabled.calls).toEqual({ renew: 0, subscription: 0 });
  });

  it('never overlaps maintenance passes and swallows failures', async () => {
    const gate: { release?: () => void } = {};
    const calls = { renew: 0, subscription: 0 };
    const keeper = new BackgroundKeeper({
      service: {
        renewExpiringTokens: () => {
          calls.renew += 1;
          return new Promise<void>((resolve) => {
            gate.release = resolve;
          });
        },
        refreshSubscriptionStatuses: async () => {
          calls.subscription += 1;
        }
      },
      store: { getSettings: () => ({ ...DEFAULT_SETTINGS }) }
    });
    const first = keeper.tick();
    await keeper.tick();
    expect(calls.renew).toBe(1);
    gate.release?.();
    await first;
    expect(calls.subscription).toBe(1);

    const failing = new BackgroundKeeper({
      service: {
        renewExpiringTokens: async () => {
          throw new Error('network');
        },
        refreshSubscriptionStatuses: async () => {
          throw new Error('network');
        }
      },
      store: { getSettings: () => ({ ...DEFAULT_SETTINGS }) }
    });
    await expect(failing.tick()).resolves.toBeUndefined();
  });
});
