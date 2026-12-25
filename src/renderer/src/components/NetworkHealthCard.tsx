import { useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, ClipboardCopy, Power, RefreshCw, Wrench } from 'lucide-react';
import type { NetworkHealthSnapshot, NetworkHistoryBucket, NetworkProbeResult, NetworkSeverity } from '@shared/types';
import { formatClock, formatDateTime } from '../lib/format';

interface NetworkHealthCardProps {
  health: NetworkHealthSnapshot | null;
  loading: boolean;
  busy: 'cleanup' | 'proxy' | 'repair' | null;
  onRecheck: () => void;
  onCleanup: () => void;
  onRestartProxy: () => void;
  onRepairCodex: () => void;
  onNotify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

interface NetworkLight {
  key: string;
  label: string;
  tone: NetworkSeverity | 'neutral';
  value: string;
  hint: string;
}

function toneClass(tone: NetworkSeverity | 'neutral'): string {
  if (tone === 'ok') return 'is-ok';
  if (tone === 'warn') return 'is-warn';
  if (tone === 'danger') return 'is-danger';
  return 'is-neutral';
}

function proxyLight(probe: NetworkProbeResult): NetworkLight {
  if (!probe.proxy.configured) {
    return { key: 'proxy', label: '代理', tone: 'neutral', value: '未配置', hint: '系统没有 HTTP(S) 代理' };
  }
  const host = probe.proxy.url ?? '';
  if (!probe.proxy.listening) {
    return { key: 'proxy', label: '代理', tone: 'danger', value: host + ' 未启动', hint: '端口无进程监听' };
  }
  return {
    key: 'proxy',
    label: '代理',
    tone: 'ok',
    value: host + ' 正常',
    hint: probe.proxy.owner?.name ? '进程 ' + probe.proxy.owner.name : '端口监听中'
  };
}

function codexLight(probe: NetworkProbeResult): NetworkLight {
  if (!probe.codex.running) {
    return { key: 'codex', label: 'Codex 通道', tone: 'neutral', value: '未运行', hint: '启动 Codex 后检测 durable 连接' };
  }
  if (probe.codex.reconnectActive) {
    return {
      key: 'codex',
      label: 'Codex 通道',
      tone: 'warn',
      value: '重连中 · ' + probe.codex.reconnectCount + ' 次',
      hint: probe.codex.lastReconnectMessage ?? 'durable 连接尚未恢复'
    };
  }
  return {
    key: 'codex',
    label: 'Codex 通道',
    tone: 'ok',
    value: '连接稳定',
    hint: probe.codex.lastConnectedAt ? '最近连接 ' + formatDateTime(probe.codex.lastConnectedAt) : '无未恢复的重连记录'
  };
}

function upstreamLight(probe: NetworkProbeResult): NetworkLight {
  if (!probe.proxy.configured) {
    if (probe.direct.ok) return { key: 'upstream', label: '上游', tone: 'ok', value: '直连可用', hint: 'Codex 后端可直连访问' };
    return { key: 'upstream', label: '上游', tone: 'danger', value: '直连不可用', hint: probe.direct.error ?? '无法连接 Codex 后端' };
  }
  if (probe.viaProxy.ok) {
    return {
      key: 'upstream',
      label: '上游',
      tone: 'ok',
      value: '经代理可达' + (probe.viaProxy.latencyMs ? ' · ' + probe.viaProxy.latencyMs + ' ms' : ''),
      hint: '目标 ' + probe.target
    };
  }
  return { key: 'upstream', label: '上游', tone: 'danger', value: '经代理不可达', hint: probe.viaProxy.error ?? '代理无法连接 Codex 后端' };
}

function bucketClass(bucket: NetworkHistoryBucket): string {
  if (bucket.danger > 0) return 'is-danger';
  if (bucket.warn > 0) return 'is-warn';
  if (bucket.ok > 0) return 'is-ok';
  return 'is-empty';
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fall through to the textarea-based copy for non-secure renderer contexts.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function buildNetworkReport(health: NetworkHealthSnapshot): string {
  const probe = health.probe;
  const lines: string[] = [];
  lines.push('CodexVault 网络诊断 · ' + formatDateTime(probe.checkedAt));
  lines.push('结论：' + probe.title + '（' + probe.cause + '）');
  lines.push('详情：' + probe.detail);
  lines.push('建议：' + probe.advice);
  lines.push(
    '代理：' +
      (probe.proxy.configured ? (probe.proxy.url ?? '') + ' · 监听 ' + (probe.proxy.listening ? '是' : '否') + (probe.proxy.owner?.name ? ' · 进程 ' + probe.proxy.owner.name : '') : '未配置')
  );
  lines.push('DNS：' + (probe.dns.ok ? '正常' : '异常' + (probe.dns.error ? '（' + probe.dns.error + '）' : '')));
  lines.push(
    '经代理：' +
      (probe.proxy.configured
        ? probe.viaProxy.ok
          ? '可达' + (probe.viaProxy.status ? ' HTTP ' + probe.viaProxy.status : '') + (probe.viaProxy.latencyMs ? ' · ' + probe.viaProxy.latencyMs + ' ms' : '')
          : '不可达' + (probe.viaProxy.error ? '（' + probe.viaProxy.error + '）' : '')
        : '未探测')
  );
  lines.push(
    '直连：' +
      (probe.direct.probed
        ? probe.direct.ok
          ? '可达' + (probe.direct.latencyMs ? ' · ' + probe.direct.latencyMs + ' ms' : '')
          : '不可达' + (probe.direct.error ? '（' + probe.direct.error + '）' : '')
        : '未探测')
  );
  lines.push(
    'Codex：' +
      (probe.codex.running ? '运行中' : '未运行') +
      ' · 重连 ' +
      probe.codex.reconnectCount +
      ' 次（' +
      (probe.codex.reconnectActive ? '仍在重连' : '已恢复') +
      '）' +
      (probe.codex.lastReconnectMessage ? ' · ' + probe.codex.lastReconnectMessage : '')
  );
  lines.push(
    '最近 ' + health.history.windowMinutes + ' 分钟：成功率 ' + health.history.okRate + '% · ' + health.history.total + ' 次检测'
  );
  if (health.userEnv.supported) {
    lines.push('用户级代理环境变量：' + (health.userEnv.applied ? '已写入 ' + (health.userEnv.values.HTTPS_PROXY ?? '') : '未写入'));
  }
  return lines.join('\n');
}

export function NetworkHealthCard({
  health,
  loading,
  busy,
  onRecheck,
  onCleanup,
  onRestartProxy,
  onRepairCodex,
  onNotify
}: NetworkHealthCardProps) {
  const [confirmCleanup, setConfirmCleanup] = useState(false);

  useEffect(() => {
    if (!confirmCleanup) return;
    const timer = setTimeout(() => setConfirmCleanup(false), 6000);
    return () => clearTimeout(timer);
  }, [confirmCleanup]);

  const probe = health?.probe;
  if (!probe || !health) {
    return (
      <section className="network-card">
        <div className="network-card__head">
          <div className="network-card__title">
            <span className="network-card__icon">
              <Activity size={16} />
            </span>
            <div>
              <strong>网络健康</strong>
              <span className="network-card__meta">{loading ? '正在检测代理、Codex 通道与上游…' : '暂无检测结果'}</span>
            </div>
          </div>
          <div className="network-card__actions">
            <button type="button" className="btn btn--ghost btn--xs" onClick={onRecheck} disabled={loading}>
              <RefreshCw size={13} className={loading ? 'spin' : ''} />
              重新检测
            </button>
          </div>
        </div>
      </section>
    );
  }

  const lights = [proxyLight(probe), codexLight(probe), upstreamLight(probe)];
  const reconnectRelated = Object.entries(health.history.byCause)
    .filter(([cause]) => cause === 'codex-reconnect' || cause === 'upstream-flap')
    .reduce((total, [, count]) => total + count, 0);
  const proxyRestartDisabled = busy !== null || loading || !health.proxyControlEnabled || !probe.proxy.configured;

  const handleCleanupClick = (): void => {
    if (busy !== null) return;
    if (!confirmCleanup) {
      setConfirmCleanup(true);
      return;
    }
    setConfirmCleanup(false);
    onCleanup();
  };

  const handleCopy = async (): Promise<void> => {
    const ok = await copyText(buildNetworkReport(health));
    if (ok) onNotify('success', '已复制网络诊断');
    else onNotify('error', '复制失败', '系统剪贴板暂不可用。');
  };

  return (
    <section className={'network-card ' + toneClass(probe.severity)}>
      <div className="network-card__head">
        <div className="network-card__title">
          <span className="network-card__icon">
            <Activity size={16} />
          </span>
          <div>
            <strong>网络健康</strong>
            <span className="network-card__meta">
              上次检测 {formatClock(probe.checkedAt)} · {probe.title}
            </span>
          </div>
        </div>
        <div className="network-card__actions">
          <button type="button" className="btn btn--ghost btn--xs" onClick={onRecheck} disabled={loading || busy !== null}>
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
            重新检测
          </button>
          <button type="button" className="btn btn--ghost btn--xs" onClick={() => void handleCopy()} disabled={busy !== null}>
            <ClipboardCopy size={13} />
            复制诊断
          </button>
        </div>
      </div>

      <div className="network-lights">
        {lights.map((light) => (
          <div key={light.key} className={'network-light ' + toneClass(light.tone)} title={light.hint}>
            <span className="status-dot" />
            <div>
              <span className="network-light__label">{light.label}</span>
              <strong className="network-light__value">{light.value}</strong>
              <span className="network-light__hint">{light.hint}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="network-conclusion">
        <span className="network-conclusion__icon">
          {probe.severity === 'ok' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
        </span>
        <div>
          <strong>{probe.title}</strong>
          <p>{probe.detail}</p>
          <p className="network-conclusion__advice">建议：{probe.advice}</p>
        </div>
      </div>

      <div className="network-trend">
        <div className="network-trend__head">
          <span>最近 {health.history.windowMinutes} 分钟波动</span>
          <span>
            成功率 {health.history.okRate}% · {health.history.total} 次检测
            {reconnectRelated ? ' · 重连相关 ' + reconnectRelated + ' 次' : ''}
          </span>
        </div>
        <div className="network-trend__bars" role="img" aria-label={'最近 ' + health.history.windowMinutes + ' 分钟网络波动'}>
          {health.history.buckets.map((bucket) => (
            <span
              key={bucket.start}
              className={'network-trend__bar ' + bucketClass(bucket)}
              title={formatClock(bucket.start) + ' · 正常 ' + bucket.ok + ' / 警告 ' + bucket.warn + ' / 异常 ' + bucket.danger}
            />
          ))}
        </div>
      </div>

      <div className="network-card__footer">
        <span className="network-card__env" title={health.realtime?.advice ?? health.codex?.injectionDetail}>
          {health.codex?.injection === 'native'
            ? '代理注入：已停用（新版 Codex 读取系统代理）'
            : health.userEnv.supported
              ? '用户级代理环境变量：' + (health.userEnv.applied ? '已写入 ' + (health.userEnv.values.HTTPS_PROXY ?? '') : '未写入')
              : '当前系统不支持写入用户级代理环境变量'}
          {' · '}自动重启代理：{health.autoRestartProxy ? '开' : '关'}
          {health.realtime && health.realtime.voiceFailures + health.realtime.streamFailures > 0
            ? ' · 实时通道异常 ' + (health.realtime.voiceFailures + health.realtime.streamFailures) + ' 次'
            : ''}
        </span>
        <div className="network-card__buttons">
          <button type="button" className="btn btn--secondary btn--xs" onClick={onRepairCodex} disabled={busy !== null || loading}>
            {busy === 'repair' ? <RefreshCw size={13} className="spin" /> : <Wrench size={13} />}
            应用代理并重启 Codex
          </button>
          <button
            type="button"
            className={'btn btn--secondary btn--xs' + (confirmCleanup ? ' btn--danger' : '')}
            onClick={handleCleanupClick}
            disabled={busy !== null || loading}
            title="刷新 DNS 缓存、重置本应用网络状态并重新打开代理核心（代理会短暂断开）"
          >
            {busy === 'cleanup' ? <RefreshCw size={13} className="spin" /> : <AlertTriangle size={13} />}
            {busy === 'cleanup' ? '清理中…' : confirmCleanup ? '确认清理并重启代理' : '清理网络残留'}
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--xs"
            onClick={onRestartProxy}
            disabled={proxyRestartDisabled}
            title={
              !health.proxyControlEnabled
                ? '代理控制已禁用（测试模式）'
                : !probe.proxy.configured
                  ? '系统未配置代理'
                  : '结束并重新打开代理核心进程'
            }
          >
            {busy === 'proxy' ? <RefreshCw size={13} className="spin" /> : <Power size={13} />}
            重新打开代理
          </button>
        </div>
      </div>
    </section>
  );
}
