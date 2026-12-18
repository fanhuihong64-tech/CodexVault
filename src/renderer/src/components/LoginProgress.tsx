import { AlertTriangle, Check, RefreshCw } from 'lucide-react';
import type { LoginPhase, LoginStepKey } from '@shared/types';

const STEPS: Array<{ key: string; label: string }> = [
  { key: 'launch', label: '打开登录页' },
  { key: 'email', label: '填入账号' },
  { key: 'password', label: '填入密码' },
  { key: 'totp', label: '2FA 验证' },
  { key: 'exchange', label: '获取凭证' }
];

function stepIndex(phase: LoginPhase | ''): number {
  switch (phase) {
    case 'launch':
      return 0;
    case 'email':
      return 1;
    case 'password':
      return 2;
    case 'totp':
    case 'challenge':
      return 3;
    case 'manual':
      return -1;
    case 'consent':
    case 'exchange':
    case 'saving':
      return 4;
    case 'done':
      return STEPS.length;
    default:
      return -1;
  }
}

const STEP_INDEX: Record<LoginStepKey, number> = {
  launch: 0,
  email: 1,
  password: 2,
  totp: 3,
  consent: 4,
  exchange: 4
};

interface LoginProgressProps {
  phase: LoginPhase | '';
  message?: string;
  step?: LoginStepKey;
}

export function LoginProgress({ phase, message, step }: LoginProgressProps) {
  if (phase === '' || phase === 'failed' || phase === 'cancelled') return null;
  const index = phase === 'done' ? STEPS.length : step ? STEP_INDEX[step] : stepIndex(phase);
  const needsManual = phase === 'manual' || phase === 'challenge';
  return (
    <>
    <div className="stage-list login-steps" role="status" aria-live="polite">
      {STEPS.map((step, i) => {
        const status = index > i ? 'done' : index === i ? 'running' : 'pending';
        return (
          <div className={'stage-row stage-row--' + status} key={step.key}>
            <span className="stage-row__icon">
              {status === 'done' ? <Check size={14} /> : status === 'running' ? <RefreshCw size={14} className="spin" /> : <span className="stage-dot" />}
            </span>
            <span className="stage-row__label">{step.label}</span>
            <span className="stage-row__detail">{status === 'running' && !needsManual ? message ?? '' : ''}</span>
          </div>
        );
      })}
    </div>
    {needsManual && message && (
      <div className="login-notice" role="alert">
        <AlertTriangle size={14} />
        <span>{message}</span>
      </div>
    )}
    </>
  );
}
