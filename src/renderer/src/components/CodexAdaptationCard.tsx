import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import type { CodexCapabilities, LegacyCleanupResult } from '@shared/types';

interface CodexAdaptationCardProps {
  onNotify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

function supportLabel(value: boolean): string {
  return value ? '支持' : '未检测到';
}

export function CodexAdaptationCard({ onNotify }: CodexAdaptationCardProps) {
  const [caps, setCaps] = useState<CodexCapabilities | null>(null);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [result, setResult] = useState<LegacyCleanupResult | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      setCaps(await window.codexvault.codexCapabilities());
    } catch (err) {
      onNotify('error', '读取 Codex 信息失败', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  const cleanup = async (): Promise<void> => {
    if (cleaning) return;
    setCleaning(true);
    try {
      const response = await window.codexvault.legacyCleanup();
      if (!response.ok) {
        onNotify('error', '彻底清理失败', response.error);
        return;
      }
      setResult(response.data);
      onNotify(
        response.data.ok ? 'success' : 'info',
        response.data.ok ? '已彻底清理老版本残留' : '清理完成，但有步骤失败',
        response.data.message
      );
      await load();
    } catch (err) {
      onNotify('error', '彻底清理失败', err instanceof Error ? err.message : undefined);
    } finally {
      setCleaning(false);
    }
  };

  return (
    <section className="card settings-section">
      <div className="settings-section__head">
        <h2>新版 Codex 适配</h2>
        <div className="settings-section__actions">
          <button type="button" className="btn btn--xs" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'spin' : undefined} />
            重新检测
          </button>
          <button type="button" className="btn btn--xs" onClick={() => void cleanup()} disabled={cleaning}>
            <Trash2 size={13} />
            {cleaning ? '清理中…' : '彻底清理老版本残留'}
          </button>
        </div>
      </div>
      {!caps ? (
        <p className="diag-empty">正在读取 Codex 信息…</p>
      ) : (
        <ul className="diag-detail-list">
          <li className="diag-detail">
            <div className="diag-detail__meta">
              <span className="diag-level diag-level--neutral">版本</span>
              <span className="diag-detail__time">{caps.version ?? '未识别'}</span>
            </div>
            <p className="diag-detail__message">
              {caps.detected ? '核心程序：' + (caps.corePath ?? '未知') : caps.detail ?? '未找到 Codex 核心程序'}
            </p>
          </li>
          <li className="diag-detail">
            <div className="diag-detail__meta">
              <span className="diag-level diag-level--neutral">代理</span>
              <span className="diag-detail__time">
                {caps.envProxyRequired ? '核心原生 + WS 需注入' : supportLabel(caps.nativeSystemProxy)}
              </span>
            </div>
            <p className="diag-detail__message">
              {caps.envProxyRequired
                ? '新版 Codex 的核心 HTTP 可读取系统代理，但 Electron durable WebSocket 仍需注入 HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY；CodexVault 会自动注入并同步用户级变量。'
                : caps.nativeSystemProxy
                  ? '新版 Codex 自行读取系统代理，无需注入代理环境变量。'
                  : '当前 Codex 需要注入代理环境变量才能走系统代理。'}
            </p>
          </li>
          <li className="diag-detail">
            <div className="diag-detail__meta">
              <span className="diag-level diag-level--neutral">通道</span>
              <span className="diag-detail__time">
                模型 {supportLabel(caps.websocketTransport)} · 语音 {supportLabel(caps.realtimeVoice)}
              </span>
            </div>
            <p className="diag-detail__message">
              切换账号时保留 auth.json 的新字段（如 auth_mode），不会削弱新版功能。
            </p>
          </li>
        </ul>
      )}
      {result && (
        <ul className="diag-detail-list">
          {result.steps.map((step) => (
            <li key={step.key} className="diag-detail">
              <div className="diag-detail__meta">
                <span className="diag-level diag-level--neutral">
                  {step.ok ? (step.skipped ? '跳过' : '完成') : '失败'}
                </span>
                <span className="diag-detail__time">{step.label}</span>
              </div>
              {step.detail && <p className="diag-detail__message">{step.detail}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
