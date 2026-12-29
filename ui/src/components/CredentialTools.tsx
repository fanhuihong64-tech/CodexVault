import { useState } from 'react';
import { FileLock2, KeyRound, Check, ShieldCheck } from 'lucide-react';
import { tauri } from '../api';
import { errorMessage } from '../lib';
import { totpPlaceholder } from './BrowserLogin';
import type { VaultSnapshot, AccountView } from '../types';

type Tool = 'export' | 'totp' | 'remove' | null;
export function CredentialTools({
  account,
  onSnapshot,
}: {
  account: AccountView;
  onSnapshot: (s: VaultSnapshot) => void;
}) {
  const [tool, set] = useState<Tool>(null);
  const [input, edit] = useState('');
  const [repeat, verify] = useState('');
  const [error, fail] = useState('');
  const [notice, notify] = useState('');
  const [saving, save] = useState(false);
  const exporting = tool === 'export';
  const removing = tool === 'remove';
  const valid = exporting
    ? Array.from(input.trim()).length >= 8 && input === repeat
    : removing || !!input.trim();
  function select(next: Tool) {
    edit('');
    verify('');
    fail('');
    notify('');
    set(next);
  }
  async function submit() {
    if (!valid || saving) return;
    save(true);
    fail('');
    try {
      if (exporting) {
        if (!(await tauri.exportAccount(account.id, input.trim()))) return;
      } else {
        onSnapshot(await tauri.setTotp(account.id, removing ? null : input));
      }
      select(null);
      notify(exporting ? '加密凭证已保存' : removing ? '本地密钥已移除' : '2FA 已保存在本机');
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      save(false);
    }
  }
  return (
    <section className="credential-tools">
      <div className="credential-actions">
        <button
          className="btn"
          disabled={saving}
          aria-expanded={exporting}
          onClick={() => select(exporting ? null : 'export')}
        >
          <FileLock2 size={17} />
          导出凭证
        </button>
        <button
          className="btn"
          disabled={saving}
          aria-expanded={tool === 'totp' || removing}
          onClick={() => select(tool === 'totp' || removing ? null : 'totp')}
        >
          <ShieldCheck size={17} />
          {account.totpEnabled ? '管理 2FA' : '配置 2FA'}
        </button>
      </div>
      {notice && (
        <p role="status">
          <Check size={14} />
          {notice}
        </p>
      )}
      {tool && (
        <div key={tool} className="credential-panel">
          <strong>
            <KeyRound size={15} />
            {exporting ? '单账户加密文件 · .cvault' : removing ? '移除此账户的本地密钥？' : '本地验证码'}
          </strong>
          <small>
            {exporting
              ? '仅含此账户的 Codex 凭证与身份信息。可在「设置 → 备份与恢复」导入。'
              : removing
                ? '请先确认有其他验证方式。此操作不会关闭网站上的双重验证。'
                : account.totpEnabled
                  ? '保存将替换现有密钥。'
                  : '在本机加密保存，不发送到第三方网站。'}
          </small>
          {!removing && (
            <input
              type="password"
              autoComplete="new-password"
              aria-label={exporting ? '导出密码' : '2FA 密钥'}
              value={input}
              placeholder={exporting ? '独立密码，至少 8 位' : totpPlaceholder}
              onChange={(e) => edit(e.target.value)}
            />
          )}
          {exporting && (
            <input
              type="password"
              autoComplete="new-password"
              aria-label="确认导出密码"
              value={repeat}
              placeholder="再次输入密码"
              onChange={(e) => verify(e.target.value)}
            />
          )}
          {exporting && repeat && input !== repeat && <small className="danger">两次密码不一致</small>}
          {error && (
            <small className="danger" role="alert">
              {error}
            </small>
          )}
          <div className="credential-footer">
            {tool === 'totp' && account.totpEnabled && (
              <button className="text-link danger" disabled={saving} onClick={() => select('remove')}>
                移除密钥
              </button>
            )}
            <button className="btn btn--sm" disabled={saving} onClick={() => select(null)}>
              取消
            </button>
            <button className="btn btn--sm btn--primary" disabled={saving || !valid} onClick={submit}>
              {saving ? '处理中…' : exporting ? '选择保存位置' : removing ? '确认移除' : '保存密钥'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
