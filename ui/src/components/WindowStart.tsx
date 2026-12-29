import { useState } from 'react';
import { TimerReset, Zap } from 'lucide-react';
import { Modal, Toggle } from './UI';

export function WindowStart({
  checked,
  saving,
  status,
  update,
}: {
  checked: boolean;
  saving: boolean;
  status?: string | null;
  update: (v: boolean) => void;
}) {
  const [prompt, ask] = useState(false);
  return (
    <section className="autopilot window-start" data-on={checked}>
      <div className="auto-row">
        <span className="auto-icon">
          <TimerReset size={21} />
        </span>
        <Toggle
          label="自动启动 5 小时窗口"
          checked={checked}
          disabled={saving}
          onChange={(v) => (v ? ask(true) : update(false))}
          hint={checked ? status || '等待同步当前 OAuth 账户' : '当前账户重置后空闲时，发送一次短请求。'}
        />
      </div>
      <Modal
        open={prompt}
        title="允许自动消耗额度？"
        size="sm"
        onClose={() => ask(false)}
        footer={
          <>
            <button className="btn" onClick={() => ask(false)}>
              取消
            </button>
            <button
              className="btn btn--primary"
              disabled={saving}
              onClick={() => {
                ask(false);
                update(true);
              }}
            >
              <Zap size={14} />
              允许并开启
            </button>
          </>
        }
      >
        <p>
          运行或驻留托盘期间，自动检查当前 OAuth 账户。启用时若窗口尚未使用，也会触发。切换账户后跟随新账户。
        </p>
        <p>
          每个 5 小时窗口最多尝试一次，要求 Codex 只回复 OK。会消耗真实
          Token，实际用量和重置时间以服务端为准。
        </p>
        <p>独立只读会话，不接续项目。关闭常规刷新时仍会检查当前账户。结果不明时不会补发。</p>
      </Modal>
    </section>
  );
}
