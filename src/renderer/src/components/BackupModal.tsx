import { useState, type FormEvent } from 'react';
import { AlertCircle, Download, LockKeyhole, RefreshCw, Upload, X } from 'lucide-react';
import type { BackupExportResult, BackupImportResult } from '@shared/types';
import { Modal } from './Modal';

interface BackupModalProps {
  mode: 'export' | 'import';
  onClose: () => void;
  onExported: (result: BackupExportResult) => void;
  onImported: (result: BackupImportResult) => void;
}

export function BackupModal({ mode, onClose, onExported, onImported }: BackupModalProps) {
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isExport = mode === 'export';

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (isExport) {
      if (passphrase.trim().length === 0) {
        setError('请输入备份密码。');
        return;
      }
      if (passphrase.length < 8) {
        setError('备份密码至少 8 位。');
        return;
      }
      if (passphrase !== confirm) {
        setError('两次输入的备份密码不一致。');
        return;
      }
    } else if (passphrase.trim().length === 0) {
      setError('请输入备份密码。');
      return;
    }
    setBusy(true);
    try {
      if (isExport) {
        const result = await window.codexvault.exportBackup(passphrase);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        if (!result.data) {
          onClose();
          return;
        }
        onExported(result.data);
      } else {
        const result = await window.codexvault.importBackup(passphrase);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        if (!result.data) {
          onClose();
          return;
        }
        onImported(result.data);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal titleId="backup-modal-title" onClose={() => !busy && onClose()} className="modal--small">
      <form onSubmit={(event) => void submit(event)} noValidate>
        <div className="modal__head">
          <div>
            <h2 id="backup-modal-title">{isExport ? '导出账户' : '导入账户'}</h2>
          </div>
          <button type="button" className="icon-btn modal__close" onClick={() => !busy && onClose()} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="modal__body">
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
              placeholder={isExport ? '至少 8 位' : '输入导出时设置的密码'}
              autoComplete="off"
              data-autofocus
            />
          </label>
          {isExport && (
            <label className="field">
              <div className="field__head">
                <span>确认密码</span>
              </div>
              <input
                className="input"
                type="password"
                value={confirm}
                onChange={(event) => {
                  setConfirm(event.target.value);
                  setError(null);
                }}
                placeholder="再次输入"
                autoComplete="off"
              />
            </label>
          )}
          {error && (
            <div className="form-error" role="alert">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          )}
        </div>
        <div className="modal__footer">
          <span className="modal__secure">
            <LockKeyhole size={13} />
            加密备份
          </span>
          <div className="modal__actions">
            <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="submit" className="btn btn--primary" disabled={busy}>
              {busy ? <RefreshCw size={15} className="spin" /> : isExport ? <Upload size={15} /> : <Download size={15} />}
              {busy ? (isExport ? '导出中…' : '导入中…') : isExport ? '导出' : '选择文件并导入'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
