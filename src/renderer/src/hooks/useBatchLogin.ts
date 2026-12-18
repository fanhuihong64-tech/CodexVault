import { useCallback, useEffect, useRef, useState } from 'react';
import type { LoginPhase, LoginStartInput, VaultSnapshot } from '@shared/types';

export interface BatchLoginEntry {
  email: string;
  password: string;
  totpSecret?: string;
  error?: string;
}

export type BatchItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

export interface BatchLoginItem {
  index: number;
  email: string;
  status: BatchItemStatus;
  phase?: LoginPhase;
  message?: string;
  error?: string;
  accountId?: string;
  action?: 'created' | 'updated';
}

export interface BatchLoginSummary {
  snapshot?: VaultSnapshot;
  created: number;
  updated: number;
  failed: number;
  cancelled: boolean;
}

export interface BatchLoginState {
  items: BatchLoginItem[];
  running: boolean;
  finished: boolean;
  summary: BatchLoginSummary | null;
  start: (entries: BatchLoginEntry[]) => Promise<void>;
  cancel: () => Promise<void>;
  reset: () => void;
}

/** Runs login attempts one at a time (the OAuth callback port accepts a single flow at a time). */
export function useBatchLogin(): BatchLoginState {
  const [items, setItems] = useState<BatchLoginItem[]>([]);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [summary, setSummary] = useState<BatchLoginSummary | null>(null);
  const runningRef = useRef(false);
  const cancelRef = useRef(false);
  const currentRef = useRef(-1);
  const itemsRef = useRef<BatchLoginItem[]>([]);
  const snapshotRef = useRef<VaultSnapshot | undefined>(undefined);

  const updateItem = (index: number, patch: Partial<BatchLoginItem>): void => {
    itemsRef.current = itemsRef.current.map((item) => (item.index === index ? { ...item, ...patch } : item));
    setItems(itemsRef.current);
  };

  useEffect(() => {
    const off = window.codexvault.onLoginProgress((event) => {
      const index = currentRef.current;
      if (!runningRef.current || index < 0) return;
      const current = itemsRef.current.find((item) => item.index === index);
      if (!current || current.status !== 'running') return;
      updateItem(index, { phase: event.phase, message: event.message ?? current.message });
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      cancelRef.current = true;
      if (runningRef.current) void window.codexvault.cancelLogin().catch(() => undefined);
    };
  }, []);

  const reset = useCallback((): void => {
    itemsRef.current = [];
    snapshotRef.current = undefined;
    currentRef.current = -1;
    setItems([]);
    setFinished(false);
    setSummary(null);
  }, []);

  const start = useCallback(async (entries: BatchLoginEntry[]): Promise<void> => {
    if (runningRef.current || !entries.length) return;
    runningRef.current = true;
    cancelRef.current = false;
    snapshotRef.current = undefined;
    setRunning(true);
    setFinished(false);
    setSummary(null);
    itemsRef.current = entries.map((entry, index) => ({
      index,
      email: entry.email,
      status: entry.error ? ('failed' as const) : ('pending' as const),
      ...(entry.error ? { phase: 'failed' as const, error: entry.error } : {})
    }));
    setItems(itemsRef.current);
    let created = 0;
    let updated = 0;
    let failed = 0;
    let cancelled = false;
    for (let i = 0; i < entries.length; i += 1) {
      if (cancelRef.current) {
        cancelled = true;
        break;
      }
      const entry = entries[i];
      if (entry.error) {
        failed += 1;
        updateItem(i, { status: 'failed', phase: 'failed', error: entry.error });
        continue;
      }
      currentRef.current = i;
      updateItem(i, { status: 'running', phase: 'launch', message: '' });
      const input: LoginStartInput = {
        kind: 'add',
        email: entry.email,
        password: entry.password,
        ...(entry.totpSecret ? { totpSecret: entry.totpSecret } : {})
      };
      try {
        const result = await window.codexvault.startLogin(input);
        if (result.ok) {
          snapshotRef.current = result.data.snapshot;
          if (result.data.action === 'updated') updated += 1;
          else created += 1;
          updateItem(i, {
            status: 'done',
            phase: 'done',
            message: result.data.action === 'updated' ? '已更新' : '已添加',
            accountId: result.data.accountId,
            action: result.data.action
          });
        } else if (result.error.includes('取消')) {
          cancelled = true;
          updateItem(i, { status: 'cancelled', error: '已取消' });
          break;
        } else {
          failed += 1;
          updateItem(i, { status: 'failed', phase: 'failed', error: result.error });
        }
      } catch (err) {
        failed += 1;
        updateItem(i, { status: 'failed', phase: 'failed', error: err instanceof Error ? err.message : '登录失败' });
      }
      if (cancelRef.current) {
        cancelled = true;
        break;
      }
    }
    currentRef.current = -1;
    runningRef.current = false;
    setRunning(false);
    setFinished(true);
    const next: BatchLoginSummary = { created, updated, failed, cancelled };
    if (snapshotRef.current) next.snapshot = snapshotRef.current;
    setSummary(next);
  }, []);

  const cancel = useCallback(async (): Promise<void> => {
    if (!runningRef.current) return;
    cancelRef.current = true;
    await window.codexvault.cancelLogin().catch(() => undefined);
  }, []);

  return { items, running, finished, summary, start, cancel, reset };
}
