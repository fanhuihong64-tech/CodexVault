import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Pencil, RefreshCw, Repeat2, Trash2 } from 'lucide-react';
import { planLabel } from '@shared/format';
import type { AccountView, HistorySummary } from '@shared/types';
import { accountDisplayName, avatarTone, maskId, monogram } from '../lib/format';
import { useNow } from '../hooks/useNow';
import { QuotaCard } from './QuotaCard';
import { SubscriptionCard } from './SubscriptionCard';
import { IsolationCard } from './IsolationCard';
import { CredentialCard } from './CredentialCard';
import { LoginCard } from './LoginCard';

interface AccountDetailProps {
  account: AccountView;
  isCurrent: boolean;
  threshold: number;
  meta: { platform: string; dataDir: string; codexHome: string; encryptionAvailable: boolean };
  history?: HistorySummary;
  refreshing: boolean;
  switching: boolean;
  onRefresh: () => void;
  onSwitch: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onBack: () => void;
  onPrevAccount: () => void;
  onNextAccount: () => void;
  pagerCount: number;
  onRelogin: () => void;
}

export function AccountDetail({
  account,
  isCurrent,
  threshold,
  meta,
  history,
  refreshing,
  switching,
  onRefresh,
  onSwitch,
  onEdit,
  onRemove,
  onBack,
  onPrevAccount,
  onNextAccount,
  pagerCount,
  onRelogin
}: AccountDetailProps) {
  const now = useNow(1000);
  const name = accountDisplayName(account);
  const planKey = (account.planType ?? 'unknown').toLowerCase();
  const canSwitch = account.authMode === 'oauth';

  return (
    <main className="page-scroll">
      <div className="page page--wide detail-page">
        <header className="page-head page-head--account">
          <div className="account-head">
            <button className="icon-btn" onClick={onBack} aria-label="返回账户总览" title="返回账户总览">
              <ArrowLeft size={16} />
            </button>
            {pagerCount > 1 && (
              <div className="account-pager">
                <button onClick={onPrevAccount} aria-label="上一个账户" title="上一个账户 (Alt+←)">
                  <ChevronLeft size={15} />
                </button>
                <button onClick={onNextAccount} aria-label="下一个账户" title="下一个账户 (Alt+→)">
                  <ChevronRight size={15} />
                </button>
              </div>
            )}
            <span className={'avatar avatar--xl avatar--tone-' + avatarTone(account.email ?? name)}>{monogram(name)}</span>
            <div className="account-head__main">
              <div className="account-head__title">
                <h1>{name}</h1>
                <span className={'plan-tag plan-tag--' + planKey}>{planLabel(account.planType)}</span>
                {isCurrent && <span className="badge badge--current">当前 Codex 账户</span>}
              </div>
              <p>
                {account.email ?? '未提供邮箱'}
                <span className="dot-sep">·</span>
                账户 ID {maskId(account.accountId)}
              </p>
            </div>
          </div>
          <div className="page-actions">
            <button className="btn btn--secondary" onClick={onRefresh} disabled={refreshing}>
              <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
              {refreshing ? '刷新中…' : '刷新'}
            </button>
            <button className="btn btn--secondary" onClick={onEdit}>
              <Pencil size={14} />
              编辑
            </button>
            <button className="icon-btn icon-btn--danger" onClick={onRemove} title="移除账户" aria-label="移除账户">
              <Trash2 size={16} />
            </button>
            {!isCurrent && (
              <button
                className="btn btn--primary"
                onClick={onSwitch}
                disabled={!canSwitch || switching || refreshing}
                title={canSwitch ? undefined : 'API Key 凭证不支持切换'}
              >
                <Repeat2 size={15} />
                {switching ? '切换中…' : '切换到此账户'}
              </button>
            )}
          </div>
        </header>

        {account.needsRelogin ? (
          <div className="notice notice--danger">
            <AlertTriangle size={16} />
            <span><strong>需要重新登录。</strong>{account.statusMessage ?? '凭证已失效，已从自动切换候选中剔除；重新登录后自动恢复。'}</span>
            {account.hasLoginSecret && (
              <button className="btn btn--secondary btn--xs" onClick={onRelogin}>
                重新登录
              </button>
            )}
          </div>
        ) : account.stale ? (
          <div className="notice notice--warn">
            <AlertTriangle size={16} />
            <span><strong>显示上次同步结果。</strong>{account.statusMessage ?? '凭证需要更新后才能获取最新数据。'}</span>
            <button className="btn btn--secondary btn--xs" onClick={onRefresh} disabled={refreshing}>重试</button>
          </div>
        ) : null}
        {!meta.encryptionAvailable && (
          <div className="notice notice--danger">
            <AlertTriangle size={16} />
            <span>系统安全存储不可用，新增或更新凭证会失败。</span>
          </div>
        )}

        <div className="detail-columns">
          <div className="detail-col">
            <QuotaCard account={account} threshold={threshold} now={now} refreshing={refreshing} />
            {account.hasLoginSecret && <LoginCard account={account} onRelogin={onRelogin} />}
            <CredentialCard account={account} now={now} platform={meta.platform} />
          </div>
          <div className="detail-col">
            <SubscriptionCard account={account} now={now} />
            <IsolationCard account={account} meta={meta} history={history} />
          </div>
        </div>
      </div>
    </main>
  );
}
