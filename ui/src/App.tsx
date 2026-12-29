import { useState, useEffect, lazy, Suspense } from 'react';
import { X, CheckCircle2, AlertTriangle, Info, RefreshCw, Copy } from 'lucide-react';
import { useVault } from './hooks/useVault';
import { tauri } from './api';
import { accountName, cn, errorMessage } from './lib';
import { QuotaClock } from './components/ResetTimer';
import { Shell } from './components/Shell';
import { IconButton, Modal } from './components/UI';
import { OverviewPage } from './pages/Overview';
import { AccountsPage } from './pages/Accounts';
import { AccountDrawer } from './components/AccountDrawer';
import { AddAccountModal } from './components/AddAccountModal';
import logo from '../../resources/logo.svg';

const FusionPage = lazy(() => import('./pages/Fusion').then((m) => ({ default: m.FusionPage })));
const SettingsPage = lazy(() => import('./pages/Settings').then((m) => ({ default: m.SettingsPage })));
const DiagnosticsPage = lazy(() =>
  import('./pages/Diagnostics').then((m) => ({ default: m.DiagnosticsPage })),
);
const NetworkPage = lazy(() => import('./pages/Network').then((m) => ({ default: m.NetworkPage })));
const CodexPage = lazy(() => import('./pages/Codex').then((m) => ({ default: m.CodexPage })));

export function App() {
  const v = useVault();
  const [backup, showBackup] = useState(false);
  const { snapshot: s, page, drawerAccount: a, switchResult: result, switchProgress: progress } = v;
  const [target, ask] = useState<string | null>(null);
  const pending = s?.accounts.find((a) => a.id === target);
  const locked = Boolean(v.addOpen || a || pending || result || v.switchingId);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || v.switchingId || document.querySelector('dialog[open]'))
        return;
      if (result) v.setSwitchResult(null);
      else if (pending) ask(null);
      else if (v.addOpen) v.setAddOpen(false);
      else if (a) v.setSelectedId(null);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [result, pending, v.addOpen, v.switchingId, a]);
  if (!s)
    return (
      <div className="boot" data-tauri-drag-region>
        <img src={logo} width={56} alt="" />
        <h2>CodexVault</h2>
        {v.bootError ? (
          <>
            <p>{v.bootError}</p>
            <button className="btn" onClick={() => location.reload()}>
              重试
            </button>
          </>
        ) : (
          <RefreshCw size={16} className="spin" />
        )}
      </div>
    );
  const add = () => v.setAddOpen(true);
  const failure = (e: unknown) => v.notify('error', '操作失败', errorMessage(e));
  const accounts = {
    snapshot: s,
    refreshingAll: v.refreshingAll,
    refreshingIds: v.refreshingIds,
    onRefresh: v.refreshAll,
    onOne: v.refreshOne,
    onSelect: v.setSelectedId,
    onSwitch: ask,
    onAdd: add,
  };
  const done = () => v.setSwitchResult(null);
  return (
    <QuotaClock.Provider value={v.monitor?.quotaClock ?? null}>
      <div inert={locked}>
        <Shell
          {...accounts}
          page={page}
          locked={locked}
          monitor={v.monitor}
          dark={v.theme === 'dark'}
          onPage={(p) => {
            showBackup(false);
            v.setPage(p);
          }}
          onOpen={v.openCodex}
          onTheme={() => v.updateSettings({ theme: v.theme === 'dark' ? 'light' : 'dark' })}
        >
          <Suspense fallback={<div className="skeleton" />}>
            {page === 'overview' && (
              <OverviewPage
                {...accounts}
                go={(p) => {
                  showBackup(p === 'settings');
                  v.setPage(p);
                }}
                resume={v.resumeAction}
                resuming={v.resuming}
                stop={() => v.updateSettings({ unattended: null, autoSwitchOnLowQuota: false })}
              />
            )}
            {page === 'accounts' && (
              <AccountsPage
                {...accounts}
                monitor={v.monitor}
                saving={v.savingSettings}
                update={v.updateSettings}
              />
            )}
            {page === 'fusion' && (
              <FusionPage revision={s.revision} accounts={s.accounts} activeId={s.activeAccountId} />
            )}
            {page === 'codex' && (
              <CodexPage key={s.activeAccountId} caps={v.capabilities} open={v.openCodex} />
            )}
            {page === 'network' && (
              <NetworkPage
                network={v.network}
                capabilities={v.capabilities}
                probing={v.probing}
                repairing={v.repairing}
                refreshingCaps={v.refreshingCaps}
                onProbe={v.probeNetwork}
                onRepair={v.repairCodex}
                onRefreshCaps={v.refreshCapabilities}
                onClearHistory={() => tauri.clearNetworkHistory().then(v.loadNetwork).catch(failure)}
              />
            )}
            {page === 'diagnostics' && (
              <DiagnosticsPage
                diagnostics={v.diagnostics}
                refreshing={v.refreshingDiagnostics}
                clearing={v.clearingDiagnostics}
                onRefresh={v.refreshDiagnostics}
                onClear={v.clearDiagnostics}
              />
            )}
            {page === 'settings' && (
              <SettingsPage
                startAtBackup={backup}
                snapshot={s}
                monitor={v.monitor}
                onRestore={v.setSnapshot}
                saving={v.savingSettings}
                onUpdate={v.updateSettings}
                onOpenDataDir={() => tauri.openDataDir().catch(failure)}
              />
            )}
          </Suspense>
        </Shell>
      </div>
      {v.addOpen && <AddAccountModal open onDone={v.addDone} onClose={() => v.setAddOpen(false)} />}
      {a && (
        <div inert={Boolean(pending || v.switchingId)}>
          <AccountDrawer
            key={a.id}
            account={a}
            active={s.activeAccountId === a.id}
            refreshing={v.refreshingIds.has(a.id) || v.refreshingAll}
            switching={!!v.switchingId}
            removing={v.removing}
            onClose={() => v.setSelectedId(null)}
            onRefresh={() => v.refreshOne(a.id)}
            onSwitch={() => ask(a.id)}
            onEdit={(patch) => v.updateAccount(a.id, patch)}
            onRemove={() => v.removeAccount(a.id)}
            onSnapshot={v.setSnapshot}
            onSyncLogin={() => v.syncLocalLogin(a.id)}
          />
        </div>
      )}
      {pending && (
        <Modal
          open
          size="sm"
          title={'切换到 ' + accountName(pending) + '？'}
          onClose={() => ask(null)}
          footer={
            <>
              <button className="btn" onClick={() => ask(null)}>
                取消
              </button>
              <button
                className="btn btn--primary"
                onClick={() => {
                  ask(null);
                  void v.switchAccount(pending.id);
                }}
              >
                确认切换
              </button>
            </>
          }
        >
          <p>将更新本机登录并重新打开 Codex。正在运行的任务可能中断，请先保存工作。</p>
        </Modal>
      )}
      {v.switchingId && (
        <Modal open busy size="sm" title="正在切换账户" onClose={() => {}}>
          <div className="line">
            <RefreshCw className="spin" size={18} />
            {progress?.detail || '正在预检目标账户…'}
          </div>
          {progress?.stages.map((stage) => (
            <div key={stage.key} className="line">
              <span>{stage.label}</span>
              <small>{stage.status === 'done' ? '完成' : stage.detail}</small>
            </div>
          ))}
        </Modal>
      )}
      {result && (
        <Modal
          open
          title="已切换账户"
          onClose={done}
          footer={
            <>
              {result.resumePoint && (
                <button
                  className="btn"
                  onClick={() => {
                    void v.resumeAction(result.resumePoint!, 'resume');
                    done();
                  }}
                >
                  <Copy size={15} />
                  复制续接指令
                </button>
              )}
              <button className="btn btn--primary" onClick={done}>
                完成
              </button>
            </>
          }
        >
          {result.warnings.map((w, i) => (
            <p key={i} className="warn">
              {w}
            </p>
          ))}
          {result.checks.map((x) => (
            <div className="line" key={x.id}>
              {x.status === 'pass' ? (
                <CheckCircle2 className="good" size={17} />
              ) : (
                <AlertTriangle size={17} />
              )}
              <div className="grow">
                <strong>{x.label}</strong>
                <small>{x.detail}</small>
              </div>
            </div>
          ))}
          <details>
            <summary>切换记录</summary>
            {result.stages.map((x) => (
              <p key={x.key}>
                {x.label} · {x.detail || x.status}
              </p>
            ))}
            {result.resumePoint && <pre>{result.resumePoint.prompt}</pre>}
          </details>
        </Modal>
      )}
      <div className="toasts" aria-live="polite">
        {v.toasts.map((t) => (
          <div className={cn('toast', t.tone)} key={t.id}>
            {t.tone === 'success' ? (
              <CheckCircle2 size={17} />
            ) : t.tone === 'error' ? (
              <AlertTriangle size={17} />
            ) : (
              <Info size={17} />
            )}
            <div className="grow">
              <strong>{t.title}</strong>
              <small>{t.detail}</small>
            </div>
            <IconButton
              label="关闭通知"
              onClick={() => v.setToasts((prev) => prev.filter((x) => x.id !== t.id))}
            >
              <X size={15} />
            </IconButton>
          </div>
        ))}
      </div>
    </QuotaClock.Provider>
  );
}
