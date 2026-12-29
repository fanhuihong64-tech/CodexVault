import { useState } from 'react';
import { TimerReset, Zap, UsersRound, Search, Radio, Clock3 } from 'lucide-react';
import { Modal, Toggle } from './UI';
import type { Settings, VaultSnapshot, MonitorStatus, AccountView, MonitorAccountStatus } from '../types';
import { accountName, initials, formatDateTime } from '../lib';
import { useWallTime, useQuotaTime, resetClock } from './ResetTimer';

function ClockSource({ monitor }: { monitor: MonitorStatus | null }) {
  const now = useWallTime();
  const c = monitor?.quotaClock;
  const live = c && now >= c.sampledMs && now < c.expiresMs;
  const details = live
    ? '时差估计 ' +
      (c.offsetMs > 0 ? '+' : '') +
      c.offsetMs +
      ' ms · 往返 ' +
      c.rttMs +
      ' ms · ' +
      c.samples +
      ' 次采样'
    : '等待有效的服务器时间样本，当前使用本机时间';
  return (
    <span className="window-source" title={details} data-live={!!live}>
      {live ? <Radio size={15} /> : <Clock3 size={15} />}
      {live ? '服务器校时' : '本机时间'}
    </span>
  );
}

function WindowTiming({
  a,
  row,
  configured,
  selected,
}: {
  a: AccountView;
  row?: MonitorAccountStatus;
  configured: boolean;
  selected: boolean;
}) {
  const local = useWallTime();
  const now = useQuotaTime();
  const w = a.quota?.primary;
  const next = resetClock(Date.parse(row?.nextRefreshAt || ''), local);
  const end = w?.windowSeconds === 18000 ? w.resetsAt : undefined;
  const reset = resetClock(Date.parse(end || ''), now);
  const pending = selected ? '待开启' : '未开启';
  const issue =
    a.needsRelogin ||
    (configured && (row?.lastError || row?.windowPhase === 'uncertain' || row?.windowPhase === 'hold'));
  const status =
    a.authMode !== 'oauth'
      ? '仅支持 OAuth'
      : a.needsRelogin
        ? '需重新授权'
        : !configured
          ? pending
          : row?.inFlight
            ? '同步额度中'
            : row?.queuePosition
              ? '排队第 ' + row.queuePosition + ' 位'
              : row?.lastError
                ? '同步失败，稍后重查'
                : row?.windowStatus || '等待同步';
  const polling =
    configured &&
    !a.needsRelogin &&
    !row?.inFlight &&
    !row?.queuePosition &&
    !['sending', 'preparing'].includes(row?.windowPhase || '');
  const detail =
    polling && next
      ? next.seconds
        ? next.clock + ' 后检查'
        : '等待检查'
      : configured && !selected
        ? '保存后暂停'
        : !configured && a.authMode === 'oauth' && !a.needsRelogin
          ? selected
            ? '保存后生效'
            : '未加入监测'
          : '';
  return (
    <>
      <span className="window-reset" title={end ? '预计重置 · ' + formatDateTime(end) : undefined}>
        {reset && reset.seconds <= 18060 ? (
          <>
            <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
              <circle cx="16" cy="16" r="12" opacity=".15" />
              <circle
                cx="16"
                cy="16"
                r="12"
                transform="rotate(-90 16 16)"
                pathLength="1"
                strokeDasharray={Math.min(1, reset.seconds / 18000) + ' 1'}
              />
            </svg>
            <span>
              <b>{reset.seconds ? reset.clock : '等待更新'}</b>
              <small>{reset.seconds ? '后重置' : '已到重置时间'}</small>
            </span>
          </>
        ) : (
          <small>{w && w.windowSeconds !== 18000 ? '无 5 小时窗口' : '暂无重置时间'}</small>
        )}
      </span>
      <span
        className="window-detail"
        data-tone={issue ? 'warn' : configured ? 'live' : 'idle'}
        title={[status, row?.lastAttemptAt && '上次查询 ' + formatDateTime(row.lastAttemptAt), row?.lastError]
          .filter(Boolean)
          .join(' · ')}
      >
        <b className="ellipsis">{status}</b>
        {detail && <small>{detail}</small>}
      </span>
    </>
  );
}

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
  const [only, filter] = useState(false);
  const [query, search] = useState('');
  const { accounts, activeAccountId, settings } = snapshot;
  const allowed = accounts.filter((a) => a.authMode === 'oauth');
  const chosen = allowed.filter((a) => ids.includes(a.id));
  const checked = !!settings.startFiveHour;
  const saved = settings.windowAccounts || [];
  const rows = accounts.filter(
    (a) =>
      (!only || ids.includes(a.id)) &&
      [accountName(a), a.email, a.spaceId].join(' ').toLowerCase().includes(query.toLowerCase().trim()),
  );
  const statuses = new Map(monitor?.accounts.map((row) => [row.id, row]));
  function edit() {
    filter(false);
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
        size="lg"
        subtitle="每个账户独立计时，保留当前登录和任务"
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
          <div className="window-tools">
            <label className="search">
              <Search size={15} />
              <input value={query} onChange={(e) => search(e.target.value)} placeholder="搜索账户或邮箱" />
            </label>
            <button className="btn btn--sm" aria-pressed={only} onClick={() => filter(!only)}>
              只看已选
            </button>
            <ClockSource monitor={monitor} />
          </div>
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
                  <WindowTiming a={a} row={statuses.get(a.id)} configured={configured} selected={selected} />
                </label>
              );
            })}
            {!rows.length && (
              <p>
                {only && !chosen.length
                  ? '尚未选择账户'
                  : accounts.length
                    ? '未找到匹配账户'
                    : '请先添加 OAuth 账户'}
              </p>
            )}
          </div>
          <small>
            运行或驻留托盘时，每个勾选账户在空闲窗口最多发送一次只读请求，会消耗真实
            Token。首次开启也可能触发，结果不明不补发。
          </small>
        </div>
      </Modal>
    </>
  );
}
