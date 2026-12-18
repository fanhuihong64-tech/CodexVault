import { CheckCircle2, KeyRound } from 'lucide-react';
import type { RestoreAccountSummary } from '@shared/types';
import { Modal } from './Modal';

interface RestoreReportModalProps {
  title: string;
  fileName?: string;
  addedAccounts: RestoreAccountSummary[];
  updatedAccounts: RestoreAccountSummary[];
  onClose: () => void;
}

export function RestoreReportModal({ title, fileName, addedAccounts, updatedAccounts, onClose }: RestoreReportModalProps) {
  return (
    <Modal titleId="restore-report-title" onClose={onClose} className="modal--report">
      <div className="dialog">
        <div className="dialog__head">
          <div className="dialog__icon dialog__icon--blue">
            <CheckCircle2 size={20} />
          </div>
          <button className="icon-btn dialog__close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <h2 id="restore-report-title">{title}</h2>
        <div className="report-summary">
          <span>新增 {addedAccounts.length} 个凭证</span>
          <span>更新 {updatedAccounts.length} 个账户</span>
        </div>
        {fileName && <p className="report-file">{fileName}</p>}
        {addedAccounts.length > 0 ? (
          <div className="report-block">
            <div className="report-block__title">
              <KeyRound size={14} />
              <span>新增凭证</span>
            </div>
            <ul className="report-list">
              {addedAccounts.map((account) => (
                <li key={account.id} className="report-item">
                  <div className="report-item__main">
                    <strong>{account.label}</strong>
                    {account.email && <span>{account.email}</span>}
                  </div>
                  <div className="report-item__tags">
                    <span className="report-tag">{account.authMode === 'api_key' ? 'API Key' : 'OAuth'}</span>
                    {account.hasLogin && <span className="report-tag report-tag--info">含登录信息</span>}
                    {account.hasTotp && <span className="report-tag report-tag--ok">含 2FA</span>}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="report-empty">未新增凭证，仅更新已有账户信息。</p>
        )}
        {updatedAccounts.length > 0 && (
          <p className="report-updated">
            已更新：{updatedAccounts.map((account) => account.label).slice(0, 6).join('、')}
            {updatedAccounts.length > 6 ? ' 等' : ''}
          </p>
        )}
        <div className="dialog__actions">
          <button className="btn btn--primary" onClick={onClose} data-autofocus>
            完成
          </button>
        </div>
      </div>
    </Modal>
  );
}
