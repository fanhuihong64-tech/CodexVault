import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronRight,
  Database,
  Download,
  FolderOpen,
  HardDrive,
  Info,
  KeyRound,
  Laptop,
  Moon,
  Palette,
  RefreshCcw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sun,
  Upload,
  UserCog,
  Wrench
} from 'lucide-react';
import type { BackupSnapshotInfo, MonitorStatus, Settings, VaultSnapshot } from '../types';
import { cn, errorMessage, formatDate, relativeTime } from '../lib';
import { GlowCard, Pill, SectionHead, Toggle } from '../components/Glass';
import { refreshDueText } from '../components/Live';
import { tauri } from '../api';

interface Props {
  snapshot: VaultSnapshot;
  monitor: MonitorStatus | null;
  clock: number;
  saving: boolean;
  onUpdate: (patch: Partial<Settings>) => void;
  onOpenDataDir: () => void;
}

const THEMES: { value: Settings['theme']; label: string; icon: React.ReactNode }[] = [
  { value: 'dark', label: '深色', icon: <Moon size={14} /> },
  { value: 'light', label: '浅色', icon: <Sun size={14} /> },
  { value: 'system', label: '跟随系统', icon: <Laptop size={14} /> }
];

const INTERVALS = [0, 1, 5, 15, 30];
const LIVE_INTERVALS: { value: number; label: string }[] = [
  { value: 0, label: '关闭' },
  { value: 30, label: '30s' },
  { value: 60, label: '1m' },
  { value: 120, label: '2m' },
  { value: 300, label: '5m' }
];

export function SettingsPage({ snapshot, monitor, clock, saving, onUpdate, onOpenDataDir }: Props) {
  const s = snapshot.settings;
  const meta = snapshot.meta;
  const activeLane = monitor?.accounts.find((a) => a.id === monitor.activeAccountId) || null;
  const [passphrase, setPassphrase] = useState('');
  const [remembered, setRemembered] = useState(false);
  const [busy, setBusy] = useState<'export' | 'import' | 'snapshot' | null>(null);
  const [backupNote, setBackupNote] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const [snapshots, setSnapshots] = useState<BackupSnapshotInfo[]>([]);

  useEffect(() => {
    void tauri.backupPassphraseStatus().then((status) => setRemembered(status.hasPassphrase)).catch(() => undefined);
    void tauri.backupSnapshots().then(setSnapshots).catch(() => undefined);
  }, []);

  const exportBackup = async () => {
    setBusy('export');
    setBackupNote(null);
    try {
      const result = await tauri.backupExport(passphrase.trim() || undefined);
      setRemembered(true);
      setBackupNote({ tone: 'ok', text: `已导出 ${result.count} 个账户到 ${result.path || result.fileName}` });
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
      setRemembered(true);
      setBackupNote({
        tone: 'ok',
        text: `恢复完成：新增 ${result.importedCount} 个账户，更新 ${result.updatedCount} 个账户。`
      });
      void tauri.backupSnapshots().then(setSnapshots).catch(() => undefined);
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
      setBackupNote({
        tone: 'ok',
        text: `快照恢复完成：新增 ${result.importedCount} 个账户，更新 ${result.updatedCount} 个账户。`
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
      <SectionHead
        eyebrow="SYSTEM CONFIG"
        title="融合系统设置"
        description="所有设置直接写入现有 vault.json 并实时生效；代理相关开关与 Codex durable WebSocket 注入策略保持同步。"
        actions={saving ? <Pill tone="info">保存中…</Pill> : <Pill tone="ok" dot>实时同步</Pill>}
      />

      <div className="settings-grid">
        <div className="settings-column">
          <GlowCard className="panel settings-card">
            <div className="panel__head">
              <div>
                <span className="eyebrow">APPEARANCE</span>
                <h3><Palette size={16} /> 外观与主题</h3>
              </div>
              <Pill tone="violet">{s.theme === 'dark' ? '深色' : s.theme === 'light' ? '浅色' : '跟随系统'}</Pill>
            </div>
            <div className="theme-options">
              {THEMES.map((theme) => (
                <button
                  key={theme.value}
                  type="button"
                  data-theme={theme.value}
                  className={cn('theme-option', s.theme === theme.value && 'is-active')}
                  onClick={() => onUpdate({ theme: theme.value })}
                  disabled={saving}
                >
                  <span className="theme-option__preview">
                    <i className={cn('theme-option__blob theme-option__blob--one')} />
                    <i className={cn('theme-option__blob theme-option__blob--two')} />
                    <i className="theme-option__surface" />
                  </span>
                  <span className="theme-option__label">{theme.icon}{theme.label}</span>
                </button>
              ))}
            </div>
            <p className="settings-hint">主题切换会立即应用到整个工作台；深色适合长时间监控，浅色适合明亮环境。</p>
          </GlowCard>

          <GlowCard className="panel settings-card">
            <div className="panel__head">
              <div>
                <span className="eyebrow">CODEX NETWORK GUARD</span>
                <h3><Wrench size={16} /> Codex 与网络守护</h3>
              </div>
              <Pill tone="info">深度适配</Pill>
            </div>
            <div className="settings-toggles">
              <Toggle
                label="自动修复 Codex 连接"
                hint="每 30 秒探测一次；代理正常但 Codex 连续两次处于重连状态时，自动带代理环境重启 Codex（5 分钟冷却，10 分钟内最多 2 次）。"
                checked={s.autoRepairCodexNetwork}
                onChange={(v) => onUpdate({ autoRepairCodexNetwork: v })}
                disabled={saving}
              />
              <Toggle
                label="自动重新打开代理"
                hint="代理端口健康时记录代理程序路径；端口消失时按原命令行重新启动（10 分钟冷却，每小时最多 3 次，不会结束其他进程）。"
                checked={s.autoRestartProxy}
                onChange={(v) => onUpdate({ autoRestartProxy: v })}
                disabled={saving}
              />
              <Toggle
                label="同步用户级代理环境变量"
                hint="让从开始菜单或 Store 入口启动的 Codex 也带上 HTTPS_PROXY / HTTP_PROXY / NODE_USE_ENV_PROXY。"
                checked={s.codexGlobalProxyEnv}
                onChange={(v) => onUpdate({ codexGlobalProxyEnv: v })}
                disabled={saving}
              />
              <Toggle
                label="自动刷新令牌"
                hint="访问令牌临近过期时静默刷新，使用刷新令牌延续登录。"
                checked={s.autoRenewTokens}
                onChange={(v) => onUpdate({ autoRenewTokens: v })}
                disabled={saving}
              />
              <Toggle
                label="自动检查订阅状态"
                hint="在刷新额度时同步检查会员状态与续费信息。"
                checked={s.autoCheckSubscription}
                onChange={(v) => onUpdate({ autoCheckSubscription: v })}
                disabled={saving}
              />
            </div>
          </GlowCard>

          <GlowCard className="panel settings-card">
            <div className="panel__head">
              <div>
                <span className="eyebrow">QUOTA LEDGER</span>
                <h3><RefreshCcw size={16} /> 刷新与额度阈值</h3>
              </div>
              <Pill tone="neutral">{s.refreshIntervalMin === 0 ? '仅手动' : `每 ${s.refreshIntervalMin} 分钟`}</Pill>
            </div>
            <div className={cn('settings-live', monitor?.running && 'is-busy', !monitor?.enabled && 'is-off')}>
              <span className="settings-live__dot" />
              <div className="settings-live__text">
                <strong>
                  {monitor ? (monitor.running ? '正在同步额度…' : monitor.enabled ? '实时监测运行中' : '实时监测已暂停') : '等待监测状态'}
                </strong>
                <small>
                  {monitor?.lastRefreshAt
                    ? `上次刷新 ${relativeTime(monitor.lastRefreshAt)} · ${monitor.lastRefreshDurationMs ?? 0} ms`
                    : '尚未完成首次刷新'}
                  {activeLane?.nextRefreshAt ? ` · 下次 ${refreshDueText(activeLane.nextRefreshAt, clock)}` : ''}
                </small>
              </div>
              <Pill tone={monitor?.enabled ? 'ok' : 'neutral'} dot>
                {monitor?.enabled ? `${activeLane?.live ? monitor.liveIntervalSecs : monitor.intervalSecs}s` : '手动'}
              </Pill>
            </div>
            <div className="settings-field">
              <div className="settings-field__label">
                <strong>实时监测间隔（当前账户快车道）</strong>
                <span>Codex 运行期间，当前账户按该间隔静默同步额度；令牌续期与订阅检查同时进行。</span>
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
                <strong>自动刷新间隔（全部账户）</strong>
                <span>后台静默刷新所有 OAuth 账户的额度与订阅；手动模式下仅实时快车道与手动刷新生效。</span>
              </div>
              <div className="segmented">
                {INTERVALS.map((value) => (
                  <button key={value} type="button" className={cn(s.refreshIntervalMin === value && 'is-active')} onClick={() => onUpdate({ refreshIntervalMin: value })} disabled={saving}>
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
              <div className="slider-value">
                <strong>{Math.round(s.lowQuotaThreshold)}%</strong>
                <input
                  type="range"
                  min="5"
                  max="50"
                  step="1"
                  value={s.lowQuotaThreshold}
                  onChange={(e) => onUpdate({ lowQuotaThreshold: Number(e.target.value) })}
                  disabled={saving}
                  aria-label="低额度提醒阈值"
                />
              </div>
            </div>
            <div className="settings-toggles">
              <Toggle
                label="低额度通知"
                hint="当前账户额度低于提醒阈值或需要重新登录时，在工作台顶部弹出提示（同一账户 30 分钟内不重复）。"
                checked={s.lowQuotaNotify}
                onChange={(v) => onUpdate({ lowQuotaNotify: v })}
                disabled={saving}
              />
              <Toggle
                label="低额度时自动切换"
                hint="当当前账户低于自动切换阈值时，尝试切换到下一个可用账户。"
                checked={s.autoSwitchOnLowQuota}
                onChange={(v) => onUpdate({ autoSwitchOnLowQuota: v })}
                disabled={saving}
              />
            </div>
            {s.autoSwitchOnLowQuota ? (
              <div className="settings-field settings-field--row">
                <div className="settings-field__label">
                  <strong>自动切换阈值</strong>
                  <span>留出安全余量，低于该值才会触发切换。</span>
                </div>
                <div className="slider-value">
                  <strong>{Math.round(s.autoSwitchThreshold)}%</strong>
                  <input
                    type="range"
                    min="5"
                    max="30"
                    step="1"
                    value={s.autoSwitchThreshold}
                    onChange={(e) => onUpdate({ autoSwitchThreshold: Number(e.target.value) })}
                    disabled={saving}
                    aria-label="自动切换阈值"
                  />
                </div>
              </div>
            ) : null}
          </GlowCard>
        </div>

        <div className="settings-column settings-column--side">
          <GlowCard className="panel system-card" tone="accent">
            <div className="system-card__mark">
              <ShieldCheck size={28} />
            </div>
            <span className="eyebrow">CODEXVAULT FUSION</span>
            <h2>CodexVault {meta.appVersion}</h2>
            <p>Rust 核心 + Tauri 2 桌面工作台。账户数据继续兼容 v1，加密由本机安全存储承载。</p>
            <div className="system-facts">
              <div><span>平台</span><strong>{meta.platform === 'win32' ? 'Windows x64' : meta.platform}</strong></div>
              <div><span>凭证加密</span><strong className={meta.encryptionAvailable ? 'is-ok' : 'is-warn'}>{meta.encryptionAvailable ? '可用' : '不可用'}</strong></div>
              <div><span>账户数量</span><strong>{snapshot.accounts.length} 个</strong></div>
              <div><span>数据目录</span><strong className="mono ellipsis">{meta.dataDir}</strong></div>
            </div>
            <button type="button" className="btn btn--glass btn--block" onClick={onOpenDataDir}>
              <FolderOpen size={15} /> 打开数据目录
            </button>
          </GlowCard>

          <GlowCard className="panel settings-card backup-card">
            <div className="panel__head">
              <div>
                <span className="eyebrow">ENCRYPTED BACKUP</span>
                <h3><KeyRound size={16} /> 加密备份与恢复</h3>
              </div>
              <Pill tone={remembered ? 'ok' : 'neutral'} dot>
                {remembered ? '已记住密码' : '未记住密码'}
              </Pill>
            </div>
            <div className="settings-field">
              <div className="settings-field__label">
                <strong>备份密码</strong>
                <span>至少 8 位，导出与恢复共用；留空时使用本机已记住的密码。</span>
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
              <button type="button" className="btn btn--primary btn--sm" onClick={() => void exportBackup()} disabled={busy !== null}>
                <Download size={14} />
                {busy === 'export' ? '导出中…' : '导出加密备份'}
              </button>
              <button type="button" className="btn btn--glass btn--sm" onClick={() => void importBackup()} disabled={busy !== null}>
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
              {snapshots.slice(0, 4).map((snapshot) => (
                <div key={snapshot.name} className="backup-snapshot">
                  <span className="mono ellipsis">{snapshot.name.replace(/^pre-switch-/, '').replace(/\.snapshot$/, '')}</span>
                  <small>
                    {formatDate(snapshot.createdAt)} · {Math.max(1, Math.round(snapshot.sizeBytes / 1024))} KB
                  </small>
                  <button
                    type="button"
                    className="btn btn--ghost btn--xs"
                    onClick={() => void restoreSnapshot(snapshot.name)}
                    disabled={busy !== null}
                  >
                    <RotateCcw size={12} /> 恢复
                  </button>
                </div>
              ))}
              {!snapshots.length ? <span className="backup-snapshots__empty">切换账户前会自动保存 DPAPI 加密快照</span> : null}
            </div>
            {remembered ? (
              <button type="button" className="text-link" onClick={() => void clearPassphrase()}>
                清除本机记住的备份密码
              </button>
            ) : null}
          </GlowCard>

          <GlowCard className="panel settings-card">
            <div className="panel__head">
              <div>
                <span className="eyebrow">SYSTEM BEHAVIOR</span>
                <h3><Settings2 size={16} /> 系统行为</h3>
              </div>
            </div>
            <div className="settings-toggles">
              <Toggle
                label="开机启动"
                hint="登录 Windows 后在后台启动 CodexVault。"
                checked={s.launchAtLogin}
                onChange={(v) => onUpdate({ launchAtLogin: v })}
                disabled={saving}
              />
              <Toggle
                label="关闭到托盘"
                hint="关闭窗口时保持后台驻留与自动刷新。"
                checked={s.closeToTray}
                onChange={(v) => onUpdate({ closeToTray: v })}
                disabled={saving}
              />
            </div>
          </GlowCard>

          <GlowCard className="panel settings-card">
            <div className="panel__head">
              <div>
                <span className="eyebrow">VAULT & STORAGE</span>
                <h3><HardDrive size={16} /> 本机数据</h3>
              </div>
              <Pill tone="ok" dot>本地优先</Pill>
            </div>
            <div className="vault-facts">
              <div><Database size={15} /><span>Codex Home</span><strong className="mono ellipsis">{meta.codexHome}</strong></div>
              <div><UserCog size={15} /><span>本机登录一致</span><strong>{snapshot.runtime?.authMatchesActive ? '是' : '待同步'}</strong></div>
              <div><Info size={15} /><span>最近检查</span><strong>{formatDate(meta.history ? new Date().toISOString() : undefined)}</strong></div>
            </div>
            <div className="settings-note">
              <Info size={14} />
              <span>切换账户只替换 auth.json，保留 config.toml、会话历史与未知字段；凭证密文保存在各账户独立隔离空间。</span>
            </div>
          </GlowCard>
        </div>
      </div>
    </div>
  );
}