import { useEffect, useState, useRef, type ReactNode } from 'react';
import {
  LayoutGrid,
  UsersRound,
  ChartNoAxesCombined,
  Settings2,
  TerminalSquare,
  Radio,
  Activity,
  PanelLeft,
  Search,
  Minus,
  Square,
  X,
  ShieldCheck,
  ShieldAlert,
  Plus,
  RefreshCw,
  ArrowUpRight,
  CornerDownLeft,
  Sun,
  Moon,
} from 'lucide-react';
import type { PageKey, VaultSnapshot, MonitorStatus } from '../types';
import { accountName, cn } from '../lib';
import { isTauri } from '../api';
import { IconButton } from './UI';
import { NavGlyph } from './NavGlyph';
import logo from '../../../resources/logo.svg';

const navigation = [
  ['overview', '总览', LayoutGrid],
  ['accounts', '账户库', UsersRound],
  ['fusion', '用量分析', ChartNoAxesCombined],
  ['codex', 'Codex', TerminalSquare],
  ['network', '网络', Radio],
  ['diagnostics', '诊断', Activity],
  ['settings', '设置', Settings2],
] as const;

interface Props {
  page: PageKey;
  snapshot: VaultSnapshot;
  monitor: MonitorStatus | null;
  locked: boolean;
  dark: boolean;
  onPage: (page: PageKey) => void;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRefresh: () => void;
  onOpen: () => void;
  onTheme: () => void;
  children: ReactNode;
}

function Commands({
  snapshot,
  onPage,
  onSelect,
  onAdd,
  onRefresh,
  onOpen,
  close,
}: Props & { close: () => void }) {
  const [query, set] = useState(''),
    [index, select] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const items = [
    ...navigation.map(([key, label, Icon]) => ({ label, Icon, detail: '页面', run: () => onPage(key) })),
    { label: '添加账户', Icon: Plus, detail: '操作', run: onAdd },
    { label: '刷新全部额度', Icon: RefreshCw, detail: '操作', run: onRefresh },
    { label: '打开 Codex', Icon: ArrowUpRight, detail: '操作', run: onOpen },
    ...snapshot.accounts.map((a) => ({
      label: accountName(a),
      Icon: UsersRound,
      detail: a.email || a.spaceId,
      run: () => onSelect(a.id),
    })),
  ].filter((i) => (i.label + ' ' + i.detail).toLowerCase().includes(query.trim().toLowerCase()));
  function execute(i: number) {
    if (items[i]) {
      close();
      items[i].run();
    }
  }
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  return (
    <dialog
      className="commands"
      ref={dialog}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
      aria-label="快速查找"
    >
      <div>
        <label>
          <Search size={19} />
          <input
            autoFocus
            placeholder="搜索账户、页面和操作"
            value={query}
            onChange={(e) => {
              set(e.target.value);
              select(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') execute(index);
              if (['ArrowDown', 'ArrowUp'].includes(e.key) && items.length) {
                e.preventDefault();
                select((index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
              }
            }}
          />
          <kbd>Esc</kbd>
        </label>
        <div className="options" role="listbox">
          {items.map(({ label, Icon, detail }, i) => (
            <button role="option" key={i} aria-selected={i === index} onClick={() => execute(i)}>
              <Icon size={17} />
              <strong>{label}</strong>
              <small>{detail}</small>
              {i === index && <CornerDownLeft size={14} />}
            </button>
          ))}
          {!items.length && <p>没有找到匹配项</p>}
        </div>
      </div>
    </dialog>
  );
}

function Sync({ monitor }: { monitor: MonitorStatus | null }) {
  const [now, tick] = useState(Date.now);
  const next = monitor?.accounts.find((a) => a.id === monitor.activeAccountId)?.nextRefreshAt;
  useEffect(() => {
    if (!next) return;
    tick(Date.now());
    const timer = setInterval(() => {
      if (!document.hidden) tick(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [next]);
  const secs = next ? Math.ceil((Date.parse(next) - now) / 1000) : 0;
  return (
    <span className="sync" title="下次额度同步">
      <RefreshCw size={13} className={cn(monitor?.running && 'spin')} />
      {monitor?.running
        ? '同步中'
        : secs > 0
          ? Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0') + ' 后同步'
          : monitor?.enabled
            ? '自动同步'
            : '手动同步'}
    </span>
  );
}

export function Shell(props: Props) {
  const { page, snapshot, monitor, locked, onPage, onOpen, onTheme, dark } = props;
  const [mini, collapse] = useState(() => localStorage.getItem('mini') === 'true');
  const [search, show] = useState(false);
  const running = monitor?.codexRunning ?? snapshot.runtime?.codexProcessRunning;
  const secure = snapshot.meta.encryptionAvailable;
  const win = () => window.__TAURI__?.window?.getCurrentWindow?.();
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        locked ||
        search ||
        document.querySelector('dialog[open]') ||
        e.isComposing ||
        !(e.ctrlKey || e.metaKey)
      )
        return;
      const code = e.key.toLowerCase();
      if (code === 'k') {
        e.preventDefault();
        show(true);
      }
      if (code === ',') {
        e.preventDefault();
        onPage('settings');
      }
      if (code === 'b') {
        e.preventDefault();
        collapse((v) => !v);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [locked, search, onPage]);
  useEffect(() => localStorage.setItem('mini', String(mini)), [mini]);
  const item = ([key, label]: (typeof navigation)[number]) => (
    <button
      key={key}
      title={label}
      aria-label={label}
      aria-current={page === key ? 'page' : undefined}
      onClick={() => onPage(key)}
      className="nav-item"
    >
      <NavGlyph name={key} />
      <span>{label}</span>
      {key === 'accounts' && <small>{snapshot.accounts.length}</small>}
    </button>
  );
  return (
    <div className={cn('app', mini && 'mini')}>
      <aside className="rail">
        <div className="brand" data-tauri-drag-region>
          <img src={logo} alt="" />
          <b>CodexVault</b>
        </div>
        <button className="find" title="快速查找 (Ctrl K)" aria-label="快速查找" onClick={() => show(true)}>
          <Search size={16} />
          <span>快速查找</span>
          <kbd>Ctrl K</kbd>
        </button>
        <nav aria-label="主导航">
          {navigation.slice(0, 3).map(item)}
          <hr />
          {navigation.slice(3, 6).map(item)}
        </nav>
        <div className="rail-bottom">
          <button className="launch" onClick={onOpen} title="打开 Codex">
            <span className={cn('dot', running && 'on')} />
            <span>Codex {running ? '运行中' : '未运行'}</span>
            <ArrowUpRight size={15} />
          </button>
          {item(navigation[6])}
          <div className="version" title={secure ? '已启用本机加密' : '加密不可用'}>
            {secure ? <ShieldCheck size={15} /> : <ShieldAlert className="danger" size={15} />}
            <span>{secure ? '本机加密' : '加密不可用'}</span>
            <small>{isTauri() ? 'v' + snapshot.meta.appVersion : '预览'}</small>
          </div>
        </div>
      </aside>
      <div className="stage">
        <header className="bar" data-tauri-drag-region>
          <IconButton label="切换侧栏 (Ctrl B)" onClick={() => collapse((v) => !v)}>
            <PanelLeft size={17} />
          </IconButton>
          <div className="drag" data-tauri-drag-region />
          <Sync monitor={monitor} />
          <IconButton label={dark ? '切换浅色' : '切换深色'} onClick={onTheme}>
            {dark ? <Sun size={17} /> : <Moon size={17} />}
          </IconButton>
          <div className="window-actions">
            <IconButton label="最小化" onClick={() => win()?.minimize()}>
              <Minus size={16} />
            </IconButton>
            <IconButton label="最大化" onClick={() => win()?.toggleMaximize()}>
              <Square size={12} />
            </IconButton>
            <IconButton label="关闭" onClick={() => win()?.close()}>
              <X size={16} />
            </IconButton>
          </div>
        </header>
        <main key={page}>{props.children}</main>
      </div>
      {search && <Commands {...props} close={() => show(false)} />}
    </div>
  );
}
