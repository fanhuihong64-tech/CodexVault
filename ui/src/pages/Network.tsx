import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CircleSlash2,
  Clock3,
  Cpu,
  DatabaseZap,
  Globe2,
  History,
  Network,
  PlugZap,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  TerminalSquare,
  Wrench,
  XCircle
} from 'lucide-react';
import type { CodexCapabilities, NetworkHealthSnapshot, VaultSnapshot } from '../types';
import { causeLabel, cn, formatDateTime, relativeTime } from '../lib';
import { GlowCard, Pill, SectionHead } from '../components/Glass';

interface Props {
  network: NetworkHealthSnapshot | null;
  capabilities: CodexCapabilities | null;
  snapshot: VaultSnapshot;
  probing: boolean;
  repairing: boolean;
  refreshingCaps: boolean;
  onProbe: () => void;
  onRepair: () => void;
  onRefreshCaps: () => void;
  onClearHistory: () => void;
}

function StepRow({
  index,
  label,
  detail,
  state,
  tone
}: {
  index: string;
  label: string;
  detail: string;
  state: 'pass' | 'warn' | 'fail' | 'idle';
  tone?: 'info';
}) {
  const icon = state === 'pass' ? <CheckCircle2 size={17} /> : state === 'fail' ? <XCircle size={17} /> : state === 'warn' ? <AlertTriangle size={17} /> : <CircleSlash2 size={17} />;
  return (
    <div className={cn('route-step', `route-step--${state}`, tone === 'info' && 'route-step--info')}>
      <span className="route-step__index mono">{index}</span>
      <span className="route-step__icon">{icon}</span>
      <div className="route-step__text">
        <strong>{label}</strong>
        <small>{detail}</small>
      </div>
    </div>
  );
}

function InfoRow({ label, value, mono, tone }: { label: string; value: string; mono?: boolean; tone?: 'ok' | 'warn' | 'danger' }) {
  return (
    <div className="info-row">
      <span>{label}</span>
      <strong className={cn(mono && 'mono', tone === 'ok' && 'is-ok', tone === 'warn' && 'is-warn', tone === 'danger' && 'is-danger')}>{value}</strong>
    </div>
  );
}

export function NetworkPage({ network, capabilities, snapshot, probing, repairing, refreshingCaps, onProbe, onRepair, onRefreshCaps, onClearHistory }: Props) {
  const probe = network?.probe;
  const proxy = probe?.proxy;
  const ok = probe?.severity === 'ok';
  const caps = network?.codex?.capabilities || capabilities;
  const history = network?.history;
  const buckets = history?.buckets || [];
  const maxBucket = Math.max(1, ...buckets.map((b) => b.ok + b.warn + b.danger));
  const userEnv = network?.userEnv;

  const proxyState: 'pass' | 'warn' | 'fail' | 'idle' = !proxy?.configured ? 'idle' : proxy.listening ? 'pass' : 'fail';
  const dnsState: 'pass' | 'warn' | 'fail' | 'idle' = probe ? (probe.dns.ok ? 'pass' : 'fail') : 'idle';
  const viaState: 'pass' | 'warn' | 'fail' | 'idle' = !proxy?.configured ? 'idle' : probe?.viaProxy.ok ? 'pass' : 'fail';
  const wsState: 'pass' | 'warn' | 'fail' | 'idle' = !probe ? 'idle' : probe.codex.reconnectActive ? 'fail' : probe.codex.running ? 'pass' : 'idle';

  return (
    <div className="page page--network">
      <SectionHead
        eyebrow="NETWORK FUSION"
        title="Codex 深度网络适配"
        description="分层识别本地代理开关、系统代理、Codex 后端与 Electron durable WebSocket，自动保持用户级代理环境与系统代理一致。"
        actions={
          <>
            <button type="button" className="btn btn--ghost" onClick={onProbe} disabled={probing}>
              <Activity size={15} className={cn(probing && 'spin')} />
              {probing ? '探测中…' : '分层探测'}
            </button>
            <button type="button" className="btn btn--primary" onClick={onRepair} disabled={repairing}>
              <Wrench size={15} />
              {repairing ? '修复中…' : '应用代理并重启 Codex'}
            </button>
          </>
        }
      />

      <div className="network-hero-grid">
        <GlowCard className={cn('network-status-card', ok ? 'is-ok' : probe?.severity === 'warn' ? 'is-warn' : 'is-danger')} tone={ok ? 'success' : probe ? 'warn' : 'default'} interactive>
          <div className="network-status-card__head">
            <div className="network-status-card__icon">
              {ok ? <ShieldCheck size={30} /> : probe ? <AlertTriangle size={30} /> : <Globe2 size={30} />}
            </div>
            <div>
              <span className="eyebrow">LIVE ATTRIBUTION</span>
              <h2>{probe?.title || '尚未探测网络'}</h2>
              <p>{probe?.detail || '点击「分层探测」检查系统代理、Codex 后端与 durable WebSocket。'}</p>
            </div>
          </div>
          <div className="network-status-card__pills">
            <Pill tone={ok ? 'ok' : probe?.severity === 'warn' ? 'warn' : 'danger'} dot>
              {probe ? causeLabel(probe.cause) : '待探测'}
            </Pill>
            <Pill tone={proxy?.listening ? 'ok' : proxy?.configured ? 'danger' : 'neutral'} dot>
              {proxy?.configured ? proxy.url || '系统代理' : '未配置系统代理'}
            </Pill>
            {probe?.viaProxy.latencyMs ? <Pill tone="info">{probe.viaProxy.latencyMs} ms</Pill> : null}
            {probe?.checkedAt ? <Pill tone="neutral">{relativeTime(probe.checkedAt)}</Pill> : null}
          </div>
          <div className="network-advice">
            <span>建议</span>
            <p>{probe?.advice || '启动本地代理并保持系统代理开启，CodexVault 会自动同步注入环境。'}</p>
          </div>
          <div className="network-timeline">
            <div className="network-timeline__head">
              <span>近 {history?.windowMinutes ?? 60} 分钟链路健康</span>
              <span className="mono">
                {history ? `${history.total} 次探测 · ${Math.round((history.okRate || 0) * 100)}% 正常` : '等待探测'}
              </span>
            </div>
            <div className="network-timeline__bars" role="img" aria-label="近 60 分钟链路健康时间轴">
              {buckets.map((bucket) => {
                const total = bucket.ok + bucket.warn + bucket.danger;
                const segments = [
                  { key: 'ok', value: bucket.ok },
                  { key: 'warn', value: bucket.warn },
                  { key: 'danger', value: bucket.danger }
                ];
                return (
                  <span
                    key={bucket.start}
                    className={cn('network-bucket', total === 0 && 'is-empty')}
                    title={`${formatDateTime(bucket.start)} · 正常 ${bucket.ok} / 警告 ${bucket.warn} / 异常 ${bucket.danger}`}
                  >
                    {segments.map((segment) =>
                      segment.value > 0 ? (
                        <i
                          key={segment.key}
                          className={`is-${segment.key}`}
                          style={{ height: `${Math.max(8, (segment.value / maxBucket) * 90)}%` }}
                        />
                      ) : null
                    )}
                    {total === 0 ? <i className="is-idle" /> : null}
                  </span>
                );
              })}
            </div>
            <div className="network-timeline__axis">
              <span>-{history?.windowMinutes ?? 60} 分钟</span>
              <span className="network-timeline__legend">
                <em className="is-ok">正常</em>
                <em className="is-warn">警告</em>
                <em className="is-danger">异常</em>
              </span>
              <span>现在</span>
            </div>
          </div>
          <div className="network-status-card__foot">
            <span className="mono">{probe?.target || 'https://codex-cloud-backend.chatgpt.com/'}</span>
            <button type="button" className="btn btn--glass btn--sm" onClick={onProbe} disabled={probing}>
              <RefreshCw size={13} className={cn(probing && 'spin')} /> 重新探测
            </button>
          </div>
        </GlowCard>

        <GlowCard className="route-card">
          <div className="panel__head">
            <div>
              <span className="eyebrow">LAYERED ROUTE</span>
              <h3><Network size={16} /> 四层链路</h3>
            </div>
            <Pill tone={ok ? 'ok' : 'neutral'}>{ok ? '全链路通过' : '等待探测'}</Pill>
          </div>
          <div className="route-steps">
            <StepRow
              index="01"
              label="本地代理与系统代理"
              detail={proxy?.configured ? `${proxy.source === 'windows' ? 'Windows 系统代理' : proxy.source === 'env' ? '环境变量' : '覆盖'} · ${proxy.url}${proxy.listening ? ' · 端口监听中' : ' · 端口未监听'}` : '未检测到系统 HTTP(S) 代理'}
              state={proxyState}
            />
            <div className="route-line" />
            <StepRow
              index="02"
              label="DNS 解析"
              detail={probe ? (probe.dns.ok ? (probe.dns.addresses?.slice(0, 2).join(' · ') || '解析成功') : probe.dns.error || '解析失败') : '等待探测'}
              state={dnsState}
            />
            <div className="route-line" />
            <StepRow
              index="03"
              label="经代理访问 Codex 后端"
              detail={!probe ? '等待探测' : !proxy?.configured ? '未配置系统代理，已跳过经代理探测' : probe.viaProxy.ok ? `HTTPS ${probe.viaProxy.status || 200} · ${probe.viaProxy.latencyMs || 0} ms` : probe.viaProxy.error || '连接失败'}
              state={viaState}
            />
            <div className="route-line" />
            <StepRow
              index="04"
              label="Codex durable WebSocket"
              detail={
                !probe
                  ? '等待探测'
                  : !probe.codex.running
                    ? `Codex 当前未运行${probe.codex.reconnectCount ? ' · 历史重连 ' + probe.codex.reconnectCount + ' 次' : ''}`
                    : probe.codex.reconnectActive
                      ? `仍在重连 · ${probe.codex.reconnectCount} 次${probe.codex.lastReconnectMessage ? ' · ' + probe.codex.lastReconnectMessage : ''}`
                      : '未发现活动重连循环'
              }
              state={wsState}
            />
          </div>
        </GlowCard>
      </div>

      <div className="network-detail-grid">
        <GlowCard className="panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">PROXY STATE</span>
              <h3><ShieldCheck size={16} /> 本地代理与环境同步</h3>
            </div>
            <Pill tone={userEnv?.applied ? 'ok' : 'warn'} dot>
              {userEnv?.applied ? '用户级环境已同步' : '等待同步'}
            </Pill>
          </div>
          <div className="info-list">
            <InfoRow label="系统代理地址" value={proxy?.configured ? proxy.url || '—' : '系统代理已关闭或未检测到'} mono tone={proxy?.configured ? (proxy.listening ? 'ok' : 'danger') : 'warn'} />
            <InfoRow label="代理来源" value={proxy?.source === 'windows' ? 'Windows Internet Settings' : proxy?.source === 'env' ? '进程环境变量' : '未配置'} />
            <InfoRow label="端口监听" value={proxy?.configured ? (proxy.listening ? '监听中' : '未监听') : '—'} tone={proxy?.listening ? 'ok' : 'warn'} />
            <InfoRow label="直连后端" value={probe ? (probe.direct.ok ? '可用' : probe.direct.probed === false ? '已跳过（代理可用）' : probe.direct.error || '不可用') : '—'} tone={probe?.direct.ok ? 'ok' : 'warn'} />
            <InfoRow label="经代理后端" value={probe ? (probe.viaProxy.ok ? `HTTP ${probe.viaProxy.status || 200} · ${probe.viaProxy.latencyMs || 0} ms` : probe.viaProxy.error || '不可用') : '—'} tone={probe?.viaProxy.ok ? 'ok' : 'danger'} />
          </div>
          <div className="env-chips">
            {Object.entries(userEnv?.values || {}).map(([key, value]) => (
              <div key={key} className="env-chip">
                <span className="mono">{key}</span>
                <strong className="mono">{value}</strong>
              </div>
            ))}
            {!Object.keys(userEnv?.values || {}).length ? (
              <div className="env-empty">
                <TerminalSquare size={16} />
                <span>尚未写入用户级代理环境变量；开启系统代理后会自动同步。</span>
              </div>
            ) : null}
          </div>
        </GlowCard>

        <GlowCard className="panel capabilities-panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">CODEX CAPABILITIES</span>
              <h3><Cpu size={16} /> Codex 底层能力识别</h3>
            </div>
            <button type="button" className="btn btn--ghost btn--sm" onClick={onRefreshCaps} disabled={refreshingCaps}>
              <RotateCw size={13} className={cn(refreshingCaps && 'spin')} />
              重新检测
            </button>
          </div>
          <div className="capability-hero">
            <div className="capability-hero__icon">
              <Cpu size={22} />
            </div>
            <div>
              <strong>{caps?.detected ? caps.version || '已识别 Codex' : '尚未识别 Codex 安装'}</strong>
              <span>{caps?.corePath || '未找到 Store 版 codex.exe'}</span>
            </div>
          </div>
          <div className="capability-grid">
            <div className={cn('capability-tile', caps?.nativeSystemProxy && 'is-on')}>
              <DatabaseZap size={16} />
              <strong>核心原生系统代理</strong>
              <span>{caps?.nativeSystemProxy ? 'Rust 核心可读取系统代理' : '未检测到标记'}</span>
            </div>
            <div className={cn('capability-tile', caps?.envProxyRequired && 'is-on')}>
              <PlugZap size={16} />
              <strong>durable WS 环境注入</strong>
              <span>{caps?.envProxyRequired ? 'NODE_USE_ENV_PROXY 必需' : '无需环境注入'}</span>
            </div>
            <div className={cn('capability-tile', caps?.websocketTransport && 'is-on')}>
              <Network size={16} />
              <strong>WebSocket 流式传输</strong>
              <span>{caps?.websocketTransport ? 'responses_websocket 已识别' : '未检测到标记'}</span>
            </div>
            <div className={cn('capability-tile', caps?.authModeField && 'is-on')}>
              <ShieldCheck size={16} />
              <strong>auth_mode 字段保护</strong>
              <span>{caps?.authModeField ? '切换账户时保留未知字段' : '未识别'}</span>
            </div>
          </div>
          <div className="capability-note">
            <span className="eyebrow">INJECTION POLICY</span>
            <p>{network?.codex?.injectionDetail || caps?.detail || '读取 Codex app.asar 与核心二进制后决定注入策略。'}</p>
          </div>
        </GlowCard>
      </div>

      <div className="network-lower-grid">
        <GlowCard className="panel history-panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">NETWORK HISTORY · 60 MIN</span>
              <h3><Activity size={16} /> 链路脉冲</h3>
            </div>
            <div className="history-summary">
              <Pill tone={history && history.okRate > 0.9 ? 'ok' : 'warn'}>{history ? Math.round(history.okRate * 100) + '% 健康' : '—'}</Pill>
              <span>{history?.total ?? 0} 次探测</span>
              <button type="button" className="text-link" onClick={onClearHistory}><History size={13} /> 清空历史</button>
            </div>
          </div>
          <div className="history-chart" aria-label="网络历史柱状图">
            {buckets.map((bucket, index) => {
              const total = bucket.ok + bucket.warn + bucket.danger;
              const height = Math.max(8, (total / maxBucket) * 100);
              return (
                <div key={index} className="history-bar-wrap" title={`${formatDateTime(bucket.start)} · 正常 ${bucket.ok} · 警告 ${bucket.warn} · 异常 ${bucket.danger}`}>
                  <div className="history-bar" style={{ height: `${height}%` }}>
                    {bucket.danger > 0 ? <span className="history-bar__danger" style={{ height: `${(bucket.danger / Math.max(1, total)) * 100}%` }} /> : null}
                    {bucket.warn > 0 ? <span className="history-bar__warn" style={{ height: `${(bucket.warn / Math.max(1, total)) * 100}%` }} /> : null}
                    <span className="history-bar__ok" style={{ height: `${(bucket.ok / Math.max(1, total)) * 100}%` }} />
                  </div>
                </div>
              );
            })}
            {buckets.length === 0 ? <div className="history-empty">探测几次后，这里会出现 60 分钟链路脉冲。</div> : null}
          </div>
          <div className="history-legend">
            <span><i className="dot dot--ok" /> 正常</span>
            <span><i className="dot dot--warn" /> 警告</span>
            <span><i className="dot dot--danger" /> 异常</span>
            <span className="history-legend__note"><Clock3 size={12} /> 每 6 分钟一个采样桶</span>
          </div>
        </GlowCard>

        <GlowCard className="panel reconnect-panel" tone={probe?.codex.reconnectActive ? 'warn' : 'default'}>
          <div className="panel__head">
            <div>
              <span className="eyebrow">DURABLE WS HEALTH</span>
              <h3><RotateCw size={16} /> 重连观测</h3>
            </div>
            <Pill tone={probe?.codex.reconnectActive ? 'danger' : 'ok'} dot>
              {probe?.codex.reconnectActive ? '仍在重连' : '连接稳定'}
            </Pill>
          </div>
          <div className="reconnect-stat">
            <strong>{probe?.codex.reconnectCount ?? 0}</strong>
            <span>活动窗口内重连次数</span>
          </div>
          <div className="info-list">
            <InfoRow label="最近重连" value={probe?.codex.lastReconnectAt ? formatDateTime(probe.codex.lastReconnectAt) : '无记录'} />
            <InfoRow label="最近连接成功" value={probe?.codex.lastConnectedAt ? formatDateTime(probe.codex.lastConnectedAt) : '等待成功的 durable 连接标记'} tone={probe?.codex.lastConnectedAt ? 'ok' : 'warn'} />
            <InfoRow label="Codex 进程" value={probe?.codex.running ? '运行中' : '未运行'} tone={probe?.codex.running ? 'ok' : 'warn'} />
          </div>
          {probe?.codex.lastReconnectMessage ? (
            <div className="reconnect-message">
              <span>最近重连消息</span>
              <p className="mono">{probe.codex.lastReconnectMessage}</p>
            </div>
          ) : null}
          <div className="reconnect-note">
            <Wrench size={14} />
            <span>若经代理链路正常但 Codex 仍在重连，使用「应用代理并重启 Codex」，会通过应用执行别名注入环境变量并保留 MSIX 身份。</span>
          </div>
        </GlowCard>
      </div>
    </div>
  );
}