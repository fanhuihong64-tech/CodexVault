import { useState } from 'react';
import { TimerReset, Zap, UsersRound, Search } from 'lucide-react';
import { Modal, Toggle } from './UI';
import type { Settings, VaultSnapshot, MonitorStatus } from '../types';
import { accountName, initials } from '../lib';

export interface WindowProps {
  snapshot: VaultSnapshot;
  monitor: MonitorStatus | null;
  saving: boolean;
  update: (patch: Partial<Settings>) => void;
  shortcut?: boolean;
}
export function WindowStart({ snapshot, monitor, saving, update, shortcut }: WindowProps) {
  const [open, ask] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [query, search] = useState('');
  const { accounts, activeAccountId, settings } = snapshot;
  const allowed = accounts.filter((a) => a.authMode === 'oauth');
  const chosen = allowed.filter((a) => ids.includes(a.id));
  const checked = !!settings.startFiveHour;
  const saved = settings.windowAccounts || [];
  const rows = accounts.filter((a) =>
    [accountName(a), a.email, a.spaceId].join(' ').toLowerCase().includes(query.toLowerCase().trim()),
  );
  const statuses = new Map(monitor?.accounts.map((row) => [row.id, row.windowStatus]));
  function edit() {
    setIds(saved);
    search('');
    ask(true);
  }
  function stop() {
    update({ startFiveHour: false });
    ask(false);
  }
  const summary = checked ? '已开启 · ' + saved.length + ' 个账户' : '选择账户，重置后独立启动';
  return (
    <>
      {shortcut ? (
        <button className="btn" onClick={edit} disabled={saving}>
          <TimerReset size={16} />5 小时启动{checked ? ' · ' + saved.length : ''}
        </button>
      ) : (
        <section className="autopilot window-start" data-on={checked}>
          <div className="auto-row">
            <span className="auto-icon">
              <TimerReset size={21} />
            </span>
            <Toggle
              label="自动启动 5 小时窗口"
              checked={checked}
              disabled={saving}
              onChange={(v) => (v ? edit() : stop())}
              hint={summary}
            />
          </div>
          <button className="text-link window-manage" disabled={saving} onClick={edit}>
            <UsersRound size={14} />
            {checked ? '管理账户与状态' : '选择账户'}
          </button>
        </section>
      )}
      <Modal
        open={open}
        title="5 小时自动启动"
        size="md"
        subtitle="按账户独立计时，保留当前登录和任务"
        onClose={() => ask(false)}
        footer={
          <>
            {checked && (
              <button className="text-link danger window-stop" disabled={saving} onClick={stop}>
                全部暂停
              </button>
            )}
            <button className="btn" onClick={() => ask(false)}>
              取消
            </button>
            <button
              className="btn btn--primary"
              disabled={saving || !chosen.length}
              onClick={() => {
                update({ startFiveHour: true, windowAccounts: chosen.map((a) => a.id) });
                ask(false);
              }}
            >
              <Zap size={14} />
              {checked ? '保存选择' : '允许并开启'}
            </button>
          </>
        }
      >
        <div className="window-chooser">
          <label className="search">
            <Search size={15} />
            <input value={query} onChange={(e) => search(e.target.value)} placeholder="搜索账户或邮箱" />
          </label>
          <div className="window-selection">
            <strong>
              已选 {chosen.length} / {allowed.length}
            </strong>
            <button className="text-link" onClick={() => setIds(allowed.map((a) => a.id))}>
              全选
            </button>
            <button
              className="text-link"
              onClick={() => setIds(allowed.filter((a) => a.id !== activeAccountId).map((a) => a.id))}
            >
              仅选非当前账户
            </button>
            <button className="text-link" onClick={() => setIds([])}>
              清空
            </button>
          </div>
          <div className="window-list">
            {rows.map((a) => {
              const name = accountName(a);
              const selected = ids.includes(a.id) && a.authMode === 'oauth';
              const configured = checked && saved.includes(a.id);
              return (
                <label key={a.id} data-selected={selected}>
                  <input
                    type="checkbox"
                    disabled={a.authMode !== 'oauth'}
                    checked={selected}
                    aria-label={name}
                    onChange={(e) =>
                      setIds(e.target.checked ? [...ids, a.id] : ids.filter((id) => id !== a.id))
                    }
                  />
                  <span className="avatar">{initials(name)}</span>
                  <div>
                    <strong className="ellipsis">
                      {name}
                      {a.id === activeAccountId ? ' · 当前' : ''}
                    </strong>
                    <small className="ellipsis">{a.email && a.email !== name ? a.email : a.spaceId}</small>
                  </div>
                  <small className="window-detail">
                    {a.authMode !== 'oauth'
                      ? '仅支持 OAuth'
                      : a.needsRelogin
                        ? '需重新授权'
                        : configured
                          ? statuses.get(a.id) || '等待同步'
                          : selected
                            ? '待开启'
                            : '未开启'}
                  </small>
                </label>
              );
            })}
            {!rows.length && <p>{accounts.length ? '未找到匹配账户' : '请先添加 OAuth 账户'}</p>}
          </div>
          <small>
            运行或驻留托盘时，每个勾选账户在空闲窗口最多尝试一次只读请求，会消耗真实
            Token。首次开启也可能触发。结果不明不补发。
          </small>
        </div>
      </Modal>
    </>
  );
}
