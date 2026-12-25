import { useEffect, useState } from 'react';
import { ClipboardCopy, RefreshCw, ScrollText, Trash2, Wrench, X } from 'lucide-react';
import type { DiagnosticsSummary } from '@shared/types';
import type { AsyncState } from '../lib/async-data';
import { diagnosticsResource } from '../lib/diagnostics-resource';
import { formatDateTime } from '../lib/format';
import { Modal } from './Modal';

interface DiagnosticsModalProps {
  onClose: () => void;
  onNotify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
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
  lines.push('Codex 报错：' + summary.codexErrorCount + ' 条' + (summary.codexLogAvailable ? '' : '（未找到日志目录）'));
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
  if (summary.codexClearedAt) lines.push('上次清理：' + formatDateTime(summary.codexClearedAt));
  for (const entry of summary.codexErrors) {
    lines.push('- [' + entry.level.toUpperCase() + '] ' + entry.at + (entry.file ? ' · ' + entry.file : ''));
    lines.push('  ' + (entry.detail ?? entry.message));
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
  const appErrors = summary?.appErrors ?? [];
  const totalErrors = (summary?.codexErrorCount ?? 0) + appErrors.length;
  const loading = state.loading || state.refreshing;
  const reconnects = summary?.codexReconnects;
  const showReconnect = Boolean(reconnects && reconnects.active && reconnects.count >= 2);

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
                  <span>{summary.codexErrors.length < summary.codexErrorCount ? '显示最近 ' + summary.codexErrors.length + ' 条' : '共 ' + summary.codexErrorCount + ' 条'}</span>
                </div>
                {codexErrors.length > 0 ? (
                  <ul className="diag-detail-list">
                    {codexErrors.map((entry, index) => (
                      <li key={entry.at + '-' + index} className={'diag-detail diag-detail--' + levelTone(entry.level)}>
                        <div className="diag-detail__meta">
                          <span className={'diag-level diag-level--' + levelTone(entry.level)}>{entry.level}</span>
                          <span className="diag-detail__time">{formatDateTime(entry.at)}</span>
                          {entry.file && <span className="diag-detail__file">{entry.file}</span>}
                        </div>
                        <p className="diag-detail__message">{entry.message}</p>
                        {entry.detail && entry.detail !== entry.message && (
                          <details className="diag-detail__raw">
                            <summary>原始日志</summary>
                            <code>{entry.detail}</code>
                          </details>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="diag-empty">{summary.codexLogAvailable ? '未发现 Codex 报错' : '未找到 Codex 日志目录'}</div>
                )}
                {summary.codexErrorCount > summary.codexErrors.length && (
                  <p className="diag-more">还有 {summary.codexErrorCount - summary.codexErrors.length} 条较早的报错；点击一键清理后可重新从零开始计数。</p>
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
              disabled={clearing || !summary || totalErrors === 0}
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
