import { useState } from 'react';
import { Activity, Globe2, Radio, Server, Waypoints, Wrench, Trash2, RefreshCw } from 'lucide-react';
import type { CodexCapabilities, NetworkHealthSnapshot } from '../types';
import { Heading, IconButton, Pill, Modal } from '../components/UI';
import { cn, formatDateTime } from '../lib';

interface Props {
  network: NetworkHealthSnapshot | null;
  capabilities: CodexCapabilities | null;
  probing: boolean;
  repairing: boolean;
  refreshingCaps: boolean;
  onProbe: () => void;
  onRepair: () => void;
  onRefreshCaps: () => void;
  onClearHistory: () => void;
}
export function NetworkPage(p: Props) {
  const { network: n, capabilities: c } = p,
    b = n?.probe;
  const [confirm, ask] = useState<'repair' | 'clear' | null>(null);
  const repair = confirm === 'repair';
  const via = b?.proxy.configured ? b.viaProxy : b?.direct;
  const steps = [
    [Server, '系统代理', b?.proxy.configured ? b.proxy.listening : undefined, b?.proxy.url || '直连'],
    [Globe2, 'DNS', b?.dns.ok, b?.dns.addresses?.join(', ') || b?.dns.error],
    [
      Waypoints,
      '后端',
      b?.cause === 'upstream-busy' ? false : via?.ok,
      b?.cause === 'upstream-busy'
        ? 'HTTP ' + via?.status
        : via?.latencyMs != null
          ? via.latencyMs + ' ms'
          : via?.error,
    ],
    [
      Radio,
      '长连接',
      b?.codex.running ? !b.codex.reconnectActive : undefined,
      b?.codex.running ? (b.codex.reconnectActive ? '重连中' : '未见重连') : '未运行',
    ],
  ] as const;
  return (
    <div className="page">
      <Heading title="网络">
        <button className="btn" disabled={p.probing} onClick={p.onProbe}>
          <Activity size={16} />
          {p.probing ? '检测中' : '检测连接'}
        </button>
        <button className="btn btn--primary" disabled={p.repairing} onClick={() => ask('repair')}>
          <Wrench size={15} />
          修复并重启
        </button>
      </Heading>
      <section className="card">
        <div className="between">
          <h2>{b?.title || '等待网络检测'}</h2>
          <small>前台每 30 秒 · {formatDateTime(b?.checkedAt)}</small>
        </div>
        <div className="route">
          {steps.map(([Icon, title, ok, info]) => (
            <div key={title} className={cn(ok === false ? 'warn' : ok && 'good')}>
              <Icon size={23} />
              <strong>{title}</strong>
              <small className="ellipsis" title={info}>
                {b ? info || '—' : '…'}
              </small>
            </div>
          ))}
        </div>
        {b && (
          <details open={b.severity !== 'ok'}>
            <summary>检测详情</summary>
            <p>{b.detail}</p>
            <p>{b.advice}</p>
            <code>{b.target}</code>
          </details>
        )}
      </section>
      <div className="grid">
        <section className="card">
          <div className="between">
            <h2>连接记录</h2>
            <IconButton label="清空连接记录" onClick={() => ask('clear')}>
              <Trash2 size={15} />
            </IconButton>
          </div>
          {n && (
            <>
              <p>
                近 {n.history.windowMinutes} 分钟 · {n.history.total} 次检测 ·{' '}
                {Math.round(n.history.okRate * 100)}% 正常
              </p>
              <div className="network-readings">
                <div title="有效探测的中位延迟">
                  <small>中位延迟</small>
                  <strong>{n.history.latencyP50Ms == null ? '—' : n.history.latencyP50Ms + ' ms'}</strong>
                </div>
                <div title={'最近 ' + (n.history.latencySamples || 0) + ' 次有效采样的第 95 百分位'}>
                  <small>P95 延迟</small>
                  <strong>{n.history.latencyP95Ms == null ? '—' : n.history.latencyP95Ms + ' ms'}</strong>
                </div>
                <div>
                  <small>连续失败</small>
                  <strong className={n.history.consecutiveFailures ? 'warn' : ''}>
                    {n.history.consecutiveFailures ?? 0} 次
                  </strong>
                </div>
              </div>
              <div className="net-bars">
                {n.history.buckets.map((x) => (
                  <i
                    key={x.start}
                    className={x.danger ? 'red' : x.warn ? 'yellow' : x.ok ? 'green' : ''}
                    title={
                      formatDateTime(x.start) + ' 正常 ' + x.ok + ' 警告 ' + x.warn + ' 异常 ' + x.danger
                    }
                  />
                ))}
              </div>
              {Object.entries({
                重连次数: b?.codex.reconnectCount,
                最近重连: formatDateTime(b?.codex.lastReconnectAt),
                代理进程: b?.proxy.owner?.name,
                语音失败: n.realtime?.voiceFailures,
                流式传输失败: n.realtime?.streamFailures,
              }).map(([key, v]) => (
                <div className="line" key={key}>
                  <small>{key}</small>
                  <strong>{v ?? '—'}</strong>
                </div>
              ))}
              {b?.codex.lastReconnectMessage && (
                <details>
                  <summary>最近重连日志</summary>
                  <pre>{b.codex.lastReconnectMessage}</pre>
                </details>
              )}
            </>
          )}
        </section>
        <section className="card">
          <div className="between">
            <h2>桌面适配</h2>
            <IconButton label="重新检测版本" onClick={p.onRefreshCaps} disabled={p.refreshingCaps}>
              <RefreshCw size={15} className={cn(p.refreshingCaps && 'spin')} />
            </IconButton>
          </div>
          <p>桌面版本 {c?.version || '未检测到'}</p>
          {Object.entries({
            系统代理支持: c?.nativeSystemProxy,
            WebSocket: c?.websocketTransport,
            实时语音标记: c?.realtimeVoice,
            认证模式标记: c?.authModeField,
            用户环境已同步: n?.userEnv.applied,
            自动重启代理: n?.autoRestartProxy,
          }).map(([key, v]) => (
            <div key={key} className="line">
              <span>{key}</span>
              <Pill tone={v ? 'ok' : 'neutral'}>{v ? '是' : v === false ? '否' : '—'}</Pill>
            </div>
          ))}
          <p>{c?.detail}</p>
        </section>
      </div>
      <Modal
        open={!!confirm}
        title={repair ? '修复网络并重启 Codex？' : '清空连接记录？'}
        size="sm"
        onClose={() => ask(null)}
        footer={
          <>
            <button className="btn" onClick={() => ask(null)}>
              取消
            </button>
            <button
              className="btn btn--primary"
              onClick={() => {
                ask(null);
                if (repair) p.onRepair();
                else p.onClearHistory();
              }}
            >
              确认
            </button>
          </>
        }
      >
        <p>{repair ? '正在运行的任务可能中断，请先保存工作。' : '将删除本机探测历史。'}</p>
      </Modal>
    </div>
  );
}
