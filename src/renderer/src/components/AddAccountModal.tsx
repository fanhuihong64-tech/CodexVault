import { useRef, useState, type DragEvent, type FormEvent } from 'react';
import { AlertCircle, Check, FileJson, FileUp, KeyRound, ListPlus, LockKeyhole, LogIn, RefreshCw, X } from 'lucide-react';
import type { AddCredentialInput, AddResult, VaultSnapshot } from '@shared/types';
import { useLoginFlow } from '../hooks/useLoginFlow';
import { useBatchLogin } from '../hooks/useBatchLogin';
import { parseLoginLines } from '../lib/login-lines';
import { Modal } from './Modal';
import { LoginProgress } from './LoginProgress';

export interface BatchDonePayload {
  snapshot?: VaultSnapshot;
  created: number;
  updated: number;
  failed: number;
  cancelled: boolean;
}

interface AddAccountModalProps {
  onClose: () => void;
  onAdded: (result: AddResult) => void;
  onBatchDone: (result: BatchDonePayload) => void;
}

type TabKey = 'json' | 'fields' | 'login' | 'batch';

const BATCH_PHASE_LABEL: Record<string, string> = {
  launch: '打开登录页',
  email: '填入账号',
  password: '填入密码',
  totp: '2FA 验证',
  consent: '确认授权',
  challenge: '等待人机验证',
  manual: '需要手动处理',
  exchange: '获取凭证',
  saving: '同步账户',
  done: '完成',
  failed: '失败',
  cancelled: '已取消'
};

const PLACEHOLDER_JSON = '{\n  "tokens": {\n    "access_token": "eyJ...",\n    "refresh_token": "...",\n    "id_token": "eyJ...",\n    "account_id": "..."\n  }\n}';
const MAX_FILE_BYTES = 1_000_000;

export function AddAccountModal({ onClose, onAdded, onBatchDone }: AddAccountModalProps) {
  const [tab, setTab] = useState<TabKey>('json');
  const [rawJson, setRawJson] = useState('');
  const [fileName, setFileName] = useState('');
  const [label, setLabel] = useState('');
  const [note, setNote] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [idToken, setIdToken] = useState('');
  const [accountId, setAccountId] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [batchText, setBatchText] = useState('');
  const [showSecrets, setShowSecrets] = useState(false);
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const dragDepth = useRef(0);
  const flow = useLoginFlow({ onSuccess: (result) => onAdded(result) });
  const batch = useBatchLogin();

  const switchTab = (next: TabKey): void => {
    if (next === tab || submitting || flow.busy || batch.running) return;
    if (tab === 'batch' && batch.finished) batch.reset();
    setTab(next);
    setError(null);
    flow.reset();
  };

  const finishBatch = (): void => {
    const summary = batch.summary;
    onBatchDone({
      ...(summary?.snapshot ? { snapshot: summary.snapshot } : {}),
      created: summary?.created ?? 0,
      updated: summary?.updated ?? 0,
      failed: summary?.failed ?? 0,
      cancelled: summary?.cancelled ?? false
    });
  };

  const pickFile = async (): Promise<void> => {
    setError(null);
    try {
      const result = await window.codexvault.pickAuthFile();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (!result.data) return;
      setFileName(result.data.fileName);
      setRawJson(result.data.content);
      setTab('json');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取文件失败');
    }
  };

  const readDroppedFile = async (file: File): Promise<void> => {
    if (file.size > MAX_FILE_BYTES) {
      setError('文件超过 1 MB');
      return;
    }
    try {
      setRawJson(await file.text());
      setFileName(file.name);
      setTab('json');
      setError(null);
    } catch {
      setError('读取文件失败');
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void readDroppedFile(file);
  };

  // Accepts bundles pasted as email----password----totp and splits them into the three fields.
  const changeEmail = (value: string): void => {
    if (value.includes('----')) {
      const parts = value.split('----').map((part) => part.trim());
      if (parts.length >= 2 && parts[0]) {
        setEmail(parts[0]);
        setPassword(parts[1] ?? '');
        if (parts[2]) setTotpSecret(parts[2]);
        setError(null);
        return;
      }
    }
    setEmail(value);
    setError(null);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (submitting || flow.busy) return;
    setError(null);
    if (tab === 'batch') {
      const parsed = parseLoginLines(batchText);
      if (!parsed.length) {
        setError('请粘贴至少一行账号。');
        return;
      }
      if (parsed.length > 50) {
        setError('一次最多 50 个账户。');
        return;
      }
      void batch.start(
        parsed.map((entry) => ({
          email: entry.email,
          password: entry.password,
          ...(entry.totpSecret ? { totpSecret: entry.totpSecret } : {}),
          ...(entry.error ? { error: '第 ' + entry.line + ' 行：' + entry.error } : {})
        }))
      );
      return;
    }
    if (tab === 'login') {
      if (!email.trim()) {
        setError('请输入邮箱地址。');
        return;
      }
      if (!password) {
        setError('请输入密码。');
        return;
      }
      void flow.start({
        kind: 'add',
        email: email.trim(),
        password,
        ...(totpSecret.trim() ? { totpSecret: totpSecret.trim() } : {}),
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {})
      });
      return;
    }
    const input: AddCredentialInput =
      tab === 'json'
        ? { kind: 'auth_json', raw: rawJson, label: label.trim() || undefined, note: note.trim() || undefined }
        : { kind: 'fields', accessToken, refreshToken, idToken, accountId, label: label.trim() || undefined, note: note.trim() || undefined };
    setSubmitting(true);
    try {
      const result = await window.codexvault.addCredential(input);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onAdded(result.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。');
    } finally {
      setSubmitting(false);
    }
  };

  const secretClass = 'input textarea token-input' + (showSecrets ? '' : ' is-masked');
  const displayError = error ?? flow.error;
  const loginBusy = tab === 'login' && flow.busy;
  const batchBusy = tab === 'batch' && batch.running;
  const batchFinished = tab === 'batch' && batch.finished && !batch.running;
  const batchLineCount = batchText.split(/\r?\n/).filter((line) => line.trim()).length;
  const tabsLocked = submitting || flow.busy || batch.running;

  return (
    <Modal titleId="add-account-title" onClose={onClose} className="modal--add">
      <form onSubmit={(event) => void submit(event)} noValidate>
        <div className="modal__head">
          <div>
            <h2 id="add-account-title">添加账户</h2>
          </div>
          <button type="button" className="icon-btn modal__close" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'json'}
            className={'tab' + (tab === 'json' ? ' is-active' : '')}
            disabled={tabsLocked}
            onClick={() => switchTab('json')}
          >
            <FileJson size={15} />
            导入 auth.json
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'fields'}
            className={'tab' + (tab === 'fields' ? ' is-active' : '')}
            disabled={tabsLocked}
            onClick={() => switchTab('fields')}
          >
            <KeyRound size={15} />
            手动填写令牌
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'login'}
            className={'tab' + (tab === 'login' ? ' is-active' : '')}
            disabled={tabsLocked}
            onClick={() => switchTab('login')}
          >
            <LogIn size={15} />
            账号登录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'batch'}
            className={'tab' + (tab === 'batch' ? ' is-active' : '')}
            disabled={tabsLocked}
            onClick={() => switchTab('batch')}
          >
            <ListPlus size={15} />
            批量导入
          </button>
        </div>

        <div className="modal__body">
          {loginBusy ? (
            <LoginProgress phase={flow.phase} message={flow.message} step={flow.step} />
          ) : tab === 'json' ? (
            <>
              <div
                className={'dropzone' + (dragOver ? ' is-dragover' : '') + (fileName ? ' has-file' : '')}
                role="button"
                tabIndex={0}
                onClick={() => void pickFile()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    void pickFile();
                  }
                }}
                onDragEnter={(event) => {
                  event.preventDefault();
                  dragDepth.current += 1;
                  setDragOver(true);
                }}
                onDragOver={(event) => event.preventDefault()}
                onDragLeave={() => {
                  dragDepth.current = Math.max(0, dragDepth.current - 1);
                  if (dragDepth.current === 0) setDragOver(false);
                }}
                onDrop={handleDrop}
              >
                <FileUp size={19} />
                <div>
                  <strong>{fileName || '选择或拖入 auth.json'}</strong>
                </div>
              </div>
              <label className="field">
                <div className="field__head">
                  <span>或粘贴 auth.json 内容</span>
                  <span className="field__meta">{rawJson.length.toLocaleString()} 字符</span>
                </div>
                <textarea
                  className="input textarea code-input"
                  rows={6}
                  value={rawJson}
                  onChange={(event) => {
                    setRawJson(event.target.value);
                    if (fileName) setFileName('');
                    setError(null);
                  }}
                  placeholder={PLACEHOLDER_JSON}
                  spellCheck={false}
                  autoComplete="off"
                  data-autofocus
                />
              </label>
            </>
          ) : tab === 'fields' ? (
            <>
              <div className="field__title">
                <span>OAuth 令牌</span>
                <button type="button" className="link-btn" onClick={() => setShowSecrets((value) => !value)}>
                  {showSecrets ? '隐藏' : '显示'}
                </button>
              </div>
              <label className="field">
                <div className="field__head">
                  <span>Access Token <em>*</em></span>
                </div>
                <textarea
                  className={secretClass}
                  rows={2}
                  value={accessToken}
                  onChange={(event) => {
                    setAccessToken(event.target.value);
                    setError(null);
                  }}
                  placeholder="eyJhbGciOi…"
                  spellCheck={false}
                  autoComplete="off"
                  data-autofocus
                />
              </label>
              <div className="field-grid">
                <label className="field">
                  <div className="field__head">
                    <span>Refresh Token</span>
                    <span className="field__meta">可选</span>
                  </div>
                  <textarea
                    className={secretClass}
                    rows={2}
                    value={refreshToken}
                    onChange={(event) => {
                      setRefreshToken(event.target.value);
                      setError(null);
                    }}
                    placeholder="refresh_token"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                <label className="field">
                  <div className="field__head">
                    <span>ID Token</span>
                    <span className="field__meta">可选</span>
                  </div>
                  <textarea
                    className={secretClass}
                    rows={2}
                    value={idToken}
                    onChange={(event) => {
                      setIdToken(event.target.value);
                      setError(null);
                    }}
                    placeholder="id_token"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
              </div>
              <label className="field field--spaced">
                <div className="field__head">
                  <span>ChatGPT 账户 ID</span>
                  <span className="field__meta">可选</span>
                </div>
                <input
                  className="input"
                  value={accountId}
                  onChange={(event) => {
                    setAccountId(event.target.value);
                    setError(null);
                  }}
                  placeholder="3f0c1a2b-…"
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
            </>
          ) : tab === 'login' ? (
            <>
              <label className="field">
                <div className="field__head">
                  <span>邮箱 <em>*</em></span>
                </div>
                <input
                  className="input"
                  type="email"
                  value={email}
                  onChange={(event) => changeEmail(event.target.value)}
                  placeholder="name@example.com"
                  autoComplete="off"
                  spellCheck={false}
                  data-autofocus
                />
              </label>
              <label className="field">
                <div className="field__head">
                  <span>密码 <em>*</em></span>
                  <button type="button" className="link-btn" onClick={() => setShowLoginPassword((value) => !value)}>
                    {showLoginPassword ? '隐藏' : '显示'}
                  </button>
                </div>
                <input
                  className="input"
                  type={showLoginPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setError(null);
                  }}
                  placeholder="账户密码"
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <div className="field__head">
                  <span>2FA 密钥</span>
                  <span className="field__meta">可选</span>
                </div>
                <input
                  className="input"
                  value={totpSecret}
                  onChange={(event) => {
                    setTotpSecret(event.target.value);
                    setError(null);
                  }}
                  placeholder="Base32 密钥或 otpauth:// 链接"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </>
          ) : (
            <>
              {batchBusy || batchFinished ? (
                <div className="batch-panel">
                  <div className="batch-head">
                    <span>
                      已完成 {batch.items.filter((item) => item.status === 'done').length}/{batch.items.length}
                    </span>
                    {batch.items.some((item) => item.status === 'failed') && (
                      <span className="batch-head__failed">失败 {batch.items.filter((item) => item.status === 'failed').length}</span>
                    )}
                    {batch.summary?.cancelled && <span>已取消</span>}
                  </div>
                  <div className="batch-list" role="status" aria-live="polite">
                    {batch.items.map((item) => (
                      <div className={'batch-row batch-row--' + item.status} key={item.index}>
                        <span className="batch-row__icon">
                          {item.status === 'done' ? (
                            <Check size={13} />
                          ) : item.status === 'running' ? (
                            <RefreshCw size={13} className="spin" />
                          ) : item.status === 'failed' ? (
                            <AlertCircle size={13} />
                          ) : item.status === 'cancelled' ? (
                            <X size={13} />
                          ) : (
                            <span className="stage-dot" />
                          )}
                        </span>
                        <div className="batch-row__main">
                          <strong>{item.email || '第 ' + (item.index + 1) + ' 行'}</strong>
                          <span>
                            {item.status === 'running'
                              ? (item.phase ? BATCH_PHASE_LABEL[item.phase] ?? '登录中' : '登录中') + (item.message ? ' · ' + item.message : '')
                              : item.status === 'done'
                                ? item.message ?? '已添加'
                                : item.status === 'failed'
                                  ? item.error ?? '登录失败'
                                  : item.status === 'cancelled'
                                    ? '已取消'
                                    : '等待中'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <label className="field">
                  <div className="field__head">
                    <span>账号列表</span>
                    <span className="field__meta">{batchLineCount} 行</span>
                  </div>
                  <textarea
                    className="input textarea code-input batch-input"
                    rows={7}
                    value={batchText}
                    onChange={(event) => {
                      setBatchText(event.target.value);
                      setError(null);
                    }}
                    placeholder={'邮箱----密码----2FA密钥\n邮箱----密码----2FA密钥'}
                    spellCheck={false}
                    autoComplete="off"
                    data-autofocus
                  />
                </label>
              )}
            </>
          )}

          {!loginBusy && tab !== 'batch' && (
            <div className="field-grid field-grid--bottom">
              <label className="field">
                <div className="field__head">
                  <span>账户名称</span>
                  <span className="field__meta">可选</span>
                </div>
                <input
                  className="input"
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder="工作账号"
                  maxLength={60}
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <div className="field__head">
                  <span>备注</span>
                  <span className="field__meta">可选</span>
                </div>
                <input
                  className="input"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="团队共享 · 月度续费"
                  maxLength={500}
                  autoComplete="off"
                />
              </label>
            </div>
          )}

          {displayError && (
            <div className="form-error" role="alert">
              <AlertCircle size={15} />
              <span>{displayError}</span>
            </div>
          )}
        </div>

        <div className="modal__footer">
          <span className="modal__secure">
            <LockKeyhole size={13} />
            仅存本机
          </span>
          <div className="modal__actions">
            {loginBusy ? (
              <button type="button" className="btn btn--secondary" onClick={() => void flow.cancel()}>
                取消登录
              </button>
            ) : batchBusy ? (
              <button type="button" className="btn btn--secondary" onClick={() => void batch.cancel()}>
                取消批量登录
              </button>
            ) : batchFinished ? (
              <button type="button" className="btn btn--primary" onClick={finishBatch}>
                完成
              </button>
            ) : (
              <>
                <button type="button" className="btn btn--secondary" onClick={onClose} disabled={submitting}>
                  取消
                </button>
                <button type="submit" className="btn btn--primary" disabled={submitting}>
                  {submitting && <RefreshCw size={15} className="spin" />}
                  {tab === 'login' ? '登录并添加' : tab === 'batch' ? '开始批量登录' : submitting ? '保存中…' : '保存并查询'}
                </button>
              </>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}
