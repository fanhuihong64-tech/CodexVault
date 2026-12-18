import { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import type { AccountView } from '@shared/types';

interface LoginCardProps {
  account: AccountView;
  onRelogin: () => void;
}

interface TotpView {
  code: string;
  remainingSeconds: number;
  period: number;
}

export function LoginCard({ account, onRelogin }: LoginCardProps) {
  const [totp, setTotp] = useState<TotpView | null>(null);
  const [totpError, setTotpError] = useState(false);
  const showTotp = account.totpEnabled;

  useEffect(() => {
    if (!showTotp) return;
    let cancelled = false;
    const load = async (): Promise<void> => {
      if (document.visibilityState === 'hidden') return;
      try {
        const result = await window.codexvault.getTotpCode(account.id);
        if (cancelled) return;
        if (result.ok) {
          setTotp(result.data);
          setTotpError(false);
        } else {
          setTotpError(true);
        }
      } catch {
        if (!cancelled) setTotpError(true);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 1000);
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [account.id, showTotp]);

  const code = totp && !totpError ? totp.code.replace(/(\d{3})(?=\d)/g, '$1 ') : '—';
  const remaining = totp?.remainingSeconds ?? 0;
  const period = totp?.period ?? 30;
  const pct = Math.max(0, Math.min(100, (remaining / period) * 100));

  return (
    <section className="card login-card">
      <div className="card-head">
        <h2>账号登录</h2>
        <span className="state-pill state-pill--ok">
          <ShieldCheck size={12} />
          已保存
        </span>
      </div>

      <dl className="info-grid">
        <div className="info-item">
          <dt>登录邮箱</dt>
          <dd>{account.email ?? '—'}</dd>
        </div>
        <div className="info-item">
          <dt>2FA</dt>
          <dd>{showTotp ? '已保存' : '未保存'}</dd>
        </div>
      </dl>

      {showTotp && (
        <div className="totp-box">
          <div className="totp-main">
            <span className="totp-code" aria-label="2FA 验证码">{code}</span>
            <span className="totp-count">{totpError ? '' : remaining + 's'}</span>
          </div>
          <div className="totp-bar">
            <i style={{ width: pct + '%' }} />
          </div>
        </div>
      )}

      <div className="login-actions">
        <button className="btn btn--secondary" onClick={onRelogin}>
          <RefreshCw size={14} />
          重新登录
        </button>
      </div>
    </section>
  );
}
