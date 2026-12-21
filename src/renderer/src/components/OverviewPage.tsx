import { AlertTriangle, Check, Cloud, CloudDownload, CloudUpload, Database, Play, Plus, Power, RefreshCw, Repeat2, Wifi } from 'lucide-react';
import type { AccountView, CloudStatus, DiagnosticsSummary, NetworkHealthSnapshot, NetworkStatus, QuotaWindow, RuntimeDetection } from '@shared/types';
import type { UiTone } from '../lib/format';
import { normalizePlan, planLabel } from '@shared/format';
import {
  accountDisplayName,
  accountStatusInfo,
  avatarTone,
  formatClock,
  formatDate,
  formatResetTime,
  maskId,
  monogram,
  relativeTime,
  remainingUntil,
  resetCountdown,
  windowChipLabel
} from '../lib/format';
import { ResetRing } from './ResetRing';
import { NetworkHealthCard } from './NetworkHealthCard';
import { useNow } from '../hooks/useNow';

interface OverviewPageProps {
  accounts: AccountView[];
  activeAccountId?: string;
  threshold: number;
  runtime?: RuntimeDetection;
  runtimeBusy: boolean;
  autoSwitchEnabled: boolean;
  autoSwitchThreshold: number;
  cloud: CloudStatus | null;
  cloudBusy: boolean;
  onCloudConnect: () => void;
  onCloudSync: () => void;
  onCloudRestore: () => void;
  onCloudAccounts: () => void;
  onCloudDisconnect: () => void;
  onDetectRuntime: () => void;
  diagnostics: DiagnosticsSummary | null;
  onShowDiagnostics: () => void;
  network: NetworkStatus | null;
  networkBusy: boolean;
  onCheckNetwork: () => void;
  networkHealth: NetworkHealthSnapshot | null;
  networkHealthLoading: boolean;
  networkHealthBusy: 'cleanup' | 'proxy' | 'repair' | null;
  onNetworkRecheck: () => void;
  onNetworkCleanup: () => void;
  onNetworkRestartProxy: () => void;
  onNetworkRepairCodex: () => void;
  onNotify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
  codexBusy: 'open' | 'close' | null;
  onOpenCodex: () => void;
  onCloseCodex: () => void;
  refreshingAll: boolean;
  switchingId: string | null;
  onRefreshAll: () => void;
  onSwitch: (account: AccountView) => void;
  onOpen: (id: string) => void;
  onAdd: () => void;
}

type Tone = 'ok' | 'warn' | 'danger' | 'neutral' | 'blue';

function QuotaCell({
  window,
  threshold,
  now,
  tone
}: {
  window?: QuotaWindow;
  threshold: number;
  now: number;
  tone: 'blue' | 'teal';
}) {
  if (!window) return <span className="cell-empty">—</span>;
  const low = window.limitReached || window.usedPercent >= 100 || window.remainingPercent <= threshold;
  const reset = window.resetsAt ? resetCountdown(window.resetsAt, window.windowSeconds, now) : null;
  const barClass = 'bar__fill bar__fill--' + (low ? 'danger' : tone);
  return (
    <div className="qcell">
      <div className="qcell__top">
        <span className={'qcell__pct' + (low ? ' is-low' : '')}>{Math.round(window.remainingPercent)}%</span>
        <span className="qcell__used">已用 {Math.round(window.usedPercent)}%</span>
      </div>
      <div className="bar">
        <i className={barClass} style={{ width: Math.max(2, Math.min(100, window.remainingPercent)) + '%' }} />
      </div>
      <span className="qcell__sub">
        {window.resetsAt && reset ? (
          <>
            <ResetRing fraction={reset.fraction} size={15} stroke={2.2} tone={low ? 'danger' : tone} />
            <span className={'qcell__countdown' + (low ? ' is-low' : '')}>{reset.text}</span>
            <span className="qcell__reset">· {formatResetTime(window.resetsAt, now)} 重置</span>
          </>
        ) : (
          '重置时间未知'
        )}
      </span>
    </div>
  );
}

function membershipInfo(account: AccountView, now: number): { date: string; sub: string; tone: UiTone } {
  if (account.authMode === 'api_key') return { date: '—', sub: 'API Key 不适用', tone: 'neutral' };
  const sub = account.subscription;
  const plan = normalizePlan(account.planType ?? sub?.planType);
  if (plan === 'free' && (!sub || sub.state === 'inactive' || sub.source === 'none' || sub.state === 'unknown')) {
    return { date: '—', sub: 'Free 套餐', tone: 'neutral' };
  }
  if (!sub || sub.source === 'none') {
    return { date: '—', sub: '未获取', tone: 'neutral' };
  }
  const dateIso = sub.expiresAt ?? sub.cancelsAt ?? sub.renewsAt;
  const states: Record<string, { label: string; tone: UiTone }> = {
    active: { label: '生效中', tone: 'ok' },
    canceling: { label: '已关闭续费', tone: 'warn' },
    past_due: { label: '扣款异常', tone: 'danger' },
    inactive: { label: '已失效', tone: 'danger' },
    unknown: { label: sub.source === 'id_token' ? '令牌声明' : '待确认', tone: 'neutral' }
  };
  const state = states[sub.state] ?? states.unknown;
  let label = state.label;
  if (sub.state === 'active' && dateIso) {
    const info = remainingUntil(dateIso, now);
    if (!info.expired) {
      label = (sub.willRenew === true ? '自动续费' : '生效中') + ' · ' + Math.ceil(info.ms / 86_400_000) + ' 天';
    } else {
      label = '声明已过期';
    }
  } else if (sub.state === 'canceling' && dateIso) {
    const info = remainingUntil(dateIso, now);
    if (!info.expired) label = '已关闭续费 · ' + Math.ceil(info.ms / 86_400_000) + ' 天';
  }
  return { date: dateIso ? formatDate(dateIso) : '—', sub: label, tone: state.tone };
}

export function OverviewPage({
  accounts,
  activeAccountId,
  threshold,
  runtime,
  runtimeBusy,
  autoSwitchEnabled,
  autoSwitchThreshold,
  cloud,
  cloudBusy,
  onCloudConnect,
  onCloudSync,
  onCloudRestore,
  onCloudAccounts,
  onCloudDisconnect,
  onDetectRuntime,
  diagnostics,
  onShowDiagnostics,
  network,
  networkBusy,
  onCheckNetwork,
  networkHealth,
  networkHealthLoading,
  networkHealthBusy,
  onNetworkRecheck,
  onNetworkCleanup,
  onNetworkRestartProxy,
  onNetworkRepairCodex,
  onNotify,
  codexBusy,
  onOpenCodex,
  onCloseCodex,
  refreshingAll,
  switchingId,
  onRefreshAll,
  onSwitch,
  onOpen,
  onAdd
}: OverviewPageProps) {
  const now = useNow(1000);
  const activeAccount = accounts.find((account) => account.id === activeAccountId);
  const activeName = activeAccount ? accountDisplayName(activeAccount) : undefined;
  const subtitle = accounts.length + ' 个账户' + (activeName ? ' · Codex 当前使用 ' + activeName : ' · 尚未指定当前账户');
  const reloginAccounts = accounts.filter((account) => account.needsRelogin);

  // Quota alert + suggested backup (evaluated with the auto-switch threshold when enabled).
  const warningThreshold = autoSwitchEnabled ? autoSwitchThreshold : threshold;
  let quotaAlert: { detail: string; backup?: AccountView } | undefined;
  if (activeAccount && activeAccount.authMode === 'oauth' && activeAccount.status === 'ok' && activeAccount.quota) {
    const qWindows = [activeAccount.quota.primary, activeAccount.quota.secondary].filter(Boolean) as QuotaWindow[];
    const lowWindows = qWindows.filter(
      (window) => window.limitReached || window.usedPercent >= 100 || window.remainingPercent <= warningThreshold
    );
    if (lowWindows.length > 0 || activeAccount.quota.limitReached) {
      const worst = lowWindows.sort((a, b) => a.remainingPercent - b.remainingPercent)[0] ?? qWindows[0];
      const pct = worst ? Math.round(worst.remainingPercent) : 0;
      const windowName = worst ? worst.label : '额度';
      const backups = accounts
        .filter((account) => account.id !== activeAccount.id && account.authMode === 'oauth' && !account.needsRelogin && account.status === 'ok' && account.quota)
        .map((account) => {
          const windows = [account.quota?.primary, account.quota?.secondary].filter(Boolean) as QuotaWindow[];
          const min = windows.length
            ? Math.min(...windows.map((window) => (window.limitReached || window.usedPercent >= 100 ? 0 : window.remainingPercent)))
            : -1;
          const healthy =
            !account.quota?.limitReached &&
            windows.length > 0 &&
            windows.every((window) => !window.limitReached && window.usedPercent < 100 && window.remainingPercent > warningThreshold);
          return { account, min, healthy };
        })
        .filter((item) => item.healthy)
        .sort((a, b) => b.min - a.min);
      const backup = backups[0]?.account;
      let detail: string;
      if (backup) {
        const backupName = accountDisplayName(backup);
        detail = activeName + ' · ' + windowName + '仅剩 ' + pct + '%。' + (autoSwitchEnabled ? '刷新时将自动切换到 ' + backupName + '。' : '建议切换到 ' + backupName + '。');
      } else {
        detail = activeName + ' · ' + windowName + '仅剩 ' + pct + '%。暂无满足条件的备用账户。';
      }
      quotaAlert = { detail, backup };
    }
  }
  const quotaTone = runtime && runtime.authMatchesActive && runtime.issues.length === 0 ? 'is-on' : 'is-warn';
  const quotaText = runtime
    ? runtime.activeQuotaStatus === 'ok'
      ? '健康'
      : runtime.activeQuotaStatus === 'low'
        ? '偏低'
        : runtime.activeQuotaStatus === 'exhausted'
          ? '已耗尽'
          : '未知'
    : '—';
  const networkTone = network ? (network.state === 'online' ? 'ok' : network.state === 'degraded' ? 'warn' : 'danger') : 'neutral';
  const networkDot =
    networkTone === 'ok' ? 'is-on' : networkTone === 'warn' ? 'is-warn' : networkTone === 'danger' ? 'is-danger' : 'is-off';
  const networkLabel = !network
    ? '检测中…'
    : network.state === 'online'
      ? '正常' + (network.latencyMs !== null ? ' · ' + network.latencyMs + ' ms' : '')
      : network.state === 'degraded'
        ? '部分可用' + (network.latencyMs !== null ? ' · ' + network.latencyMs + ' ms' : '')
        : '不可用';
  const networkTitle = network
    ? [network.detail, network.target, '检测于 ' + formatClock(network.checkedAt)].filter(Boolean).join(' · ')
    : '正在检测 GPT 网络';
  const codexRunning = runtime?.codexProcessRunning ?? false;
  const codexStatusText = codexRunning
    ? '运行中' + (runtime?.processNames?.length ? ' · ' + runtime.processNames.join('、') : '')
    : '未运行';

  return (
    <main className="page-scroll">
      <div className="page page--wide">
        <header className="page-head">
          <div>
            <h1>账户总览</h1>
            <p>{subtitle}</p>
          </div>
          <div className="page-actions">
            <button className="btn btn--secondary" onClick={onAdd}>
              <Plus size={15} />
              添加账户
            </button>
            <button className="btn btn--secondary" onClick={onRefreshAll} disabled={refreshingAll}>
              <RefreshCw size={15} className={refreshingAll ? 'spin' : ''} />
              {refreshingAll ? '刷新中…' : '刷新全部'}
            </button>
          </div>
        </header>

        <div className="system-bar">
          <div className="system-bar__group">
            <span className="system-bar__icon"><Power size={15} /></span>
            <div className="system-bar__main">
              <strong>Codex 应用</strong>
              <span className="system-bar__detail">{codexStatusText}</span>
              {diagnostics && diagnostics.codexErrorCount > 0 && (
                <button
                  type="button"
                  className="system-bar__error system-bar__error--action"
                  onClick={onShowDiagnostics}
                  title={(diagnostics.codexErrors[0]?.message ?? '检测到 Codex 报错') + ' · 点击查看详情'}
                >
                  <AlertTriangle size={12} />
                  Codex 报错 {diagnostics.codexErrorCount} 条
                </button>
              )}
              {diagnostics?.codexReconnects &&
                diagnostics.codexReconnects.active &&
                diagnostics.codexReconnects.count >= 2 && (
                  <button
                    type="button"
                    className="system-bar__error system-bar__error--action system-bar__reconnect"
                    onClick={onShowDiagnostics}
                    title={(diagnostics.codexReconnects.lastMessage ?? 'Codex 远程连接反复重连') + ' · 点击查看并修复'}
                  >
                    <AlertTriangle size={12} />
                    Codex 反复重连 {diagnostics.codexReconnects.count} 次
                  </button>
                )}
            </div>
            <div className="system-bar__actions">
              <button className="btn btn--primary btn--xs" onClick={onOpenCodex} disabled={codexBusy !== null}>
                {codexBusy === 'open' ? <RefreshCw size={13} className="spin" /> : <Play size={13} />}
                {codexBusy === 'open' ? '打开中…' : '打开 Codex'}
              </button>
              <button className="btn btn--secondary btn--xs" onClick={onCloseCodex} disabled={codexBusy !== null}>
                {codexBusy === 'close' ? <RefreshCw size={13} className="spin" /> : <Power size={13} />}
                {codexBusy === 'close' ? '关闭中…' : '关闭 Codex'}
              </button>
            </div>
          </div>
          <span className="system-bar__divider" aria-hidden="true" />
          <div className="system-bar__group system-bar__group--net" title={networkTitle}>
            <span className="system-bar__icon"><Wifi size={15} /></span>
            <div className="system-bar__main">
              <strong>GPT 网络</strong>
              <span className="net-state" role="status">
                <span className={'status-dot ' + networkDot} />
                <span className="net-state__text">{networkLabel}</span>
              </span>
            </div>
            <span className="system-bar__meta">{network ? '上次 ' + formatClock(network.checkedAt) : '正在检测'}</span>
            <button
              className="icon-btn system-bar__refresh"
              onClick={onCheckNetwork}
              disabled={networkBusy}
              aria-label="刷新网络检测"
              title="刷新网络检测"
            >
              <RefreshCw size={13} className={networkBusy ? 'spin' : ''} />
            </button>
          </div>
        </div>

        <div className={'cloud-card' + (cloud?.connected ? ' is-connected' : '')}>
          <span className="cloud-card__icon"><Cloud size={16} /></span>
          <div className="cloud-card__main">
            <strong>蓝奏云备份</strong>
            <span className="cloud-card__detail">
              {cloud?.connected
                ? '已连接 · ' +
                  (cloud.username ?? '') +
                  (cloud.uid ? ' · UID ' + cloud.uid : '') +
                  ' · ' +
                  (cloud.folderName || 'CodexVault') +
                  ' · ' +
                  (cloud.backupCount ?? 0) +
                  ' 份备份' +
                  (cloud.lastBackup ? ' · 上次 ' + relativeTime(cloud.lastBackup.at, now) : '')
                : '未连接'}
            </span>
          </div>
          <div className="cloud-card__actions">
            {cloud?.connected ? (
              <>
                <button className="btn btn--primary btn--xs" onClick={onCloudSync} disabled={cloudBusy}>
                  {cloudBusy ? <RefreshCw size={13} className="spin" /> : <CloudUpload size={13} />}
                  {cloudBusy ? '同步中' : '立即同步'}
                </button>
                <button className="btn btn--secondary btn--xs" onClick={onCloudRestore} disabled={cloudBusy}>
                  <CloudDownload size={13} />
                  云端恢复
                </button>
                <button className="btn btn--secondary btn--xs" onClick={onCloudAccounts} disabled={cloudBusy}>
                  <Database size={13} />
                  云端凭证
                </button>
                <button className="btn btn--ghost btn--xs" onClick={onCloudDisconnect} disabled={cloudBusy}>
                  断开
                </button>
              </>
            ) : (
              <>
                <button className="btn btn--primary btn--xs" onClick={onCloudConnect} disabled={cloudBusy}>
                  <CloudUpload size={13} />
                  连接并同步
                </button>
                <button className="btn btn--secondary btn--xs" onClick={onCloudRestore} disabled={cloudBusy}>
                  <CloudDownload size={13} />
                  登录并拉取
                </button>
              </>
            )}
          </div>
        </div>

        <NetworkHealthCard
          health={networkHealth}
          loading={networkHealthLoading}
          busy={networkHealthBusy}
          onRecheck={onNetworkRecheck}
          onCleanup={onNetworkCleanup}
          onRestartProxy={onNetworkRestartProxy}
          onRepairCodex={onNetworkRepairCodex}
          onNotify={onNotify}
        />

        {runtime && (
          <div className="runtime-strip">
            <span className={'status-dot ' + quotaTone} />
            <strong>运行检测</strong>
            <span className="runtime-strip__item">{runtime.authMatchesActive ? '本机登录一致' : '本机登录待校准'}</span>
            <span className="runtime-strip__item">
              {runtime.codexProcessRunning ? 'Codex 运行中' + (runtime.processNames.length ? '（' + runtime.processNames.join('、') + '）' : '') : 'Codex 未运行'}
            </span>
            <span className="runtime-strip__item">历史 {runtime.sessionFiles + runtime.archivedFiles} 个会话</span>
            <span className="runtime-strip__item">额度{quotaText}</span>
            {runtime.issues.length > 0 && <span className="runtime-strip__issue">{runtime.issues[0]}</span>}
            <button className="btn btn--ghost btn--xs runtime-strip__btn" onClick={onDetectRuntime} disabled={runtimeBusy}>
              <RefreshCw size={13} className={runtimeBusy ? 'spin' : ''} />
              {runtimeBusy ? '检测中' : '重新检测'}
            </button>
          </div>
        )}

        {quotaAlert && (
          <div className="quota-alert">
            <AlertTriangle size={16} />
            <div className="quota-alert__text">
              <strong>额度预警</strong>
              <span>{quotaAlert.detail}</span>
            </div>
            {quotaAlert.backup && (
              <button className="btn btn--primary btn--xs" onClick={() => onSwitch(quotaAlert.backup as AccountView)}>
                切换到 {accountDisplayName(quotaAlert.backup)}
              </button>
            )}
          </div>
        )}

        {reloginAccounts.length > 0 && (
          <div className="quota-alert relogin-alert">
            <AlertTriangle size={16} />
            <div className="quota-alert__text">
              <strong>需重新登录 {reloginAccounts.length} 个账户</strong>
              <span>
                {reloginAccounts.map((account) => accountDisplayName(account)).join('、')}
                {' '}的凭证已失效，已从自动切换候选中剔除；重新登录后自动恢复。
              </span>
            </div>
            <button className="btn btn--secondary btn--xs" onClick={() => onOpen(reloginAccounts[0].id)}>
              去处理
            </button>
          </div>
        )}

        <div className="table-card">
          <div className="table-scroll">
            <table className="overview-table">
              <thead>
                <tr>
                  <th>账户</th>
                  <th>5 小时额度</th>
                  <th>每周额度</th>
                  <th>会员到期</th>
                  <th>状态</th>
                  <th className="col-space">隔离空间</th>
                  <th className="cell-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((account) => {
                  const name = accountDisplayName(account);
                  const isCurrent = account.id === activeAccountId;
                  const status = accountStatusInfo(account);
                  const planKey = (account.planType ?? 'unknown').toLowerCase();
                  const member = membershipInfo(account, now);
                  const switching = switchingId === account.id;
                  const switchDisabled = account.authMode === 'api_key' || switchingId !== null;
                  return (
                    <tr
                      key={account.id}
                      className={'overview-row' + (isCurrent ? ' is-current' : '')}
                      onClick={() => onOpen(account.id)}
                    >
                      <td className="cell-account">
                        <div className="acct-cell">
                          <span className={'avatar avatar--lg avatar--tone-' + avatarTone(account.email ?? name)}>
                            {monogram(name)}
                          </span>
                          <div className="acct-cell__main">
                            <div className="acct-cell__title">
                              <span className="acct-cell__name">{name}</span>
                              {isCurrent && <span className="badge badge--current">当前</span>}
                              <span className={'plan-tag plan-tag--' + planKey}>{planLabel(account.planType)}</span>
                            </div>
                            <span className="acct-cell__email">{account.email ?? maskId(account.accountId)}</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <QuotaCell window={account.quota?.primary} threshold={threshold} now={now} tone="blue" />
                      </td>
                      <td>
                        <QuotaCell window={account.quota?.secondary} threshold={threshold} now={now} tone="teal" />
                      </td>
                      <td>
                        <div className="member-cell">
                          <span className="member-cell__date">{member.date}</span>
                          <span className={'tone-text tone-text--' + member.tone}>{member.sub}</span>
                        </div>
                      </td>
                      <td>
                        <span className={'state-pill state-pill--' + status.tone}>{status.label}</span>
                      </td>
                      <td className="col-space">
                        <div className="space-cell">
                          <code>{account.spaceId}</code>
                        </div>
                      </td>
                      <td className="cell-actions">
                        <div className="row-actions">
                          {isCurrent ? (
                            <span className="current-mark">
                              <Check size={14} />
                              当前
                            </span>
                          ) : (
                            <button
                              className="btn btn--primary btn--xs"
                              disabled={switchDisabled}
                              title={account.authMode === 'api_key' ? 'API Key 凭证不支持切换' : '切换为 Codex 当前账户'}
                              onClick={(event) => {
                                event.stopPropagation();
                                onSwitch(account);
                              }}
                            >
                              {switching ? <RefreshCw size={13} className="spin" /> : <Repeat2 size={13} />}
                              {switching ? '切换中' : '切换'}
                            </button>
                          )}
                          <button
                            className="btn btn--ghost btn--xs"
                            onClick={(event) => {
                              event.stopPropagation();
                              onOpen(account.id);
                            }}
                          >
                            详情
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </main>
  );
}
