import { AlertTriangle, ArrowRight, Check, CheckCircle2, Minus, RefreshCw, Repeat2, X, XCircle } from 'lucide-react';
import { planLabel } from '@shared/format';
import type {
  AccountView,
  HistorySummary,
  QuotaWindow,
  SwitchCheckStatus,
  SwitchProgressEvent,
  SwitchResult,
  SwitchStage,
  SwitchStageKey,
  SwitchStageStatus
} from '@shared/types';
import { accountDisplayName, windowChipLabel } from '../lib/format';
import { Modal } from './Modal';

interface SwitchConfirmModalProps {
  target: AccountView;
  current?: AccountView;
  history?: HistorySummary;
  threshold: number;
  checkingQuota: boolean;
  busy: boolean;
  progress: SwitchProgressEvent | null;
  result: SwitchResult | null;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
  onDone: () => void;
}

const INITIAL_STAGES: Array<{ key: SwitchStageKey; label: string }> = [
  { key: 'prepare', label: '检查目标凭证' },
  { key: 'capture', label: '备份当前登录' },
  { key: 'checkpoint', label: '记录任务断点' },
  { key: 'close', label: '关闭 Codex 进程' },
  { key: 'write', label: '写入登录凭证' },
  { key: 'verify', label: '校验身份与历史' },
  { key: 'runtime', label: '检测运行状态' },
  { key: 'relaunch', label: '重新打开 Codex' },
  { key: 'resume', label: '生成续接点' }
];

interface QuotaDigest {
  tone: 'ok' | 'low' | 'exhausted' | 'unknown';
  detail: string;
}

function digestQuota(account: AccountView | undefined, threshold: number): QuotaDigest {
  if (!account || account.authMode !== 'oauth' || !account.quota) {
    return { tone: 'unknown', detail: '暂无额度数据' };
  }
  const windows = [account.quota.primary, account.quota.secondary].filter(Boolean) as QuotaWindow[];
  if (!windows.length) return { tone: 'unknown', detail: '暂无额度数据' };
  const detail = windows
    .map((window) => windowChipLabel(window) + ' ' + Math.round(window.remainingPercent) + '%')
    .join(' · ');
  const exhausted =
    account.quota.limitReached ||
    windows.some((window) => window.limitReached || window.usedPercent >= 100 || window.remainingPercent <= 0);
  if (exhausted) return { tone: 'exhausted', detail };
  const lowest = Math.min(...windows.map((window) => window.remainingPercent));
  if (lowest <= threshold) return { tone: 'low', detail };
  return { tone: 'ok', detail };
}

function StageIcon({ status }: { status: SwitchStageStatus }) {
  if (status === 'running') return <RefreshCw size={14} className="spin" />;
  if (status === 'done') return <Check size={14} />;
  if (status === 'failed') return <X size={14} />;
  if (status === 'skipped') return <Minus size={14} />;
  return <span className="stage-dot" />;
}

function CheckIcon({ status }: { status: SwitchCheckStatus }) {
  if (status === 'pass') return <CheckCircle2 size={15} />;
  if (status === 'warn') return <AlertTriangle size={15} />;
  if (status === 'fail') return <XCircle size={15} />;
  return <Minus size={15} />;
}

export function SwitchConfirmModal({
  target,
  current,
  history,
  threshold,
  checkingQuota,
  busy,
  progress,
  result,
  error,
  onClose,
  onConfirm,
  onDone
}: SwitchConfirmModalProps) {
  const targetName = accountDisplayName(target);
  const preserved = history ? history.sessionFiles + history.archivedFiles : 0;
  const currentQuota = digestQuota(current, threshold);
  const targetQuota = digestQuota(target, threshold);
  const stages: SwitchStage[] =
    result?.stages ??
    progress?.stages ??
    INITIAL_STAGES.map((stage) => ({ key: stage.key, label: stage.label, status: 'pending' as const }));
  const completed = stages.filter((stage) => stage.status === 'done' || stage.status === 'skipped').length;
  const closeModal = (): void => {
    if (busy) return;
    if (result) onDone();
    else onClose();
  };

  if (result) {
    const passCount = result.checks.filter((check) => check.status === 'pass').length;
    return (
      <Modal titleId="switch-account-title" onClose={closeModal} className="modal--switch modal--result">
        <div className="dialog">
          <div className="dialog__head">
            <div className="dialog__icon dialog__icon--success">
              <CheckCircle2 size={20} />
            </div>
            <button className="icon-btn dialog__close" onClick={onDone} aria-label="完成">
              <X size={16} />
            </button>
          </div>
          <h2 id="switch-account-title">已切换到 {targetName}</h2>

          {result.refreshError && (
            <div className="notice notice--warn dialog__notice">
              <AlertTriangle size={15} />
              <span>额度刷新未完成：{result.refreshError}</span>
            </div>
          )}
          {result.targetQuota === 'exhausted' && (
            <div className="notice notice--warn dialog__notice">
              <AlertTriangle size={15} />
              <span>目标账户额度已用尽，请注意重置时间。</span>
            </div>
          )}
          {result.warnings?.map((warning) => (
            <div className="notice notice--warn dialog__notice" key={warning}>
              <AlertTriangle size={15} />
              <span>{warning}</span>
            </div>
          ))}
          {!result.processControl?.wasRunning && result.runtime.codexProcessRunning && (
            <div className="notice notice--warn dialog__notice">
              <AlertTriangle size={15} />
              <span>Codex 正在运行，重启后新登录生效。</span>
            </div>
          )}

          <div className="result-summary">
            <span>{passCount}/{result.checks.length} 项检测通过</span>
            <span>{completed}/{stages.length} 个阶段完成</span>
          </div>

          <div className="check-list">
            {result.checks.map((check) => (
              <div className={'check-row check-row--' + check.status} key={check.id}>
                <span className="check-row__icon"><CheckIcon status={check.status} /></span>
                <span className="check-row__label">{check.label}</span>
                <span className="check-row__detail">{check.detail}</span>
              </div>
            ))}
          </div>

          <div className="dialog__actions">
            <button className="btn btn--primary" onClick={onDone} data-autofocus>
              完成
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  if (busy || error) {
    return (
      <Modal titleId="switch-account-title" onClose={closeModal} className="modal--switch">
        <div className="dialog">
          <div className="dialog__head">
            <div className={'dialog__icon ' + (error ? 'dialog__icon--danger' : 'dialog__icon--blue')}>
              {error ? <AlertTriangle size={20} /> : <RefreshCw size={19} className="spin" />}
            </div>
            {!busy && (
              <button className="icon-btn dialog__close" onClick={onClose} aria-label="关闭">
                <X size={16} />
              </button>
            )}
          </div>
          <h2 id="switch-account-title">{error ? '切换未完成' : '正在切换到 ' + targetName}</h2>
          {error && <p className="dialog__lead">{error}</p>}

          <div className="stage-progress">
            <span>切换与检测进度</span>
            <span>{completed}/{stages.length}</span>
          </div>
          <div className="stage-list">
            {stages.map((stage) => (
              <div className={'stage-row stage-row--' + stage.status} key={stage.key}>
                <span className="stage-row__icon"><StageIcon status={stage.status} /></span>
                <span className="stage-row__label">{stage.label}</span>
                <span className="stage-row__detail">{stage.detail ?? (stage.status === 'pending' ? '等待中' : '')}</span>
              </div>
            ))}
          </div>

          {error && (
            <div className="dialog__actions">
              <button className="btn btn--secondary" onClick={onClose}>关闭</button>
              <button className="btn btn--primary" onClick={onConfirm} data-autofocus>
                <RefreshCw size={14} />
                重试
              </button>
            </div>
          )}
        </div>
      </Modal>
    );
  }

  return (
    <Modal titleId="switch-account-title" onClose={onClose} className="modal--switch">
      <div className="dialog">
        <div className="dialog__head">
          <div className="dialog__icon dialog__icon--blue">
            <Repeat2 size={20} />
          </div>
          <button className="icon-btn dialog__close" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <h2 id="switch-account-title">切换到 {targetName}？</h2>

        <div className="switch-card">
          <div className="switch-card__side">
            <span className="switch-card__label">当前账户</span>
            <strong>{current ? accountDisplayName(current) : '未识别的本机账户'}</strong>
            <span>{current?.email ?? (current?.planType ? planLabel(current.planType) + ' 账户' : '本机登录')}</span>
            {current && current.authMode === 'oauth' && (
              <span className={'switch-card__quota switch-card__quota--' + currentQuota.tone}>{currentQuota.detail}</span>
            )}
          </div>
          <ArrowRight size={16} className="switch-card__arrow" />
          <div className="switch-card__side">
            <span className="switch-card__label">切换为</span>
            <strong>{targetName}</strong>
            <span>{target.email ?? planLabel(target.planType) + ' 账户'}</span>
            <span className={'switch-card__quota switch-card__quota--' + targetQuota.tone}>{targetQuota.detail}</span>
          </div>
        </div>

        {checkingQuota ? (
          <div className="switch-checking">
            <RefreshCw size={13} className="spin" />
            <span>正在检查目标额度</span>
          </div>
        ) : target.status === 'reauth' ? (
          <div className="notice notice--warn switch-warning">
            <AlertTriangle size={15} />
            <span>目标凭证已失效，需要重新登录后再切换。</span>
          </div>
        ) : targetQuota.tone === 'exhausted' ? (
          <div className="notice notice--warn switch-warning">
            <AlertTriangle size={15} />
            <span>目标账户额度已用尽（{targetQuota.detail}），切换后可能无法继续使用。</span>
          </div>
        ) : targetQuota.tone === 'low' ? (
          <div className="notice notice--warn switch-warning">
            <AlertTriangle size={15} />
            <span>目标账户额度偏低（{targetQuota.detail}）。</span>
          </div>
        ) : targetQuota.tone === 'unknown' ? (
          <div className="notice notice--neutral switch-warning">
            <AlertTriangle size={15} />
            <span>目标账户暂无额度数据，切换时会自动检查。</span>
          </div>
        ) : null}

        <ul className="keep-list">
          <li>
            <Check size={15} />
            <span>聊天记录与项目</span>
            <strong>{preserved > 0 ? preserved + ' 个会话文件' : '保留'}</strong>
          </li>
          <li>
            <Check size={15} />
            <span>config.toml 与 MCP</span>
            <strong>不修改</strong>
          </li>
          <li>
            <Check size={15} />
            <span>原登录凭证</span>
            <strong>加密备份</strong>
          </li>
          <li>
            <Check size={15} />
            <span>任务断点</span>
            <strong>自动记录</strong>
          </li>
          <li>
            <Check size={15} />
            <span>Codex 进程</span>
            <strong>运行时自动重启</strong>
          </li>
        </ul>

        <div className="dialog__actions">
          <button className="btn btn--secondary" onClick={onClose}>
            取消
          </button>
          <button className="btn btn--primary" onClick={onConfirm} data-autofocus>
            <Repeat2 size={15} />
            切换并检测
          </button>
        </div>
      </div>
    </Modal>
  );
}
