import { ResetTimer } from '../components/ResetTimer';
import { useState } from 'react';
import { FolderOpen, RefreshCw, Search, TerminalSquare, ArrowUpRight } from 'lucide-react';
import { Heading, IconButton, Tabs, Pill } from '../components/UI';
import { inventory, useResource } from '../hooks/useResource';
import { tauri } from '../api';
import { cn, errorMessage, formatDateTime, formatTokens } from '../lib';
import type { LiveReport, CodexCapabilities } from '../types';

const tabs = ['模型', '实时', '扩展', '协议', '配置'] as const;
export function CodexPage({ caps, open }: { caps: CodexCapabilities | null; open: () => void }) {
  const { data: d, loading, reload, error } = useResource(inventory, undefined);
  const [tab, select] = useState<(typeof tabs)[number]>('模型'),
    [query, set] = useState(''),
    [notice, report] = useState('');
  const config = d?.config;
  const matches = (v: string) => v.toLowerCase().includes(query.trim().toLowerCase());
  const groups: [string, string[]][] = !d
    ? []
    : tab === '协议'
      ? [
          ['请求', d.requests],
          ['服务端事件', d.notifications],
        ]
      : [
          ['MCP 配置', d.config.mcpServers],
          ['已启用插件', d.plugins],
          ['本机技能', d.skills],
          ['已启用特性', d.features],
        ];
  return (
    <div className="page">
      <Heading title="Codex">
        <IconButton className="btn" disabled={loading} label="重新读取" onClick={reload}>
          <RefreshCw size={16} className={cn(loading && 'spin')} />
        </IconButton>
        <button className="btn" onClick={() => tauri.openCodexHome().catch((e) => report(errorMessage(e)))}>
          <FolderOpen size={16} />
          配置目录
        </button>
        <button className="btn btn--primary" onClick={open}>
          打开 Codex
          <ArrowUpRight size={16} />
        </button>
      </Heading>
      {(error || notice) && <div className="notice">{error || notice}</div>}
      {loading && !d && <div className="skeleton">正在读取本机 Codex 配置与协议…</div>}
      {d && config && (
        <>
          <section className="card runtime">
            <div className="app-glyph">
              <TerminalSquare size={25} />
            </div>
            <div className="grow">
              <h2>{config.model || '默认模型'}</h2>
              <small>
                {d.cli || '未检测到内置 CLI'} · 桌面版 {caps?.version || '未知'}
              </small>
            </div>
            <div>
              <small>推理</small>
              <strong>{config.reasoningEffort || '默认'}</strong>
            </div>
            <div>
              <small>提供方</small>
              <strong>{config.modelProvider || '默认'}</strong>
            </div>
            <div>
              <small>凭证存储</small>
              <strong>{d.storage || '默认'}</strong>
            </div>
          </section>
          <div className="between">
            <Tabs
              options={tabs}
              value={tab}
              onChange={(v) => {
                select(v);
                set('');
              }}
              label="Codex 详情"
            />
            {tab !== '配置' && tab !== '实时' && (
              <label className="search">
                <Search size={15} />
                <input placeholder={'搜索' + tab} value={query} onChange={(e) => set(e.target.value)} />
              </label>
            )}
          </div>
          {tab === '实时' && <Live />}
          {tab === '模型' && (
            <section className="card">
              <div className="between">
                <h2>本地模型缓存</h2>
                <small>
                  {d.modelUpdated ? formatDateTime(d.modelUpdated) + ' · ' : ''}以账户实际权限为准
                </small>
              </div>
              {d.models
                .filter((m) => matches(m.slug))
                .map((m) => (
                  <div key={m.slug} className="line model">
                    <strong className="grow">{m.slug}</strong>
                    <span>{m.context ? formatTokens(m.context) + ' 上下文' : '—'}</span>
                    <small>{m.reasoning.join(' / ')}</small>
                    <span>
                      {m.inputs.includes('image') && <Pill tone="info">图像</Pill>}{' '}
                      {m.search && <Pill tone="ok">搜索</Pill>}
                    </span>
                  </div>
                ))}
              {!d.models.some((m) => matches(m.slug)) && <p>未找到匹配的缓存模型</p>}
            </section>
          )}
          {['协议', '扩展'].includes(tab) && (
            <>
              {tab === '协议' && (
                <p>
                  {d.requests.length
                    ? '本机 CLI 声明的接口，仅供查阅。'
                    : '未读取到本机协议。请检查桌面版是否包含 CLI。'}
                </p>
              )}
              <div className="grid">
                {groups.map(([title, items]) => (
                  <section key={title} className="card">
                    <h2>
                      {title} <span className="count">{items.length}</span>
                    </h2>
                    <div className="tags">
                      {items.filter(matches).map((i) => (
                        <code key={i}>{i}</code>
                      ))}
                      {!items.some(matches) && <p>暂无匹配项</p>}
                    </div>
                  </section>
                ))}
              </div>
            </>
          )}
          {tab === '配置' && (
            <section className="card">
              {config.warnings.map((w) => (
                <div className="notice" key={w}>
                  {w}
                </div>
              ))}
              {Object.entries({
                配置文件: config.path,
                沙箱: config.sandboxMode,
                审批策略: config.approvalPolicy,
                服务层级: config.serviceTier,
                回答详略: config.modelVerbosity,
                市场数量: config.marketplaceCount,
                本机数据库: d.databases.join(' · '),
              }).map(([label, val]) => (
                <div className="line" key={label}>
                  <small>{label}</small>
                  <code>{val ?? '未指定'}</code>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function Live() {
  const [data, setData] = useState<LiveReport>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const refresh = async () => {
    setBusy(true);
    setError('');
    try {
      setData(await tauri.live());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <section className="card">
        <div className="between">
          <div>
            <h2>本机登录 · 实时查询</h2>
            <p>
              {data
                ? '查询于 ' + formatDateTime(data.checkedAt)
                : '通过 Codex App Server 联网读取，不写入账户库。'}
            </p>
          </div>
          <button className="btn btn--primary" disabled={busy} onClick={refresh}>
            <RefreshCw size={16} className={cn(busy && 'spin')} />
            {busy ? '查询中' : '查询当前登录'}
          </button>
        </div>
        {error && <div className="notice">{error}</div>}
        {data?.unavailable.length ? (
          <p className="warn">未返回数据 · {data.unavailable.join(' / ')}</p>
        ) : null}
        {data?.limits.map((limit, i) => (
          <div className="line" key={i}>
            <strong className="grow">{limit.name}</strong>
            {limit.windows.map((w, i) => (
              <div key={i} title={formatDateTime(w.reset)}>
                <small>{w.label}剩余 </small>
                <b>{Math.round(w.remaining)}%</b>
                <div>
                  <ResetTimer reset={w.reset} />
                </div>
              </div>
            ))}
          </div>
        ))}
        {data?.resets != null && <small>可用重置次数 {data.resets}</small>}
      </section>
      {data && (
        <>
          <section className="card">
            <h2>
              可见模型 <span className="count">{data.models.length}</span>
            </h2>
            {data.models.map((m) => (
              <div className="line" key={m.id}>
                <strong className="grow">
                  {m.id} {m.default && <Pill tone="info">默认</Pill>}
                </strong>
                <small>{m.reasoning.join(' / ')}</small>
                <small>{m.inputs.join(' · ')}</small>
              </div>
            ))}
          </section>
          <section className="card">
            <h2>允许的权限配置</h2>
            <p>{data.profiles.join(' · ') || '暂无'}</p>
            <details>
              <summary>已启用的特性 · {data.features.length}</summary>
              <div className="tags">
                {data.features.map((i) => (
                  <code key={i}>{i}</code>
                ))}
              </div>
            </details>
          </section>
        </>
      )}
    </>
  );
}
