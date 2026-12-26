import {
  Bell,
  ChevronRight,
  Database,
  FolderOpen,
  HardDrive,
  Info,
  Laptop,
  Moon,
  Palette,
  RefreshCcw,
  Settings2,
  ShieldCheck,
  Sun,
  UserCog,
  Wrench
} from 'lucide-react';
import type { Settings, VaultSnapshot } from '../types';
import { cn, formatDate } from '../lib';
import { GlowCard, Pill, SectionHead, Toggle } from '../components/Glass';

interface Props {
  snapshot: VaultSnapshot;
  saving: boolean;
  onUpdate: (patch: Partial<Settings>) => void;
  onOpenDataDir: () => void;
}

const THEMES: { value: Settings['theme']; label: string; icon: React.ReactNode }[] = [
  { value: 'dark', label: '深邃流体', icon: <Moon size={14} /> },
  { value: 'light', label: '晨雾气膜', icon: <Sun size={14} /> },
  { value: 'system', label: '跟随系统', icon: <Laptop size={14} /> }
];

const INTERVALS = [0, 1, 5, 15, 30];

export function SettingsPage({ snapshot, saving, onUpdate, onOpenDataDir }: Props) {
  const s = snapshot.settings;
  const meta = snapshot.meta;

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
                <h3><Palette size={16} /> 外观与流体光影</h3>
              </div>
              <Pill tone="violet">{s.theme === 'dark' ? '深邃流体' : s.theme === 'light' ? '晨雾气膜' : '跟随系统'}</Pill>
            </div>
            <div className="theme-options">
              {THEMES.map((theme) => (
                <button
                  key={theme.value}
                  type="button"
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
            <p className="settings-hint">光影追踪会在卡片与面板间实时跟随指针，暗色模式呈现深邃流体玻璃，浅色模式切换为晨雾气膜。</p>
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
                hint="代理链路正常但 Codex 反复重连时，自动带代理环境重启 Codex。"
                checked={s.autoRepairCodexNetwork}
                onChange={(v) => onUpdate({ autoRepairCodexNetwork: v })}
                disabled={saving}
              />
              <Toggle
                label="自动重新打开代理"
                hint="系统代理端口消失时尝试恢复本地代理核心（取决于代理客户端支持）。"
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
            <div className="settings-field">
              <div className="settings-field__label">
                <strong>自动刷新间隔</strong>
                <span>后台静默刷新所有 OAuth 账户的额度与订阅。</span>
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
                hint="额度接近耗尽时在桌面通知与工作台顶部提示。"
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
            <p>Rust 核心 + Tauri 2 + 流体玻璃工作台。账户数据继续兼容 v1，加密由本机安全存储承载。</p>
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