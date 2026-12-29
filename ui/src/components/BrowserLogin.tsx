import { useState, useRef, useEffect } from 'react';
import { ArrowUpRight, Fingerprint, ShieldCheck, ScanFace, TimerReset } from 'lucide-react';
import { tauri } from '../api';
import { errorMessage } from '../lib';
import type { AddResult } from '../types';

export function BrowserLogin({ done }: { done: (result: AddResult) => void }) {
  const current = useRef<string | null>(null);
  const [pending, wait] = useState(false);
  const [error, fail] = useState('');
  function cancel() {
    const id = current.current;
    current.current = null;
    if (id) void tauri.cancelBrowserLogin(id).catch(() => undefined);
  }
  useEffect(() => cancel, []);
  async function login() {
    if (current.current) return;
    const id = crypto.randomUUID();
    current.current = id;
    wait(true);
    fail('');
    try {
      const result = await tauri.browserLogin(id);
      if (current.current === id) {
        current.current = null;
        done(result);
      }
    } catch (err) {
      if (current.current === id) {
        current.current = null;
        fail(errorMessage(err));
        wait(false);
      }
    }
  }
  const Icon = pending ? ScanFace : Fingerprint;
  return (
    <>
      <section className="login-scene" data-wait={pending}>
        <div className="login-mark">
          <Icon size={35} strokeWidth={1.55} />
        </div>
        <h3 role="status">{pending ? '正在等待浏览器授权' : '使用 ChatGPT 登录'}</h3>
        <p>
          {pending
            ? '授权后自动加入账户库，5 分钟内有效。'
            : '在浏览器确认身份，自动入库。保留当前 Codex 登录。'}
        </p>
        {pending ? (
          <button
            className="btn"
            onClick={() => {
              cancel();
              wait(false);
            }}
          >
            取消登录
          </button>
        ) : (
          <button className="btn btn--primary" onClick={login}>
            打开浏览器登录 <ArrowUpRight size={16} />
          </button>
        )}
        {error && <div className="form-error">{error}</div>}
      </section>
      <LocalCode />
    </>
  );
}

export const totpPlaceholder = 'Base32 密钥、otpauth 或 2fa.fun 密钥链接';

function LocalCode() {
  const [secret, set] = useState('');
  const [result, show] = useState<{ code: string; until: number }>();
  const [error, fail] = useState('');
  const [seconds, tick] = useState(0);
  useEffect(() => {
    if (!result) return;
    const timer = setInterval(() => {
      const left = Math.ceil((result.until - Date.now()) / 1000);
      if (left <= 0) show(undefined);
      else tick(left);
    }, 250);
    return () => clearInterval(timer);
  }, [result]);
  async function generate() {
    try {
      const r = await tauri.previewTotp(secret);
      tick(r.remainingSeconds);
      show({ code: r.code, until: Date.now() + r.remainingSeconds * 1000 });
      fail('');
      set('');
    } catch (err) {
      fail(errorMessage(err));
    }
  }
  return (
    <details
      className="local-code"
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          set('');
          show(undefined);
          fail('');
        }
      }}
    >
      <summary>
        <ShieldCheck size={16} /> 本地 2FA 验证码 <small>临时使用 · 不保存</small>
      </summary>
      <div className="local-code-row">
        {result ? (
          <strong className="mono" role="status">
            {result.code} · {seconds}s
          </strong>
        ) : (
          <>
            <input
              type="password"
              autoComplete="off"
              aria-label="临时 2FA 密钥"
              placeholder={totpPlaceholder}
              value={secret}
              onChange={(e) => set(e.target.value)}
            />
            <button className="btn btn--sm" disabled={!secret.trim()} onClick={generate}>
              <TimerReset size={14} />
              生成
            </button>
          </>
        )}
      </div>
      {error && <div className="form-error">{error}</div>}
    </details>
  );
}
