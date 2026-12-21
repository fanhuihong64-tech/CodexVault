import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, History, Info, Play, RefreshCw, X } from 'lucide-react';
import type {
  AccountView,
  AddResult,
  CloudBackupMergeInfo,
  CloudBackupResult,
  CloudStatus,
  DiagnosticsSummary,
  LoginResult,
  NetworkHealthSnapshot,
  NetworkStatus,
  RestoreAccountSummary,
  SwitchProgressEvent,
  SwitchResult,
  VaultSnapshot
} from '@shared/types';
import { TitleBar } from './components/TitleBar';
import { Sidebar, type PageKey } from './components/Sidebar';
import { OverviewPage } from './components/OverviewPage';
import { AccountDetail } from './components/AccountDetail';
import { CloudModal } from './components/CloudModal';
import { CloudAccountsModal } from './components/CloudAccountsModal';
import { RestoreReportModal } from './components/RestoreReportModal';
import { DiagnosticsModal } from './components/DiagnosticsModal';
import { AdaptiveEngine } from './lib/adaptive-engine';
import { ProgressiveLoader } from './lib/async-data';
import { diagnosticsResource } from './lib/diagnostics-resource';
import { networkResource } from './lib/network-resource';
import { accountDisplayName } from './lib/format';
import logoUrl from './assets/logo.svg';

// Secondary pages and modals are loaded on demand to keep the initial renderer footprint small.
const Onboarding = lazy(() => import('./components/Onboarding').then((m) => ({ default: m.Onboarding })));
const LocalImportPage = lazy(() => import('./components/LocalImportPage').then((m) => ({ default: m.LocalImportPage })));
const SettingsPage = lazy(() => import('./components/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const AddAccountModal = lazy(() => import('./components/AddAccountModal').then((m) => ({ default: m.AddAccountModal })));
const EditAccountModal = lazy(() => import('./components/EditAccountModal').then((m) => ({ default: m.EditAccountModal })));
const ConfirmDialog = lazy(() => import('./components/ConfirmDialog').then((m) => ({ default: m.ConfirmDialog })));
const SwitchConfirmModal = lazy(() => import('./components/SwitchConfirmModal').then((m) => ({ default: m.SwitchConfirmModal })));
const LoginModal = lazy(() => import('./components/LoginModal').then((m) => ({ default: m.LoginModal })));

type ToastTone = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  tone: ToastTone;
  title: string;
  message?: string;
}

type ModalState =
  | { type: 'add' }
  | { type: 'edit'; accountId: string }
  | { type: 'remove'; accountId: string }
  | { type: 'switch'; accountId: string }
  | { type: 'relogin'; accountId: string }
  | null;

function ToastIcon({ tone }: { tone: ToastTone }) {
  if (tone === 'success') return <CheckCircle2 size={17} />;
  if (tone === 'error') return <AlertCircle size={17} />;
  return <Info size={17} />;
}

function cloudMergeNote(merge?: CloudBackupMergeInfo): string {
  if (!merge?.merged) return '';
  if (merge.addedFromCloud > 0) return ' · 合并云端 ' + merge.addedFromCloud + ' 个账户';
  return ' · 云端共 ' + merge.total + ' 个账户';
}

function cloudCheckNote(result: CloudBackupResult): string {
  if (!result.precheck || !result.postcheck) return '';
  return result.postcheck.ok ? ' · 前后校验通过' : ' · 校验未通过';
}

function cloudLocalSyncNote(result: CloudBackupResult): string {
  const sync = result.localSync;
  const parts: string[] = [];
  if (sync) {
    if (sync.importedCount > 0) parts.push('同步回本机 ' + sync.importedCount + ' 个账户');
    else if (sync.updatedCount > 0) parts.push('更新本机 ' + sync.updatedCount + ' 个账户');
  }
  if (result.localSyncError) parts.push('本机同步未完成');
  return parts.length ? ' · ' + parts.join(' · ') : '';
}

interface RestoreReportState {
  title: string;
  fileName?: string;
  addedAccounts: RestoreAccountSummary[];
  updatedAccounts: RestoreAccountSummary[];
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export function App() {
  const [snapshot, setSnapshot] = useState<VaultSnapshot | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [page, setPage] = useState<PageKey>('overview');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(new Set());
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [switchProgress, setSwitchProgress] = useState<SwitchProgressEvent | null>(null);
  const [switchResult, setSwitchResult] = useState<SwitchResult | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [runtimeBusy, setRuntimeBusy] = useState(false);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [warningDismissed, setWarningDismissed] = useState(false);
  const [quotaCheckingId, setQuotaCheckingId] = useState<string | null>(null);
  const [cloudStatus, setCloudStatus] = useState<CloudStatus | null>(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudModalMode, setCloudModalMode] = useState<'backup' | 'restore' | null>(null);
  const [network, setNetwork] = useState<NetworkStatus | null>(null);
  const [networkBusy, setNetworkBusy] = useState(false);
  const [codexBusy, setCodexBusy] = useState<'open' | 'close' | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsSummary | null>(null);
  const [cloudAccountsOpen, setCloudAccountsOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const [restoreReport, setRestoreReport] = useState<RestoreReportState | null>(null);
  const toastSeq = useRef(0);
  const wheelAccum = useRef(0);
  const lastSwipeAt = useRef(0);

  const notify = useCallback((tone: ToastTone, title: string, message?: string): void => {
    const id = ++toastSeq.current;
    setToasts((current) => [...current.slice(-2), { id, tone, title, message }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: number): void => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const applySnapshot = useCallback((next: VaultSnapshot): void => {
    setSnapshot(next);
    setSelectedId((current) => {
      if (current && next.accounts.some((account) => account.id === current)) return current;
      return next.accounts[0]?.id ?? null;
    });
  }, []);

  const loadSnapshot = useCallback(async (): Promise<void> => {
    setBootError(null);
    try {
      applySnapshot(await window.codexvault.getSnapshot());
    } catch (err) {
      setBootError(err instanceof Error ? err.message : '无法连接本机服务。');
    }
  }, [applySnapshot]);

  useEffect(() => {
    void loadSnapshot();
    const offSnapshot = window.codexvault.onSnapshot((next) => applySnapshot(next));
    const offProgress = window.codexvault.onSwitchProgress((event) => setSwitchProgress(event));
    const offNetworkEvent = window.codexvault.onCodexNetworkEvent((event) => {
      if (event.type === 'auto-repaired') notify('success', 'Codex 连接已自动修复', event.message);
      else if (event.type === 'needs-repair') notify('info', 'Codex 连接需要修复', event.message);
      else if (event.type === 'proxy-down') notify('info', '系统代理未启动', event.message);
      else if (event.type === 'proxy-degraded') notify('info', '代理链路异常', event.message);
      else if (event.type === 'proxy-recovered' || event.type === 'recovered') notify('success', '网络已恢复', event.message);
      else if (event.type === 'proxy-restarting') notify('info', '正在重新打开代理', event.message);
      else if (event.type === 'proxy-restarted') notify('success', '代理已重新打开', event.message);
      else if (event.type === 'proxy-restart-failed') notify('error', '重新打开代理失败', event.message);
      else if (event.type === 'dns-flushed') notify('info', 'DNS 缓存已刷新', event.message);
      else if (event.type === 'upstream-flap') notify('info', '上游波动', event.message);
      else if (event.type === 'user-env-synced') notify('info', '用户级代理环境变量已更新', event.message);
      void diagnosticsResource.load();
      void networkResource.load();
    });
    return () => {
      offSnapshot();
      offProgress();
      offNetworkEvent();
    };
  }, [applySnapshot, loadSnapshot, notify]);

  useEffect(() => {
    if (snapshot) document.documentElement.dataset.platform = snapshot.meta.platform;
  }, [snapshot]);

  // Appearance: follow the system or force light / dark; the resolved theme is cached for the next launch.
  const themePreference = snapshot?.settings.theme ?? 'system';
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = (): void => {
      const resolved = themePreference === 'system' ? (media.matches ? 'dark' : 'light') : themePreference;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
      try {
        localStorage.setItem('codexvault.theme', resolved);
      } catch {
        // Storage is optional.
      }
    };
    apply();
    if (themePreference !== 'system') return;
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [themePreference]);

  const accountCount = snapshot?.accounts.length ?? 0;
  const hasSnapshot = snapshot !== null;
  const refreshCloudStatus = useCallback(async (): Promise<void> => {
    try {
      const result = await window.codexvault.cloudStatus();
      if (result.ok) setCloudStatus(result.data);
    } catch {
      // Cloud status is optional on the home card.
    }
  }, []);

  useEffect(() => {
    void refreshCloudStatus();
  }, [refreshCloudStatus]);

  useEffect(() => {
    setDiagnostics(diagnosticsResource.getState().data ?? null);
    return diagnosticsResource.subscribe((state) => setDiagnostics(state.data ?? null));
  }, []);

  const [networkHealthState, setNetworkHealthState] = useState(networkResource.getState());
  const [networkHealthBusy, setNetworkHealthBusy] = useState<'cleanup' | 'proxy' | 'repair' | null>(null);

  useEffect(() => {
    setNetworkHealthState(networkResource.getState());
    return networkResource.subscribe(setNetworkHealthState);
  }, []);

  useEffect(() => {
    const engine = new AdaptiveEngine();
    engine.start();
    return () => engine.stop();
  }, []);

  // Multi-round seamless preload: round 1 refreshes cloud connectivity, round 2 loads Codex diagnostics in the background.
  useEffect(() => {
    if (page !== 'overview' || !hasSnapshot) return;
    const loader = new ProgressiveLoader([
      { id: 'cloud-status', run: () => refreshCloudStatus() },
      {
        id: 'diagnostics',
        run: () => diagnosticsResource.load()
      },
      {
        id: 'network-health',
        run: () => networkResource.load()
      }
    ]);
    void loader.run();
    return () => loader.cancel();
  }, [page, accountCount, hasSnapshot, refreshCloudStatus]);

  useEffect(() => {
    let alive = true;
    void window.codexvault
      .networkStatus()
      .then((status) => {
        if (alive && status) setNetwork(status);
      })
      .catch(() => undefined);
    const offNetwork = window.codexvault.onNetworkStatus((status) => setNetwork(status));
    return () => {
      alive = false;
      offNetwork();
    };
  }, []);

  const handleNetworkRecheck = useCallback((): void => {
    void networkResource.load();
  }, []);

  const handleNetworkCleanup = useCallback(async (): Promise<void> => {
    if (networkHealthBusy) return;
    setNetworkHealthBusy('cleanup');
    try {
      const result = await window.codexvault.networkCleanup();
      if (!result.ok) {
        notify('error', '清理网络残留失败', result.error);
        return;
      }
      networkResource.setData(result.data.snapshot);
      notify(result.data.ok ? 'success' : 'info', result.data.ok ? '已清理网络残留' : '已执行清理，但仍有问题', result.data.message);
    } catch (err) {
      notify('error', '清理网络残留失败', err instanceof Error ? err.message : undefined);
    } finally {
      setNetworkHealthBusy(null);
    }
  }, [networkHealthBusy, notify]);

  const handleNetworkRestartProxy = useCallback(async (): Promise<void> => {
    if (networkHealthBusy) return;
    setNetworkHealthBusy('proxy');
    try {
      const result = await window.codexvault.networkRestartProxy();
      if (!result.ok) {
        notify('error', '重新打开代理失败', result.error);
        return;
      }
      networkResource.setData(result.data.snapshot);
      notify(result.data.ok ? 'success' : 'error', result.data.ok ? '代理已重新打开' : '重新打开代理失败', result.data.message);
    } catch (err) {
      notify('error', '重新打开代理失败', err instanceof Error ? err.message : undefined);
    } finally {
      setNetworkHealthBusy(null);
    }
  }, [networkHealthBusy, notify]);

  const handleNetworkRepairCodex = useCallback(async (): Promise<void> => {
    if (networkHealthBusy) return;
    setNetworkHealthBusy('repair');
    try {
      const result = await window.codexvault.repairCodexNetwork();
      if (!result.ok) {
        notify('error', '修复 Codex 连接失败', result.error);
        return;
      }
      applySnapshot(result.data.snapshot);
      notify('success', '已应用系统代理', result.data.message);
    } catch (err) {
      notify('error', '修复 Codex 连接失败', err instanceof Error ? err.message : undefined);
    } finally {
      setNetworkHealthBusy(null);
      void networkResource.load();
      void diagnosticsResource.load();
    }
  }, [applySnapshot, networkHealthBusy, notify]);

  const accounts = snapshot?.accounts ?? [];
  const effectiveSelectedId =
    selectedId && accounts.some((account) => account.id === selectedId) ? selectedId : accounts[0]?.id ?? null;

  const selectAdjacentAccount = useCallback(
    (direction: 1 | -1): void => {
      if (!snapshot || snapshot.accounts.length < 2) return;
      const list = snapshot.accounts;
      const currentId =
        selectedId && list.some((account) => account.id === selectedId) ? selectedId : list[0]?.id;
      const index = Math.max(0, list.findIndex((account) => account.id === currentId));
      const next = list[(index + direction + list.length) % list.length];
      setSelectedId(next.id);
      setPage('account');
    },
    [selectedId, snapshot]
  );

  // Keyboard gestures: Alt+←/→ cycles accounts, Ctrl/Cmd+1..9 jumps to an account, Ctrl/Cmd+, opens settings, Ctrl/Cmd+Shift+D opens diagnostics.
  useEffect(() => {
    if (!snapshot) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (modal || isTypingTarget(event.target)) return;
      if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        if (snapshot.accounts.length < 2) return;
        event.preventDefault();
        selectAdjacentAccount(event.key === 'ArrowRight' ? 1 : -1);
        return;
      }
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && !event.altKey && /^[1-9]$/.test(event.key)) {
        const index = Number(event.key) - 1;
        if (index < snapshot.accounts.length) {
          event.preventDefault();
          setSelectedId(snapshot.accounts[index].id);
          setPage('account');
        }
        return;
      }
      if (modifier && !event.altKey && event.key === ',') {
        event.preventDefault();
        setPage('settings');
        return;
      }
      if (modifier && event.shiftKey && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        setDiagOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modal, selectAdjacentAccount, snapshot]);

  const handleRefreshAll = async (): Promise<void> => {
    if (refreshingAll) return;
    setRefreshingAll(true);
    try {
      const result = await window.codexvault.refresh();
      applySnapshot(result.snapshot);
      const auto = result.autoSwitch;
      if (auto?.switched) {
        notify('success', '额度预警 · 已自动切换', auto.detail ?? '');
      } else if (auto?.detail) {
        notify('info', '额度预警', auto.detail);
      } else if (result.failedCount > 0) {
        notify('info', '刷新完成', '已更新 ' + result.okCount + ' 个，' + result.failedCount + ' 个需处理。');
      } else {
        notify('success', '已刷新全部账户');
      }
    } catch (err) {
      notify('error', '刷新失败', err instanceof Error ? err.message : undefined);
    } finally {
      setRefreshingAll(false);
    }
  };

  const handleRefreshOne = async (accountId: string): Promise<void> => {
    if (refreshingIds.has(accountId) || refreshingAll) return;
    setRefreshingIds((current) => new Set(current).add(accountId));
    try {
      const result = await window.codexvault.refresh(accountId);
      applySnapshot(result.snapshot);
      const account = result.snapshot.accounts.find((item) => item.id === accountId);
      if (account?.status === 'ok') notify('success', '额度已更新');
      else if (account?.statusMessage) notify(account.status === 'reauth' ? 'error' : 'info', '同步未完成', account.statusMessage);
    } catch (err) {
      notify('error', '刷新失败', err instanceof Error ? err.message : undefined);
    } finally {
      setRefreshingIds((current) => {
        const next = new Set(current);
        next.delete(accountId);
        return next;
      });
    }
  };

  const handleDetectRuntime = async (): Promise<void> => {
    if (runtimeBusy) return;
    setRuntimeBusy(true);
    try {
      const next = await window.codexvault.detectRuntime();
      applySnapshot(next);
      const runtime = next.runtime;
      if (runtime && runtime.issues.length === 0) {
        notify('success', '检测完成');
      } else if (runtime) {
        notify('info', '检测完成', runtime.issues.join('；') || '运行状态已更新。');
      }
    } catch (err) {
      notify('error', '检测失败', err instanceof Error ? err.message : undefined);
    } finally {
      setRuntimeBusy(false);
    }
  };

  const handleResumeAction = async (action: 'resume' | 'dismiss'): Promise<void> => {
    const point = snapshot?.resumePoint;
    if (!point || point.status !== 'pending' || resumeBusy) return;
    setResumeBusy(true);
    try {
      const result = await window.codexvault.resumeAction(point.id, action);
      if (!result.ok) {
        notify('error', '操作失败', result.error);
        return;
      }
      applySnapshot(result.data.snapshot);
      if (action === 'resume') {
        notify('success', '已复制续接指令');
      }
    } catch (err) {
      notify('error', '操作失败', err instanceof Error ? err.message : undefined);
    } finally {
      setResumeBusy(false);
    }
  };

  const openSwitch = (accountId: string): void => {
    setSwitchProgress(null);
    setSwitchResult(null);
    setSwitchError(null);
    setModal({ type: 'switch', accountId });
    // Refresh the target quota in the background so the confirmation view compares fresh numbers.
    setQuotaCheckingId(accountId);
    void window.codexvault
      .refresh(accountId)
      .then((result) => applySnapshot(result.snapshot))
      .catch(() => undefined)
      .finally(() => setQuotaCheckingId((value) => (value === accountId ? null : value)));
  };

  const handleConfirmSwitch = async (): Promise<void> => {
    if (!snapshot || modal?.type !== 'switch' || switchingId) return;
    const target = snapshot.accounts.find((account) => account.id === modal.accountId);
    if (!target) {
      setModal(null);
      return;
    }
    setSwitchingId(target.id);
    setQuotaCheckingId(null);
    setSwitchError(null);
    setSwitchResult(null);
    setSwitchProgress(null);
    try {
      const result = await window.codexvault.switchAccount(target.id);
      if (!result.ok) {
        setSwitchError(result.error);
        return;
      }
      applySnapshot(result.data.snapshot);
      setSwitchResult(result.data);
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : '切换失败，请重试。');
    } finally {
      setSwitchingId(null);
    }
  };

  const handleSwitchDone = (): void => {
    const result = switchResult;
    const target = result ? snapshot?.accounts.find((account) => account.id === result.accountId) : undefined;
    setModal(null);
    setSwitchResult(null);
    setSwitchProgress(null);
    setSwitchError(null);
    if (result) {
      const name = target ? accountDisplayName(target) : '新账户';
      notify('success', '已切换到 ' + name);
    }
  };

  const handleAdded = (result: AddResult): void => {
    applySnapshot(result.snapshot);
    setSelectedId(result.accountId);
    setPage(result.snapshot.accounts.length > 1 ? 'overview' : 'account');
    setModal(null);
    const account = result.snapshot.accounts.find((item) => item.id === result.accountId);
    if (result.refreshError) {
      notify('info', '已保存凭证', '额度刷新未完成：' + result.refreshError);
    } else if (account?.authMode === 'api_key') {
      notify('success', 'API Key 已保存');
    } else {
      notify('success', result.action === 'updated' ? '凭证已同步' : '账户已添加');
    }
  };

  const handleReloginDone = (result: LoginResult): void => {
    applySnapshot(result.snapshot);
    setSelectedId(result.accountId);
    setModal(null);
    if (result.refreshError) notify('info', '已重新登录', result.refreshError);
    else notify('success', '已重新登录');
  };

  const handleBatchDone = (result: { snapshot?: VaultSnapshot; created: number; updated: number; failed: number; cancelled: boolean }): void => {
    if (result.snapshot) applySnapshot(result.snapshot);
    setModal(null);
    const total = result.created + result.updated;
    if (total > 0) setPage('overview');
    if (total === 0 && result.failed === 0) notify('info', '已取消批量登录');
    else if (result.failed > 0) notify('info', '批量登录完成', '已添加 ' + result.created + ' 个，更新 ' + result.updated + ' 个，失败 ' + result.failed + ' 个');
    else notify('success', '批量登录完成', '已添加 ' + result.created + ' 个，更新 ' + result.updated + ' 个');
  };

  const handleConfirmRemove = async (): Promise<void> => {
    if (!snapshot || modal?.type !== 'remove' || removing) return;
    const target = snapshot.accounts.find((account) => account.id === modal.accountId);
    if (!target) {
      setModal(null);
      return;
    }
    setRemoving(true);
    try {
      const result = await window.codexvault.removeAccount(target.id);
      if (!result.ok) {
        notify('error', '移除失败', result.error);
        return;
      }
      applySnapshot(result.data);
      setModal(null);
      if (page === 'account' && result.data.accounts.length === 0) setPage('overview');
      notify('success', '已移除账户', accountDisplayName(target) + ' 的凭证与隔离空间已删除。');
    } catch (err) {
      notify('error', '移除失败', err instanceof Error ? err.message : undefined);
    } finally {
      setRemoving(false);
    }
  };

  const handleCloudQuickSync = async (): Promise<void> => {
    if (cloudBusy) return;
    if (!cloudStatus?.connected || !cloudStatus?.hasPassphrase) {
      setCloudModalMode('backup');
      return;
    }
    setCloudBusy(true);
    try {
      const result = await window.codexvault.cloudBackup({});
      if (!result.ok) {
        notify('error', '同步到云端失败', result.error);
        if (/密码|连接|登录|会话/.test(result.error)) setCloudModalMode('backup');
        return;
      }
      if (result.data.snapshot) applySnapshot(result.data.snapshot);
      const verified = result.data.postcheck?.ok !== false;
      notify(
        verified ? 'success' : 'info',
        verified ? '已同步到蓝奏云' : '已同步到蓝奏云（校验未通过）',
        result.data.fileName + cloudMergeNote(result.data.merge) + cloudLocalSyncNote(result.data) + cloudCheckNote(result.data)
      );
      await refreshCloudStatus();
    } catch (err) {
      notify('error', '同步到云端失败', err instanceof Error ? err.message : undefined);
    } finally {
      setCloudBusy(false);
    }
  };

  const handleCloudDisconnect = async (): Promise<void> => {
    try {
      const result = await window.codexvault.cloudDisconnect();
      if (!result.ok) {
        notify('error', '断开失败', result.error);
        return;
      }
      setCloudStatus(result.data);
      notify('success', '已断开云端连接');
    } catch (err) {
      notify('error', '断开失败', err instanceof Error ? err.message : undefined);
    }
  };

  const handleCheckNetwork = async (): Promise<void> => {
    if (networkBusy) return;
    setNetworkBusy(true);
    try {
      const status = await window.codexvault.checkNetwork();
      setNetwork(status);
      if (status.state === 'offline') notify('error', 'GPT 网络不可用', status.detail);
      else if (status.state === 'degraded') notify('info', 'GPT 网络部分可用', status.detail);
    } catch (err) {
      notify('error', '网络检测失败', err instanceof Error ? err.message : undefined);
    } finally {
      setNetworkBusy(false);
    }
  };

  const handleOpenCodex = async (): Promise<void> => {
    if (codexBusy) return;
    setCodexBusy('open');
    try {
      const result = await window.codexvault.openCodex();
      if (!result.ok) {
        notify('error', '打开 Codex 失败', result.error);
        return;
      }
      applySnapshot(result.data.snapshot);
      if (result.data.alreadyRunning) notify('info', result.data.message);
      else notify('success', result.data.message);
    } catch (err) {
      notify('error', '打开 Codex 失败', err instanceof Error ? err.message : undefined);
    } finally {
      setCodexBusy(null);
    }
  };

  const handleCloseCodex = async (): Promise<void> => {
    if (codexBusy) return;
    setCodexBusy('close');
    try {
      const result = await window.codexvault.closeCodex();
      if (!result.ok) {
        notify('error', '关闭 Codex 失败', result.error);
        return;
      }
      applySnapshot(result.data.snapshot);
      if (result.data.failed && result.data.failed > 0) {
        notify('error', 'Codex 未能完全关闭', '仍有进程在运行，请重试。');
      } else if (!result.data.wasRunning) {
        notify('info', result.data.message);
      } else {
        notify('success', result.data.message);
      }
    } catch (err) {
      notify('error', '关闭 Codex 失败', err instanceof Error ? err.message : undefined);
    } finally {
      setCodexBusy(null);
    }
  };

  const openAccount = (id: string): void => {
    setSelectedId(id);
    setPage('account');
  };

  if (!snapshot) {
    return (
      <div className="boot-screen">
        <img src={logoUrl} alt="" className="boot-screen__logo" draggable={false} />
        {bootError ? (
          <>
            <strong>无法打开 CodexVault</strong>
            <p>{bootError}</p>
            <button className="btn btn--primary" onClick={() => void loadSnapshot()}>
              <RefreshCw size={15} />
              重试
            </button>
          </>
        ) : (
          <p>正在打开…</p>
        )}
      </div>
    );
  }

  const { settings, meta, activeAccountId, runtime } = snapshot;
  const selected = accounts.find((account) => account.id === effectiveSelectedId) ?? accounts[0] ?? null;
  const current = accounts.find((account) => account.id === activeAccountId);
  const showSidebar = accounts.length > 0;
  const effectivePage: PageKey = page === 'account' && !selected ? 'overview' : page;
  const editAccount = modal?.type === 'edit' ? accounts.find((account) => account.id === modal.accountId) ?? null : null;
  const removeAccount = modal?.type === 'remove' ? accounts.find((account) => account.id === modal.accountId) ?? null : null;
  const switchAccount = modal?.type === 'switch' ? accounts.find((account) => account.id === modal.accountId) ?? null : null;
  const reloginAccount = modal?.type === 'relogin' ? accounts.find((account) => account.id === modal.accountId) ?? null : null;
  const selectedRefreshing = selected !== null && (refreshingIds.has(selected.id) || (refreshingAll && accounts.length > 0));
  const pendingResume = snapshot.resumePoint && snapshot.resumePoint.status === 'pending' ? snapshot.resumePoint : undefined;

  const handleContentWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    // Two-finger horizontal swipe on a trackpad cycles the viewed account on the detail page.
    if (modal || effectivePage !== 'account' || accounts.length < 2) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, .table-scroll')) return;
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) {
      wheelAccum.current = 0;
      return;
    }
    const now = performance.now();
    if (now - lastSwipeAt.current < 500) return;
    wheelAccum.current += event.deltaX;
    if (Math.abs(wheelAccum.current) >= 70) {
      const direction = wheelAccum.current > 0 ? 1 : -1;
      wheelAccum.current = 0;
      lastSwipeAt.current = now;
      selectAdjacentAccount(direction);
    }
  };

  return (
    <div className="app">
      <TitleBar
        platform={meta.platform}
        refreshIntervalMin={settings.refreshIntervalMin}
        activeAccountName={current ? accountDisplayName(current) : undefined}
      />

      {pendingResume && (
        <div className="resume-bar" role="status">
          <span className="resume-bar__icon"><History size={16} /></span>
          <div className="resume-bar__text">
            <strong>已保留上次任务：{pendingResume.task.title || '继续上次 Codex 会话'}</strong>
            <span>
              {pendingResume.fromAccountName ? pendingResume.fromAccountName + ' → ' : ''}
              {pendingResume.toAccountName}
              {' · '}
              {pendingResume.task.sessionFiles + pendingResume.task.archivedFiles} 个会话文件
              {pendingResume.task.cwd ? ' · ' + pendingResume.task.cwd : ''}
            </span>
          </div>
          <div className="resume-bar__actions">
            <button className="btn btn--primary btn--xs" onClick={() => void handleResumeAction('resume')} disabled={resumeBusy}>
              {resumeBusy ? <RefreshCw size={13} className="spin" /> : <Play size={13} />}
              继续任务
            </button>
            <button className="btn btn--ghost btn--xs" onClick={() => void handleResumeAction('dismiss')} disabled={resumeBusy}>
              忽略
            </button>
          </div>
        </div>
      )}

      {meta.loadWarning && !warningDismissed && (
        <div className="global-warning" role="status">
          <AlertTriangle size={15} />
          <span>{meta.loadWarning}</span>
          <button onClick={() => setWarningDismissed(true)} aria-label="关闭">
            <X size={14} />
          </button>
        </div>
      )}

      <div className="app__body">
        {showSidebar && (
          <Sidebar
            page={effectivePage}
            accounts={accounts}
            selectedId={selected?.id ?? null}
            activeAccountId={activeAccountId}
            threshold={settings.lowQuotaThreshold}
            appVersion={meta.appVersion}
            onSelectAccount={openAccount}
            onNavigate={setPage}
            onAdd={() => setModal({ type: 'add' })}
          />
        )}

        <div className="app__content" onWheel={handleContentWheel}>
          <Suspense fallback={null}>
          {effectivePage === 'overview' ? (
            accounts.length === 0 ? (
              <Onboarding meta={meta} onScan={() => setPage('import')} onAdd={() => setModal({ type: 'add' })} />
            ) : (
              <OverviewPage
                accounts={accounts}
                activeAccountId={activeAccountId}
                threshold={settings.lowQuotaThreshold}
                runtime={runtime}
                runtimeBusy={runtimeBusy}
                autoSwitchEnabled={settings.autoSwitchOnLowQuota}
                autoSwitchThreshold={settings.autoSwitchThreshold}
                cloud={cloudStatus}
                cloudBusy={cloudBusy}
                onCloudConnect={() => setCloudModalMode('backup')}
                onCloudSync={() => void handleCloudQuickSync()}
                onCloudRestore={() => setCloudModalMode('restore')}
                onCloudAccounts={() => setCloudAccountsOpen(true)}
                onCloudDisconnect={() => void handleCloudDisconnect()}
                onDetectRuntime={() => void handleDetectRuntime()}
                diagnostics={diagnostics}
                onShowDiagnostics={() => setDiagOpen(true)}
                network={network}
                networkBusy={networkBusy}
                onCheckNetwork={() => void handleCheckNetwork()}
                networkHealth={networkHealthState.data ?? null}
                networkHealthLoading={networkHealthState.loading || networkHealthState.refreshing}
                networkHealthBusy={networkHealthBusy}
                onNetworkRecheck={handleNetworkRecheck}
                onNetworkCleanup={() => void handleNetworkCleanup()}
                onNetworkRestartProxy={() => void handleNetworkRestartProxy()}
                onNetworkRepairCodex={() => void handleNetworkRepairCodex()}
                onNotify={notify}
                codexBusy={codexBusy}
                onOpenCodex={() => void handleOpenCodex()}
                onCloseCodex={() => void handleCloseCodex()}
                refreshingAll={refreshingAll}
                switchingId={switchingId}
                onRefreshAll={() => void handleRefreshAll()}
                onSwitch={(account: AccountView) => openSwitch(account.id)}
                onOpen={openAccount}
                onAdd={() => setModal({ type: 'add' })}
              />
            )
          ) : effectivePage === 'account' && selected ? (
            <AccountDetail
              account={selected}
              isCurrent={selected.id === activeAccountId}
              threshold={settings.lowQuotaThreshold}
              meta={{ platform: meta.platform, dataDir: meta.dataDir, codexHome: meta.codexHome, encryptionAvailable: meta.encryptionAvailable }}
              history={meta.history}
              refreshing={selectedRefreshing}
              switching={switchingId === selected.id}
              onRefresh={() => void handleRefreshOne(selected.id)}
              onSwitch={() => openSwitch(selected.id)}
              onEdit={() => setModal({ type: 'edit', accountId: selected.id })}
              onRemove={() => setModal({ type: 'remove', accountId: selected.id })}
              onBack={() => setPage('overview')}
              onPrevAccount={() => selectAdjacentAccount(-1)}
              onNextAccount={() => selectAdjacentAccount(1)}
              pagerCount={accounts.length}
              onRelogin={() => setModal({ type: 'relogin', accountId: selected.id })}
            />
          ) : effectivePage === 'import' ? (
            <LocalImportPage
              onImported={handleAdded}
              onAddManual={() => setModal({ type: 'add' })}
              onBack={accounts.length === 0 ? () => setPage('overview') : undefined}
            />
          ) : (
            <SettingsPage snapshot={snapshot} onApplySnapshot={applySnapshot} onNotify={notify} />
          )}
          </Suspense>
        </div>
      </div>

      <Suspense fallback={null}>
      {modal?.type === 'add' && <AddAccountModal onClose={() => setModal(null)} onAdded={handleAdded} onBatchDone={handleBatchDone} />}

      {modal?.type === 'edit' && editAccount && (
        <EditAccountModal account={editAccount} onClose={() => setModal(null)} onSaved={applySnapshot} onNotify={notify} />
      )}

      {modal?.type === 'remove' && removeAccount && (
        <ConfirmDialog
          title={'移除「' + accountDisplayName(removeAccount) + '」？'}
          message="将删除该账户的凭证、隔离空间与额度缓存。"
          confirmLabel="移除账户"
          busy={removing}
          onConfirm={() => void handleConfirmRemove()}
          onCancel={() => setModal(null)}
        />
      )}

      {modal?.type === 'relogin' && reloginAccount && (
        <LoginModal
          account={reloginAccount}
          onClose={() => setModal(null)}
          onDone={handleReloginDone}
        />
      )}

      {modal?.type === 'switch' && switchAccount && (
        <SwitchConfirmModal
          target={switchAccount}
          current={current}
          history={meta.history}
          threshold={settings.lowQuotaThreshold}
          checkingQuota={quotaCheckingId === switchAccount.id}
          busy={switchingId !== null}
          progress={switchProgress}
          result={switchResult}
          error={switchError}
          onClose={() => {
            if (!switchingId) {
              setModal(null);
              setSwitchProgress(null);
              setSwitchError(null);
            }
          }}
          onConfirm={() => void handleConfirmSwitch()}
          onDone={handleSwitchDone}
        />
      )}
      </Suspense>

      {cloudModalMode && (
        <CloudModal
          mode={cloudModalMode}
          status={cloudStatus}
          onClose={() => setCloudModalMode(null)}
          onBackedUp={(result) => {
            setCloudModalMode(null);
            void refreshCloudStatus();
            if (result.snapshot) applySnapshot(result.snapshot);
            const verified = result.postcheck?.ok !== false;
            notify(
              verified ? 'success' : 'info',
              verified ? '已同步到蓝奏云' : '已同步到蓝奏云（校验未通过）',
              result.fileName + (result.folderCreated ? ' · 已创建 ' + result.folder : '') + cloudMergeNote(result.merge) + cloudLocalSyncNote(result) + cloudCheckNote(result)
            );
          }}
          onRestored={(result) => {
            applySnapshot(result.snapshot);
            setCloudModalMode(null);
            void refreshCloudStatus();
            setRestoreReport({
              title: '已从云端恢复',
              fileName: result.fileName,
              addedAccounts: result.addedAccounts ?? [],
              updatedAccounts: result.updatedAccounts ?? []
            });
            notify('success', '已从云端恢复', '新增 ' + result.importedCount + ' 个，更新 ' + result.updatedCount + ' 个');
          }}
        />
      )}

      {cloudAccountsOpen && (
        <CloudAccountsModal
          status={cloudStatus}
          onClose={() => setCloudAccountsOpen(false)}
          onApplySnapshot={applySnapshot}
          onNotify={notify}
          onRefreshStatus={() => void refreshCloudStatus()}
        />
      )}

      {restoreReport && (
        <RestoreReportModal
          title={restoreReport.title}
          {...(restoreReport.fileName ? { fileName: restoreReport.fileName } : {})}
          addedAccounts={restoreReport.addedAccounts}
          updatedAccounts={restoreReport.updatedAccounts}
          onClose={() => setRestoreReport(null)}
        />
      )}

      {diagOpen && <DiagnosticsModal onClose={() => setDiagOpen(false)} onNotify={notify} />}

      <div className="toast-stack" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={'toast toast--' + toast.tone} role="status">
            <span className="toast__icon"><ToastIcon tone={toast.tone} /></span>
            <div className="toast__text">
              <strong>{toast.title}</strong>
              {toast.message && <span>{toast.message}</span>}
            </div>
            <button className="toast__close" onClick={() => dismissToast(toast.id)} aria-label="关闭">
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
