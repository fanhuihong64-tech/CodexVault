import { useEffect, useMemo, useState } from 'react';
import { Database, RefreshCw, Trash2, X } from 'lucide-react';
import type { CloudAccountSummary, CloudAccountsView, CloudStatus, VaultSnapshot } from '@shared/types';
import { Modal } from './Modal';
import { getSharedResource } from '../lib/async-data';

interface CloudAccountsModalProps {
  status: CloudStatus | null;
  onClose: () => void;
  onApplySnapshot: (snapshot: VaultSnapshot) => void;
  onNotify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
  onRefreshStatus: () => void;
}

function resourceFor(username?: string) {
  const key = 'cloud-accounts:' + (username?.trim() || 'default');
  return getSharedResource<CloudAccountsView>(key, async () => {
    const result = await window.codexvault.cloudAccounts({});
    if (!result.ok) throw new Error(result.error);
    return result.data;
  });
}

export function CloudAccountsModal({ status, onClose, onApplySnapshot, onNotify, onRefreshStatus }: CloudAccountsModalProps) {
  const username = status?.username ?? '';
  const resource = useMemo(() => resourceFor(username), [username]);
  const [state, setState] = useState(resource.getState());
  const [pendingDelete, setPendingDelete] = useState<CloudAccountSummary | null>(null);
  const [removeLocal, setRemoveLocal] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setState(resource.getState());
    const unsubscribe = resource.subscribe(setState);
    void resource.load();
    return unsubscribe;
  }, [resource]);

  const view = state.data;

  const reload = (): void => {
    void resource.load();
  };

  const confirmDelete = async (): Promise<void> => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      const result = await window.codexvault.cloudDeleteAccount({ key: pendingDelete.key, keepLocal: !removeLocal });
      if (!result.ok) {
        onNotify('error', '删除云端凭证失败', result.error);
        return;
      }
      const data = result.data;
      onApplySnapshot(data.snapshot);
      if (data.deletedAll) {
        resource.setData({ accounts: [], total: 0, checkedAt: new Date().toISOString() });
      } else {
        resource.setData({
          accounts: data.remainingAccounts,
          total: data.total,
          checkedAt: new Date().toISOString(),
          ...(data.fileName ? { fileName: data.fileName } : {}),
          ...(view?.exportedAt ? { exportedAt: view.exportedAt } : {})
        });
      }
      onNotify(
        'success',
        '已删除云端凭证',
        pendingDelete.label + (data.removedLocal ? ' · 已同时移除本机账户' + (data.removedLocalName ? '「' + data.removedLocalName + '」' : '') : ' · 已保留本机账户')
      );
      setPendingDelete(null);
      onRefreshStatus();
    } catch (err) {
      onNotify('error', '删除云端凭证失败', err instanceof Error ? err.message : undefined);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal titleId="cloud-accounts-title" onClose={onClose} className="modal--cloud-accounts">
      <div className="dialog">
        <div className="dialog__head">
          <div className="dialog__icon dialog__icon--blue">
            <Database size={20} />
          </div>
          <button className="icon-btn dialog__close" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <h2 id="cloud-accounts-title">云端凭证</h2>
        <div className="cloud-accounts__meta">
          <span>
            {view ? (view.fileName ? '共 ' + view.total + ' 个凭证 · ' + view.fileName : '云端暂无凭证') : state.loading ? '正在读取云端凭证…' : '暂无数据'}
          </span>
          <button className="btn btn--ghost btn--xs" onClick={reload} disabled={state.loading || state.refreshing}>
            <RefreshCw size={13} className={state.loading || state.refreshing ? 'spin' : ''} />
            {state.refreshing ? '刷新中' : '刷新'}
          </button>
        </div>
        {state.error && !view && (
          <div className="form-error" role="alert">
            <span>{state.error}</span>
          </div>
        )}
        {state.error && view && <div className="cloud-accounts__stale">刷新失败：{state.error}</div>}
        {view && view.accounts.length > 0 ? (
          <ul className="cloud-accounts__list">
            {view.accounts.map((account) => (
              <li key={account.key} className="cloud-account">
                <div className="cloud-account__main">
                  <div className="cloud-account__title">
                    <strong>{account.label}</strong>
                    <span className="report-tag">{account.authMode === 'api_key' ? 'API Key' : 'OAuth'}</span>
                    {account.hasTotp && <span className="report-tag report-tag--ok">2FA</span>}
                    {account.localMatch ? (
                      <span className="report-tag report-tag--info">本机已有</span>
                    ) : (
                      <span className="report-tag report-tag--muted">仅云端</span>
                    )}
                  </div>
                  <span className="cloud-account__sub">
                    {[account.email, account.localLabel ? '本机：' + account.localLabel : '', account.lastRefreshedAt ? '更新 ' + account.lastRefreshedAt.slice(0, 10) : '']
                      .filter(Boolean)
                      .join(' · ') || account.accountId || account.key}
                  </span>
                </div>
                <button
                  className="btn btn--ghost btn--xs cloud-account__delete"
                  onClick={() => {
                    setPendingDelete(account);
                    setRemoveLocal(false);
                  }}
                  disabled={deleting}
                  aria-label={'删除 ' + account.label}
                >
                  <Trash2 size={13} />
                  删除
                </button>
              </li>
            ))}
          </ul>
        ) : view ? (
          <p className="report-empty">云端备份中没有凭证。</p>
        ) : state.loading ? (
          <p className="report-empty">正在加载云端凭证…</p>
        ) : null}

        {pendingDelete && (
          <div className="cloud-confirm" role="alertdialog" aria-label="确认删除云端凭证">
            <strong>删除云端凭证「{pendingDelete.label}」？</strong>
            <label className="cloud-confirm__check">
              <input
                type="checkbox"
                checked={removeLocal}
                onChange={(event) => setRemoveLocal(event.target.checked)}
                disabled={deleting}
              />
              <span>同时从本机移除该账户（不勾选则保留本机账户信息）</span>
            </label>
            <div className="cloud-confirm__actions">
              <button className="btn btn--secondary btn--xs" onClick={() => setPendingDelete(null)} disabled={deleting}>
                取消
              </button>
              <button className="btn btn--danger btn--xs" onClick={() => void confirmDelete()} disabled={deleting}>
                {deleting ? '删除中…' : '确认删除'}
              </button>
            </div>
          </div>
        )}

        <div className="dialog__actions">
          <button className="btn btn--secondary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </Modal>
  );
}
