import { BatchAdd } from './BatchAdd';
import { BrowserLogin } from './BrowserLogin';
import { useEffect, useState } from 'react';
import {
  ClipboardPaste,
  ListPlus,
  Fingerprint,
  FileJson,
  KeyRound,
  Laptop,
  RefreshCw,
  ScanSearch,
  Sparkles,
  Upload,
} from 'lucide-react';
import { tauri } from '../api';
import type { AddResult, LocalCandidate, ScanResult } from '../types';
import { cn, errorMessage, formatDateTime, relativeTime } from '../lib';
import { Card, Modal, Pill } from './UI';

interface Props {
  open: boolean;
  onClose: () => void;
  onDone: (result: AddResult) => void;
}

type Tab = 'batch' | 'login' | 'scan' | 'json' | 'manual';

export function AddAccountModal({ open, onClose, onDone }: Props) {
  const [tab, setTab] = useState<Tab>('login');
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [raw, setRaw] = useState('');
  const [label, setLabel] = useState('');
  const [note, setNote] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [idToken, setIdToken] = useState('');
  const [accountId, setAccountId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runScan = async () => {
    setScanning(true);
    setError(null);
    try {
      setScan(await tauri.scanLocal());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTab('login');
  }, [open]);

  const importCandidate = async (candidate: LocalCandidate) => {
    setImportingId(candidate.id);
    setError(null);
    try {
      const result = await tauri.importLocal(candidate.id);
      onDone(result);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setImportingId(null);
    }
  };

  const submitJson = async () => {
    if (!raw.trim()) {
      setError('请粘贴 auth.json 内容。');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const input: Record<string, unknown> = { kind: 'auth_json', raw };
      if (label.trim()) input.label = label.trim();
      if (note.trim()) input.note = note.trim();
      const result = await tauri.addCredential(input);
      onDone(result);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const submitManual = async () => {
    if (!accessToken.trim()) {
      setError('请填写访问令牌（Access Token）。');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const input: Record<string, unknown> = { kind: 'fields', access_token: accessToken.trim() };
      if (label.trim()) input.label = label.trim();
      if (note.trim()) input.note = note.trim();
      if (refreshToken.trim()) input.refresh_token = refreshToken.trim();
      if (idToken.trim()) input.id_token = idToken.trim();
      if (accountId.trim()) input.account_id = accountId.trim();
      const result = await tauri.addCredential(input);
      onDone(result);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      busy={!!importingId || submitting}
      onClose={onClose}
      title="添加 Codex 账户"
      subtitle="凭证加密保存在本机"
      size="lg"
      footer={
        tab === 'login' || tab === 'batch' ? null : tab === 'json' ? (
          <>
            <button type="button" className="btn btn--ghost" disabled={submitting} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void submitJson()}
              disabled={submitting}
            >
              {submitting ? '保存中…' : '解析并添加'}
            </button>
          </>
        ) : tab === 'manual' ? (
          <>
            <button type="button" className="btn btn--ghost" disabled={submitting} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void submitManual()}
              disabled={submitting}
            >
              {submitting ? '保存中…' : '保存凭证'}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn--ghost" disabled={!!importingId} onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => void runScan()}
              disabled={scanning || !!importingId}
            >
              <RefreshCw size={14} className={cn(scanning && 'spin')} /> 重新扫描
            </button>
          </>
        )
      }
    >
      <div className="add-tabs" aria-label="添加方式">
        {(
          [
            ['login', '登录添加', Fingerprint],
            ['batch', '批量添加', ListPlus],
            ['scan', '本机扫描', Laptop],
            ['json', '导入 JSON', FileJson],
            ['manual', '手动令牌', KeyRound],
          ] as const
        ).map(([id, title, Icon]) => (
          <button
            key={id}
            type="button"
            disabled={submitting || !!importingId}
            aria-pressed={tab === id}
            className={cn('add-tab', tab === id && 'is-active')}
            onClick={() => {
              setTab(id);
              setError(null);
              if (id === 'scan' && !scan && !scanning) void runScan();
            }}
          >
            <Icon size={16} />
            <strong>{title}</strong>
          </button>
        ))}
      </div>
      {tab === 'batch' && <BatchAdd done={onDone} busy={setSubmitting} />}
      {tab === 'login' && (
        <BrowserLogin
          done={(result) => {
            onDone(result);
            onClose();
          }}
        />
      )}

      {error ? (
        <div className="form-error">
          <Sparkles size={14} /> {error}
        </div>
      ) : null}

      {tab === 'scan' && (
        <div className="scan-tab">
          <details>
            <summary>扫描位置</summary>
            <div className="scan-paths">
              {(scan?.paths || []).map((path) => (
                <div key={path.path} className={cn('scan-path', path.exists && path.readable && 'is-found')}>
                  <span className="scan-path__dot" />
                  <div>
                    <strong>{path.origin}</strong>
                    <span className="mono ellipsis">{path.path}</span>
                  </div>
                  <Pill tone={path.exists && path.readable ? 'ok' : 'neutral'}>
                    {path.exists ? (path.readable ? '可读' : '不可读') : '未找到'}
                  </Pill>
                </div>
              ))}
            </div>
          </details>
          {scanning ? (
            <div className="scan-loading">
              <ScanSearch size={18} className="spin" /> 正在扫描本机 Codex 登录位置…
            </div>
          ) : scan?.candidates?.length ? (
            <div className="candidate-list">
              {scan.candidates.map((candidate) => (
                <Card
                  key={candidate.id}
                  className="candidate-card"
                  tone={candidate.status === 'new' ? 'accent' : 'default'}
                >
                  <div className="candidate-card__icon">
                    {candidate.authMode === 'api_key' ? <KeyRound size={19} /> : <Sparkles size={19} />}
                  </div>
                  <div className="candidate-card__text">
                    <div className="candidate-card__title">
                      <strong>{candidate.name || candidate.email || '未命名凭证'}</strong>
                      <Pill
                        tone={
                          candidate.status === 'new'
                            ? 'info'
                            : candidate.status === 'update'
                              ? 'ok'
                              : 'danger'
                        }
                      >
                        {candidate.status === 'new'
                          ? '新发现'
                          : candidate.status === 'update'
                            ? '可更新'
                            : '无效'}
                      </Pill>
                      {candidate.planType ? (
                        <Pill tone="violet">{candidate.planType.toUpperCase()}</Pill>
                      ) : null}
                    </div>
                    <span>{candidate.email || candidate.accountId || candidate.origin}</span>
                    <small className="mono ellipsis">{candidate.path}</small>
                    {candidate.error ? <small className="is-danger">{candidate.error}</small> : null}
                  </div>
                  <div className="candidate-card__side">
                    <small>
                      {candidate.modifiedAt
                        ? relativeTime(candidate.modifiedAt)
                        : formatDateTime(scan.scannedAt)}
                    </small>
                    <button
                      type="button"
                      className="btn btn--primary btn--sm"
                      onClick={() => void importCandidate(candidate)}
                      disabled={!candidate.status || candidate.status === 'invalid' || !!importingId}
                    >
                      {importingId === candidate.id ? (
                        '导入中…'
                      ) : (
                        <>
                          <Upload size={13} /> {candidate.status === 'update' ? '同步更新' : '导入'}
                        </>
                      )}
                    </button>
                  </div>
                </Card>
              ))}
            </div>
          ) : (
            <div className="scan-empty">
              <ScanSearch size={22} />
              <strong>没有扫描到本机 Codex 登录</strong>
              <span>可改用登录添加，或导入 auth.json。</span>
            </div>
          )}
        </div>
      )}

      {tab === 'json' && (
        <div className="add-form">
          <label className="json-picker">
            <input
              type="file"
              aria-label="选择凭证文件"
              accept=".json,application/json"
              disabled={submitting}
              onChange={async (e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (!file) return;
                setRaw('');
                if (file.size > 1_000_000) {
                  setError('请选择不超过 1 MB 的文件。');
                  return;
                }
                setSubmitting(true);
                try {
                  setRaw(await file.text());
                  setError(null);
                } catch {
                  setError('文件读取失败。');
                } finally {
                  setSubmitting(false);
                }
              }}
            />
            <Upload size={18} /> 选择凭证文件 <small>JSON · 1 MB</small>
          </label>
          <label>
            <span>或粘贴 auth.json</span>
            <textarea
              className="mono secret-text"
              autoComplete="off"
              spellCheck={false}
              rows={5}
              value={raw}
              onChange={(e) => setRaw(e.target.value)}
              placeholder={
                '{\n  "OPENAI_API_KEY": null,\n  "tokens": { "access_token": "…", "refresh_token": "…", "id_token": "…" }\n}'
              }
            />
          </label>
          <div className="form-grid">
            <label>
              <span>账户标签（可选）</span>
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例如：主力账户" />
            </label>
            <label>
              <span>备注（可选）</span>
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="团队 / 用途 / 计费信息"
              />
            </label>
          </div>
          <div className="form-hint">
            <ClipboardPaste size={14} /> 支持单账户、嵌套凭证和 Bearer 令牌。
          </div>
        </div>
      )}

      {tab === 'manual' && (
        <div className="add-form">
          <div className="form-grid">
            <label>
              <span>账户标签（可选）</span>
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例如：Ops 备用" />
            </label>
            <label>
              <span>备注（可选）</span>
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="团队共享 · 月度续费"
              />
            </label>
          </div>
          <label>
            <span>
              Access Token <em>*</em>
            </span>
            <textarea
              className="mono secret-text"
              autoComplete="off"
              spellCheck={false}
              rows={3}
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              placeholder="eyJhbGciOi…"
            />
          </label>
          <div className="form-grid">
            <label>
              <span>Refresh Token</span>
              <textarea
                className="mono secret-text"
                autoComplete="off"
                spellCheck={false}
                rows={2}
                value={refreshToken}
                onChange={(e) => setRefreshToken(e.target.value)}
                placeholder="可选，用于静默续期"
              />
            </label>
            <label>
              <span>ID Token</span>
              <textarea
                className="mono secret-text"
                autoComplete="off"
                spellCheck={false}
                rows={2}
                value={idToken}
                onChange={(e) => setIdToken(e.target.value)}
                placeholder="可选，用于读取会员身份"
              />
            </label>
          </div>
          <label>
            <span>Account ID（可选）</span>
            <input
              className="mono"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              placeholder="ChatGPT Account ID"
            />
          </label>
        </div>
      )}
    </Modal>
  );
}
