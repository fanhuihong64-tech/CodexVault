import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  ChevronRight,
  RefreshCw,
  Sparkles,
  TimerReset,
  Wrench
} from 'lucide-react';
import type {
  AccountView,
  CodexCapabilities,
  DiagnosticsSummary,
  MonitorAccountStatus,
  MonitorStatus,
  NetworkHealthSnapshot,
  QuotaHistory,
  QuotaWindow,
  ResumePoint,
  VaultSnapshot
} from '../types';
import { accountName, causeLabel, cn, initials, planLabel, quotaWindows, relativeTime } from '../lib';
import { EmptyState, SectionHead } from '../components/Glass';
import { QuotaTrend, countdownMs, formatCountdown, refreshDueText, useDelta } from '../components/Live';
import { tauri } from '../api';

interface Props {
  snapshot: VaultSnapshot;
  capabilities: CodexCapabilities | null;
  network: NetworkHealthSnapshot | null;
  diagnostics: DiagnosticsSummary | null;
  monitor: MonitorStatus | null;
  clock: number;
  refreshingAll: boolean;
  repairing: boolean;
  opening: boolean;
  probing: boolean;
  onRefreshAll: () => void;
  onRepair: () => void;
  onOpenCodex: () => void;
  onProbe: () => void;
  onNavigate: (page: 'fusion' | 'accounts' | 'network' | 'diagnostics' | 'settings') => void;
  onSelectAccount: (id: string) => void;
  onSwitchAccount: (id: string) => void;
  onResume: (point: ResumePoint, action: 'resume' | 'dismiss') => void;
}

type Tone = 'ok' | 'warn' | 'danger' | 'idle';

function QuotaMeter({
  quota,
  delta,
  now,
  threshold,
  tone
}: {
  quota: QuotaWindow;
  delta: { delta: number; key: number };
  now: number;
  threshold: number;
  tone: 'a' | 'b';
}) {
  const remaining = Math.max(0, Math.min(100, quota.remainingPercent));
  const resetsAt = quota.resetsAt ? new Date(quota.resetsAt).getTime() : Number.NaN;
  const left = Number.isFinite(resetsAt) ? resetsAt - now : Number.NaN;
  const low = remaining <= threshold;
  return (
    <div className={cn('ov-meter', `ov-meter--${tone}`, low && 'is-low')}>
      <div className="ov-meter__top">
        <span className="ov-meter__label">{quota.label}</span>
        {delta.key ? (
          <span key={delta.key} className={cn('ov-meter__delta', delta.delta < 0 ? 'is-down' : 'is-up')}>
            {delta.delta > 0 ? '+' : ''}
            {Math.round(delta.delta)}%
          </span>
        ) : null}
        <strong className="ov-meter__value">
          {Math.round(remaining)}
          <small>%</small>
        </strong>
      </div>
      <div
        className="ov-meter__track"
        role="progressbar"
        aria-valuenow={Math.round(remaining)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${quota.label} 剩余 ${Math.round(remaining)}%`}
      >
        <i style={{ width: `${Math.max(2, remaining)}%` }} />
        {threshold > 0 ? (
          <span className="ov-meter__threshold" style={{ left: `${Math.min(100, threshold)}%` }} title={`低额度阈值 ${Math.round(threshold)}%`} />
        ) : null}
      </div>
      <div className="ov-meter__foot">
        <span>已用 {Math.round(quota.usedPercent ?? 100 - remaining)}%</span>
        <span>{Number.isFinite(left) ? `${formatCountdown(left)}后重置` : '重置时间未知'}</span>
      </div>
    </div>
  );
}

function StatusRow({
  label,
  value,
  detail,
  tone,
  onClick
}: {
  label: string;
  value: string;
  detail?: string;
  tone: Tone;
  onClick?: () => void;
}) {
  const content = (
    <>
      <i className={cn('ov-status-row__dot', `is-${tone}`)} />
      <strong className="ov-status-row__label">{label}</strong>
      <small className="ov-status-row__detail">{detail || ''}</small>
      <em className="ov-status-row__value">{value}</em>
    </>
  );
  return onClick ? (
    <li>
      <button type="button" className="ov-status-row" onClick={onClick}>
        {content}
      </button>
    </li>
  ) : (
    <li className="ov-status-row">{content}</li>
  );
}

function AccountRow({
  account,
  active,
  lane,
  now,
  onSelect,
  onSwitch
}: {
  account: AccountView;
  active: boolean;
  lane: MonitorAccountStatus | null;
  now: number;
  onSelect: () => void;
  onSwitch: () => void;
}) {
  const name = accountName(account);
  const isApi = account.authMode === 'api_key';
  const primary = account.quota?.primary;
  const secondary = account.quota?.secondary;
  const remaining = lane?.nextRefreshAt ? countdownMs(lane.nextRefreshAt, now) : Number.NaN;
  const status: { label: string; tone: Tone } = account.needsRelogin
    ? { label: '需重登', tone: 'danger' }
    : account.lowQuota
      ? { label: '低额度', tone: 'warn' }
      : account.status === 'ok'
        ? { label: '凭证在线', tone: 'ok' }
        : { label: '待同步', tone: 'idle' };

  const renderQuota = (quota: QuotaWindow | undefined) => {
    if (isApi) return <span className="ov-muted">API Key</span>;
    if (!quota) return <span className="ov-muted">—</span>;
    const value = Math.max(0, Math.min(100, quota.remainingPercent));
    const low = value <= 15;
    return (
      <>
        <span className="ov-mini-track" aria-hidden="true">
          <i className={cn(low && 'is-low')} style={{ width: `${Math.max(3, value)}%` }} />
        </span>
        <span className="ov-mini-value">{Math.round(value)}%</span>
      </>
    );
  };

  return (
    <tr className={cn(active && 'is-active')}>
      <td>
        <button type="button" className="ov-acc" onClick={onSelect}>
          <span className="avatar avatar--sm">{initials(name)}</span>
          <span className="ov-acc__text">
            <strong>
              {name}
              {active ? <span className="ov-acc__current">当前</span> : null}
            </strong>
            <span>{account.email || account.spaceId}</span>
          </span>
        </button>
      </td>
      <td className="ov-td-quota">
        <span className="ov-quota-cell">{renderQuota(primary)}</span>
      </td>
      <td className="ov-td-quota">
        <span className="ov-quota-cell">{renderQuota(secondary)}</span>
      </td>
      <td>
        <span className="ov-state">
          <i className={cn('ov-status-row__dot', `is-${status.tone}`)} />
          {status.label}
        </span>
      </td>
      <td className="ov-td-next">{lane?.inFlight ? '同步中' : Number.isFinite(remaining) ? formatCountdown(remaining) : '—'}</td>
      <td className="ov-td-act">
        <button type="button" className="text-link" onClick={onSelect}>
          详情
        </button>
        {active ? null : (
          <button type="button" className="text-link" onClick={onSwitch} disabled={account.needsRelogin || isApi}>
            切换
          </button>
        )}
      </td>
    </tr>
  );
}

export function OverviewPage({
  snapshot,
  capabilities,
  network,
  diagnostics,
  monitor,
  clock,
  refreshingAll,
  repairing,
  opening,
  probing,
  onRefreshAll,
  onRepair,
  onOpenCodex,
  onProbe,
  onNavigate,
  onSelectAccount,
  onSwitchAccount,
  onResume
}: Props) {
  const active = snapshot.accounts.find((a) => a.id === snapshot.activeAccountId) || snapshot.accounts[0];
  const windows = active ? quotaWindows(active) : [];
  const primary = windows[0];
  const secondary = windows[1];
  const activeLane = monitor?.accounts.find((a) => a.id === active?.id) || null;
  const primaryDelta = useDelta(primary?.remainingPercent);
  const secondaryDelta = useDelta(secondary?.remainingPercent);
  const monitorBusy = monitor?.running ?? false;
  const [history, setHistory] = useState<QuotaHistory | null>(null);
  const activeId = active?.id;
  const activeSyncedAt = active?.lastSyncedAt;

  useEffect(() => {
    if (!activeId) {
      setHistory(null);
      return;
    }
    let cancelled = false;
    void tauri
      .quotaHistory(activeId)
      .then((value) => {
        if (!cancelled) setHistory(value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeId, activeSyncedAt]);

  if (!active) {
    return (
      <div className="page">
        <SectionHead eyebrow="FUSION WORKSPACE" title="融合工作台" description="把 Codex 账户、额度、代理链路与诊断收束到一个统一工作台。" />
        <div className="glass-card onboarding-card">
          <EmptyState
            icon={<Sparkles size={26} />}
            title="从本机 Codex 登录或手动凭据开始"
            description="CodexVault 2.1 由 Rust 内核驱动；数据继续兼容现有 vault.json 与隔离空间，不需要重新导入历史。"
            action={
              <button type="button" className="btn btn--primary" onClick={() => onNavigate('accounts')}>
                添加第一个账户
              </button>
            }
          />
        </div>
      </div>
    );
  }

  const name = accountName(active);
  const lowThreshold = snapshot.settings.lowQuotaThreshold;
  const guardThreshold = snapshot.settings.autoSwitchThreshold;
  const lowestRemaining = windows.length ? Math.min(...windows.map((w) => w.remainingPercent)) : null;
  const guardLow = lowestRemaining !== null && lowestRemaining <= guardThreshold;
  const best = snapshot.accounts
    .filter((account) => account.id !== active.id && account.authMode === 'oauth' && account.status === 'ok' && !account.needsRelogin && account.quota && !account.quota.limitReached)
    .map((account) => {
      const values = quotaWindows(account).map((w) => w.remainingPercent);
      return { account, lowest: values.length ? Math.min(...values) : Number.NaN };
    })
    .filter((candidate) => Number.isFinite(candidate.lowest) && candidate.lowest > guardThreshold)
    .sort((left, right) => right.lowest - left.lowest)[0];

  const nextRefreshLabel = activeLane?.nextRefreshAt
    ? refreshDueText(activeLane.nextRefreshAt, clock)
    : activeLane?.live
      ? `${monitor?.liveIntervalSecs ?? 60}s 快车道`
      : monitor?.enabled
        ? `每 ${monitor.intervalSecs ? Math.round(monitor.intervalSecs / 60) : Math.round((monitor.liveIntervalSecs || 60) / 60)} 分钟`
        : '手动刷新';
  const laneRemaining = activeLane?.nextRefreshAt ? countdownMs(activeLane.nextRefreshAt, clock) : Number.NaN;
  const laneIntervalMs = Math.max(1, activeLane?.intervalSecs ?? monitor?.liveIntervalSecs ?? 60) * 1000;
  const refreshPercent = Number.isFinite(laneRemaining) ? Math.max(0, Math.min(100, (laneRemaining / laneIntervalMs) * 100)) : 0;

  const runtime = snapshot.runtime;
  const proxy = network?.probe.proxy;
  const networkOk = network?.probe.severity === 'ok';
  const reconnectActive = network?.probe.codex.reconnectActive ?? false;
  const codexRunning = runtime?.codexProcessRunning ?? false;
  const errorCount = diagnostics?.codexErrorCount ?? 0;
  const noiseCount = diagnostics?.codexNoiseCount ?? 0;
  const resume = snapshot.resumePoint && snapshot.resumePoint.status === 'pending' ? snapshot.resumePoint : null;

  const oauthAccounts = snapshot.accounts.filter((a) => a.authMode === 'oauth');
  const healthyCount = oauthAccounts.filter((a) => a.status === 'ok' && !a.lowQuota && !a.needsRelogin).length;
  const lowCount = oauthAccounts.filter((a) => a.lowQuota && !a.needsRelogin).length;
  const reauthCount = oauthAccounts.filter((a) => a.needsRelogin).length;

  const activeStatusTone: 'ok' | 'warn' | 'danger' = active.status === 'ok' ? 'ok' : active.status === 'reauth' ? 'danger' : 'warn';
  const overallTone: 'ok' | 'warn' = networkOk && errorCount === 0 ? 'ok' : 'warn';

  const proxyTone: Tone = networkOk ? 'ok' : reconnectActive ? 'warn' : proxy?.configured ? 'idle' : 'warn';
  const proxyValue = networkOk ? '健康' : reconnectActive ? 'Codex 重连' : proxy?.configured ? causeLabel(network?.probe.cause || '') : '未配置';
  const proxyDetail = proxy?.configured
    ? `${proxy.url}${network?.probe.viaProxy.latencyMs ? ` · ${network.probe.viaProxy.latencyMs} ms` : ''}`
    : network?.probe.advice || '未检测到系统代理';

  const primaryLabel = primary?.label || '5 小时窗口';
  const secondaryLabel = secondary?.label || '每周窗口';

  return (
    <div className="page page--overview">
      <SectionHead
        eyebrow="FUSION WORKSPACE"
        title="融合总览"
        description={snapshot.meta.loadWarning || '账户凭证、本机登录、额度、代理环境与 Codex 状态'}
        actions={
          <>
            <button type="button" className="btn btn--ghost" onClick={onProbe} disabled={probing}>
              <Activity size={15} className={cn(probing && 'spin')} />
              {probing ? '探测中…' : '重新探测'}
            </button>
            <button type="button" className="btn btn--ghost" onClick={onRefreshAll} disabled={refreshingAll}>
              <RefreshCw size={15} className={cn(refreshingAll && 'spin')} />
              {refreshingAll ? '刷新中…' : '刷新全部额度'}
            </button>
            <button type="button" className="btn btn--primary" onClick={onRepair} disabled={repairing}>
              <Wrench size={15} />
              {repairing ? '修复中…' : '应用代理并重启 Codex'}
            </button>
          </>
        }
      />

      {resume ? (
        <div className="glass-card resume-banner">
          <div className="resume-banner__icon">
            <TimerReset size={19} />
          </div>
          <div className="resume-banner__text">
            <strong>检测到未完成的切换任务：{resume.task.title || '继续上次 Codex 会话'}</strong>
            <span>
              {resume.fromAccountName || '原账户'} → {resume.toAccountName} · {relativeTime(resume.createdAt)}
              {resume.task.cwd ? ' · ' + resume.task.cwd : ''}
            </span>
          </div>
          <div className="resume-banner__actions">
            <button type="button" className="btn btn--primary btn--sm" onClick={() => onResume(resume, 'resume')}>
              复制续接指令
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => onResume(resume, 'dismiss')}>
              忽略
            </button>
          </div>
        </div>
      ) : null}

      <section className="ov-hero" aria-label="当前账户与额度">
        <div className="ov-who">
          <span className="avatar avatar--lg">{initials(name)}</span>
          <div className="ov-who__text">
            <strong className="ov-name">{name}</strong>
            <p className="ov-email">{active.email || '未绑定邮箱'}</p>
            <p className="ov-meta">
              <span>{planLabel(active.planType)}</span>
              <span className="ov-meta__sep">·</span>
              <i className={cn('ov-status-row__dot', `is-${activeStatusTone}`)} />
              <span>{active.status === 'ok' ? '凭证在线' : active.status === 'reauth' ? '需重新登录' : '待同步'}</span>
              <span className="ov-meta__sep">·</span>
              <span>本机登录{runtime?.authMatchesActive ? '一致' : '待同步'}</span>
            </p>
            <div className="ov-who__actions">
              <button type="button" className="text-link" onClick={() => onSelectAccount(active.id)}>
                账户空间
              </button>
              <button type="button" className="text-link" onClick={() => onNavigate('accounts')}>
                管理账户
              </button>
            </div>
          </div>
        </div>
        <div className="ov-meters">
          {primary ? (
            <QuotaMeter quota={primary} delta={primaryDelta} now={clock} threshold={lowThreshold} tone="a" />
          ) : (
            <div className="ov-meter-empty">主窗口额度尚未同步，点击右上角「刷新全部额度」。</div>
          )}
          {secondary ? (
            <QuotaMeter quota={secondary} delta={secondaryDelta} now={clock} threshold={lowThreshold} tone="b" />
          ) : null}
        </div>
      </section>

      <section className="ov-section" aria-label="全部账户">
        <div className="ov-section__head">
          <h2>全部账户</h2>
          <span>
            {snapshot.accounts.length} 个账户 · 健康 {healthyCount} · 低额度 {lowCount} · 需重登 {reauthCount}
          </span>
          <button type="button" className="text-link" onClick={() => onNavigate('accounts')}>
            账户空间 <ArrowUpRight size={13} />
          </button>
        </div>
        <table className="ov-table">
          <thead>
            <tr>
              <th>账户</th>
              <th>{primaryLabel}</th>
              <th>{secondaryLabel}</th>
              <th>状态</th>
              <th>下次刷新</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {snapshot.accounts.map((account) => (
              <AccountRow
                key={account.id}
                account={account}
                active={account.id === snapshot.activeAccountId}
                lane={monitor?.accounts.find((item) => item.id === account.id) || null}
                now={clock}
                onSelect={() => onSelectAccount(account.id)}
                onSwitch={() => onSwitchAccount(account.id)}
              />
            ))}
          </tbody>
        </table>
      </section>

      <section className="ov-bottom" aria-label="走势与运行状态">
        <div className="ov-trend">
          <div className="ov-section__head">
            <h2>额度走势</h2>
            <span>{history?.points.length ? `近 ${history.points.length} 次刷新` : '刷新后开始记录'}</span>
            <button type="button" className="text-link" onClick={() => onNavigate('fusion')}>
              融合分析 <ArrowUpRight size={13} />
            </button>
          </div>
          <QuotaTrend history={history} primaryLabel={primaryLabel} secondaryLabel={secondaryLabel} />
        </div>

        <div className="ov-status">
          <div className="ov-section__head">
            <h2>运行状态</h2>
            <span>{overallTone === 'ok' ? '运行正常' : '需要关注'}</span>
          </div>
          <ul className="ov-status-list">
            <StatusRow
              label="Codex 进程"
              value={codexRunning ? '运行中' : '未运行'}
              detail={runtime?.processNames?.length ? runtime.processNames.join(' · ') : codexRunning ? '已检测到进程' : '点击启动 Codex'}
              tone={codexRunning ? 'ok' : 'idle'}
              onClick={codexRunning ? undefined : onOpenCodex}
            />
            <StatusRow
              label="代理链路"
              value={proxyValue}
              detail={proxyDetail}
              tone={proxyTone}
              onClick={() => onNavigate('network')}
            />
            <StatusRow
              label="适配链路"
              value={capabilities?.detected ? (capabilities.envProxyRequired ? '自动注入' : '原生代理') : '待识别'}
              detail={capabilities?.detected ? capabilities.version || '已识别 Codex' : '未识别 Codex 安装'}
              tone={capabilities?.detected ? 'ok' : 'idle'}
              onClick={() => onNavigate('network')}
            />
            <StatusRow
              label="诊断异常"
              value={errorCount ? `${errorCount} 条` : '无异常'}
              detail={`${noiseCount} 条噪声已折叠`}
              tone={errorCount ? 'warn' : 'ok'}
              onClick={() => onNavigate('diagnostics')}
            />
            <StatusRow
              label="实时监测"
              value={!monitor?.enabled ? '已暂停' : monitorBusy ? '同步中' : '实时运行'}
              detail={`下次刷新 ${nextRefreshLabel} · 刷新耗时 ${monitor?.lastRefreshDurationMs != null ? `${monitor.lastRefreshDurationMs} ms` : '—'}`}
              tone={!monitor?.enabled ? 'idle' : monitorBusy ? 'warn' : 'ok'}
            />
          </ul>
          <div className="ov-monitor-track" aria-hidden="true">
            <i style={{ width: `${refreshPercent}%` }} />
          </div>
          <div className="ov-guard">
            <span>额度守护</span>
            <span>
              最低剩余 <b className={cn(guardLow && 'is-warn')}>{lowestRemaining != null ? `${Math.round(lowestRemaining)}%` : '—'}</b>
            </span>
            <span>
              阈值 <b>{Math.round(guardThreshold)}%</b>
            </span>
            <span>{snapshot.settings.autoSwitchOnLowQuota ? '自动切换' : '仅提醒'}</span>
            {best ? (
              <span className="ov-guard__best">
                最佳备用 <b>{accountName(best.account)}</b> {Math.round(best.lowest)}%
                <button type="button" className="text-link" onClick={() => onSwitchAccount(best.account.id)}>
                  切换
                </button>
              </span>
            ) : (
              <span className="ov-guard__best">暂无可切换的健康备用账户</span>
            )}
          </div>
        </div>
      </section>

      <p className="ov-source">
        <span>数据来源：本地 vault + Codex rollout 缓存</span>
        <span>最近同步 {active.lastSyncedAt ? relativeTime(active.lastSyncedAt) : '—'}</span>
      </p>
    </div>
  );
}
