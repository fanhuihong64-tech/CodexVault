import { useState, type FormEvent } from 'react';
import { AlertCircle, RefreshCw, X } from 'lucide-react';
import type { AccountView, VaultSnapshot } from '@shared/types';
import { accountDisplayName } from '../lib/format';
import { Modal } from './Modal';

interface EditAccountModalProps {
  account: AccountView;
  onClose: () => void;
  onSaved: (snapshot: VaultSnapshot) => void;
  onNotify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function EditAccountModal({ account, onClose, onSaved, onNotify }: EditAccountModalProps) {
  const [label, setLabel] = useState(account.label);
  const [note, setNote] = useState(account.note);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fallback = account.name || account.email || 'Codex 账户';

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await window.codexvault.updateAccount(account.id, { label, note });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onSaved(result.data);
      onNotify('success', '已保存');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal titleId="edit-account-title" onClose={onClose} className="modal--small">
      <form onSubmit={(event) => void submit(event)}>
        <div className="modal__head">
          <div>
            <h2 id="edit-account-title">编辑账户</h2>
            <p>{accountDisplayName(account)}</p>
          </div>
          <button type="button" className="icon-btn modal__close" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="modal__body">
          <label className="field">
            <div className="field__head">
              <span>账户名称</span>
              <span className="field__meta">{label.length}/60</span>
            </div>
            <input
              className="input"
              value={label}
              onChange={(event) => {
                setLabel(event.target.value);
                setError(null);
              }}
              placeholder={'留空显示为「' + fallback + '」'}
              maxLength={60}
              autoComplete="off"
              data-autofocus
            />
          </label>
          <label className="field">
            <div className="field__head">
              <span>备注</span>
              <span className="field__meta">{note.length}/500</span>
            </div>
            <textarea
              className="input textarea"
              rows={3}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
                setError(null);
              }}
              placeholder="用途、归属或续费提醒"
              maxLength={500}
            />
          </label>
          {error && (
            <div className="form-error" role="alert">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          )}
        </div>
        <div className="modal__footer">
          <div className="modal__actions">
            <button type="button" className="btn btn--secondary" onClick={onClose} disabled={saving}>取消</button>
            <button type="submit" className="btn btn--primary" disabled={saving}>
              {saving && <RefreshCw size={15} className="spin" />}
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
