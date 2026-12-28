import type { ResumeAction } from '../types';
import { useState, useCallback, useEffect, useRef } from 'react';
import { tauri } from '../api';
import { accountName, errorMessage } from '../lib';
import { snapshotRead, networkRead, diagnosticsRead, capabilityRead, newest } from './useResource';
import type {
  VaultSnapshot,
  Settings,
  PageKey,
  CodexCapabilities,
  DiagnosticsSummary,
  MonitorStatus,
  NetworkHealthSnapshot,
  SwitchResult,
  SwitchProgressEvent,
  ResumePoint,
  AddResult,
} from '../types';
type ToastTone = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  tone: ToastTone;
  title: string;
  detail?: string;
}

function resolveTheme(theme: Settings['theme'] | undefined): 'dark' | 'light' {
  if (theme === 'dark' || theme === 'aurora') return 'dark';
  if (theme === 'light') return 'light';
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches)
    return 'light';
  return 'dark';
}

export function useVault() {
  const [snapshot, commit] = useState<VaultSnapshot | null>(null);
  const setSnapshot = useCallback((snap: VaultSnapshot) => commit((previous) => newest(previous, snap)), []);
  const [capabilities, setCapabilities] = useState<CodexCapabilities | null>(null);
  const [network, setNetwork] = useState<NetworkHealthSnapshot | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsSummary | null>(null);
  const [page, setPage] = useState<PageKey>('overview');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(new Set());
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [switchResult, setSwitchResult] = useState<SwitchResult | null>(null);
  const [resuming, setResuming] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [probing, setProbing] = useState(false);
  const [refreshingDiagnostics, setRefreshingDiagnostics] = useState(false);
  const [clearingDiagnostics, setClearingDiagnostics] = useState(false);
  const [refreshingCaps, setRefreshingCaps] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [removing, setRemoving] = useState(false);

  const [monitor, setMonitor] = useState<MonitorStatus | null>(null);
  const [switchProgress, setSwitchProgress] = useState<SwitchProgressEvent | null>(null);

  const toastId = useRef(0);

  const notify = useCallback((tone: ToastTone, title: string, detail?: string) => {
    const id = ++toastId.current;
    setToasts((prev) => [...prev.slice(-3), { id, tone, title, detail }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 5200);
  }, []);

  const loadSnapshot = useCallback(async () => {
    const snap = await snapshotRead(undefined);
    setSnapshot(snap);
    setBootError(null);
    return snap;
  }, []);

  const loadNetwork = useCallback(async () => {
    try {
      setNetwork(await networkRead(undefined));
    } catch {
      // The network probe is best-effort; keep the last successful snapshot.
    }
  }, []);

  const loadDiagnostics = useCallback(async () => {
    try {
      setDiagnostics(await diagnosticsRead(undefined));
    } catch {
      // Diagnostics are best-effort as well.
    }
  }, []);

  const loadCapabilities = useCallback(async () => {
    try {
      setCapabilities(await capabilityRead(undefined));
    } catch {
      // Capability detection can be refreshed from the network page.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const snap = await snapshotRead(undefined);
        if (cancelled) return;
        setSnapshot(snap);
        void loadCapabilities();
      } catch (err) {
        if (!cancelled) setBootError(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadCapabilities, loadDiagnostics, loadNetwork]);

  // Rust pushes every refresh through `vault://snapshot`; the 60s polling below
  // is only a safety net for the best-effort network and diagnostics probes.
  useEffect(() => {
    const offs = [
      tauri.onSnapshot((snap) => {
        setSnapshot(snap);
        setBootError(null);
      }),
      tauri.onMonitor((status) => setMonitor(status)),
      tauri.onAutoSwitch((outcome) => {
        if (outcome.switched) {
          notify(
            'info',
            '额度守护已自动切换',
            outcome.detail || `${outcome.fromName || '原账户'} → ${outcome.toName || '备用账户'}`,
          );
          void loadNetwork();
          void loadDiagnostics();
        } else if (outcome.reason === 'failed') {
          notify('error', '自动切换未完成', outcome.detail);
        } else if (outcome.reason === 'no-backup') {
          notify('info', '额度偏低且没有备用账户', outcome.detail);
        }
      }),
      tauri.onSwitchProgress((event) => setSwitchProgress(event)),
      tauri.onNotify((note) => {
        const tone = note.tone === 'success' ? 'success' : note.tone === 'error' ? 'error' : 'info';
        notify(tone, note.title, note.detail);
        if (note.tone === 'error' || note.tone === 'warn') void loadDiagnostics();
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [loadDiagnostics, loadNetwork, notify]);

  useEffect(() => {
    const update = () => {
      if (document.hidden) return;
      if (page === 'network') void loadNetwork();
      if (page === 'diagnostics') void loadDiagnostics();
      void tauri
        .monitorStatus()
        .then(setMonitor)
        .catch(() => undefined);
    };
    if (!snapshot) return;
    update();
    document.addEventListener('visibilitychange', update);
    const timer = setInterval(update, page === 'network' ? 30000 : 60000);
    return () => {
      document.removeEventListener('visibilitychange', update);
      clearInterval(timer);
    };
  }, [page, !!snapshot, loadNetwork, loadDiagnostics]);

  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      void tauri.reportClientError(event.message, event.error?.stack).catch(() => undefined);
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      void tauri.reportClientError('未处理的异步异常：' + String(event.reason)).catch(() => undefined);
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  const [theme, setTheme] = useState(() => resolveTheme(undefined));
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: light)');
    const update = () => {
      const value = resolveTheme(snapshot?.settings.theme);
      document.documentElement.dataset.theme = value;
      document.documentElement.toggleAttribute('data-aurora', snapshot?.settings.theme === 'aurora');
      setTheme(value);
    };
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [snapshot?.settings.theme]);

  const drawerAccount = selectedId ? snapshot?.accounts.find((a) => a.id === selectedId) || null : null;

  const refreshAll = async () => {
    if (!snapshot || refreshingAll || refreshingIds.size) return;
    setRefreshingAll(true);
    try {
      const result = await tauri.refreshAccounts();
      setSnapshot(result.snapshot);
      notify(
        result.failedCount > 0 ? 'info' : 'success',
        result.failedCount > 0 ? '刷新完成，部分账户需处理' : '额度已全部刷新',
        `成功 ${result.okCount} 个 · 失败 ${result.failedCount} 个`,
      );
      if (result.autoSwitch?.switched) {
        notify('info', '额度守护已自动切换', result.autoSwitch.detail);
      }
      void loadDiagnostics();
    } catch (err) {
      notify('error', '刷新失败', errorMessage(err));
    } finally {
      setRefreshingAll(false);
    }
  };

  const refreshOne = async (id: string) => {
    setRefreshingIds((prev) => new Set(prev).add(id));
    try {
      const result = await tauri.refreshAccounts(id);
      setSnapshot(result.snapshot);
      const account = result.snapshot.accounts.find((a) => a.id === id);
      if (account?.status === 'ok') notify('success', '额度已更新', accountName(account));
      else if (account?.statusMessage)
        notify(account.status === 'reauth' ? 'error' : 'info', '同步未完成', account.statusMessage);
    } catch (err) {
      notify('error', '刷新失败', errorMessage(err));
    } finally {
      setRefreshingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const switchAccount = async (id: string) => {
    if (!snapshot || switchingId || id === snapshot.activeAccountId) return;
    setSwitchingId(id);
    setSwitchProgress(null);

    try {
      // Preflight refreshes the target and returns the snapshot the user confirms.
      const pre = await tauri.preflightAccount(id);
      setSnapshot(pre);
      const target = pre.accounts.find((a) => a.id === id);
      if (pre.activeAccountId !== snapshot.activeAccountId) throw new Error('当前账户已变化，请重新确认。');
      if (target?.status === 'reauth') {
        throw new Error(target.statusMessage || '目标账户需要重新登录。');
      }
      const run = (snap: VaultSnapshot) => {
        const latest = snap.accounts.find((a) => a.id === id);
        return tauri.switchAccount(id, latest?.lastSyncedAt ?? '', snap.activeAccountId ?? null);
      };
      let result: SwitchResult;
      try {
        result = await run(pre);
      } catch (err) {
        // The live monitor may have refreshed the target between preflight and
        // confirmation; refresh once and retry instead of failing the switch.
        if (!/状态已更新/.test(errorMessage(err))) throw err;
        const again = await tauri.preflightAccount(id);
        setSnapshot(again);
        if (again.activeAccountId !== pre.activeAccountId) throw err;
        result = await run(again);
      }
      setSnapshot(result.snapshot);
      setSwitchResult(result);
      setSelectedId(null);

      void loadNetwork();
      void loadDiagnostics();
    } catch (err) {
      notify('error', '切换失败', errorMessage(err));
      void loadSnapshot().catch(() => undefined);
    } finally {
      setSwitchingId(null);
      setSwitchProgress(null);
    }
  };

  const repairCodex = async () => {
    setRepairing(true);
    try {
      const result = await tauri.repairCodexNetwork();
      setSnapshot(result.snapshot);
      notify(result.envApplied ? 'success' : 'info', 'Codex 网络修复完成', result.message);
      void loadNetwork();
      void loadDiagnostics();
    } catch (err) {
      notify('error', '修复 Codex 连接失败', errorMessage(err));
    } finally {
      setRepairing(false);
    }
  };

  const openCodex = async () => {
    setOpening(true);
    try {
      const result = await tauri.openCodex();
      setSnapshot(result.snapshot);
      notify(
        result.alreadyRunning ? 'info' : 'success',
        result.alreadyRunning ? 'Codex 已在运行' : '已打开 Codex',
        result.message,
      );
    } catch (err) {
      notify('error', '打开 Codex 失败', errorMessage(err));
    } finally {
      setOpening(false);
    }
  };

  const probeNetwork = async () => {
    setProbing(true);
    try {
      const result = await networkRead(undefined);
      setNetwork(result);
      setCapabilities(result.codex?.capabilities || capabilities);
      if (result.probe.cause === 'codex-reconnect') notify('info', '检测到 Codex 重连', result.probe.detail);
      else if (result.probe.severity !== 'ok') notify('info', result.probe.title, result.probe.detail);
      else notify('success', '网络链路正常', result.probe.detail);
    } catch (err) {
      notify('error', '网络探测失败', errorMessage(err));
    } finally {
      setProbing(false);
    }
  };

  const refreshDiagnostics = async () => {
    setRefreshingDiagnostics(true);
    try {
      setDiagnostics(await diagnosticsRead(undefined));
    } catch (err) {
      notify('error', '诊断扫描失败', errorMessage(err));
    } finally {
      setRefreshingDiagnostics(false);
    }
  };

  const clearDiagnostics = async () => {
    setClearingDiagnostics(true);
    try {
      setDiagnostics(await tauri.diagnosticsClear());
      notify('success', '已清理诊断基线', '旧错误已折叠，新产生的错误会继续显示。');
    } catch (err) {
      notify('error', '清理失败', errorMessage(err));
    } finally {
      setClearingDiagnostics(false);
    }
  };

  const refreshCapabilities = async () => {
    setRefreshingCaps(true);
    try {
      const caps = await tauri.refreshCapabilities();
      setCapabilities(caps);
      notify('success', 'Codex 能力已重新检测', caps.detail);
      void loadNetwork();
    } catch (err) {
      notify('error', '检测失败', errorMessage(err));
    } finally {
      setRefreshingCaps(false);
    }
  };

  const updateSettings = async (patch: Partial<Settings>) => {
    setSavingSettings(true);
    try {
      const next = await tauri.updateSettings(patch);
      setSnapshot(next);
    } catch (err) {
      notify('error', '保存设置失败', errorMessage(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const updateAccount = async (id: string, patch: { label?: string; note?: string }) => {
    const next = await tauri.updateAccount(id, patch);
    setSnapshot(next);
    notify('success', '账户信息已更新');
  };

  const removeAccount = async (id: string) => {
    setRemoving(true);
    try {
      const next = await tauri.removeAccount(id);
      setSnapshot(next);
      setSelectedId(null);
      notify('success', '已移除账户', '隔离空间与加密凭证已删除。');
    } catch (err) {
      notify('error', '移除失败', errorMessage(err));
    } finally {
      setRemoving(false);
    }
  };

  const syncLocalLogin = async (id: string) => {
    try {
      const result = await tauri.syncLogin(id);
      if (!result) {
        notify('info', '没有检测到新的本机登录', '请先在 Codex 中登录目标账户，再点击同步本机登录。');
        return;
      }
      setSnapshot(result.snapshot);
      notify('success', '已同步本机登录', '新的令牌与账户信息已写入保险库。');
      void loadNetwork();
      void loadDiagnostics();
    } catch (err) {
      notify('error', '同步本机登录失败', errorMessage(err));
    }
  };

  const addDone = (result: AddResult) => {
    setSnapshot(result.snapshot);
    notify(
      'success',
      result.action === 'updated' ? '凭证已同步' : '账户已添加',
      result.accountId ? '已写入本机保险库' : '',
    );
    if (result.refreshError) notify('info', '额度刷新未完成', result.refreshError);
  };

  const resumeAction = async (point: ResumePoint, action: ResumeAction) => {
    if (resuming) return;
    setResuming(true);
    try {
      const result = await tauri.resumeAction(point.id, action);
      setSnapshot(result.snapshot);
      if (action === 'resume') {
        if (!result.prompt) throw new Error('断点已失效');
        await navigator.clipboard.writeText(result.prompt);
        notify('success', '续接指令已复制', '粘贴到 Codex 后确认执行。');
      }
      if (action === 'open') notify('info', '已请求打开原会话', '若账户无权访问，可复制续接指令。');
      if (action === 'continue') {
        if (result.snapshot.resumePoint?.status === 'continued')
          notify('success', '已完成一轮只读分析', '打开原会话查看结果。');
        else notify('info', '未能确认续接结果', '请打开原会话核对，不会自动重试。');
      }
    } catch (err) {
      notify('error', '操作失败', errorMessage(err));
    } finally {
      setResuming(false);
    }
  };

  return {
    snapshot,
    setSnapshot,
    capabilities,
    network,
    diagnostics,
    page,
    setPage,
    drawerAccount,
    setSelectedId,
    addOpen,
    setAddOpen,
    bootError,
    toasts,
    setToasts,
    refreshingAll,
    refreshingIds,
    switchingId,
    switchResult,
    setSwitchResult,
    repairing,
    opening,
    probing,
    refreshingDiagnostics,
    clearingDiagnostics,
    refreshingCaps,
    savingSettings,
    removing,
    monitor,
    switchProgress,
    notify,
    loadNetwork,
    theme,
    refreshAll,
    refreshOne,
    switchAccount,
    repairCodex,
    openCodex,
    probeNetwork,
    refreshDiagnostics,
    clearDiagnostics,
    refreshCapabilities,
    updateSettings,
    updateAccount,
    removeAccount,
    syncLocalLogin,
    addDone,
    resumeAction,
    resuming,
  };
}
