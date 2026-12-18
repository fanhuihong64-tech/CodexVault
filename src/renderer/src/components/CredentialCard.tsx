import { LockKeyhole } from 'lucide-react';
import type { AccountView } from '@shared/types';
import {
  authModeLabel,
  formatDateTime,
  maskId,
  relativeTime,
  sourceLabel,
  tokenExpiryInfo
} from '../lib/format';

interface CredentialCardProps {
  account: AccountView;
  now: number;
  platform: string;
}

export function CredentialCard({ account, now }: CredentialCardProps) {
  const expiry = tokenExpiryInfo(account.tokenExpiresAt, now);
  return (
    <section className="card">
      <div className="card-head">
        <h2>凭证</h2>
        <span className="state-pill state-pill--ok">
          <LockKeyhole size={12} />
          已加密
        </span>
      </div>

      <dl className="info-grid">
        <div className="info-item">
          <dt>来源</dt>
          <dd title={account.sourcePath ?? undefined}>{sourceLabel(account.source)}</dd>
        </div>
        <div className="info-item">
          <dt>认证方式</dt>
          <dd>{authModeLabel(account.authMode)}</dd>
        </div>
        <div className="info-item">
          <dt>账户 ID</dt>
          <dd className="mono" title={account.accountId ?? '未提供'}>{maskId(account.accountId)}</dd>
        </div>
        <div className="info-item">
          <dt>令牌有效期</dt>
          <dd>
            {expiry.dateLabel}
            {expiry.relative ? <span className={'info-sub info-sub--' + expiry.tone}>{expiry.relative}</span> : null}
          </dd>
        </div>
        <div className="info-item">
          <dt>刷新令牌</dt>
          <dd>{account.hasRefreshToken ? '已保存' : '未提供'}</dd>
        </div>
        <div className="info-item">
          <dt>最近同步</dt>
          <dd>
            {relativeTime(account.lastSyncedAt, now)}
            {account.lastSyncedAt ? <span className="info-sub">{formatDateTime(account.lastSyncedAt)}</span> : null}
          </dd>
        </div>
        <div className="info-item">
          <dt>上次令牌刷新</dt>
          <dd>
            {account.lastRefreshedAt ? relativeTime(account.lastRefreshedAt, now) : '—'}
            {account.lastRefreshedAt ? <span className="info-sub">{formatDateTime(account.lastRefreshedAt)}</span> : null}
          </dd>
        </div>
        <div className="info-item">
          <dt>备注</dt>
          <dd className={account.note ? '' : 'is-muted'}>{account.note || '暂无备注'}</dd>
        </div>
      </dl>
    </section>
  );
}
