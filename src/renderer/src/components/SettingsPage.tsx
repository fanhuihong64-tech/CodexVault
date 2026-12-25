import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, CloudDownload, CloudUpload, Database, Download, ExternalLink, Eye, FolderOpen, RefreshCw, Trash2, Upload } from 'lucide-react';
import { USAGE_PAGE_URL } from '@shared/constants';
import type { CloudStatus, DiagnosticsSummary, RestoreAccountSummary, Settings, VaultSnapshot } from '@shared/types';
import logoUrl from '../assets/logo.svg';
import { formatDateTime } from '../lib/format';
import { diagnosticsResource } from '../lib/diagnostics-resource';
import { BackupModal } from './BackupModal';
import { DiagnosticsModal } from './DiagnosticsModal';
import { CloudModal } from './CloudModal';
import { CloudAccountsModal } from './CloudAccountsModal';
import { CodexAdaptationCard } from './CodexAdaptationCard';
import { RestoreReportModal } from './RestoreReportModal';

interface SettingsPageProps {
  snapshot: VaultSnapshot;
  onApplySnapshot: (snapshot: VaultSnapshot) => void;
  onNotify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

const INTERVALS: Array<{ value: Settings['refreshIntervalMin']; label: string }> = [
  { value: 0, label: '关闭' },
  { value: 1, label: '1 分钟' },
  { value: 5, label: '5 分钟' },
  { value: 15, label: '15 分钟' },
  { value: 30, label: '30 分钟' }
];
const THRESHOLDS = [10, 20, 30];

interface RestoreReportState {
  title: string;
  fileName?: string;
  addedAccounts: RestoreAccountSummary[];
  updatedAccounts: RestoreAccountSummary[];
}

function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: () => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={'toggle' + (checked ? ' is-on' : '')}
      onClick={onChange}
      disabled={disabled}
    >
      <span className="toggle__thumb" />
    </button>
  );
}

export function SettingsPage({ snapshot, onApplySnapshot, onNotify }: SettingsPageProps) {
  const { settings, meta } = snapshot;
  const [saving, setSaving] = useState(false);
  const [migrate, setMigrate] = useState<'export' | 'import' | null>(null);
  const [cloudMode, setCloudMode] = useState<'backup' | 'restore' | null>(null);
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const [cloudAccountsOpen, setCloudAccountsOpen] = useState(false);
  const [restoreReport, setRestoreReport] = useState<RestoreReportState | null>(null);
  const [diagState, setDiagState] = useState(diagnosticsResource.getState());
  const [diagOpen, setDiagOpen] = useState(false);
  const [clearingDiag, setClearingDiag] = useState(false);
  const diagnostics = diagState.data;

  const refreshCloud = useCallback(async (): Promise<void> => {
    try {
      const result = await window.codexvault.cloudStatus();
      if (result.ok) setCloud(result.data);
    } catch {
      // Cloud status is optional; the panel still works without it.
    }
  }, []);

  useEffect(() => {
    void refreshCloud();
  }, [refreshCloud]);

  useEffect(() => {
    setDiagState(diagnosticsResource.getState());
    const unsubscribe = diagnosticsResource.subscribe(setDiagState);
    void diagnosticsResource.load();
    return unsubscribe;
  }, []);

  const update = async (patch: Partial<Settings>): Promise<void> => {
    if (saving) return;
    setSaving(true);
    try {
      const result = await window.codexvault.updateSettings(patch);
      if (result.ok) onApplySnapshot(result.data);
      else onNotify('error', '保存失败', result.error);
    } catch (err) {
      onNotify('error', '保存失败', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const clearDiagnostics = async (): Promise<void> => {
    if (clearingDiag) return;
    setClearingDiag(true);
    try {
      const next = await window.codexvault.diagnosticsClear();
      diagnosticsResource.setData(next);
      onNotify('success', '已清理报错信息');
    } catch (err) {
      onNotify('error', '清理失败', err instanceof Error ? err.message : undefined);
    } finally {
      setClearingDiag(false);
    }
  };

  const disconnectCloud = async (): Promise<void> => {
    try {
      const result = await window.codexvault.cloudDisconnect();
      if (!result.ok) {
        onNotify('error', '断开失败', result.error);
        return;
      }
      setCloud(result.data);
      onNotify('success', '已断开云端连接');
    } catch (err) {
      onNotify('error', '断开失败', err instanceof Error ? err.message : undefined);
    }
  };

  const platformLabel = meta.platform === 'win32' ? 'Windows' : meta.platform === 'darwin' ? 'macOS' : meta.platform;
  const secureLabel = meta.platform === 'win32' ? 'Windows DPAPI' : meta.platform === 'darwin' ? 'macOS 钥匙串' : '系统安全存储';

  return (
    <>
      <main className="page-scroll">
        <div className="page page--narrow">
          <header className="page-head">
            <div>
              <h1>设置</h1>
            </div>
          </header>

          <section className="card settings-section">
            <div className="settings-section__head">
              <h2>外观</h2>
            </div>
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>主题</strong>
              </div>
              <div className="segmented segmented--small" role="radiogroup" aria-label="主题">
                {(['system', 'light', 'dark'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={(settings.theme ?? 'system') === value}
                    className={'segmented__item' + ((settings.theme ?? 'system') === value ? ' is-active' : '')}
                    disabled={saving}
                    onClick={() => {
                      if ((settings.theme ?? 'system') !== value) void update({ theme: value });
                    }}
                  >
                    {value === 'system' ? '跟随系统' : value === 'light' ? '浅色' : '深色'}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="card settings-section">
            <div className="settings-section__head">
              <h2>自动刷新</h2>
            </div>
            <div className="setting-row setting-row--stack">
              <div className="segmented">
                {INTERVALS.map((item) => (
                  <button
                    key={item.value}
                    className={'segmented__item' + (settings.refreshIntervalMin === item.value ? ' is-active' : '')}
                    disabled={saving}
                    onClick={() => {
                      if (settings.refreshIntervalMin !== item.value) void update({ refreshIntervalMin: item.value });
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="card settings-section">
            <div className="settings-section__head">
              <h2>提醒与后台</h2>
            </div>
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>低额度通知</strong>
              </div>
              <Toggle
                checked={settings.lowQuotaNotify}
                onChange={() => void update({ lowQuotaNotify: !settings.lowQuotaNotify })}
                disabled={saving}
                label="低额度通知"
              />
            </div>
            {settings.lowQuotaNotify && (
              <div className="setting-row setting-row--sub">
                <span className="setting-row__label">提醒阈值</span>
                <div className="segmented segmented--small">
                  {THRESHOLDS.map((value) => (
                    <button
                      key={value}
                      className={'segmented__item' + (settings.lowQuotaThreshold === value ? ' is-active' : '')}
                      disabled={saving}
                      onClick={() => {
                        if (settings.lowQuotaThreshold !== value) void update({ lowQuotaThreshold: value });
                      }}
                    >
                      {value}%
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>额度预警自动切换</strong>
              </div>
              <Toggle
                checked={settings.autoSwitchOnLowQuota}
                onChange={() => void update({ autoSwitchOnLowQuota: !settings.autoSwitchOnLowQuota })}
                disabled={saving}
                label="额度预警自动切换"
              />
            </div>
            {settings.autoSwitchOnLowQuota && (
              <div className="setting-row setting-row--sub">
                <span className="setting-row__label">切换阈值</span>
                <div className="segmented segmented--small">
                  {[10, 15, 20].map((value) => (
                    <button
                      key={value}
                      className={'segmented__item' + (settings.autoSwitchThreshold === value ? ' is-active' : '')}
                      disabled={saving}
                      onClick={() => {
                        if (settings.autoSwitchThreshold !== value) void update({ autoSwitchThreshold: value });
                      }}
                    >
                      {value}%
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>后台自动续期令牌</strong>
              </div>
              <Toggle
                checked={settings.autoRenewTokens !== false}
                onChange={() => void update({ autoRenewTokens: !(settings.autoRenewTokens !== false) })}
                disabled={saving}
                label="后台自动续期令牌"
              />
            </div>
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>自动检测订阅状态</strong>
              </div>
              <Toggle
                checked={settings.autoCheckSubscription !== false}
                onChange={() => void update({ autoCheckSubscription: !(settings.autoCheckSubscription !== false) })}
                disabled={saving}
                label="自动检测订阅状态"
              />
            </div>
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>代理恢复后自动修复 Codex 连接</strong>
              </div>
              <Toggle
                checked={settings.autoRepairCodexNetwork !== false}
                onChange={() => void update({ autoRepairCodexNetwork: !(settings.autoRepairCodexNetwork !== false) })}
                disabled={saving}
                label="代理恢复后自动修复 Codex 连接"
              />
            </div>
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>代理异常时自动重新打开代理</strong>
              </div>
              <Toggle
                checked={settings.autoRestartProxy !== false}
                onChange={() => void update({ autoRestartProxy: !(settings.autoRestartProxy !== false) })}
                disabled={saving}
                label="代理异常时自动重新打开代理"
              />
            </div>
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>为所有 Codex 启动方式写入用户级代理环境变量</strong>
              </div>
              <Toggle
                checked={settings.codexGlobalProxyEnv !== false}
                onChange={() => void update({ codexGlobalProxyEnv: !(settings.codexGlobalProxyEnv !== false) })}
                disabled={saving}
                label="为所有 Codex 启动方式写入用户级代理环境变量"
              />
            </div>
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>关闭窗口后留在托盘</strong>
              </div>
              <Toggle
                checked={settings.closeToTray}
                onChange={() => void update({ closeToTray: !settings.closeToTray })}
                disabled={saving}
                label="关闭窗口后留在托盘"
              />
            </div>
            <div className="setting-row">
              <div className="setting-row__text">
                <strong>登录系统后自动启动</strong>
              </div>
              <Toggle
                checked={settings.launchAtLogin}
                onChange={() => void update({ launchAtLogin: !settings.launchAtLogin })}
                disabled={saving}
                label="登录系统后自动启动"
              />
            </div>
          </section>

          <section className="card settings-section">
            <div className="settings-section__head">
              <h2>数据与位置</h2>
            </div>
            <div className="data-row">
              <span className="data-row__label">加密</span>
              <div className="data-row__value">
                {meta.encryptionAvailable ? (
                  <span className="status-line status-line--ok"><CheckCircle2 size={14} /> 系统安全存储可用 · {secureLabel}</span>
                ) : (
                  <span className="status-line status-line--danger"><AlertCircle size={14} /> 系统安全存储不可用</span>
                )}
              </div>
            </div>
            <div className="data-row">
              <span className="data-row__label">Codex 目录</span>
              <div className="data-row__value">
                <code className="path-code" title={meta.codexHome}>{meta.codexHome}</code>
              </div>
            </div>
            <div className="data-row">
              <span className="data-row__label">数据目录</span>
              <div className="data-row__value">
                <div className="path-line">
                  <code className="path-code" title={meta.dataDir}>{meta.dataDir}</code>
                  <button className="btn btn--secondary btn--xs" onClick={() => void window.codexvault.openDataDir().catch(() => undefined)}>
                    <FolderOpen size={13} />
                    打开
                  </button>
                </div>
              </div>
            </div>
          </section>

          <section className="card settings-section">
            <div className="settings-section__head">
              <h2>备份与迁移</h2>
            </div>
            <div className="data-row">
              <span className="data-row__label">本地备份</span>
              <div className="data-row__value">
                <div className="data-actions">
                  <button className="btn btn--secondary btn--xs" onClick={() => setMigrate('export')}>
                    <Upload size={13} />
                    导出账户
                  </button>
                  <button className="btn btn--secondary btn--xs" onClick={() => setMigrate('import')}>
                    <Download size={13} />
                    导入账户
                  </button>
                </div>
              </div>
            </div>
            <div className="data-row">
              <span className="data-row__label">蓝奏云</span>
              <div className="data-row__value">
                <div className="cloud-line">
                  <span className="cloud-state">
                    {cloud?.connected
                      ? '已连接 · ' + (cloud.username ?? '') + (cloud.backupCount !== undefined ? ' · ' + cloud.backupCount + ' 份备份' : '')
                      : '未连接'}
                  </span>
                  {cloud?.lastBackup && <span className="cloud-last">上次备份 {formatDateTime(cloud.lastBackup.at)}</span>}
                </div>
                <div className="data-actions">
                  <button className="btn btn--secondary btn--xs" onClick={() => setCloudMode('backup')}>
                    <CloudUpload size={13} />
                    备份到云端
                  </button>
                  <button className="btn btn--secondary btn--xs" onClick={() => setCloudMode('restore')}>
                    <CloudDownload size={13} />
                    从云端恢复
                  </button>
                  {cloud?.connected && (
                    <>
                      <button className="btn btn--secondary btn--xs" onClick={() => setCloudAccountsOpen(true)}>
                        <Database size={13} />
                        云端凭证
                      </button>
                      <button className="btn btn--ghost btn--xs" onClick={() => void disconnectCloud()}>
                        断开
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </section>

          <CodexAdaptationCard onNotify={onNotify} />

          <section className="card settings-section">
            <div className="settings-section__head">
              <h2>诊断与报错</h2>
              <div className="settings-section__actions">
                <button className="btn btn--ghost btn--xs" onClick={() => setDiagOpen(true)}>
                  <Eye size={13} />
                  查看详情
                </button>
                <button
                  className="btn btn--ghost btn--xs diag-clear-btn"
                  onClick={() => void clearDiagnostics()}
                  disabled={
                    clearingDiag ||
                    !diagnostics ||
                    (diagnostics.codexErrorCount === 0 &&
                      diagnostics.appErrors.length === 0 &&
                      (diagnostics.codexNoiseCount ?? 0) === 0)
                  }
                >
                  <Trash2 size={13} />
                  {clearingDiag ? '清理中' : '一键清理'}
                </button>
                <button
                  className="btn btn--ghost btn--xs"
                  onClick={() => void diagnosticsResource.load()}
                  disabled={diagState.loading || diagState.refreshing}
                >
                  <RefreshCw size={13} className={diagState.loading || diagState.refreshing ? 'spin' : ''} />
                  {diagState.refreshing ? '检测中' : '重新检测'}
                </button>
              </div>
            </div>
            <div className="data-row">
              <span className="data-row__label">Codex 报错</span>
              <div className="data-row__value">
                <span className="cloud-state">
                  {!diagnostics
                    ? diagState.error || '正在检测…'
                    : !diagnostics.codexLogAvailable
                      ? '未找到 Codex 日志目录'
                      : diagnostics.codexErrorCount > 0
                        ? '发现 ' + diagnostics.codexErrorCount + ' 条报错'
                        : '未发现报错'}
                </span>
              </div>
            </div>
            {diagnostics && diagnostics.codexErrors.some((entry) => !entry.noise) && (
              <>
                <ul className="diag-list">
                  {diagnostics.codexErrors
                    .filter((entry) => !entry.noise)
                    .slice(0, 3)
                    .map((entry, index) => (
                      <li key={entry.id ?? entry.at + index} className="diag-item">
                        <span className="diag-item__level">{entry.level}</span>
                        <span className="diag-item__text">{entry.title ?? entry.message}</span>
                      </li>
                    ))}
                </ul>
                <button className="card-link diag-view-all" onClick={() => setDiagOpen(true)}>
                  查看全部 {diagnostics.codexErrorCount} 条报错
                </button>
              </>
            )}
            <div className="data-row">
              <span className="data-row__label">应用异常</span>
              <div className="data-row__value">
                <span className="cloud-state">
                  {diagnostics?.appErrors.length ? '最近 ' + diagnostics.appErrors.length + ' 条记录' : '暂无错误记录'}
                </span>
              </div>
            </div>
            {diagnostics?.appErrors[0] && (
              <p className="diag-last">
                {diagnostics.appErrors[0].scope} · {diagnostics.appErrors[0].message}
              </p>
            )}
            <p className="diag-path">{diagnostics?.logFile ?? 'logs/diagnostics.jsonl'}</p>
            {diagnostics?.codexClearedAt && <p className="diag-cleared">上次清理 {formatDateTime(diagnostics.codexClearedAt)}</p>}
          </section>

          <section className="card settings-section settings-about">
            <img src={logoUrl} alt="" className="about-logo" draggable={false} />
            <div className="about-main">
              <div className="about-title">
                <strong>CodexVault</strong>
                <span>v{meta.appVersion} · 开发者 Zaaaki · {platformLabel}</span>
              </div>
              <button className="card-link" onClick={() => void window.codexvault.openExternal(USAGE_PAGE_URL).catch(() => undefined)}>
                Codex 用量面板
                <ExternalLink size={13} />
              </button>
            </div>
          </section>
        </div>
      </main>

      {migrate && (
        <BackupModal
          mode={migrate}
          onClose={() => setMigrate(null)}
          onExported={(result) => {
            setMigrate(null);
            onNotify('success', '已导出账户备份', result.fileName + ' · ' + result.count + ' 个账户');
          }}
          onImported={(result) => {
            onApplySnapshot(result.snapshot);
            setMigrate(null);
            setRestoreReport({
              title: '已导入账户备份',
              addedAccounts: result.addedAccounts ?? [],
              updatedAccounts: result.updatedAccounts ?? []
            });
            onNotify('success', '已导入账户备份', '新增 ' + result.importedCount + ' 个，更新 ' + result.updatedCount + ' 个');
          }}
        />
      )}

      {cloudMode && (
        <CloudModal
          mode={cloudMode}
          status={cloud}
          onClose={() => setCloudMode(null)}
          onBackedUp={(result) => {
            setCloudMode(null);
            void refreshCloud();
            if (result.snapshot) onApplySnapshot(result.snapshot);
            const verified = result.postcheck?.ok !== false;
            const mergeNote = result.merge?.merged
              ? result.merge.addedFromCloud > 0
                ? ' · 合并云端 ' + result.merge.addedFromCloud + ' 个账户'
                : ' · 云端共 ' + result.merge.total + ' 个账户'
              : '';
            const syncNote = result.localSync
              ? result.localSync.importedCount > 0
                ? ' · 同步回本机 ' + result.localSync.importedCount + ' 个账户'
                : result.localSync.updatedCount > 0
                  ? ' · 更新本机 ' + result.localSync.updatedCount + ' 个账户'
                  : ''
              : result.localSyncError
                ? ' · 本机同步未完成'
                : '';
            const checkNote = result.precheck && result.postcheck ? (result.postcheck.ok ? ' · 前后校验通过' : ' · 校验未通过') : '';
            onNotify(
              verified ? 'success' : 'info',
              verified ? '已备份到蓝奏云' : '已备份到蓝奏云（校验未通过）',
              result.fileName + (result.folderCreated ? ' · 已创建 ' + result.folder : '') + mergeNote + syncNote + checkNote
            );
          }}
          onRestored={(result) => {
            onApplySnapshot(result.snapshot);
            setCloudMode(null);
            void refreshCloud();
            setRestoreReport({
              title: '已从云端恢复',
              fileName: result.fileName,
              addedAccounts: result.addedAccounts ?? [],
              updatedAccounts: result.updatedAccounts ?? []
            });
            onNotify('success', '已从云端恢复', '新增 ' + result.importedCount + ' 个，更新 ' + result.updatedCount + ' 个');
          }}
        />
      )}

      {cloudAccountsOpen && (
        <CloudAccountsModal
          status={cloud}
          onClose={() => setCloudAccountsOpen(false)}
          onApplySnapshot={onApplySnapshot}
          onNotify={onNotify}
          onRefreshStatus={() => void refreshCloud()}
        />
      )}

      {restoreReport && (
        <RestoreReportModal
          title={restoreReport.title}
          {...(restoreReport.fileName ? { fileName: restoreReport.fileName } : {})}
          addedAccounts={restoreReport.addedAccounts}
          updatedAccounts={restoreReport.updatedAccounts}
          onClose={() => setRestoreReport(null)}
        />
      )}

      {diagOpen && <DiagnosticsModal onClose={() => setDiagOpen(false)} onNotify={onNotify} />}
    </>
  );
}
