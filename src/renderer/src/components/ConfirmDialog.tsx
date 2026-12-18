import { RefreshCw, Trash2, X } from 'lucide-react';
import { Modal } from './Modal';

interface ConfirmDialogProps {
  title: string;
  message: string;
  detail?: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({ title, message, detail, confirmLabel, busy, onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <Modal titleId="confirm-dialog-title" onClose={() => !busy && onCancel()} className="modal--small">
      <div className="dialog">
        <div className="dialog__head">
          <div className="dialog__icon dialog__icon--danger">
            <Trash2 size={18} />
          </div>
          <button className="icon-btn dialog__close" onClick={onCancel} disabled={busy} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <h2 id="confirm-dialog-title">{title}</h2>
        <p className="dialog__lead">{message}</p>
        {detail && <p className="dialog__note">{detail}</p>}
        <div className="dialog__actions">
          <button className="btn btn--secondary" onClick={onCancel} disabled={busy}>取消</button>
          <button className="btn btn--danger" onClick={onConfirm} disabled={busy}>
            {busy && <RefreshCw size={15} className="spin" />}
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
