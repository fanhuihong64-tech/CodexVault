import { useEffect, useState } from 'react';
import { ClipboardCopy, RefreshCw, ScrollText, Trash2, Wrench, X } from 'lucide-react';
import type { CodexEnvironmentInfo, CodexErrorEntry, DiagnosticsSummary } from '@shared/types';
import type { AsyncState } from '../lib/async-data';
import { diagnosticsResource } from '../lib/diagnostics-resource';
import { formatDateTime } from '../lib/format';
import { Modal } from './Modal';

interface DiagnosticsModalProps {
  onClose: () => void;
  onNotify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

const CATEGORY_LABELS: Record<string, string> = {
  network: '网络',
  mcp: 'MCP',
  thread: '会话',
  tool: '工具',
  storage: '存储',
  environment: '环境',
  telemetry: '遥测',
  ui: '界面',
  runtime: '运行时',
  unknown: '其他'
};

function categoryLabel(category?: string): string | undefined {
  if (!category) return undefined;
  return CATEGORY_LABELS[category] ?? '其他';
}

function flavorLabel(flavor: string): string {
  if (flavor === 'desktop-msix') return '桌面版（Store）';
  if (flavor === 'desktop-standalone') return '桌面版（独立）';
  if (flavor === 'desktop-macos') return '桌面版（macOS）';
  return '桌面版';
}

function describeEnvironment(env?: CodexEnvironmentInfo): string | undefined {
  if (!env) return undefined;
  const parts: string[] = [];
  if (env.desktop) parts.push(flavorLabel(env.desktop.flavor) + (env.desktop.version ? ' ' + env.desktop.version : ''));
  else parts.push('桌面版未检测到');
  parts.push(env.cli && env.cli.available ? 'CLI ' + (env.cli.version ?? '已检测') : 'CLI 未检测到');
  const sources: string[] = [];
  if (env.logSources.sqlite) sources.push('SQLite 日志');
  if (env.logSources.text) sources.push('文本日志');
  parts.push('日志源 ' + (sources.length ? sources.join(' + ') : '不可用'));
  return parts.join(' · ');
}

function occurrencesOf(entry: CodexErrorEntry): number {
  return entry.occurrences ?? 1;
}

function rawSamplesOf(entry: CodexErrorEntry): string[] {
  const list = entry.samples && entry.samples.length ? entry.samples : entry.detail ? [entry.detail] : [];
  const unique: string[] = [];
  for (const sample of list) {
    if (sample && sample !== entry.message && !unique.includes(sample)) unique.push(sample);
  }
  return unique;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fall through to the textarea-based copy for non-secure renderer contexts.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function buildReportText(summary: DiagnosticsSummary): string {
  const lines: string[] = [];
  lines.push('CodexVault 诊断报告 · ' + formatDateTime(summary.checkedAt));
  const environment = describeEnvironment(summary.codexEnvironment);
  if (environment) lines.push('Codex 环境：' + environment);
  const noiseCount = summary.codexNoiseCount ?? 0;
  lines.push(
    'Codex 报错：' +
      summary.codexErrorCount +
      ' 次' +
      (noiseCount > 0 ? '（另有噪声 ' + noiseCount + ' 次已忽略）' : '') +
      (summary.codexLogAvailable ? '' : '（未找到日志目录）')
  );
  if (summary.codexReconnects && summary.codexReconnects.count > 0) {
    lines.push(
      'Codex 重连：' +
        summary.codexReconnects.count +
        ' 次' +
        (summary.codexReconnects.active ? '（仍在重连）' : '（已恢复）') +
        (summary.codexReconnects.lastAt ? ' · 最近 ' + summary.codexReconnects.lastAt : '') +
        (summary.codexReconnects.lastMessage ? ' · ' + summary.codexReconnects.lastMessage : '')
    );
  }
  if (summary.codexRealtime && summary.codexRealtime.voiceFailures + summary.codexRealtime.streamFailures > 0) {
    lines.push(
      '实时通道异常：语音 ' +
        summary.codexRealtime.voiceFailures +
        ' 次 · 流式 ' +
        summary.codexRealtime.streamFailures +
        ' 次' +
        (summary.codexRealtime.advice ? ' · ' + summary.codexRealtime.advice : '')
    );
  }
  if (summary.codexSources?.length) {
    lines.push(
      '日志来源：' + summary.codexSources.map((source) => source.label + (source.available ? '可用' : '缺失')).join(' · ')
    );
  }
  if (summary.codexClearedAt) lines.push('上次清理：' + formatDateTime(summary.codexClearedAt));
  const realErrors = summary.codexErrors.filter((entry) => !entry.noise);
  const noiseErrors = summary.codexErrors.filter((entry) => entry.noise);
  for (const entry of realErrors) {
    lines.push(
      '- [' +
        entry.level.toUpperCase() +
        '] ' +
        (entry.title ?? entry.message) +
        ' ×' +
        occurrencesOf(entry) +
        ' · 最近 ' +
        entry.at +
        (entry.category ? ' · ' + categoryLabel(entry.category) : '') +
        (entry.file ? ' · ' + entry.file : '')
    );
    if (entry.title && entry.message && entry.title !== entry.message) lines.push('  消息：' + entry.message);
    if (entry.cause) lines.push('  原因：' + entry.cause);
    if (entry.suggestion) lines.push('  建议：' + entry.suggestion);
    const sample = rawSamplesOf(entry)[0];
    if (sample) lines.push('  ' + sample.split(/\r?\n/)[0]);
  }
  if (noiseErrors.length) {
    lines.push('');
    lines.push('噪声（已忽略，' + noiseCount + ' 次）：');
    for (const entry of noiseErrors) {
      lines.push(
        '- [' +
          entry.level.toUpperCase() +
          '] ' +
          (entry.title ?? entry.message) +
          ' ×' +
          occurrencesOf(entry) +
          ' · 最近 ' +
          entry.at
      );
      const sample = rawSamplesOf(entry)[0];
      if (sample) lines.push('  ' + sample.split(/\r?\n/)[0]);
    }
  }
  if (summary.appErrors.length) {
    lines.push('');
    lines.push('应用异常：' + summary.appErrors.length + ' 条');
    for (const entry of summary.appErrors) {
      lines.push('- [' + entry.scope + '] ' + entry.at + ' · ' + entry.message);
      if (entry.detail) lines.push('  ' + entry.detail.split(/\r?\n/)[0]);
    }
  }
  lines.push('');
  lines.push('日志文件：' + summary.logFile);
  return lines.join('\n');
}

function levelTone(level: string): string {
  const normalized = level.toLowerCase();
  if (normalized === 'fatal' || normalized === 'critical' || normalized === 'crit') return 'danger';
  return 'warn';
}

export function DiagnosticsModal({ onClose, onNotify }: DiagnosticsModalProps) {
  const [state, setState] = useState<AsyncState<DiagnosticsSummary>>(diagnosticsResource.getState());
  const [clearing, setClearing] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  const summary = state.data;

  useEffect(() => {
    setState(diagnosticsResource.getState());
    const unsubscribe = diagnosticsResource.subscribe(setState);
    void diagnosticsResource.load();
    return unsubscribe;
  }, []);

  const handleCopy = async (): Promise<void> => {
    if (!summary) return;
    const ok = await copyToClipboard(buildReportText(summary));
    if (ok) onNotify('success', '已复制报错详情');
    else onNotify('error', '复制失败', '系统剪贴板暂不可用。');
  };

  const handleClear = async (): Promise<void> => {
    if (clearing) return;
    setClearing(true);
    try {
      const next = await window.codexvault.diagnosticsClear();
      diagnosticsResource.setData(next);
      onNotify('success', '已清理报错信息', '之后新产生的 Codex 报错仍会继续检测');
    } catch (err) {
      onNotify('error', '清理失败', err instanceof Error ? err.message : undefined);
    } finally {
      setClearing(false);
    }
  };

  const handleRepair = async (): Promise<void> => {
    if (repairing) return;
    setRepairing(true);
    setRepairError(null);
    try {
      const result = await window.codexvault.repairCodexNetwork();
      if (!result.ok) {
        setRepairError(result.error);
        onNotify('error', '修复 Codex 连接失败', result.error);
        return;
      }
      onNotify('success', '已应用系统代理', result.data.message);
      const next = await window.codexvault.diagnosticsSummary();
      diagnosticsResource.setData(next);
    } catch (err) {
      const message = err instanceof Error ? err.message : '修复失败';
      setRepairError(message);
      onNotify('error', '修复 Codex 连接失败', message);
    } finally {
      setRepairing(false);
    }
  };

  const codexErrors = summary?.codexErrors ?? [];
  const realErrors = codexErrors.filter((entry) => !entry.noise);
  const noiseErrors = codexErrors.filter((entry) => entry.noise);
  const appErrors = summary?.appErrors ?? [];
  const noiseCount = summary?.codexNoiseCount ?? noiseErrors.reduce((sum, entry) => sum + occurrencesOf(entry), 0);
  const shownRealOccurrences = realErrors.reduce((sum, entry) => sum + occurrencesOf(entry), 0);
  const hasAnyIssue = (summary?.codexErrorCount ?? 0) + appErrors.length + noiseCount > 0;
  const loading = state.loading || state.refreshing;
  const reconnects = summary?.codexReconnects;
  const showReconnect = Boolean(reconnects && reconnects.active && reconnects.count >= 2);
  const environment = describeEnvironment(summary?.codexEnvironment);

  return (
    <Modal titleId="diagnostics-modal-title" onClose={onClose} className="modal--diagnostics">
      <div className="diag-modal">
        <div className="modal__head diag-modal__head">
          <div className="diag-modal__title">
            <span className="diag-modal__icon">
              <ScrollText size={18} />
            </span>
            <div>
              <h2 id="diagnostics-modal-title">Codex 报错详情</h2>
              <p>
                {summary ? '最近检测 ' + formatDateTime(summary.checkedAt) : '正在读取诊断记录'}
                {summary?.codexClearedAt ? ' · 上次清理 ' + formatDateTime(summary.codexClearedAt) : ''}
              </p>
            </div>
          </div>
          <button type="button" className="icon-btn modal__close" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="diag-modal__summary">
          <span className={'diag-chip' + (summary && summary.codexErrorCount > 0 ? ' is-danger' : '')}>
            Codex 报错 <b>{summary ? summary.codexErrorCount : '—'}</b>
          </span>
          {summary && noiseCount > 0 && (
            <span className="diag-chip diag-chip--plain">
              噪声 <b>{noiseCount}</b>
            </span>
          )}
          <span className={'diag-chip' + (appErrors.length > 0 ? ' is-warn' : '')}>
            应用异常 <b>{summary ? appErrors.length : '—'}</b>
          </span>
          {summary && <span className="diag-chip diag-chip--plain">{summary.codexLogAvailable ? '日志已检测' : '未找到日志目录'}</span>}
          {summary?.codexSources?.map((source) => (
            <span key={source.key + source.path} className={'diag-chip diag-chip--plain' + (source.available ? '' : ' is-warn')}>
              {source.label}：{source.available ? '可用' : '缺失'}
            </span>
          ))}
          {summary?.codexRealtime && summary.codexRealtime.voiceFailures + summary.codexRealtime.streamFailures > 0 && (
            <span className="diag-chip is-warn">
              实时通道异常 <b>{summary.codexRealtime.voiceFailures + summary.codexRealtime.streamFailures}</b>
            </span>
          )}
          {summary && environment && (
            <p className="diag-env" title={summary.codexEnvironment?.codexHome}>
              {environment}
            </p>
          )}
        </div>

        <div className="diag-modal__body">
          {!summary ? (
            <div className="diag-empty">{state.error ?? '正在检测…'}</div>
          ) : (
            <>
              {showReconnect && reconnects && (
                <div className="diag-reconnect" role="alert">
                  <div className="diag-reconnect__main">
                    <strong>Codex 反复重连 {reconnects.count} 次</strong>
                    <p>
                      {reconnects.lastMessage ?? '远程连接反复中断'}
                      {reconnects.lastAt ? ' · 最近 ' + formatDateTime(reconnects.lastAt) : ''}
                      。系统代理可能未作用于 Codex 的远程连接，应用代理并重启 Codex 可恢复。
                    </p>
                    {repairError && <p className="diag-reconnect__error">{repairError}</p>}
                  </div>
                  <button
                    type="button"
                    className="btn btn--primary btn--xs"
                    onClick={() => void handleRepair()}
                    disabled={repairing}
                  >
                    {repairing ? <RefreshCw size={13} className="spin" /> : <Wrench size={13} />}
                    {repairing ? '正在修复…' : '应用代理并重启 Codex'}
                  </button>
                </div>
              )}
              <section className="diag-section">
                <div className="diag-section__head">
                  <h3>Codex 报错</h3>
                  <span>
                    {summary.codexErrorCount > 0 ? '共 ' + summary.codexErrorCount + ' 次 · ' + realErrors.length + ' 组' : '共 0 次'}
                  </span>
                </div>
                {realErrors.length > 0 ? (
                  <ul className="diag-detail-list">
                    {realErrors.map((entry, index) => {
                      const samples = rawSamplesOf(entry);
                      return (
                        <li key={entry.id ?? entry.at + '-' + index} className={'diag-detail diag-detail--' + levelTone(entry.level)}>
                          <div className="diag-detail__meta">
                            <span className={'diag-level diag-level--' + levelTone(entry.level)}>{entry.level}</span>
                            {entry.category && <span className="diag-detail__category">{categoryLabel(entry.category)}</span>}
                            {occurrencesOf(entry) > 1 && <span className="diag-detail__count">×{occurrencesOf(entry)}</span>}
                            <span className="diag-detail__time">{formatDateTime(entry.at)}</span>
                            {entry.file && <span className="diag-detail__file">{entry.file}</span>}
                          </div>
                          <p className="diag-detail__title">{entry.title ?? entry.message}</p>
                          {entry.title && entry.message && entry.title !== entry.message && (
                            <p className="diag-detail__message">{entry.message}</p>
                          )}
                          {entry.cause && <p className="diag-detail__cause">{entry.cause}</p>}
                          {entry.suggestion && <p className="diag-detail__suggestion">建议：{entry.suggestion}</p>}
                          {samples.length > 0 && (
                            <details className="diag-detail__raw">
                              <summary>样本与原始日志</summary>
                              {samples.map((sample, sampleIndex) => (
                                <code key={sampleIndex}>{sample}</code>
                              ))}
                            </details>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="diag-empty">{summary.codexLogAvailable ? '未发现 Codex 报错' : '未找到 Codex 日志目录'}</div>
                )}
                {summary.codexErrorCount > shownRealOccurrences && (
                  <p className="diag-more">还有 {summary.codexErrorCount - shownRealOccurrences} 次较早的报错；点击一键清理后可重新从零开始计数。</p>
                )}
                {noiseErrors.length > 0 && (
                  <details className="diag-noise">
                    <summary>
                      已忽略噪声 · {noiseErrors.length} 组 / {noiseCount} 次
                    </summary>
                    <ul className="diag-detail-list">
                      {noiseErrors.map((entry, index) => {
                        const samples = rawSamplesOf(entry);
                        return (
                          <li key={entry.id ?? 'noise-' + index} className="diag-detail diag-detail--noise">
                            <div className="diag-detail__meta">
                              <span className="diag-level diag-level--neutral">{entry.level}</span>
                              {entry.category && <span className="diag-detail__category">{categoryLabel(entry.category)}</span>}
                              {occurrencesOf(entry) > 1 && <span className="diag-detail__count">×{occurrencesOf(entry)}</span>}
                              <span className="diag-detail__time">{formatDateTime(entry.at)}</span>
                              {entry.file && <span className="diag-detail__file">{entry.file}</span>}
                            </div>
                            <p className="diag-detail__title">{entry.title ?? entry.message}</p>
                            {samples.length > 0 && (
                              <details className="diag-detail__raw">
                                <summary>原始日志</summary>
                                <code>{samples[0]}</code>
                              </details>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                )}
              </section>

              <section className="diag-section">
                <div className="diag-section__head">
                  <h3>应用异常</h3>
                  <span>共 {appErrors.length} 条</span>
                </div>
                {appErrors.length > 0 ? (
                  <ul className="diag-detail-list">
                    {appErrors.map((entry, index) => (
                      <li key={entry.at + '-' + index} className="diag-detail">
                        <div className="diag-detail__meta">
                          <span className="diag-level diag-level--neutral">{entry.scope}</span>
                          <span className="diag-detail__time">{formatDateTime(entry.at)}</span>
                        </div>
                        <p className="diag-detail__message">{entry.message}</p>
                        {entry.detail && (
                          <details className="diag-detail__raw">
                            <summary>详细堆栈</summary>
                            <code>{entry.detail}</code>
                          </details>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="diag-empty">暂无应用异常</div>
                )}
              </section>
            </>
          )}
        </div>

        <div className="diag-modal__footer">
          <span className="diag-modal__path" title={summary?.logFile}>
            {summary?.logFile ?? 'logs/diagnostics.jsonl'}
          </span>
          <div className="diag-modal__actions">
            <button
              type="button"
              className="btn btn--ghost btn--xs"
              onClick={() => void diagnosticsResource.load()}
              disabled={loading || clearing}
            >
              <RefreshCw size={13} className={loading ? 'spin' : ''} />
              重新检测
            </button>
            <button type="button" className="btn btn--secondary btn--xs" onClick={() => void handleCopy()} disabled={!summary || clearing}>
              <ClipboardCopy size={13} />
              复制详情
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--xs diag-clear-btn"
              onClick={() => void handleClear()}
              disabled={clearing || !summary || !hasAnyIssue}
            >
              <Trash2 size={13} />
              {clearing ? '清理中…' : '一键清理'}
            </button>
            <button type="button" className="btn btn--primary btn--xs" onClick={onClose} data-autofocus>
              完成
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
