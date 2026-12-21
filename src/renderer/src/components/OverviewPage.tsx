import { AlertTriangle, Check, Cloud, CloudDownload, CloudUpload, Database, Gauge, Play, Plus, Power, RefreshCw, Repeat2, Wifi } from 'lucide-react';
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
import { StatusHub, type HubIssue, type HubTile } from './StatusHub';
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

  const proxyProbe = networkHealth?.probe.proxy;
  const proxyText = !proxyProbe
    ? '代理检测中'
    : !proxyProbe.configured
      ? '未配置代理'
      : (proxyProbe.url ?? '') + (proxyProbe.listening ? ' 正常' : ' 未启动');
  const proxyTone: HubTile['tone'] = !proxyProbe || !proxyProbe.configured ? 'neutral' : proxyProbe.listening ? 'ok' : 'danger';

  const activeQuotaText = (() => {
    if (!activeAccount) return '未指定当前账户';
    if (activeAccount.authMode !== 'oauth') return 'API Key 不查询额度';
    const quota = activeAccount.quota;
    if (!quota) return '尚无额度数据';
    const parts = [quota.primary, quota.secondary]
      .filter(Boolean)
      .map((window) => windowChipLabel(window!) + ' ' + Math.round(window!.remainingPercent) + '%');
    return parts.join(' · ') || '尚无额度数据';
  })();

  const hubMeta = [
    network ? '网络检测 ' + formatClock(network.checkedAt) : '网络检测中',
    networkHealth ? '归因「' + networkHealth.probe.title + '」' : null,
    runtime ? '历史 ' + (runtime.sessionFiles + runtime.archivedFiles) + ' 个会话' : null
  ]
    .filter(Boolean)
    .join(' · ');

  const hubTiles: HubTile[] = [
    {
      key: 'codex',
      label: 'Codex',
      icon: <Power size={15} />,
      value: codexStatusText,
      tone: codexRunning ? 'ok' : 'neutral',
      meta: runtime ? (runtime.authMatchesActive ? '本机登录一致' : '本机登录待校准') + ' · 额度' + quotaText : undefined,
      actions: (
        <>
          <button className="btn btn--primary btn--xs" onClick={onOpenCodex} disabled={codexBusy !== null}>
            {codexBusy === 'open' ? <RefreshCw size={13} className="spin" /> : <Play size={13} />}
            {codexBusy === 'open' ? '打开中…' : '打开 Codex'}
          </button>
          <button className="btn btn--secondary btn--xs" onClick={onCloseCodex} disabled={codexBusy !== null}>
            {codexBusy === 'close' ? <RefreshCw size={13} className="spin" /> : <Power size={13} />}
            {codexBusy === 'close' ? '关闭中…' : '关闭 Codex'}
          </button>
          <button className="btn btn--ghost btn--xs" onClick={onDetectRuntime} disabled={runtimeBusy}>
            <RefreshCw size={13} className={runtimeBusy ? 'spin' : ''} />
            {runtimeBusy ? '检测中' : '重新检测'}
          </button>
        </>
      )
    },
    {
      key: 'network',
      label: '网络',
      icon: <Wifi size={15} />,
      value: networkLabel,
      tone: networkTone,
      meta: proxyText + (proxyTone === 'danger' ? ' · 需要处理' : ''),
      actions: (
        <button className="btn btn--ghost btn--xs" onClick={onCheckNetwork} disabled={networkBusy}>
          <RefreshCw size={13} className={networkBusy ? 'spin' : ''} />
          {networkBusy ? '检测中…' : '刷新网络'}
        </button>
      )
    },
    {
      key: 'quota',
      label: '额度',
      icon: <Gauge size={15} />,
      value: activeQuotaText,
      tone: quotaAlert ? 'warn' : activeAccount ? 'ok' : 'neutral',
      meta: activeName ? '当前 ' + activeName : '尚未指定当前账户'
    },
    {
      key: 'cloud',
      label: '云同步',
      icon: <Cloud size={15} />,
      value: cloud?.connected ? '已连接 · ' + (cloud.username ?? '') + ' · ' + (cloud.backupCount ?? 0) + ' 份备份' : '未连接',
      tone: cloud?.connected ? 'ok' : 'neutral',
      meta: cloud?.connected && cloud.lastBackup ? '上次 ' + relativeTime(cloud.lastBackup.at, now) : undefined,
      actions: cloud?.connected ? (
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
      )
    }
  ];

  const hubIssues: HubIssue[] = [];
  const probe = networkHealth?.probe;
  const reconnectLoop = Boolean(diagnostics?.codexReconnects?.active && (diagnostics?.codexReconnects?.count ?? 0) >= 2);
  if (probe && probe.severity !== 'ok') {
    hubIssues.push({
      key: 'network',
      tone: probe.severity === 'danger' ? 'danger' : 'warn',
      title: probe.title,
      detail: probe.detail + ' ' + probe.advice,
      actions: (
        <>
          <button className="btn btn--primary btn--xs" onClick={onNetworkRepairCodex} disabled={networkHealthBusy !== null}>
            应用代理并重启 Codex
          </button>
          <button className="btn btn--secondary btn--xs" onClick={onNetworkCleanup} disabled={networkHealthBusy !== null}>
            清理网络残留
          </button>
        </>
      )
    });
  }
  if (reconnectLoop && !(probe && probe.cause === 'codex-reconnect')) {
    hubIssues.push({
      key: 'reconnect',
      tone: 'warn',
      title: 'Codex 反复重连 ' + (diagnostics?.codexReconnects?.count ?? 0) + ' 次',
      detail: diagnostics?.codexReconnects?.lastMessage ?? 'durable 连接尚未恢复',
      actions: (
        <>
          <button className="btn btn--primary btn--xs" onClick={onNetworkRepairCodex} disabled={networkHealthBusy !== null}>
            应用代理并重启 Codex
          </button>
          <button className="btn btn--secondary btn--xs" onClick={onShowDiagnostics}>
            查看报错
          </button>
        </>
      )
    });
  }
  if (diagnostics && diagnostics.codexErrorCount > 0) {
    hubIssues.push({
      key: 'errors',
      tone: 'warn',
      title: 'Codex 报错 ' + diagnostics.codexErrorCount + ' 条',
      ...(diagnostics.codexErrors[0]?.message ? { detail: diagnostics.codexErrors[0].message } : {}),
      actions: (
        <button className="btn btn--secondary btn--xs" onClick={onShowDiagnostics}>
          查看详情
        </button>
      )
    });
  }
  if (reloginAccounts.length > 0) {
    hubIssues.push({
      key: 'relogin',
      tone: 'danger',
      title: '需重新登录 ' + reloginAccounts.length + ' 个账户',
      detail: reloginAccounts.map((account) => accountDisplayName(account)).join('、') + ' 的凭证已失效，已从自动切换候选中剔除。',
      actions: (
        <button className="btn btn--secondary btn--xs" onClick={() => onOpen(reloginAccounts[0].id)}>
          去处理
        </button>
      )
    });
  }
  if (quotaAlert) {
    hubIssues.push({
      key: 'quota',
      tone: 'warn',
      title: '额度预警',
      detail: quotaAlert.detail,
      actions: quotaAlert.backup ? (
        <button className="btn btn--primary btn--xs" onClick={() => onSwitch(quotaAlert.backup as AccountView)}>
          切换到 {accountDisplayName(quotaAlert.backup)}
        </button>
      ) : undefined
    });
  }
  hubTiles.push({
    key: 'issues',
    label: '待处理',
    icon: <AlertTriangle size={15} />,
    value: hubIssues.length + ' 项',
    tone: hubIssues.length ? (hubIssues.some((issue) => issue.tone === 'danger') ? 'danger' : 'warn') : 'ok',
    meta: hubIssues.length ? '见下方列表' : '一切正常'
  });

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

        <StatusHub
          meta={hubMeta}
          tiles={hubTiles}
          issues={hubIssues}
          rechecking={networkBusy || networkHealthLoading}
          onRecheck={() => {
            onCheckNetwork();
            onNetworkRecheck();
          }}
          networkPanel={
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
          }
        />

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
