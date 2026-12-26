import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  CircleGauge,
  CloudDownload,
  Cpu,
  Globe2,
  Layers3,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  TimerReset,
  Wrench,
  Zap
} from 'lucide-react';
import type { AccountView, CodexCapabilities, DiagnosticsSummary, NetworkHealthSnapshot, ResumePoint, VaultSnapshot } from '../types';
import { accountName, causeLabel, cn, formatDateTime, initials, planLabel, quotaWindows, relativeTime } from '../lib';
import { EmptyState, GlowCard, Gauge, Pill, SectionHead } from '../components/Glass';

interface Props {
  snapshot: VaultSnapshot;
  capabilities: CodexCapabilities | null;
  network: NetworkHealthSnapshot | null;
  diagnostics: DiagnosticsSummary | null;
  refreshingAll: boolean;
  repairing: boolean;
  opening: boolean;
  probing: boolean;
  onRefreshAll: () => void;
  onRepair: () => void;
  onOpenCodex: () => void;
  onProbe: () => void;
  onNavigate: (page: 'accounts' | 'network' | 'diagnostics' | 'settings') => void;
  onSelectAccount: (id: string) => void;
  onResume: (point: ResumePoint, action: 'resume' | 'dismiss') => void;
}

function MiniBar({ account }: { account: AccountView }) {
  const primary = account.quota?.primary?.remainingPercent ?? 0;
  const secondary = account.quota?.secondary?.remainingPercent ?? 0;
  return (
    <div className="mini-bars" aria-label="额度剩余">
      <span className={cn('mini-bar', primary <= 15 && 'is-low')}>
        <i style={{ width: `${Math.max(4, primary)}%` }} />
      </span>
      <span className={cn('mini-bar mini-bar--violet', secondary <= 15 && 'is-low')}>
        <i style={{ width: `${Math.max(4, secondary)}%` }} />
      </span>
    </div>
  );
}

function AccountRow({ account, active, onClick }: { account: AccountView; active: boolean; onClick: () => void }) {
  const name = accountName(account);
  return (
    <button type="button" className={cn('account-row', active && 'is-active')} onClick={onClick}>
      <span className="avatar avatar--sm">{initials(name)}</span>
      <span className="account-row__text">
        <strong>{name}</strong>
        <small>{account.email || account.spaceId}</small>
      </span>
      <MiniBar account={account} />
      <span className="account-row__pct">{account.quota?.primary ? Math.round(account.quota.primary.remainingPercent) + '%' : '—'}</span>
      {active ? <Pill tone="ok" dot>当前</Pill> : account.lowQuota ? <Pill tone="warn">低额度</Pill> : null}
    </button>
  );
}

function MetricCard({
  icon,
  label,
  value,
  detail,
  tone = 'default',
  onClick
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  detail: string;
  tone?: 'default' | 'accent' | 'success' | 'warn' | 'danger';
  onClick?: () => void;
}) {
  return (
    <GlowCard tone={tone} interactive className="metric-card" onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined}>
      <div className="metric-card__top">
        <span className="metric-card__icon">{icon}</span>
        <ArrowUpRight size={14} className="metric-card__arrow" />
      </div>
      <strong className="metric-card__value">{value}</strong>
      <span className="metric-card__label">{label}</span>
      <small className="metric-card__detail">{detail}</small>
    </GlowCard>
  );
}

export function OverviewPage({
  snapshot,
  capabilities,
  network,
  diagnostics,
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
  onResume
}: Props) {
  const active = snapshot.accounts.find((a) => a.id === snapshot.activeAccountId) || snapshot.accounts[0];
  const windows = active ? quotaWindows(active) : [];
  const primary = windows[0];
  const secondary = windows[1];
  const networkOk = network?.probe.severity === 'ok';
  const reconnectActive = network?.probe.codex.reconnectActive ?? false;
  const resume = snapshot.resumePoint && snapshot.resumePoint.status === 'pending' ? snapshot.resumePoint : null;
  const errorCount = diagnostics?.codexErrorCount ?? 0;
  const noiseCount = diagnostics?.codexNoiseCount ?? 0;
  const activeCount = snapshot.accounts.filter((a) => a.status === 'ok').length;
  const runtime = snapshot.runtime;
  const proxy = network?.probe.proxy;
  const codexRunning = runtime?.codexProcessRunning ?? false;

  if (!active) {
    return (
      <div className="page">
        <SectionHead eyebrow="FUSION WORKSPACE" title="融合工作台" description="把 Codex 账户、额度、代理链路与诊断收束到一个流体玻璃界面中。" />
        <GlowCard className="onboarding-card">
          <EmptyState
            icon={<Sparkles size={26} />}
            title="从本机 Codex 登录或手动凭据开始"
            description="CodexVault 2.0 由 Rust 内核驱动；数据继续兼容现有 vault.json 与隔离空间，不需要重新导入历史。"
            action={
              <button type="button" className="btn btn--primary" onClick={() => onNavigate('accounts')}>
                添加第一个账户
              </button>
            }
          />
        </GlowCard>
      </div>
    );
  }

  const name = accountName(active);

  return (
    <div className="page page--overview">
      <SectionHead
        eyebrow="FUSION WORKSPACE"
        title="把账户、额度与 Codex 链路收束到一个工作台"
        description={snapshot.meta.loadWarning || '账户凭证、本机登录、代理环境与 durable WebSocket 状态实时融合，不需要在多个工具之间切换。'}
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

      {resume && (
        <GlowCard className="resume-banner" tone="accent">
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
        </GlowCard>
      )}

      <div className="overview-hero-grid">
        <GlowCard className="hero-account" tone="accent" interactive>
          <div className="hero-account__glow" aria-hidden="true" />
          <div className="hero-account__head">
            <div className="hero-account__identity">
              <span className="avatar avatar--lg">{initials(name)}</span>
              <div>
                <span className="eyebrow">ACTIVE ACCOUNT</span>
                <h2>{name}</h2>
                <p>{active.email || '未绑定邮箱'}</p>
              </div>
            </div>
            <div className="hero-account__badges">
              <Pill tone="violet">{planLabel(active.planType)}</Pill>
              <Pill tone={active.status === 'ok' ? 'ok' : active.status === 'reauth' ? 'danger' : 'warn'} dot>
                {active.status === 'ok' ? '凭证在线' : active.status === 'reauth' ? '需重新登录' : '待同步'}
              </Pill>
            </div>
          </div>

          <div className="hero-account__body">
            <div className="hero-gauges">
              {primary ? (
                <Gauge
                  value={primary.remainingPercent}
                  label={primary.label.replace('窗口', '') + '剩余'}
                  sublabel={primary.resetsAt ? relativeTime(primary.resetsAt) + '重置' : '实时额度'}
                  size="lg"
                  tone={primary.remainingPercent <= 15 ? 'amber' : 'cyan'}
                />
              ) : (
                <Gauge value={0} label="等待额度" sublabel="点击刷新" size="lg" tone="cyan" />
              )}
              {secondary ? (
                <Gauge
                  value={secondary.remainingPercent}
                  label={secondary.label.replace('窗口', '') + '剩余'}
                  sublabel={secondary.resetsAt ? relativeTime(secondary.resetsAt) + '重置' : '周期额度'}
                  size="md"
                  tone={secondary.remainingPercent <= 15 ? 'amber' : 'violet'}
                />
              ) : null}
            </div>

            <div className="hero-account__side">
              <div className="hero-fact">
                <span className="hero-fact__label">当前账户状态</span>
                <strong>{runtime?.authMatchesActive ? '本机登录一致' : '本机登录待同步'}</strong>
                <small>{runtime?.tokenUsable ? '访问令牌可用' : '令牌需要刷新或重新登录'} · {active.lastSyncedAt ? relativeTime(active.lastSyncedAt) + '同步' : '尚未同步'}</small>
              </div>
              <div className="hero-fact">
                <span className="hero-fact__label">隔离空间</span>
                <strong className="mono">{active.spaceId}</strong>
                <small>凭证与缓存独立加密 · {active.hasRefreshToken ? '支持静默续期' : '无刷新令牌'}</small>
              </div>
              <div className="hero-actions">
                <button type="button" className="btn btn--glass btn--sm" onClick={() => onSelectAccount(active.id)}>
                  <Layers3 size={14} />
                  查看账户空间
                </button>
                <button type="button" className="btn btn--glass btn--sm" onClick={() => onNavigate('accounts')}>
                  <RotateCcw size={14} />
                  管理全部账户
                </button>
              </div>
            </div>
          </div>
        </GlowCard>

        <GlowCard className={cn('signal-card', networkOk ? 'is-ok' : reconnectActive ? 'is-warn' : 'is-danger')} interactive>
          <div className="signal-card__visual">
            <div className="signal-orb">
              <span className="signal-orb__ring signal-orb__ring--one" />
              <span className="signal-orb__ring signal-orb__ring--two" />
              <span className="signal-orb__ring signal-orb__ring--three" />
              <span className="signal-orb__core">
                {networkOk ? <ShieldCheck size={26} /> : reconnectActive ? <RotateCcw size={26} /> : <Globe2 size={26} />}
              </span>
            </div>
          </div>
          <div className="signal-card__content">
            <span className="eyebrow">CODEX NETWORK FUSION</span>
            <h3>{network?.probe.title || (probing ? '正在探测代理链路…' : '尚未探测网络')}</h3>
            <p>{network?.probe.detail || '读取系统代理、探测 Codex 后端，并检查 durable WebSocket 所需的环境注入。'}</p>
            <div className="signal-card__pills">
              <Pill tone={proxy?.listening ? 'ok' : 'warn'} dot>
                {proxy?.configured ? proxy.url || '系统代理' : '未配置代理'}
              </Pill>
              <Pill tone={capabilities?.envProxyRequired ? 'info' : 'neutral'}>
                {capabilities?.envProxyRequired ? 'WS 环境注入已启用' : '原生系统代理'}
              </Pill>
              <Pill tone={codexRunning ? 'ok' : 'neutral'} dot>
                {codexRunning ? 'Codex 运行中' : 'Codex 未运行'}
              </Pill>
            </div>
            <button type="button" className="signal-card__link" onClick={() => onNavigate('network')}>
              查看融合网络链路 <ArrowUpRight size={14} />
            </button>
          </div>
        </GlowCard>
      </div>

      <div className="metric-grid">
        <MetricCard
          icon={<Zap size={17} />}
          label="在线账户"
          value={`${activeCount}/${snapshot.accounts.length}`}
          detail={snapshot.accounts.length ? `最近同步 ${relativeTime(active.lastSyncedAt)}` : '还没有账户'}
          tone="accent"
          onClick={() => onNavigate('accounts')}
        />
        <MetricCard
          icon={<Cpu size={17} />}
          label="Codex 进程"
          value={codexRunning ? '运行中' : '未运行'}
          detail={runtime?.processNames?.length ? runtime.processNames.join(' · ') : '等待启动 Codex'}
          tone={codexRunning ? 'success' : 'default'}
          onClick={codexRunning ? undefined : onOpenCodex}
        />
        <MetricCard
          icon={<CircleGauge size={17} />}
          label="代理链路"
          value={networkOk ? '健康' : reconnectActive ? 'Codex 重连' : proxy?.configured ? causeLabel(network?.probe.cause || '') : '未配置'}
          detail={network?.probe.viaProxy.latencyMs ? `经代理 ${network.probe.viaProxy.latencyMs} ms` : network?.probe.advice || '点击进行分层探测'}
          tone={networkOk ? 'success' : reconnectActive ? 'warn' : 'default'}
          onClick={() => onNavigate('network')}
        />
        <MetricCard
          icon={<CheckCircle2 size={17} />}
          label="诊断异常"
          value={`${errorCount} 条`}
          detail={`${noiseCount} 条噪声已折叠 · ${diagnostics?.codexReconnects?.count ?? 0} 次重连`}
          tone={errorCount > 0 ? 'warn' : 'success'}
          onClick={() => onNavigate('diagnostics')}
        />
      </div>

      <div className="overview-lower-grid">
        <GlowCard className="panel accounts-panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">ACCOUNT CONSTELLATION</span>
              <h3>账户星图</h3>
            </div>
            <button type="button" className="text-link" onClick={() => onNavigate('accounts')}>
              全部账户 <ArrowUpRight size={13} />
            </button>
          </div>
          <div className="account-list">
            {snapshot.accounts.map((account) => (
              <AccountRow key={account.id} account={account} active={account.id === snapshot.activeAccountId} onClick={() => onSelectAccount(account.id)} />
            ))}
          </div>
          <div className="panel__foot">
            <span>
              <ShieldCheck size={14} /> Rust 内核兼容 v1 vault.json，隔离空间与历史记录保持不变
            </span>
            <button type="button" className="text-link" onClick={() => onNavigate('settings')}>
              打开设置
            </button>
          </div>
        </GlowCard>

        <GlowCard className="panel pipeline-panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">DURABLE WEBSOCKET PIPELINE</span>
              <h3>Codex 深度适配链路</h3>
            </div>
            <Pill tone={capabilities?.envProxyRequired ? 'info' : 'neutral'}>
              {capabilities?.detected ? (capabilities.version || '已识别') : '待识别'}
            </Pill>
          </div>
          <div className="pipeline-steps">
            <div className="pipeline-step is-done">
              <span className="pipeline-step__dot" />
              <div>
                <strong>Rust 核心 · 原生系统代理</strong>
                <small>WinHTTP / ProxyEnable / ProxyOverride</small>
              </div>
              <Pill tone={capabilities?.nativeSystemProxy ? 'ok' : 'neutral'}>{capabilities?.nativeSystemProxy ? '已支持' : '未检测'}</Pill>
            </div>
            <div className="pipeline-connector" />
            <div className={cn('pipeline-step', capabilities?.envProxyRequired && 'is-done')}>
              <span className="pipeline-step__dot" />
              <div>
                <strong>Electron durable WebSocket</strong>
                <small>NODE_USE_ENV_PROXY=1 + HTTPS_PROXY / HTTP_PROXY</small>
              </div>
              <Pill tone={capabilities?.envProxyRequired ? 'ok' : 'neutral'}>{capabilities?.envProxyRequired ? '自动注入' : '无需注入'}</Pill>
            </div>
            <div className="pipeline-connector" />
            <div className={cn('pipeline-step', network?.userEnv.applied && 'is-done')}>
              <span className="pipeline-step__dot" />
              <div>
                <strong>用户级代理同步</strong>
                <small>Start Menu / Store 入口启动同样继承代理</small>
              </div>
              <Pill tone={network?.userEnv.applied ? 'ok' : 'warn'}>{network?.userEnv.applied ? '已同步' : '待同步'}</Pill>
            </div>
          </div>
          <div className="pipeline-panel__actions">
            <button type="button" className="btn btn--glass btn--sm" onClick={onOpenCodex} disabled={opening}>
              <Zap size={14} />
              {opening ? '打开中…' : '打开 Codex'}
            </button>
            <button type="button" className="btn btn--glass btn--sm" onClick={() => onNavigate('diagnostics')}>
              <CloudDownload size={14} />
              查看诊断
            </button>
          </div>
          {diagnostics?.codexReconnects?.lastAt ? (
            <div className="pipeline-last">
              <Activity size={13} />
              最近重连记录：{formatDateTime(diagnostics.codexReconnects.lastAt)} · {diagnostics.codexReconnects.lastMessage || '无附加消息'}
            </div>
          ) : (
            <div className="pipeline-last is-ok">
              <CheckCircle2 size={13} />
              未发现活动重连循环
            </div>
          )}
        </GlowCard>
      </div>
    </div>
  );
}