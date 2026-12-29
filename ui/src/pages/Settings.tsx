import { WindowStart } from '../components/WindowStart';
import { Unattended } from '../components/Unattended';
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FolderOpen,
  HardDrive,
  Info,
  KeyRound,
  Laptop,
  Moon,
  Palette,
  Orbit,
  RefreshCcw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sun,
  Upload,
  UserCog,
  Wrench,
} from 'lucide-react';
import type { BackupSnapshotInfo, MonitorStatus, Settings, VaultSnapshot } from '../types';
import { cn, errorMessage, formatDate, relativeTime } from '../lib';
import { Card, Pill, Heading, Tabs, Modal, Toggle } from '../components/UI';

import { tauri } from '../api';

interface Props {
  startAtBackup?: boolean;
  snapshot: VaultSnapshot;
  monitor: MonitorStatus | null;
  onRestore: (s: VaultSnapshot) => void;
  saving: boolean;
  onUpdate: (patch: Partial<Settings>) => void;
  onOpenDataDir: () => void;
}

const THEMES: { value: Settings['theme']; label: string; icon: React.ReactNode }[] = [
  { value: 'dark', label: '深色', icon: <Moon size={14} /> },
  { value: 'light', label: '浅色', icon: <Sun size={14} /> },
  { value: 'aurora', label: '极光', icon: <Orbit size={14} /> },
  { value: 'system', label: '跟随系统', icon: <Laptop size={14} /> },
];

const INTERVALS = [0, 1, 5, 15, 30];
const LIVE_INTERVALS: { value: number; label: string }[] = [
  { value: 0, label: '关闭' },
  { value: 30, label: '30s' },
  { value: 60, label: '1m' },
  { value: 120, label: '2m' },
  { value: 300, label: '5m' },
];

export function SettingsPage({
  startAtBackup,
  snapshot,
  monitor,
  onRestore,
  saving,
  onUpdate,
  onOpenDataDir,
}: Props) {
  const [tab, select] = useState<'通用' | '额度' | '自动维护' | '备份与恢复'>(
    startAtBackup ? '备份与恢复' : '通用',
  );
  const [pending, ask] = useState<string | null>(null);
  const s = snapshot.settings;
  const meta = snapshot.meta;
  const activeLane = monitor?.accounts.find((a) => a.id === monitor.activeAccountId) || null;
  const [passphrase, setPassphrase] = useState('');
  const [remembered, setRemembered] = useState(false);
  const [busy, setBusy] = useState<'export' | 'import' | 'snapshot' | null>(null);
  const [backupNote, setBackupNote] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const [snapshots, setSnapshots] = useState<BackupSnapshotInfo[]>([]);

  useEffect(() => {
    void tauri
      .backupPassphraseStatus()
      .then((status) => setRemembered(status.hasPassphrase))
      .catch(() => undefined);
    void tauri
      .backupSnapshots()
      .then(setSnapshots)
      .catch(() => undefined);
  }, []);

  const exportBackup = async () => {
    setBusy('export');
    setBackupNote(null);
    try {
      const result = await tauri.backupExport(passphrase.trim() || undefined);
      setRemembered(true);
      setBackupNote({
        tone: 'ok',
        text: `已导出 ${result.count} 个账户到 ${result.path || result.fileName}`,
      });
    } catch (err) {
      setBackupNote({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const importBackup = async () => {
    setBusy('import');
    setBackupNote(null);
    try {
      const text = await tauri.backupPickFile();
      if (!text) {
        setBackupNote({ tone: 'warn', text: '已取消选择备份文件。' });
        return;
      }
      const result = await tauri.backupImport(text, passphrase.trim() || undefined);
      onRestore(result.snapshot);
      setPassphrase('');
      void tauri
        .backupPassphraseStatus()
        .then((status) => setRemembered(status.hasPassphrase))
        .catch(() => undefined);
      setBackupNote({
        tone: 'ok',
        text: `恢复完成：新增 ${result.importedCount} 个账户，更新 ${result.updatedCount} 个账户。`,
      });
      void tauri
        .backupSnapshots()
        .then(setSnapshots)
        .catch(() => undefined);
    } catch (err) {
      setBackupNote({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const restoreSnapshot = async (name: string) => {
    setBusy('snapshot');
    setBackupNote(null);
    try {
      const result = await tauri.backupRestoreSnapshot(name);
      onRestore(result.snapshot);
      setBackupNote({
        tone: 'ok',
        text: `快照恢复完成：新增 ${result.importedCount} 个账户，更新 ${result.updatedCount} 个账户。`,
      });
    } catch (err) {
      setBackupNote({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const clearPassphrase = async () => {
    try {
      await tauri.backupClearPassphrase();
      setRemembered(false);
      setBackupNote({ tone: 'warn', text: '已清除本机记住的备份密码。' });
    } catch (err) {
      setBackupNote({ tone: 'error', text: errorMessage(err) });
    }
  };

  return (
    <div className="page page--settings">
      <Heading title="设置">{saving && <Pill tone="info">保存中…</Pill>}</Heading>
      <Tabs
        label="设置分类"
        options={['通用', '额度', '自动维护', '备份与恢复'] as const}
        value={tab}
        onChange={select}
      />
      {tab === '通用' && (
        <div className="grid">
          <div className="stack">
            <Card className="panel settings-card">
              <div className="panel__head">
                <div>
                  <h3>
                    <Palette size={16} /> 外观与主题
                  </h3>
                </div>
                <Pill tone="violet">{THEMES.find((t) => t.value === s.theme)?.label}</Pill>
              </div>
              <div className="theme-options">
                {THEMES.map((theme) => (
                  <button
                    key={theme.value}
                    type="button"
                    data-theme={theme.value}
                    aria-pressed={s.theme === theme.value}
                    className={cn('theme-option', s.theme === theme.value && 'is-active')}
                    onClick={() => onUpdate({ theme: theme.value })}
                    disabled={saving}
                  >
                    <span className="theme-option__preview">
                      <i className={cn('theme-option__blob theme-option__blob--one')} />
                      <i className={cn('theme-option__blob theme-option__blob--two')} />
                      <i className="theme-option__surface" />
                    </span>
                    <span className="theme-option__label">
                      {theme.icon}
                      {theme.label}
                    </span>
                  </button>
                ))}
              </div>
            </Card>
            <Card className="panel settings-card">
              <div className="panel__head">
                <div>
                  <h3>
                    <Settings2 size={16} /> 系统行为
                  </h3>
                </div>
              </div>
              <div className="settings-toggles">
                <Toggle
                  label="开机启动"
                  checked={s.launchAtLogin}
                  onChange={(v) => onUpdate({ launchAtLogin: v })}
                  disabled={saving}
                />
                <Toggle
                  label="关闭到托盘"
                  checked={s.closeToTray}
                  onChange={(v) => onUpdate({ closeToTray: v })}
                  disabled={saving}
                />
              </div>
            </Card>
          </div>
          <div className="stack">
            <Card className="panel system-card" tone="accent">
              <div className="system-card__mark">
                <ShieldCheck size={28} />
              </div>
              <h2>CodexVault {meta.appVersion}</h2>
              <div className="system-facts">
                <div>
                  <span>平台</span>
                  <strong>{meta.platform === 'win32' ? 'Windows x64' : meta.platform}</strong>
                </div>
                <div>
                  <span>凭证加密</span>
                  <strong className={meta.encryptionAvailable ? 'is-ok' : 'is-warn'}>
                    {meta.encryptionAvailable ? '可用' : '不可用'}
                  </strong>
                </div>
                <div>
                  <span>账户数量</span>
                  <strong>{snapshot.accounts.length} 个</strong>
                </div>
                <div>
                  <span>数据目录</span>
                  <strong className="mono ellipsis">{meta.dataDir}</strong>
                </div>
              </div>
              <button type="button" className="btn btn--block" onClick={onOpenDataDir}>
                <FolderOpen size={15} /> 打开数据目录
              </button>
            </Card>
            <Card className="panel settings-card">
              <div className="panel__head">
                <div>
                  <h3>
                    <HardDrive size={16} /> 本机数据
                  </h3>
                </div>
                <Pill tone="ok" dot>
                  本地优先
                </Pill>
              </div>
              <div className="vault-facts">
                <div>
                  <Database size={15} />
                  <span>Codex Home</span>
                  <strong className="mono ellipsis">{meta.codexHome}</strong>
                </div>
                <div>
                  <UserCog size={15} />
                  <span>本机登录一致</span>
                  <strong>{snapshot.runtime?.authMatchesActive ? '是' : '待同步'}</strong>
                </div>
                <div>
                  <Info size={15} />
                  <span>最近检查</span>
                  <strong>{formatDate(snapshot.runtime?.checkedAt)}</strong>
                </div>
              </div>
              <div className="settings-note">
                <Info size={14} />
                <span>切换登录时保留 Codex 会话与配置。</span>
              </div>
            </Card>
          </div>
        </div>
      )}
      <div className="settings-content">
        {tab === '自动维护' && (
          <Card className="panel settings-card">
            <div className="panel__head">
              <div>
                <h3>
                  <Wrench size={16} /> Codex 与网络守护
                </h3>
              </div>
              <Pill tone="info">Codex</Pill>
            </div>
            <div className="settings-toggles">
              <Toggle
                label="自动修复 Codex 连接"
                hint="连续重连时可能重启 Codex，中断当前任务。"
                checked={s.autoRepairCodexNetwork}
                onChange={(v) => onUpdate({ autoRepairCodexNetwork: v })}
                disabled={saving}
              />
              <Toggle
                label="自动重新打开代理"
                hint="端口断开后尝试重新启动已记录的代理程序。"
                checked={s.autoRestartProxy}
                onChange={(v) => onUpdate({ autoRestartProxy: v })}
                disabled={saving}
              />
              <Toggle
                label="同步用户级代理环境变量"
                hint="修改 Windows 用户环境，对新启动的程序生效。"
                checked={s.codexGlobalProxyEnv}
                onChange={(v) => onUpdate({ codexGlobalProxyEnv: v })}
                disabled={saving}
              />
              <Toggle
                label="自动刷新令牌"
                checked={s.autoRenewTokens}
                onChange={(v) => onUpdate({ autoRenewTokens: v })}
                disabled={saving}
              />
              <Toggle
                label="自动检查订阅状态"
                checked={s.autoCheckSubscription}
                onChange={(v) => onUpdate({ autoCheckSubscription: v })}
                disabled={saving}
              />
            </div>
          </Card>
        )}
        {tab === '额度' && (
          <Card className="panel settings-card">
            <div className="panel__head">
              <div>
                <h3>
                  <RefreshCcw size={16} /> 刷新与额度阈值
                </h3>
              </div>
              <Pill tone="neutral">
                {s.refreshIntervalMin === 0 ? '全库手动' : `每 ${s.refreshIntervalMin} 分钟`}
              </Pill>
            </div>
            <div
              className={cn('settings-live', monitor?.running && 'is-busy', !monitor?.enabled && 'is-off')}
            >
              <span className="settings-live__dot" />
              <div className="settings-live__text">
                <strong>
                  {monitor
                    ? monitor.running
                      ? '正在同步额度…'
                      : monitor.enabled
                        ? '实时监测运行中'
                        : '实时监测已暂停'
                    : '等待监测状态'}
                </strong>
                <small>
                  {monitor?.lastRefreshAt
                    ? `上次刷新 ${relativeTime(monitor.lastRefreshAt)} · ${monitor.lastRefreshDurationMs ?? 0} ms`
                    : '尚未完成首次刷新'}
                </small>
              </div>
              <Pill tone={monitor?.enabled ? 'ok' : 'neutral'} dot>
                {monitor?.enabled ? `${activeLane?.intervalSecs ?? monitor.intervalSecs}s` : '手动'}
              </Pill>
            </div>
            <WindowStart
              checked={!!s.startFiveHour}
              status={monitor?.activeAccountId === snapshot.activeAccountId ? monitor?.windowStatus : null}
              saving={saving}
              update={(v) => onUpdate({ startFiveHour: v })}
            />
            <div className="settings-field">
              <div className="settings-field__label">
                <strong>当前账户刷新间隔</strong>
                <span>仅在 Codex 运行时生效</span>
              </div>
              <div className="segmented">
                {LIVE_INTERVALS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={cn(s.liveRefreshSecs === item.value && 'is-active')}
                    onClick={() => onUpdate({ liveRefreshSecs: item.value })}
                    disabled={saving}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="settings-field">
              <div className="settings-field__label">
                <strong>全部账户刷新间隔</strong>
                <span>手动模式保留当前账户的实时刷新</span>
              </div>
              <div className="segmented">
                {INTERVALS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={cn(s.refreshIntervalMin === value && 'is-active')}
                    onClick={() => onUpdate({ refreshIntervalMin: value })}
                    disabled={saving}
                  >
                    {value === 0 ? '手动' : `${value}m`}
                  </button>
                ))}
              </div>
            </div>
            <div className="settings-field settings-field--row">
              <div className="settings-field__label">
                <strong>低额度提醒阈值</strong>
                <span>当任一核心额度窗口剩余低于该值时标记为低额度。</span>
              </div>
              <Threshold
                label="低额度提醒阈值"
                max={50}
                value={s.lowQuotaThreshold}
                saving={saving}
                commit={(v) => onUpdate({ lowQuotaThreshold: v })}
              />
            </div>
            <div className="settings-toggles">
              <Toggle
                label="低额度通知"
                checked={s.lowQuotaNotify}
                onChange={(v) => onUpdate({ lowQuotaNotify: v })}
                disabled={saving}
              />
              {!s.unattended && (
                <Toggle
                  label="低额度时自动切换"
                  hint="自动刷新时检查额度。检测到任务运行中将暂缓切换。"
                  checked={s.autoSwitchOnLowQuota}
                  onChange={(v) => onUpdate({ autoSwitchOnLowQuota: v })}
                  disabled={saving}
                />
              )}
              <Toggle
                label="切换后尝试打开原会话"
                hint={
                  s.unattended
                    ? '无人值守完成一轮后，在桌面打开原会话。'
                    : '核实登录和会话后打开。因额度中断时，可在总览确认只读续接。'
                }
                checked={!!s.reopenThreadAfterSwitch}
                onChange={(v) => onUpdate({ reopenThreadAfterSwitch: v })}
                disabled={saving}
              />
            </div>
            <Unattended snapshot={snapshot} saving={saving} update={onUpdate} />
            {s.autoSwitchOnLowQuota ? (
              <div className="settings-field settings-field--row">
                <div className="settings-field__label">
                  <strong>{s.unattended ? '备用账户最低余量' : '自动切换阈值'}</strong>
                  <span>
                    {s.unattended
                      ? '当前账户耗尽后，只选择各窗口余量均高于此值的账户。'
                      : '留出安全余量，低于该值才会触发切换。'}
                  </span>
                </div>
                <Threshold
                  label="自动切换阈值"
                  max={30}
                  value={s.autoSwitchThreshold}
                  saving={saving}
                  commit={(v) => onUpdate({ autoSwitchThreshold: v })}
                />
              </div>
            ) : null}
          </Card>
        )}
        {tab === '备份与恢复' && (
          <Card className="panel settings-card backup-card">
            <div className="panel__head">
              <div>
                <h3>
                  <KeyRound size={16} /> 加密备份与恢复
                </h3>
              </div>
              <Pill tone={remembered ? 'ok' : 'neutral'} dot>
                {remembered ? '已记住密码' : '未记住密码'}
              </Pill>
            </div>
            <div className="settings-field">
              <div className="settings-field__label">
                <strong>备份密码</strong>
                <span>至少 8 位。单账户文件请填写独立密码，本机不会记住该密码。</span>
              </div>
              <input
                type="password"
                className="backup-input"
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
                placeholder={remembered ? '已记住（留空即可使用）' : '输入至少 8 位密码'}
                autoComplete="new-password"
                disabled={busy !== null}
              />
            </div>
            <div className="backup-actions">
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => void exportBackup()}
                disabled={busy !== null}
              >
                <Download size={14} />
                {busy === 'export' ? '导出中…' : '导出加密备份'}
              </button>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => void importBackup()}
                disabled={busy !== null}
              >
                <Upload size={14} />
                {busy === 'import' ? '恢复中…' : '从备份恢复'}
              </button>
            </div>
            {backupNote ? (
              <div className={cn('backup-note', `is-${backupNote.tone}`)}>
                {backupNote.tone === 'ok' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                <span>{backupNote.text}</span>
              </div>
            ) : null}
            <div className="backup-snapshots">
              <div className="backup-snapshots__head">
                <span>切换前本机快照</span>
                <span className="mono">{snapshots.length}</span>
              </div>
              {snapshots.map((snapshot) => (
                <div key={snapshot.name} className="backup-snapshot">
                  <span className="mono ellipsis">
                    {snapshot.name.replace(/^pre-switch-/, '').replace(/\.snapshot$/, '')}
                  </span>
                  <small>
                    {formatDate(snapshot.createdAt)} · {Math.max(1, Math.round(snapshot.sizeBytes / 1024))} KB
                  </small>
                  <button
                    type="button"
                    className="btn btn--ghost btn--xs"
                    onClick={() => ask(snapshot.name)}
                    disabled={busy !== null}
                  >
                    <RotateCcw size={12} /> 恢复
                  </button>
                </div>
              ))}
              {!snapshots.length ? (
                <span className="backup-snapshots__empty">切换账户前会自动保存 DPAPI 加密快照</span>
              ) : null}
            </div>
            {remembered ? (
              <button type="button" className="text-link" onClick={() => void clearPassphrase()}>
                清除本机记住的备份密码
              </button>
            ) : null}
          </Card>
        )}
      </div>
      <Modal
        open={!!pending}
        title="从快照恢复账户？"
        onClose={() => ask(null)}
        footer={
          <>
            <button className="btn" onClick={() => ask(null)}>
              取消
            </button>
            <button
              className="btn btn--primary"
              onClick={() => {
                if (pending) void restoreSnapshot(pending);
                ask(null);
              }}
            >
              确认恢复
            </button>
          </>
        }
      >
        <p>快照中的账户会与本机账户合并，已有凭证可能更新。</p>
      </Modal>
    </div>
  );
}

function Threshold({
  value,
  label,
  max,
  saving,
  commit,
}: {
  value: number;
  label: string;
  max: number;
  saving: boolean;
  commit: (v: number) => void;
}) {
  const [draft, set] = useState(value);
  useEffect(() => {
    if (!saving) set(value);
  }, [value, saving]);
  function save() {
    if (!saving && draft !== value) commit(draft);
  }
  return (
    <div className="slider-value">
      <strong>{draft}%</strong>
      <input
        type="range"
        min="5"
        max={max}
        step="1"
        value={draft}
        onChange={(e) => set(Number(e.currentTarget.value))}
        onPointerUp={save}
        onKeyUp={save}
        onBlur={save}
        onPointerCancel={() => set(value)}
        disabled={saving}
        aria-label={label}
      />
    </div>
  );
}
