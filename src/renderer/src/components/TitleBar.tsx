import logoUrl from '../assets/logo.svg';

interface TitleBarProps {
  platform: string;
  refreshIntervalMin: number;
  activeAccountName?: string;
}

export function TitleBar({ platform, refreshIntervalMin, activeAccountName }: TitleBarProps) {
  const autoLabel = refreshIntervalMin === 0 ? '自动刷新已关闭' : '每 ' + refreshIntervalMin + ' 分钟刷新';
  const currentLabel = activeAccountName ? '当前 ' + activeAccountName : '未选择当前账户';
  return (
    <header className={'titlebar titlebar--' + platform}>
      <div className="titlebar__brand">
        <img src={logoUrl} alt="" className="titlebar__logo" draggable={false} />
        <span className="titlebar__name">CodexVault</span>
        <span className="titlebar__tag">凭证管家</span>
      </div>
      <div className="titlebar__meta">
        <span className="titlebar__current">
          <span className={'status-dot' + (activeAccountName ? ' is-on' : '')} />
          {currentLabel}
        </span>
        <span className="titlebar__sep" />
        <span>{autoLabel}</span>
      </div>
    </header>
  );
}
