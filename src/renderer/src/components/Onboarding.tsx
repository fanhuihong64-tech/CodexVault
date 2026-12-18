import { Plus, ScanLine } from 'lucide-react';
import logoUrl from '../assets/logo.svg';
import type { VaultMeta } from '@shared/types';

interface OnboardingProps {
  meta: VaultMeta;
  onScan: () => void;
  onAdd: () => void;
}

export function Onboarding({ meta, onScan, onAdd }: OnboardingProps) {
  return (
    <main className="onboarding">
      <div className="welcome">
        <img src={logoUrl} alt="" className="welcome__logo" draggable={false} />
        <h1>添加第一个 Codex 账户</h1>

        {!meta.encryptionAvailable && (
          <div className="notice notice--danger">
            系统安全存储不可用，暂时无法加密保存凭证。请检查系统凭据服务后重启应用。
          </div>
        )}

        <div className="welcome__actions">
          <button className="btn btn--primary btn--lg" onClick={onScan}>
            <ScanLine size={16} />
            扫描本机 Codex
          </button>
          <button className="btn btn--secondary btn--lg" onClick={onAdd}>
            <Plus size={16} />
            手动添加
          </button>
        </div>
      </div>
    </main>
  );
}
