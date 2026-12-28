import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../lib';
import { tauri, subscribe } from '../api';
import type { VaultSnapshot } from '../types';

export function newest(previous: VaultSnapshot | null, next: VaultSnapshot) {
  return previous && (previous.revision ?? 0) > (next.revision ?? 0) ? previous : next;
}

// Deduplicate read-only requests, including strict-mode mounts and page transitions.
export function singleFlight<A, T>(read: (arg: A) => Promise<T>) {
  const pending = new Map<A, Promise<T>>();
  return (arg: A) => {
    const current = pending.get(arg);
    if (current) return current;
    const next = read(arg).finally(() => pending.delete(arg));
    pending.set(arg, next);
    return next;
  };
}

const readUsage = singleFlight((key: string) => {
  const [hours, accountId] = JSON.parse(key) as [number, string];
  return tauri.fusionOverview(hours, accountId);
});

export function useUsage(hours: number, accountId: string, revision = 0) {
  const resource = useResource(readUsage, JSON.stringify([hours, accountId]), revision, 30000);
  const { reload } = resource;
  useEffect(
    () =>
      subscribe('vault://usage', () => {
        if (!document.hidden) reload();
      }),
    [reload],
  );
  return resource;
}
export const inventory = singleFlight(tauri.inventory);
export const historyFor = singleFlight(tauri.quotaHistory);
export const networkRead = singleFlight(tauri.networkProbe);
export const diagnosticsRead = singleFlight(tauri.diagnosticsSummary);
export const snapshotRead = singleFlight(tauri.getSnapshot);
export const capabilityRead = singleFlight(tauri.codexCapabilities);

export function useResource<T, A>(read: (arg: A) => Promise<T>, arg: A, revision = 0, interval = 0) {
  const [state, set] = useState<{ key: A; data?: T; error?: string; loading: boolean }>({
    key: arg,
    loading: true,
  });
  const [nonce, bump] = useState(0);
  const reload = useCallback(() => bump((n) => n + 1), []);
  useEffect(() => {
    let cancelled = false;
    set((prev) => ({ key: arg, data: prev.key === arg ? prev.data : undefined, loading: true }));
    read(arg).then(
      (data) => {
        if (!cancelled) set({ key: arg, data, loading: false });
      },
      (err) => {
        if (!cancelled) set((prev) => ({ ...prev, loading: false, error: errorMessage(err) }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [read, arg, revision, nonce]);
  useEffect(() => {
    if (!interval) return;
    const tick = () => {
      if (!document.hidden) reload();
    };
    const timer = window.setInterval(tick, interval);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [reload, interval]);
  return { ...state, data: state.key === arg ? state.data : undefined, reload };
}
