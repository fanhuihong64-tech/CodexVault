import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, CloudDownload, CloudUpload, LockKeyhole, RefreshCw, X } from 'lucide-react';
import type { CloudBackupResult, CloudRestoreResult, CloudStatus } from '@shared/types';
import { Modal } from './Modal';

interface CloudModalProps {
  mode: 'backup' | 'restore';
  status: CloudStatus | null;
  onClose: () => void;
  onBackedUp: (result: CloudBackupResult) => void;
  onRestored: (result: CloudRestoreResult) => void;
}

export function CloudModal({ mode, status, onClose, onBackedUp, onRestored }: CloudModalProps) {
  const [activeMode, setActiveMode] = useState<'backup' | 'restore'>(mode);
  const [username, setUsername] = useState(status?.username ?? '');
  const [password, setPassword] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const isBackup = activeMode === 'backup';
  const connected = Boolean(status?.connected);
  const hasSavedPassphrase = Boolean(status?.hasPassphrase);
  const reusable = connected && hasSavedPassphrase;
  // Once the cloud session and backup passphrase are remembered, restore/backup runs with zero password input.
  const showConnectionFields = !connected || expanded;
  const showPassphraseField = !hasSavedPassphrase || expanded;
  const primaryLabel = isBackup ? (reusable ? '立即备份' : '登录并备份') : reusable ? '从云端拉取' : '登录并拉取';
  const passphrasePlaceholder = status?.hasPassphrase
    ? '留空沿用已保存的备份密码'
    : isBackup
      ? '至少 8 位，用于加密备份'
      : '至少 8 位，用于解密云端备份';

  useEffect(() => {
    const off = window.codexvault.onCloudProgress((event) => {
      if (!busyRef.current) return;
      if (event.message) setProgress(event.message);
    });
    return off;
  }, []);

  const switchMode = (next: 'backup' | 'restore'): void => {
    if (busyRef.current || next === activeMode) return;
    setActiveMode(next);
    setError(null);
    setProgress('');
  };

  const cancelAndClose = async (): Promise<void> => {
    if (!busyRef.current) {
      onClose();
      return;
    }
    if (cancelling) return;
    cancelRequestedRef.current = true;
    setCancelling(true);
    await window.codexvault.cloudCancel().catch(() => undefined);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busyRef.current) return;
    setError(null);
    cancelRequestedRef.current = false;
    const input = {
      ...(showConnectionFields && username.trim() ? { username: username.trim() } : {}),
      ...(showConnectionFields && password ? { password } : {}),
      ...(showPassphraseField && passphrase.trim() ? { passphrase: passphrase.trim() } : {})
    };
    busyRef.current = true;
    setBusy(true);
    setProgress(isBackup ? '正在备份到云端…' : '正在从云端拉取备份…');
    try {
      if (isBackup) {
        const result = await window.codexvault.cloudBackup(input);
        if (cancelRequestedRef.current) {
          onClose();
          return;
        }
        if (!result.ok) {
          setError(result.error);
          return;
        }
        onBackedUp(result.data);
      } else {
        const result = await window.codexvault.cloudRestore(input);
        if (cancelRequestedRef.current) {
          onClose();
          return;
        }
        if (!result.ok) {
          setError(result.error);
          return;
        }
        onRestored(result.data);
      }
    } catch (err) {
      if (cancelRequestedRef.current) {
        onClose();
        return;
      }
      setError(err instanceof Error ? err.message : '云端操作失败，请重试。');
    } finally {
      busyRef.current = false;
      setBusy(false);
      setCancelling(false);
      setProgress('');
    }
  };

  return (
    <Modal titleId="cloud-modal-title" onClose={() => void cancelAndClose()} className="modal--small modal--cloud">
      <form onSubmit={(event) => void submit(event)} noValidate>
        <div className="modal__head">
          <div>
            <h2 id="cloud-modal-title">{isBackup ? '备份到云端' : '从云端拉取'}</h2>
          </div>
          <button type="button" className="icon-btn modal__close" onClick={() => void cancelAndClose()} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="modal__body">
          <div className="cloud-mode-tabs segmented" role="tablist" aria-label="云端操作">
            <button
              type="button"
              role="tab"
              aria-selected={isBackup}
              className={'segmented__item' + (isBackup ? ' is-active' : '')}
              onClick={() => switchMode('backup')}
              disabled={busy}
            >
              <CloudUpload size={13} />
              备份到云端
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!isBackup}
              className={'segmented__item' + (!isBackup ? ' is-active' : '')}
              onClick={() => switchMode('restore')}
              disabled={busy}
            >
              <CloudDownload size={13} />
              从云端拉取
            </button>
          </div>

          {connected && (
            <div className="cloud-modal__session">
              <span className="status-dot is-on" />
              <span>
                已连接 · {status?.username ?? '蓝奏云'} · {status?.backupCount ?? 0} 份备份
              </span>
            </div>
          )}

          {busy ? (
            <div className="cloud-progress" role="status" aria-live="polite">
              <RefreshCw size={14} className="spin" />
              <span>{progress || (isBackup ? '正在备份到云端…' : '正在从云端拉取备份…')}</span>
            </div>
          ) : (
            <>
              {reusable && !expanded ? (
                <div className="cloud-modal__saved">
                  <span className="cloud-modal__saved-icon">
                    <LockKeyhole size={15} />
                  </span>
                  <div>
                    <strong>已保存登录会话与备份密码</strong>
                    <p>{isBackup ? '点击「立即备份」直接加密上传，无需再次输入密码。' : '点击「从云端拉取」直接解密恢复，无需再次输入密码。'}</p>
                  </div>
                </div>
              ) : (
                <>
                  {!connected && hasSavedPassphrase && (
                    <div className="cloud-modal__saved cloud-modal__saved--compact">
                      <span className="cloud-modal__saved-icon">
                        <LockKeyhole size={15} />
                      </span>
                      <div>
                        <strong>已保存备份密码</strong>
                        <p>登录蓝奏云后将自动沿用，恢复时无需再次输入备份密码。</p>
                      </div>
                    </div>
                  )}
                  {showConnectionFields && (
                    <>
                      <label className="field">
                        <div className="field__head">
                          <span>蓝奏云账号</span>
                        </div>
                        <input
                          className="input"
                          value={username}
                          onChange={(event) => {
                            setUsername(event.target.value);
                            setError(null);
                          }}
                          placeholder="用户名 / 账号"
                          autoComplete="off"
                          spellCheck={false}
                          data-autofocus
                        />
                      </label>
                      <label className="field">
                        <div className="field__head">
                          <span>蓝奏云密码</span>
                        </div>
                        <input
                          className="input"
                          type="password"
                          value={password}
                          onChange={(event) => {
                            setPassword(event.target.value);
                            setError(null);
                          }}
                          placeholder={connected ? '留空沿用已保存会话' : '蓝奏云登录密码'}
                          autoComplete="off"
                        />
                      </label>
                    </>
                  )}
                  {showPassphraseField && (
                    <label className="field">
                      <div className="field__head">
                        <span>备份密码</span>
                      </div>
                      <input
                        className="input"
                        type="password"
                        value={passphrase}
                        onChange={(event) => {
                          setPassphrase(event.target.value);
                          setError(null);
                        }}
                        placeholder={passphrasePlaceholder}
                        autoComplete="off"
                      />
                    </label>
                  )}
                </>
              )}
              {(connected || hasSavedPassphrase) && (
                <button
                  type="button"
                  className="cloud-modal__toggle"
                  onClick={() => setExpanded((value) => !value)}
                >
                  {expanded
                    ? '收起，沿用已保存的密码'
                    : connected
                      ? hasSavedPassphrase
                        ? '更换账号或密码'
                        : '更换账号'
                      : '使用其他备份密码'}
                </button>
              )}
              {error && (
                <div className="form-error" role="alert">
                  <AlertCircle size={15} />
                  <span>{error}</span>
                </div>
              )}
              {error && !isBackup && /还没有可恢复的备份|没有找到指定的备份文件/.test(error) && (
                <button type="button" className="btn btn--secondary btn--xs cloud-modal__fallback" onClick={() => switchMode('backup')}>
                  <CloudUpload size={13} />
                  改为备份到云端
                </button>
              )}
            </>
          )}
          {busy && error && (
            <div className="form-error" role="alert">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          )}
        </div>
        <div className="modal__footer">
          <span className="modal__secure">
            <LockKeyhole size={13} />
            {isBackup ? '加密上传' : '加密下载'}
          </span>
          <div className="modal__actions">
            {busy ? (
              <button type="button" className="btn btn--secondary" onClick={() => void cancelAndClose()} disabled={cancelling}>
                {cancelling ? '取消中…' : '取消'}
              </button>
            ) : (
              <>
                <button type="button" className="btn btn--secondary" onClick={onClose}>
                  取消
                </button>
                <button type="submit" className="btn btn--primary">
                  {isBackup ? <CloudUpload size={15} /> : <CloudDownload size={15} />}
                  {primaryLabel}
                </button>
              </>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}
