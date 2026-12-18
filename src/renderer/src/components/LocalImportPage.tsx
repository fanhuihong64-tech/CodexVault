import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronLeft, Download, FileJson, FileSearch, Plus, RefreshCw, RotateCw } from 'lucide-react';
import { planLabel } from '@shared/format';
import type { AddResult, LocalCandidate, ScanResult } from '@shared/types';
import { formatDate, formatDateTime, maskId, relativeTime } from '../lib/format';

interface LocalImportPageProps {
  onImported: (result: AddResult) => void;
  onAddManual: () => void;
  onBack?: () => void;
}

export function LocalImportPage({ onImported, onAddManual, onBack }: LocalImportPageProps) {
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setImportError(null);
    window.codexvault
      .scanLocal()
      .then((result) => {
        if (!cancelled) setScan(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '扫描失败，请重试。');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const rescan = (): void => setTick((value) => value + 1);

  const handleImport = async (candidate: LocalCandidate): Promise<void> => {
    if (busyId) return;
    setBusyId(candidate.id);
    setImportError(null);
    try {
      const result = await window.codexvault.importLocal(candidate.id);
      if (!result.ok) {
        setImportError(result.error);
        return;
      }
      onImported(result.data);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '导入失败，请重新扫描。');
    } finally {
      setBusyId(null);
    }
  };

  const candidates = scan?.candidates ?? [];
  const validCount = candidates.filter((candidate) => candidate.status !== 'invalid').length;

  return (
    <main className="page-scroll">
      <div className="page page--wide">
        <header className="page-head">
          <div className="account-head">
            {onBack && (
              <button className="icon-btn" onClick={onBack} aria-label="返回" title="返回">
                <ChevronLeft size={17} />
              </button>
            )}
            <div>
              <h1>本机导入</h1>
            </div>
          </div>
          <div className="page-actions">
            <button className="btn btn--secondary" onClick={rescan} disabled={loading || !!busyId}>
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
              重新扫描
            </button>
            <button className="btn btn--secondary" onClick={onAddManual} disabled={!!busyId}>
              <Plus size={15} />
              手动添加
            </button>
          </div>
        </header>

        {importError && (
          <div className="notice notice--danger">
            <AlertCircle size={16} />
            <span>{importError}</span>
          </div>
        )}
        {error && (
          <div className="notice notice--danger">
            <AlertCircle size={16} />
            <span>{error}</span>
            <button className="btn btn--secondary btn--xs" onClick={rescan}>重试</button>
          </div>
        )}

        <section className="block">
          <div className="block__head">
            <h2>发现的凭证 <span className="count">{validCount}</span></h2>
            {scan && !loading && <span className="block__meta">扫描于 {relativeTime(scan.scannedAt, Date.now())}</span>}
          </div>

          {loading ? (
            <div className="list-card list-card--loading">
              <RefreshCw size={18} className="spin" />
              <span>正在扫描本机凭证位置…</span>
            </div>
          ) : candidates.length === 0 && !error ? (
            <div className="empty-card">
              <span className="empty-card__icon"><FileSearch size={24} /></span>
              <strong>没有发现本机 Codex 凭证</strong>
              <div className="empty-card__actions">
                <button className="btn btn--primary" onClick={onAddManual}><Plus size={15} />手动添加</button>
                <button className="btn btn--secondary" onClick={rescan}><RefreshCw size={15} />重新扫描</button>
              </div>
            </div>
          ) : (
            <div className="list-card">
              {candidates.map((candidate) => {
                const invalid = candidate.status === 'invalid';
                const isUpdate = candidate.status === 'update';
                const title = candidate.email || candidate.name || (candidate.authMode === 'api_key' ? 'Codex API Key' : '未命名的 Codex 凭证');
                return (
                  <div className={'candidate-row' + (invalid ? ' is-invalid' : '')} key={candidate.id}>
                    <span className="candidate-row__icon"><FileJson size={19} /></span>
                    <div className="candidate-row__main">
                      <div className="candidate-row__title">
                        <strong>{title}</strong>
                        {!invalid && candidate.planType && (
                          <span className={'plan-tag plan-tag--' + candidate.planType.toLowerCase()}>{planLabel(candidate.planType)}</span>
                        )}
                        <span className={'state-pill state-pill--' + (invalid ? 'danger' : isUpdate ? 'blue' : 'ok')}>
                          {invalid ? '无法解析' : isUpdate ? '已保存' : '新发现'}
                        </span>
                      </div>
                      <div className="candidate-row__path" title={candidate.path}>{candidate.path}</div>
                      {invalid ? (
                        <div className="candidate-row__error"><AlertCircle size={13} />{candidate.error ?? '不是有效的 Codex 凭证。'}</div>
                      ) : (
                        <div className="candidate-row__meta">
                          <span>{candidate.origin}</span>
                          {candidate.modifiedAt && <span>修改于 {formatDateTime(candidate.modifiedAt)}</span>}
                          {candidate.accountId && <span>ID {maskId(candidate.accountId)}</span>}
                          {candidate.tokenExpiresAt && <span>令牌到期 {formatDate(candidate.tokenExpiresAt)}</span>}
                          {candidate.authMode === 'api_key' && <span>仅保存凭证</span>}
                        </div>
                      )}
                    </div>
                    <div className="candidate-row__action">
                      {invalid ? (
                        <span className="text-muted">不可导入</span>
                      ) : (
                        <button
                          className={'btn ' + (isUpdate ? 'btn--secondary' : 'btn--primary')}
                          onClick={() => void handleImport(candidate)}
                          disabled={busyId !== null}
                        >
                          {busyId === candidate.id ? <RotateCw size={15} className="spin" /> : isUpdate ? <RotateCw size={15} /> : <Download size={15} />}
                          {busyId === candidate.id ? '导入中…' : isUpdate ? '同步更新' : '导入'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="block">
          <div className="block__head">
            <h2>扫描位置</h2>
          </div>
          <div className="list-card path-card">
            {(scan?.paths ?? []).map((item) => {
              const found = item.exists && item.readable !== false;
              const unreadable = item.exists && item.readable === false;
              return (
                <div className={'path-row' + (found ? ' is-found' : '')} key={item.path}>
                  <span className="path-row__state">
                    {found ? <CheckCircle2 size={15} /> : <span className="path-row__dot" />}
                  </span>
                  <div className="path-row__main">
                    <code>{item.path}</code>
                    <span>{item.origin}{item.note ? ' · ' + item.note : ''}</span>
                  </div>
                  <span className="path-row__tag">{found ? '已找到' : unreadable ? '不可读' : '未找到'}</span>
                </div>
              );
            })}
            {!loading && !(scan?.paths ?? []).length && <div className="path-row"><span className="text-muted">没有可检查的位置。</span></div>}
          </div>
        </section>
      </div>
    </main>
  );
}
