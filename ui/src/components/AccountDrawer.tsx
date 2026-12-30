import { CredentialTools } from './CredentialTools';
import { ResetTimer } from '../components/ResetTimer';
import { useEffect, useRef, useState } from 'react';
import {
  BadgeCheck,
  Clock3,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Pencil,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { VaultSnapshot, AccountView, TotpCodeResult } from '../types';
import {
  accountName,
  accountStatusLabel,
  cn,
  formatDate,
  formatDateTime,
  initials,
  planLabel,
  quotaWindows,
  relativeTime,
  sourceLabel,
  subscriptionLabel,
} from '../lib';
import { tauri } from '../api';
import { useResource, historyFor } from '../hooks/useResource';
import { Card, Gauge, Pill } from './UI';

interface Props {
  account: AccountView | null;
  active: boolean;
  refreshing: boolean;
  switching: boolean;
  removing: boolean;

  onClose: () => void;
  onRefresh: () => void;
  onSwitch: () => void;
  onEdit: (patch: { label?: string; note?: string }) => Promise<void>;
  onRemove: () => void;

  onSnapshot: (snapshot: VaultSnapshot) => void;
  onSyncLogin: () => void;
}

export function AccountDrawer({
  account,
  active,
  refreshing,
  switching,
  removing,
  onClose,
  onRefresh,
  onSwitch,
  onEdit,
  onRemove,
  onSnapshot,
  onSyncLogin,
}: Props) {
  const [totp, showCode] = useState<TotpCodeResult | null>(null);
  const request = useRef<string | null>(null);
  const [authorization, setAuthorization] = useState(false);
  function cancelAuthorization() {
    const id = request.current;
    request.current = null;
    if (id) void tauri.cancelBrowserLogin(id).catch(() => undefined);
  }
  useEffect(() => cancelAuthorization, []);
  const [error, showError] = useState('');
  const onTotp = async () => {
    if (account)
      try {
        showCode(await tauri.totpCode(account.id));
      } catch (e) {
        showError(String(e));
      }
  };
  useEffect(() => {
    if (!totp) return;
    const until = Date.now() + totp.remainingSeconds * 1000;
    const timer = setInterval(() => {
      const remainingSeconds = Math.ceil((until - Date.now()) / 1000);
      showCode(remainingSeconds > 0 ? { ...totp, remainingSeconds } : null);
    }, 500);
    return () => clearInterval(timer);
  }, [totp?.code]);
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState('');
  const [note, setNote] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!account) return;
    setEditing(false);
    setLabel(account.label || '');
    setNote(account.note || '');
    setConfirmRemove(false);
    setShowSecret(false);
  }, [account?.id]);

  if (!account) return null;
  const name = accountName(account);
  const windows = [
    ...quotaWindows(account),
    ...(account.quota?.codeReview?.windows || []).map((w) => ({ ...w, label: '审查 · ' + w.label })),
    ...(account.quota?.additional || []).flatMap((q) =>
      q.windows.map((w) => ({ ...w, label: q.name + ' · ' + w.label })),
    ),
  ];
  const isApi = account.authMode === 'api_key';

  const save = async () => {
    setSaving(true);
    try {
      await onEdit({ label, note });
      setEditing(false);
    } catch (e) {
      showError(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="drawer-layer"
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <aside className="account-drawer card" role="dialog" aria-modal="true" aria-label="账户详情">
        <div className="account-drawer__head">
          <div className="account-drawer__identity">
            <span className="avatar avatar--lg">{initials(name)}</span>
            <div>
              <h2>{name}</h2>
              <p>{account.email || '未绑定邮箱'}</p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭详情">
            <X size={17} />
          </button>
        </div>

        <div className="account-drawer__badges">
          {active ? (
            <Pill tone="ok" dot>
              当前使用中
            </Pill>
          ) : (
            <Pill tone="neutral">未激活</Pill>
          )}
          <Pill tone="violet">{isApi ? 'API KEY' : planLabel(account.planType)}</Pill>
          <Pill tone={account.status === 'ok' ? 'ok' : account.status === 'reauth' ? 'danger' : 'warn'} dot>
            {accountStatusLabel(account.status)}
          </Pill>
          <Pill tone="neutral">{sourceLabel(account.source)}</Pill>
        </div>

        <div className="account-drawer__scroll">
          <CredentialTools
            account={account}
            onSnapshot={(s) => {
              showCode(null);
              showError('');
              onSnapshot(s);
            }}
          />
          {error && <p className="danger">{error}</p>}
          {account.statusMessage ? (
            <div className={cn('drawer-notice', account.status === 'reauth' && 'is-danger')}>
              <KeyRound size={15} />
              <span>{account.statusMessage}</span>
            </div>
          ) : null}

          {!isApi ? (
            <Card className="drawer-card" tone="accent">
              <div className="drawer-card__head">
                <strong>实时额度</strong>
              </div>
              <div className="drawer-gauges">
                {windows.length ? (
                  windows.map((w, i) => (
                    <Gauge
                      key={i}
                      value={w.remainingPercent}
                      label={w.label.replace('窗口', '') + '剩余'}
                      sublabel={<ResetTimer reset={w.resetsAt} />}
                      size={i === 0 ? 'md' : 'sm'}
                      tone={w.remainingPercent <= 15 ? 'amber' : i === 0 ? 'cyan' : 'violet'}
                    />
                  ))
                ) : (
                  <span className="drawer-empty-text">尚未获取额度，点击刷新额度。</span>
                )}
              </div>
              <History account={account} />
              <div className="drawer-card__foot">
                <span>
                  上次获取 {account.quota?.fetchedAt ? formatDateTime(account.quota.fetchedAt) : '—'}
                </span>
                <button type="button" className="text-link" onClick={onRefresh} disabled={refreshing}>
                  <RefreshCw size={13} className={cn(refreshing && 'spin')} />{' '}
                  {refreshing ? '刷新中' : '刷新额度'}
                </button>
              </div>
            </Card>
          ) : null}

          <div className="drawer-facts">
            <div>
              <span>
                <Fingerprint size={14} /> 隔离空间
              </span>
              <strong className="mono">{account.spaceId}</strong>
              <small>凭证密文独立存储 · 缓存独立</small>
            </div>
            <div>
              <span>
                <Clock3 size={14} /> 最近刷新
              </span>
              <strong>{account.lastRefreshedAt ? formatDateTime(account.lastRefreshedAt) : '未刷新'}</strong>
              <small>同步于 {account.lastSyncedAt ? relativeTime(account.lastSyncedAt) : '尚未同步'}</small>
            </div>
            <div>
              <span>
                <ShieldCheck size={14} /> 令牌状态
              </span>
              <strong>
                {account.hasRefreshToken ? '支持静默续期' : isApi ? 'API Key 固定凭证' : '无刷新令牌'}
              </strong>
              <small>
                凭证{account.tokenExpiresAt ? ' · 到期 ' + formatDate(account.tokenExpiresAt) : ''}
              </small>
            </div>
            <div>
              <span>
                <CreditCard size={14} /> 订阅
              </span>
              <strong>
                {account.subscription
                  ? subscriptionLabel(account.subscription.state, account.subscription.willRenew)
                  : '未同步'}
              </strong>
              <small>
                {account.subscription?.expiresAt
                  ? '有效期至 ' + formatDate(account.subscription.expiresAt)
                  : '点击刷新额度同步订阅'}
              </small>
            </div>
          </div>

          {account.resetCredits?.availableCount ? (
            <Card className="drawer-card" tone="success">
              <div className="drawer-card__head">
                <strong>可用重置额度</strong>
              </div>
              <div className="reset-credit-row">
                <Sparkles size={18} />
                <div>
                  <strong>{account.resetCredits.availableCount} 次重置可用</strong>
                  <span>可在额度耗尽时重置核心使用窗口。</span>
                </div>
              </div>
            </Card>
          ) : null}

          <div className="drawer-section">
            <div className="drawer-section__head">
              <strong>凭证</strong>
              <button type="button" className="text-link" onClick={() => setShowSecret((v) => !v)}>
                {showSecret ? <EyeOff size={13} /> : <Eye size={13} />}{' '}
                {showSecret ? '隐藏敏感字段' : '显示安全字段'}
              </button>
            </div>
            <div className="drawer-facts drawer-facts--compact">
              <div>
                <span>认证方式</span>
                <strong className="mono">{account.authMode === 'api_key' ? 'api_key' : 'oauth_pkce'}</strong>
              </div>
              <div>
                <span>Account ID</span>
                <strong className="mono ellipsis">{account.accountId || '—'}</strong>
              </div>
              {showSecret ? (
                <>
                  <div>
                    <span>令牌提示</span>
                    <strong className="mono">••••{account.tokenHint}</strong>
                  </div>
                  <div>
                    <span>来源路径</span>
                    <strong className="mono ellipsis">{account.sourcePath || '由 CodexVault 管理'}</strong>
                  </div>
                </>
              ) : null}
              <div>
                <span>登录机密</span>
                <strong>{account.hasLoginSecret ? '已保存' : '未保存'}</strong>
              </div>
              <div>
                <span>TOTP</span>
                <strong>{account.totpEnabled ? '已配置' : '未配置'}</strong>
              </div>
            </div>
            {account.totpEnabled ? (
              <div className="totp-box">
                {totp ? (
                  <>
                    <div className="totp-code">
                      <strong className="mono">
                        {totp.code.slice(0, 3)} {totp.code.slice(3)}
                      </strong>
                      <span>{totp.remainingSeconds}s 后失效</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => navigator.clipboard?.writeText(totp.code).catch(() => undefined)}
                    >
                      <Copy size={13} /> 复制
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn--sm" onClick={onTotp}>
                    <KeyRound size={14} /> 生成一次性验证码
                  </button>
                )}
              </div>
            ) : null}
          </div>

          <div className="drawer-section">
            <div className="drawer-section__head">
              <strong>备注</strong>
              <button type="button" className="text-link" onClick={() => setEditing((v) => !v)}>
                <Pencil size={13} /> {editing ? '取消编辑' : '编辑标签与备注'}
              </button>
            </div>
            {editing ? (
              <div className="edit-form">
                <label>
                  <span>账户标签</span>
                  <input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder={account.name || account.email || '例如：主力账户'}
                  />
                </label>
                <label>
                  <span>备注</span>
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    rows={3}
                    placeholder="记录用途、团队或计费信息…"
                  />
                </label>
                <div className="edit-form__actions">
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    onClick={() => void save()}
                    disabled={saving}
                  >
                    {saving ? '保存中…' : '保存修改'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="drawer-note">
                <strong>{account.label || '未设置标签'}</strong>
                <p>{account.note || '暂无备注'}</p>
                {account.name ? (
                  <span>
                    <BadgeCheck size={13} /> 身份名称：{account.name}
                  </span>
                ) : null}
              </div>
            )}
          </div>
        </div>

        <div className="account-drawer__foot">
          {account.needsRelogin && !isApi ? (
            <button
              className="btn btn--primary"
              disabled={switching}
              onClick={async () => {
                if (request.current) {
                  cancelAuthorization();
                  setAuthorization(false);
                  return;
                }
                const id = crypto.randomUUID();
                request.current = id;
                setAuthorization(true);
                showError('');
                try {
                  const result = await tauri.browserLogin(id, account.email || undefined, account.id);
                  if (request.current === id) onSnapshot(result.snapshot);
                } catch (err) {
                  if (request.current === id) showError(String(err));
                } finally {
                  if (request.current === id) {
                    request.current = null;
                    setAuthorization(false);
                  }
                }
              }}
            >
              {authorization ? '取消浏览器授权' : '重新登录'}
            </button>
          ) : !active ? (
            <button
              type="button"
              className="btn btn--primary"
              onClick={onSwitch}
              disabled={switching || isApi}
            >
              {switching ? '切换中…' : '设为此账户'}
            </button>
          ) : (
            <span className="drawer-current">
              <BadgeCheck size={15} /> 当前账户
            </span>
          )}
          {!isApi ? (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onSyncLogin}
              title="在 Codex 中完成登录后，把新令牌同步到保险库"
            >
              <RefreshCw size={13} /> 同步本机登录
            </button>
          ) : null}
          {confirmRemove ? (
            <div className="remove-confirm">
              <span>确认移除该账户和隔离空间？</span>
              <button
                type="button"
                className="btn btn--danger btn--sm"
                onClick={onRemove}
                disabled={removing}
              >
                {removing ? '移除中…' : '确认移除'}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setConfirmRemove(false)}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn--ghost btn--danger-text btn--sm"
              onClick={() => setConfirmRemove(true)}
              disabled={active}
            >
              <Trash2 size={13} /> 移除账户
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}
function History({ account }: { account: AccountView }) {
  const { data } = useResource(historyFor, account.id, Date.parse(account.lastSyncedAt || '') || 0);
  const rows = data?.points.slice(-48);
  if (!rows?.length) return null;
  return (
    <div className="quota-history" aria-label="最近短期额度记录">
      {rows.map((r, i) => (
        <i
          key={i}
          style={{ height: Math.max(3, r.primary ?? 0) + '%' }}
          title={formatDateTime(r.at) + ' · ' + (r.primary ?? '—') + '% / ' + (r.secondary ?? '—') + '%'}
        />
      ))}
    </div>
  );
}
