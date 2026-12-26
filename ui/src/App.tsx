import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Layers3,
  LayoutDashboard,
  Maximize2,
  Minus,
  RefreshCw,
  ScanSearch,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  UserPlus,
  Wifi,
  X
} from 'lucide-react';
import { isTauri, tauri } from './api';
import type {
  AccountView,
  AddResult,
  CodexCapabilities,
  DiagnosticsSummary,
  NetworkHealthSnapshot,
  PageKey,
  ResumePoint,
  Settings,
  SwitchResult,
  TotpCodeResult,
  VaultSnapshot
} from './types';
import { accountName, cn, errorMessage, initials, planLabel, relativeTime } from './lib';
import { Logo, Pill } from './components/Glass';
import { AccountDrawer } from './components/AccountDrawer';
import { AddAccountModal } from './components/AddAccountModal';
import { OverviewPage } from './pages/Overview';
import { AccountsPage } from './pages/Accounts';
import { NetworkPage } from './pages/Network';
import { DiagnosticsPage } from './pages/Diagnostics';
import { SettingsPage } from './pages/Settings';

type ToastTone = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  tone: ToastTone;
  title: string;
  detail?: string;
}

const NAV: { key: PageKey; label: string; hint: string; icon: React.ReactNode }[] = [
  { key: 'overview', label: '融合总览', hint: '账户、额度与链路', icon: <LayoutDashboard size={19} /> },
  { key: 'accounts', label: '账户空间', hint: '隔离凭证与切换', icon: <Layers3 size={19} /> },
  { key: 'network', label: '网络适配', hint: '代理与 durable WS', icon: <Activity size={19} /> },
  { key: 'diagnostics', label: '诊断分析', hint: '报错归因与噪声', icon: <ScanSearch size={19} /> },
  { key: 'settings', label: '系统设置', hint: '注入与行为策略', icon: <SlidersHorizontal size={19} /> }
];

const PAGE_TITLE: Record<PageKey, string> = {
  overview: '融合总览',
  accounts: '账户空间',
  network: '网络适配',
  diagnostics: '诊断分析',
  settings: '系统设置'
};

function resolveTheme(theme: Settings['theme'] | undefined): 'dark' | 'light' {
  if (theme === 'dark') return 'dark';
  if (theme === 'light') return 'light';
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) return 'light';
  return 'dark';
}

export function App() {
  const [snapshot, setSnapshot] = useState<VaultSnapshot | null>(null);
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
  const [repairing, setRepairing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [probing, setProbing] = useState(false);
  const [refreshingDiagnostics, setRefreshingDiagnostics] = useState(false);
  const [clearingDiagnostics, setClearingDiagnostics] = useState(false);
  const [refreshingCaps, setRefreshingCaps] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [totp, setTotp] = useState<TotpCodeResult | null>(null);
  const toastId = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const notify = useCallback((tone: ToastTone, title: string, detail?: string) => {
    const id = ++toastId.current;
    setToasts((prev) => [...prev.slice(-3), { id, tone, title, detail }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 5200);
  }, []);

  const loadSnapshot = useCallback(async () => {
    const snap = await tauri.getSnapshot();
    setSnapshot(snap);
    setBootError(null);
    return snap;
  }, []);

  const loadNetwork = useCallback(async () => {
    try {
      setNetwork(await tauri.networkProbe());
    } catch {
      // The network probe is best-effort; keep the last successful snapshot.
    }
  }, []);

  const loadDiagnostics = useCallback(async () => {
    try {
      setDiagnostics(await tauri.diagnosticsSummary());
    } catch {
      // Diagnostics are best-effort as well.
    }
  }, []);

  const loadCapabilities = useCallback(async () => {
    try {
      setCapabilities(await tauri.codexCapabilities());
    } catch {
      // Capability detection can be refreshed from the network page.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const snap = await tauri.getSnapshot();
        if (cancelled) return;
        setSnapshot(snap);
        void loadCapabilities();
        void loadNetwork();
        void loadDiagnostics();
      } catch (err) {
        if (!cancelled) setBootError(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadCapabilities, loadDiagnostics, loadNetwork]);

  useEffect(() => {
    const handler = () => {
      if (document.visibilityState === 'visible') {
        void loadNetwork();
        void loadDiagnostics();
      }
    };
    const timer = window.setInterval(handler, 60_000);
    return () => window.clearInterval(timer);
  }, [loadDiagnostics, loadNetwork]);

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

  const theme = resolveTheme(snapshot?.settings.theme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    if (!root) return;
    const x = event.clientX / window.innerWidth;
    const y = event.clientY / window.innerHeight;
    root.style.setProperty('--mx', `${(x * 100).toFixed(2)}%`);
    root.style.setProperty('--my', `${(y * 100).toFixed(2)}%`);
    root.style.setProperty('--px', ((x - 0.5) * 2).toFixed(3));
    root.style.setProperty('--py', ((y - 0.5) * 2).toFixed(3));
  };

  const activeAccount = snapshot?.accounts.find((a) => a.id === snapshot.activeAccountId) || snapshot?.accounts[0] || null;
  const drawerAccount = selectedId ? snapshot?.accounts.find((a) => a.id === selectedId) || null : null;

  const refreshAll = async () => {
    if (!snapshot) return;
    setRefreshingAll(true);
    try {
      const result = await tauri.refreshAccounts();
      setSnapshot(result.snapshot);
      notify(result.failedCount > 0 ? 'info' : 'success', result.failedCount > 0 ? '刷新完成，部分账户需处理' : '额度已全部刷新', `成功 ${result.okCount} 个 · 失败 ${result.failedCount} 个`);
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
      else if (account?.statusMessage) notify(account.status === 'reauth' ? 'error' : 'info', '同步未完成', account.statusMessage);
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
    if (!snapshot || id === snapshot.activeAccountId) return;
    setSwitchingId(id);
    try {
      const result = await tauri.switchAccount(id);
      setSnapshot(result.snapshot);
      setSwitchResult(result);
      setSelectedId(null);
      notify('success', '已切换账户', result.snapshot.accounts.find((a) => a.id === id)?.name || '');
      void loadNetwork();
      void loadDiagnostics();
    } catch (err) {
      notify('error', '切换失败', errorMessage(err));
      void loadSnapshot().catch(() => undefined);
    } finally {
      setSwitchingId(null);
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
      notify(result.alreadyRunning ? 'info' : 'success', result.alreadyRunning ? 'Codex 已在运行' : '已打开 Codex', result.message);
    } catch (err) {
      notify('error', '打开 Codex 失败', errorMessage(err));
    } finally {
      setOpening(false);
    }
  };

  const probeNetwork = async () => {
    setProbing(true);
    try {
      const result = await tauri.networkProbe();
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
      setDiagnostics(await tauri.diagnosticsSummary());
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

  const fetchTotp = async (id: string) => {
    try {
      const code = await tauri.totpCode(id);
      setTotp(code);
    } catch (err) {
      notify('error', '生成验证码失败', errorMessage(err));
    }
  };

  const addDone = (result: AddResult) => {
    setSnapshot(result.snapshot);
    notify('success', result.action === 'updated' ? '凭证已同步' : '账户已添加', result.accountId ? '已写入本机保险库' : '');
    if (result.refreshError) notify('info', '额度刷新未完成', result.refreshError);
    void loadNetwork();
    void loadDiagnostics();
  };

  const resumeAction = async (point: ResumePoint, action: 'resume' | 'dismiss') => {
    try {
      const result = await tauri.resumeAction(point.id, action);
      setSnapshot(result.snapshot);
      if (action === 'resume') {
        const prompt = result.prompt || point.prompt;
        try {
          await navigator.clipboard.writeText(prompt);
          notify('success', '续接指令已复制', '已在 Codex 新账户中粘贴即可继续。');
        } catch {
          notify('info', '续接指令已生成', prompt.slice(0, 80));
        }
      }
    } catch (err) {
      notify('error', '操作失败', errorMessage(err));
    }
  };

  const refreshCurrentPage = () => {
    if (page === 'network') void probeNetwork();
    else if (page === 'diagnostics') void refreshDiagnostics();
    else void refreshAll();
  };

  const windowAction = (action: 'minimize' | 'maximize' | 'close') => {
    const win = window.__TAURI__?.window?.getCurrentWindow?.();
    if (!win) return;
    if (action === 'minimize') void win.minimize();
    else if (action === 'maximize') void win.toggleMaximize();
    else void win.close();
  };

  const pulse = useMemo(() => {
    const proxy = network?.probe.proxy;
    const errors = diagnostics?.codexErrorCount ?? 0;
    return [
      {
        key: 'account',
        label: activeAccount ? accountName(activeAccount) : '未选择账户',
        value: activeAccount ? planLabel(activeAccount.planType) : '等待导入',
        tone: activeAccount ? 'ok' : 'warn',
        page: 'accounts' as PageKey
      },
      {
        key: 'proxy',
        label: proxy?.configured ? proxy.url || '系统代理' : '代理未配置',
        value: proxy?.listening ? '端口在线' : proxy?.configured ? '端口离线' : '直连探测',
        tone: proxy?.listening ? 'ok' : proxy?.configured ? 'danger' : 'warn',
        page: 'network' as PageKey
      },
      {
        key: 'codex',
        label: snapshot?.runtime?.codexProcessRunning ? 'Codex 运行中' : 'Codex 未运行',
        value: capabilities?.envProxyRequired ? 'durable WS 注入' : '原生代理',
        tone: snapshot?.runtime?.codexProcessRunning ? 'ok' : 'neutral',
        page: 'network' as PageKey
      },
      {
        key: 'diag',
        label: `${errors} 条诊断错误`,
        value: `${diagnostics?.codexNoiseCount ?? 0} 噪声已折叠`,
        tone: errors > 0 ? 'warn' : 'ok',
        page: 'diagnostics' as PageKey
      }
    ] as const;
  }, [activeAccount, capabilities, diagnostics, network, snapshot]);

  if (bootError) {
    return (
      <div className="boot-screen">
        <div className="boot-card glass-card">
          <AlertTriangle size={28} />
          <h1>CodexVault 启动失败</h1>
          <p>{bootError}</p>
          <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>重新加载</button>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="boot-screen">
        <div className="boot-card glass-card">
          <div className="boot-loader"><span /><span /><span /></div>
          <h1>正在唤醒 Rust 内核</h1>
          <p>加载保险库、Codex 登录与本地代理状态…</p>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="app" onPointerMove={onPointerMove}>
      <div className="fluid-backdrop" aria-hidden="true">
        <span className="fluid-blob fluid-blob--one" />
        <span className="fluid-blob fluid-blob--two" />
        <span className="fluid-blob fluid-blob--three" />
        <span className="fluid-blob fluid-blob--four" />
        <span className="fluid-grid" />
        <span className="fluid-noise" />
      </div>
      <div className="cursor-light" aria-hidden="true" />

      <header className="titlebar" data-tauri-drag-region>
        <div className="titlebar__brand" data-tauri-drag-region>
          <Logo compact />
          <span className="titlebar__divider" />
          <div className="titlebar__crumb">
            <span>CodexVault</span>
            <i>/</i>
            <strong>{PAGE_TITLE[page]}</strong>
          </div>
        </div>
        <div className="titlebar__center" data-tauri-drag-region>
          <div className="titlebar__live">
            <span className={cn('live-dot', snapshot.runtime?.codexProcessRunning ? 'is-on' : '')} />
            {snapshot.runtime?.codexProcessRunning ? 'Codex 正在运行' : 'Codex 未运行'}
          </div>
          <span className="titlebar__version">RUST CORE · v{snapshot.meta.appVersion}</span>
        </div>
        <div className="titlebar__actions">
          <button type="button" className="title-btn title-btn--refresh" onClick={refreshCurrentPage} title="刷新当前页面">
            <RefreshCw size={14} className={cn((refreshingAll || probing || refreshingDiagnostics) && 'spin')} />
          </button>
          <div className="titlebar__controls">
            <button type="button" className="title-btn" onClick={() => windowAction('minimize')} aria-label="最小化"><Minus size={15} /></button>
            <button type="button" className="title-btn" onClick={() => windowAction('maximize')} aria-label="最大化"><Maximize2 size={14} /></button>
            <button type="button" className="title-btn title-btn--close" onClick={() => windowAction('close')} aria-label="关闭"><X size={16} /></button>
          </div>
        </div>
      </header>

      <div className="pulse-strip">
        {pulse.map((item) => (
          <button key={item.key} type="button" className="pulse-cell" onClick={() => setPage(item.page)}>
            <span className={cn('pulse-cell__dot', `pulse-cell__dot--${item.tone}`)} />
            <span className="pulse-cell__text">
              <strong>{item.label}</strong>
              <small>{item.value}</small>
            </span>
          </button>
        ))}
        <div className="pulse-strip__spacer" />
        <div className="pulse-strip__quick">
          <button type="button" className="btn btn--glass btn--sm" onClick={() => setAddOpen(true)}>
            <UserPlus size={14} /> 添加账户
          </button>
          <button type="button" className="btn btn--primary btn--sm" onClick={repairCodex} disabled={repairing}>
            <ShieldCheck size={14} /> {repairing ? '修复中…' : '修复 Codex 链路'}
          </button>
        </div>
      </div>

      <div className="shell">
        <aside className="side-rail glass-card">
          <nav className="nav" aria-label="主导航">
            {NAV.map((item) => (
              <button key={item.key} type="button" className={cn('nav-item', page === item.key && 'is-active')} onClick={() => setPage(item.key)}>
                <span className="nav-item__icon">{item.icon}</span>
                <span className="nav-item__text">
                  <strong>{item.label}</strong>
                  <small>{item.hint}</small>
                </span>
                {page === item.key ? <span className="nav-item__glow" /> : null}
              </button>
            ))}
          </nav>

          <div className="rail-account">
            <span className="eyebrow">ACTIVE SPACE</span>
            {activeAccount ? (
              <button type="button" className="rail-account__card" onClick={() => setSelectedId(activeAccount.id)}>
                <span className="avatar avatar--sm">{initials(accountName(activeAccount))}</span>
                <span className="rail-account__text">
                  <strong>{accountName(activeAccount)}</strong>
                  <small>{activeAccount.spaceId} · {planLabel(activeAccount.planType)}</small>
                </span>
                <span className="rail-account__orb" />
              </button>
            ) : (
              <button type="button" className="rail-account__empty" onClick={() => setAddOpen(true)}>
                <Sparkles size={15} /> 添加账户开始
              </button>
            )}
            <div className="rail-foot">
              <span><ShieldCheck size={12} /> {snapshot.meta.encryptionAvailable ? '本机加密已启用' : '加密不可用'}</span>
              <span>v{snapshot.meta.appVersion}</span>
            </div>
          </div>
        </aside>

        <main className="workspace">
          {page === 'overview' && (
            <OverviewPage
              snapshot={snapshot}
              capabilities={capabilities}
              network={network}
              diagnostics={diagnostics}
              refreshingAll={refreshingAll}
              repairing={repairing}
              opening={opening}
              probing={probing}
              onRefreshAll={refreshAll}
              onRepair={repairCodex}
              onOpenCodex={openCodex}
              onProbe={probeNetwork}
              onNavigate={(p) => setPage(p)}
              onSelectAccount={(id) => setSelectedId(id)}
              onResume={(point, action) => void resumeAction(point, action)}
            />
          )}
          {page === 'accounts' && (
            <AccountsPage
              snapshot={snapshot}
              refreshingIds={refreshingIds}
              refreshingAll={refreshingAll}
              switchingId={switchingId}
              onRefreshOne={(id) => void refreshOne(id)}
              onRefreshAll={() => void refreshAll()}
              onAdd={() => setAddOpen(true)}
              onSelect={(id) => setSelectedId(id)}
              onSwitch={(id) => void switchAccount(id)}
            />
          )}
          {page === 'network' && (
            <NetworkPage
              network={network}
              capabilities={capabilities}
              snapshot={snapshot}
              probing={probing}
              repairing={repairing}
              refreshingCaps={refreshingCaps}
              onProbe={() => void probeNetwork()}
              onRepair={() => void repairCodex()}
              onRefreshCaps={() => void refreshCapabilities()}
              onClearHistory={() => {
                void tauri.clearNetworkHistory().then(() => { setNetwork(null); notify('success', '网络历史已清空'); return loadNetwork(); }).catch((err) => notify('error', '清空失败', errorMessage(err)));
              }}
            />
          )}
          {page === 'diagnostics' && (
            <DiagnosticsPage
              diagnostics={diagnostics}
              snapshot={snapshot}
              refreshing={refreshingDiagnostics}
              clearing={clearingDiagnostics}
              onRefresh={() => void refreshDiagnostics()}
              onClear={() => void clearDiagnostics()}
            />
          )}
          {page === 'settings' && (
            <SettingsPage
              snapshot={snapshot}
              saving={savingSettings}
              onUpdate={(patch) => void updateSettings(patch)}
              onOpenDataDir={() => void tauri.openDataDir().catch((err) => notify('error', '打开失败', errorMessage(err)))}
            />
          )}
        </main>
      </div>

      <AddAccountModal open={addOpen} onClose={() => setAddOpen(false)} onDone={addDone} />

      <AccountDrawer
        account={drawerAccount}
        active={Boolean(drawerAccount && drawerAccount.id === snapshot.activeAccountId)}
        refreshing={Boolean(drawerAccount && refreshingIds.has(drawerAccount.id))}
        switching={Boolean(drawerAccount && switchingId === drawerAccount.id)}
        removing={removing}
        totp={totp}
        onClose={() => {
          setSelectedId(null);
          setTotp(null);
        }}
        onRefresh={() => drawerAccount && void refreshOne(drawerAccount.id)}
        onSwitch={() => drawerAccount && void switchAccount(drawerAccount.id)}
        onEdit={async (patch) => {
          if (drawerAccount) await updateAccount(drawerAccount.id, patch);
        }}
        onRemove={() => drawerAccount && void removeAccount(drawerAccount.id)}
        onTotp={() => drawerAccount && void fetchTotp(drawerAccount.id)}
      />

      {switchResult ? (
        <div className="modal-layer" role="presentation">
          <div className="modal glass-card modal--lg switch-result-modal">
            <div className="modal__head">
              <div>
                <span className="eyebrow">SEAMLESS SWITCH COMPLETE</span>
                <h2>已切换到 {switchResult.snapshot.accounts.find((a) => a.id === switchResult.accountId)?.name || '目标账户'}</h2>
                <p>账户凭证已原子写入，历史与 config.toml 保持不变；Codex 已带代理环境重新打开。</p>
              </div>
              <button type="button" className="icon-btn" onClick={() => setSwitchResult(null)} aria-label="关闭"><X size={17} /></button>
            </div>
            <div className="modal__body switch-result-body">
              <div className="switch-stages">
                {switchResult.stages.map((stage, index) => (
                  <div key={stage.key} className={cn('switch-stage', `is-${stage.status}`)}>
                    <span className="switch-stage__index mono">{String(index + 1).padStart(2, '0')}</span>
                    <span className="switch-stage__mark">{stage.status === 'done' ? <CheckCircle2 size={16} /> : <Minus size={16} />}</span>
                    <div>
                      <strong>{stage.label}</strong>
                      <small>{stage.detail || stage.status}</small>
                    </div>
                  </div>
                ))}
              </div>
              <div className="switch-checks">
                <span className="eyebrow">SAFETY CHECKS</span>
                {switchResult.checks.map((check) => (
                  <div key={check.id} className={cn('switch-check', `is-${check.status}`)}>
                    {check.status === 'pass' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                    <div>
                      <strong>{check.label}</strong>
                      <span>{check.detail}</span>
                    </div>
                  </div>
                ))}
                {switchResult.resumePoint ? (
                  <div className="switch-resume">
                    <span className="eyebrow">RESUME PROMPT</span>
                    <pre>{switchResult.resumePoint.prompt}</pre>
                    <button
                      type="button"
                      className="btn btn--glass btn--sm"
                      onClick={() => navigator.clipboard?.writeText(switchResult.resumePoint?.prompt || '').then(() => notify('success', '续接指令已复制'), () => notify('error', '复制失败'))}
                    >
                      <Copy size={13} /> 复制续接指令
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
            <div className="modal__foot">
              {switchResult.warnings.map((warning, i) => <span key={i} className="switch-warning"><AlertTriangle size={13} /> {warning}</span>)}
              <button type="button" className="btn btn--primary" onClick={() => setSwitchResult(null)}>完成</button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="toast-stack" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={cn('toast', `toast--${toast.tone}`)}>
            <span className="toast__icon">
              {toast.tone === 'success' ? <CheckCircle2 size={17} /> : toast.tone === 'error' ? <AlertTriangle size={17} /> : <Sparkles size={17} />}
            </span>
            <div className="toast__text">
              <strong>{toast.title}</strong>
              {toast.detail ? <span>{toast.detail}</span> : null}
            </div>
            <button type="button" className="toast__close" onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))} aria-label="关闭通知"><X size={14} /></button>
          </div>
        ))}
      </div>

      {!isTauri() ? <div className="preview-badge"><Wifi size={12} /> Browser Preview Mock</div> : null}
    </div>
  );
}