import { useState, type FormEvent } from 'react';
import { AlertCircle, LogIn, LockKeyhole, X } from 'lucide-react';
import type { AccountView, LoginResult } from '@shared/types';
import { accountDisplayName } from '../lib/format';
import { useLoginFlow } from '../hooks/useLoginFlow';
import { Modal } from './Modal';
import { LoginProgress } from './LoginProgress';

interface LoginModalProps {
  account: AccountView;
  onClose: () => void;
  onDone: (result: LoginResult) => void;
}

export function LoginModal({ account, onClose, onDone }: LoginModalProps) {
  const [password, setPassword] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const flow = useLoginFlow({ onSuccess: onDone, onCancelled: onClose });

  const handleClose = (): void => {
    if (flow.busy) {
      void flow.cancel();
      return;
    }
    onClose();
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (flow.busy) return;
    void flow.start({
      kind: 'relogin',
      accountId: account.id,
      ...(password ? { password } : {}),
      ...(totpSecret.trim() ? { totpSecret: totpSecret.trim() } : {})
    });
  };

  return (
    <Modal titleId="relogin-title" onClose={handleClose} className="modal--small">
      <form onSubmit={submit}>
        <div className="modal__head">
          <div>
            <h2 id="relogin-title">重新登录</h2>
            <p>{accountDisplayName(account)}</p>
          </div>
          <button type="button" className="icon-btn modal__close" onClick={handleClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="modal__body">
          {flow.busy ? (
            <LoginProgress phase={flow.phase} message={flow.message} step={flow.step} />
          ) : (
            <>
              <label className="field">
                <div className="field__head">
                  <span>登录邮箱</span>
                </div>
                <input className="input" value={account.email ?? ''} readOnly tabIndex={-1} />
              </label>
              <label className="field">
                <div className="field__head">
                  <span>新密码</span>
                  <button type="button" className="link-btn" onClick={() => setShowPassword((value) => !value)}>
                    {showPassword ? '隐藏' : '显示'}
                  </button>
                </div>
                <input
                  className="input"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="留空沿用已保存密码"
                  autoComplete="off"
                  data-autofocus
                />
              </label>
              <label className="field">
                <div className="field__head">
                  <span>新 2FA 密钥</span>
                  <span className="field__meta">可选</span>
                </div>
                <input
                  className="input"
                  value={totpSecret}
                  onChange={(event) => setTotpSecret(event.target.value)}
                  placeholder="Base32 密钥或 otpauth:// 链接"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              {flow.error && (
                <div className="form-error" role="alert">
                  <AlertCircle size={15} />
                  <span>{flow.error}</span>
                </div>
              )}
            </>
          )}
        </div>
        <div className="modal__footer">
          <span className="modal__secure">
            <LockKeyhole size={13} />
            仅存本机
          </span>
          <div className="modal__actions">
            {flow.busy ? (
              <button type="button" className="btn btn--secondary" onClick={handleClose}>
                取消登录
              </button>
            ) : (
              <>
                <button type="button" className="btn btn--secondary" onClick={onClose}>
                  取消
                </button>
                <button type="submit" className="btn btn--primary">
                  <LogIn size={15} />
                  重新登录
                </button>
              </>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}
