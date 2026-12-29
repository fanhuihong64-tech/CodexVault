import { useEffect, useRef, useState } from 'react';
import { FolderUp, Mail, ArrowUpRight, Check, RotateCcw } from 'lucide-react';
import { tauri } from '../api';
import type { AddResult } from '../types';
import { errorMessage } from '../lib';

interface Row {
  name: string;
  file?: File;
  status: string;
  error?: boolean;
  ok?: boolean;
}
export function BatchAdd({ done, busy }: { done: (result: AddResult) => void; busy: (v: boolean) => void }) {
  const [text, set] = useState('');
  const [rows, show] = useState<Row[]>([]);
  const [error, fail] = useState('');
  const [running, run] = useState(false);
  const cancel = useRef(false);
  const waiting = useRef('');
  const stop = () => {
    cancel.current = true;
    if (waiting.current) void tauri.cancelBrowserLogin(waiting.current).catch(() => undefined);
  };
  useEffect(() => stop, []);
  function emails() {
    const names = [
      ...new Set(
        text
          .split(/[\s,;，；]+/)
          .filter(Boolean)
          .map((x) => x.trim().toLowerCase()),
      ),
    ];
    if (
      !names.length ||
      names.length > 50 ||
      names.some((x) => x.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x))
    ) {
      fail('请填写有效邮箱，单批最多 50 个。');
      return;
    }
    show(names.map((name) => ({ name, status: '等待授权' })));
    set('');
    fail('');
  }
  async function processRows() {
    if (running) return;
    run(true);
    busy(true);
    cancel.current = false;
    fail('');
    const list = [...rows];
    let last: AddResult | undefined;
    try {
      for (const [i, row] of list.entries()) {
        if (cancel.current) break;
        if (row.ok) continue;
        list[i] = { name: row.name, file: row.file, status: row.file ? '解析中' : '请在浏览器确认' };
        show([...list]);
        try {
          if (row.file) {
            if (row.file.size > 1_000_000) throw Error('文件超过 1 MB');
            const raw = await row.file.text();
            if (cancel.current) {
              list[i] = row;
              break;
            }
            last = await tauri.addCredential({ kind: 'auth_json', raw });
          } else {
            waiting.current = crypto.randomUUID();
            last = await tauri.browserLogin(waiting.current, row.name);
          }
          list[i] = { name: row.name, ok: true, status: last.action === 'updated' ? '已更新' : '已添加' };
        } catch (e) {
          list[i] = { ...row, status: cancel.current ? '已暂停' : errorMessage(e), error: !cancel.current };
        } finally {
          waiting.current = '';
          show([...list]);
        }
      }
    } finally {
      run(false);
      busy(false);
      if (last) done(last);
    }
  }
  const remaining = rows.filter((r) => !r.ok).length;
  const files = rows.some((r) => !!r.file);
  return (
    <section className="batch-add">
      {!rows.length ? (
        <>
          <label className="json-picker">
            <FolderUp size={18} />
            批量选择已授权的 JSON 文件
            <small>最多 50 份</small>
            <input
              type="file"
              multiple
              aria-label="批量选择凭证文件"
              accept=".json,application/json"
              onChange={(e) => {
                const items = Array.from(e.currentTarget.files || []);
                e.currentTarget.value = '';
                if (items.length > 50) {
                  fail('单批最多选择 50 份文件。');
                  return;
                }
                fail('');
                set('');
                show(items.map((file) => ({ file, name: file.name, status: '等待导入' })));
              }}
            />
          </label>
          <strong>
            <Mail size={16} /> 邮箱授权队列
          </strong>
          <textarea
            rows={4}
            aria-label="邮箱列表"
            placeholder={'每行一个邮箱，逐个确认浏览器授权\nname@example.com'}
            value={text}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              const value = e.target.value;
              if (value.includes('----')) {
                set('');
                fail('仅填写邮箱。请勿粘贴密码或验证密钥。');
                return;
              }
              fail('');
              set(value);
            }}
          />
          <footer>
            <small>只核对授权邮箱，不保存密码。</small>
            <button className="btn btn--primary" disabled={!text.trim()} onClick={emails}>
              建立队列
            </button>
          </footer>
        </>
      ) : (
        <>
          <div className="between">
            <strong>
              已完成 {rows.length - remaining} / {rows.length}
            </strong>
            <button className="text-link" disabled={running} onClick={() => show([])}>
              <RotateCcw size={14} />
              重新选择
            </button>
          </div>
          <progress max={rows.length} value={rows.length - remaining} />
          <div className="batch-list" aria-live="polite">
            {rows.map((r, i) => (
              <div key={i}>
                <span className="ellipsis" title={r.name}>
                  {r.name}
                </span>
                <small data-status={r.ok ? 'ok' : r.error ? 'error' : 'waiting'}>
                  {r.ok && <Check size={14} />}
                  {r.status}
                </small>
              </div>
            ))}
          </div>
          <footer>
            <small>
              {files ? '逐份导入，单份失败会继续处理其他文件。' : '逐个授权，邮箱不符时跳过该项。'}
            </small>
            {running ? (
              <button className="btn" onClick={stop}>
                暂停队列
              </button>
            ) : (
              remaining > 0 && (
                <button className="btn btn--primary" onClick={processRows}>
                  {files ? '导入待处理文件' : '开始逐个授权'}
                  <ArrowUpRight size={15} />
                </button>
              )
            )}
          </footer>
        </>
      )}
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
