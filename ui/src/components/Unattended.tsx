import { useState } from 'react';
import { FolderOpen, Workflow, ShieldCheck } from 'lucide-react';
import { tauri } from '../api';
import type { Settings, VaultSnapshot } from '../types';
import { accountName, errorMessage } from '../lib';
import { Modal, Toggle } from './UI';

export function Unattended({
  snapshot: s,
  saving,
  update,
}: {
  snapshot: VaultSnapshot;
  saving: boolean;
  update: (patch: Partial<Settings>) => void;
}) {
  const plan = s.settings.unattended;
  const accounts = s.accounts.filter((a) => a.authMode === 'oauth');
  const [editing, setEditing] = useState(false);
  const [project, select] = useState('');
  const [ids, choose] = useState<string[]>([]);
  const [error, fail] = useState('');
  const [picking, pick] = useState(false);
  const [source, remember] = useState<string>();
  const enabled = ids.length >= 2 && project && source && source === s.activeAccountId && !picking;
  const armed = plan && s.activeAccountId && plan.accounts.includes(s.activeAccountId);
  const running = ['executing', 'queued'].includes(s.resumePoint?.status || '');
  function toggle(on: boolean) {
    if (!on) {
      update({ unattended: null, autoSwitchOnLowQuota: false });
      return;
    }
    remember(s.activeAccountId);
    choose(s.activeAccountId ? [s.activeAccountId] : []);
    select('');
    fail('');
    setEditing(true);
  }
  async function folder() {
    pick(true);
    fail('');
    try {
      const value = await tauri.pickProject();
      if (value) select(value);
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      pick(false);
    }
  }
  return (
    <section className="autopilot" data-on={!!plan}>
      <div className="auto-row">
        <span className="auto-icon">
          <Workflow size={20} />
        </span>
        <Toggle
          label="无人值守续接"
          disabled={saving}
          checked={!!plan}
          onChange={toggle}
          hint={
            plan
              ? running
                ? '续接中 · 关闭将请求停止当前轮次'
                : armed
                  ? '等待额度中断 · 关闭时一并停止自动切换'
                  : '当前账户未授权，已暂停'
              : '额度耗尽后换号，在原会话继续写代码、运行命令。'
          }
        />
      </div>
      {plan && (
        <div className="auto-meta">
          <FolderOpen size={15} />
          <span className="ellipsis" title={plan.project}>
            {plan.project}
          </span>
          <small>{plan.accounts.length} 个账户</small>
        </div>
      )}
      <Modal
        open={editing}
        busy={picking}
        size="sm"
        title="授权无人值守续接"
        onClose={() => setEditing(false)}
        footer={
          <>
            <button className="btn" disabled={picking} onClick={() => setEditing(false)}>
              取消
            </button>
            <button
              className="btn btn--primary"
              disabled={!enabled || saving}
              onClick={() => {
                setEditing(false);
                update({
                  unattended: { project, accounts: ids },
                  autoSwitchOnLowQuota: true,
                  ...(!s.settings.liveRefreshSecs && !s.settings.refreshIntervalMin
                    ? { refreshIntervalMin: 5 }
                    : {}),
                });
              }}
            >
              <ShieldCheck size={16} />
              授权并开启
            </button>
          </>
        }
      >
        <div className="auto-form">
          <strong>允许写入的项目</strong>
          <button className="btn auto-folder" onClick={folder} disabled={picking}>
            <FolderOpen size={16} />
            <span className="ellipsis" title={project}>
              {project || '选择项目文件夹'}
            </span>
          </button>
          <strong>允许共享原会话的账户</strong>
          <div className="auto-list">
            {accounts.map((a) => (
              <label key={a.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(a.id)}
                  disabled={a.id === source || a.needsRelogin}
                  onChange={(e) =>
                    choose(e.target.checked ? [...ids, a.id] : ids.filter((id) => id !== a.id))
                  }
                />
                <span className="ellipsis">{accountName(a)}</span>
                <small className="ellipsis">{a.email}</small>
                {a.id === source ? <small>当前</small> : a.needsRelogin ? <small>需登录</small> : null}
              </label>
            ))}
          </div>
          {(!source || accounts.length < 2 || source !== s.activeAccountId) && (
            <span role="alert">请确认当前账户，并添加至少一个可用的备用账户。</span>
          )}
          {error && <span role="alert">{error}</span>}
          <p>
            开启自动刷新与切换。仅在额度耗尽且最新一轮因此失败时，使用已选账户继续原任务并消耗
            Token。允许项目内改文件、执行本地命令，无需逐次确认。
          </p>
          <p>
            请只选可信项目。禁止沙箱网络和权限提升。结果不明时暂停，不自动重发。关闭不会撤销已完成的改动。
          </p>
        </div>
      </Modal>
    </section>
  );
}
