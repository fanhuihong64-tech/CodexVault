import { Download, LayoutGrid, Plus, Settings } from 'lucide-react';
import type { AccountView, QuotaWindow } from '@shared/types';
import { planLabel } from '@shared/format';
import {
  accountDisplayName,
  accountStatusInfo,
  avatarTone,
  monogram,
  resetCountdown,
  windowChipLabel
} from '../lib/format';
import { useNow } from '../hooks/useNow';
import { ResetRing } from './ResetRing';

export type PageKey = 'overview' | 'account' | 'import' | 'settings';

interface SidebarProps {
  page: PageKey;
  accounts: AccountView[];
  selectedId: string | null;
  activeAccountId?: string;
  threshold: number;
  appVersion: string;
  onSelectAccount: (id: string) => void;
  onNavigate: (page: PageKey) => void;
  onAdd: () => void;
}

function AccountQuota({ account, threshold }: { account: AccountView; threshold: number }) {
  if (account.authMode === 'api_key') return <span className="side-account__quota-text">API Key</span>;
  const windows = [account.quota?.primary, account.quota?.secondary].filter(Boolean);
  if (!windows.length) {
    if (account.status === 'reauth') return <span className="side-account__quota-text is-danger">需重新登录</span>;
    if (account.status === 'error') return <span className="side-account__quota-text is-warn">同步异常</span>;
    return <span className="side-account__quota-text">等待同步</span>;
  }
  return (
    <>
      {windows.map((window, index) => {
        const w = window!;
        const low = w.limitReached || w.remainingPercent <= threshold;
        return (
          <span key={index} className={'qchip' + (low ? ' is-low' : '')}>
            {windowChipLabel(w)} <b>{Math.round(w.remainingPercent)}%</b>
          </span>
        );
      })}
    </>
  );
}

export function Sidebar({
  page,
  accounts,
  selectedId,
  activeAccountId,
  threshold,
  appVersion,
  onSelectAccount,
  onNavigate,
  onAdd
}: SidebarProps) {
  const now = useNow(1000);
  return (
    <aside className="sidebar">
      <div className="sidebar__head">
        <span className="sidebar__heading">账户</span>
        <button className="btn btn--ghost btn--xs" onClick={onAdd}>
          <Plus size={14} />
          添加
        </button>
      </div>

      <div className="sidebar__accounts">
        {accounts.map((account) => {
          const name = accountDisplayName(account);
          const isCurrent = account.id === activeAccountId;
          const selected = page === 'account' && account.id === selectedId;
          const status = accountStatusInfo(account);
          const windows = [account.quota?.primary, account.quota?.secondary].filter(Boolean) as QuotaWindow[];
          const upcoming = windows
            .filter((item) => item.resetsAt)
            .map((item) => ({ window: item, reset: resetCountdown(item.resetsAt, item.windowSeconds, now) }))
            .sort((a, b) => a.reset.remainingMs - b.reset.remainingMs)[0];
          const cls = 'side-account' + (selected ? ' is-selected' : '') + (isCurrent ? ' is-current' : '');
          return (
            <button
              key={account.id}
              className={cls}
              onClick={() => onSelectAccount(account.id)}
              title={account.email ?? name}
            >
              <span className={'avatar avatar--tone-' + avatarTone(account.email ?? name)}>{monogram(name)}</span>
              <span className="side-account__body">
                <span className="side-account__row">
                  <span className="side-account__name">{name}</span>
                  {isCurrent && <span className="side-account__tag">当前</span>}
                </span>
                <span className="side-account__email">{account.email ?? planLabel(account.planType) + ' 账户'}</span>
                <span className="side-account__quota">
                  <AccountQuota account={account} threshold={threshold} />
                  {upcoming && !upcoming.reset.expired && (
                    <span className="side-account__reset" title={windowChipLabel(upcoming.window) + '额度重置倒计时'}>
                      <ResetRing
                        fraction={upcoming.reset.fraction}
                        size={14}
                        stroke={2}
                        tone={account.lowQuota ? 'danger' : upcoming.window === account.quota?.primary ? 'blue' : 'teal'}
                      />
                      <span>{upcoming.reset.text}</span>
                    </span>
                  )}
                  {account.lowQuota && account.status === 'ok' && <span className="side-account__warn" title={status.label} />}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <nav className="sidebar__nav" aria-label="主导航">
        <button className={'nav-item' + (page === 'overview' ? ' is-active' : '')} onClick={() => onNavigate('overview')}>
          <LayoutGrid size={16} />
          账户总览
        </button>
        <button className={'nav-item' + (page === 'import' ? ' is-active' : '')} onClick={() => onNavigate('import')}>
          <Download size={16} />
          本机导入
        </button>
        <button className={'nav-item' + (page === 'settings' ? ' is-active' : '')} onClick={() => onNavigate('settings')}>
          <Settings size={16} />
          设置
        </button>
      </nav>

      <div className="sidebar__credit">v{appVersion} · Zaaaki</div>
    </aside>
  );
}
