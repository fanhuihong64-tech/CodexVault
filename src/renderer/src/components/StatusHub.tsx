import { useState, type ReactNode } from 'react';
import { Activity, ChevronDown, ChevronUp } from 'lucide-react';

export interface HubTile {
  key: string;
  label: string;
  value: string;
  tone: 'ok' | 'warn' | 'danger' | 'neutral';
  icon: ReactNode;
  meta?: string;
  actions?: ReactNode;
}

export interface HubIssue {
  key: string;
  tone: 'warn' | 'danger';
  title: string;
  detail?: string;
  actions?: ReactNode;
}

interface StatusHubProps {
  meta: string;
  tiles: HubTile[];
  issues: HubIssue[];
  networkPanel: ReactNode;
  rechecking?: boolean;
  onRecheck: () => void;
}

function dotClass(tone: HubTile['tone']): string {
  if (tone === 'ok') return 'is-on';
  if (tone === 'warn') return 'is-warn';
  if (tone === 'danger') return 'is-danger';
  return 'is-off';
}

/**
 * Fused status hub: one summary row of tiles (Codex, network, quota, cloud sync, pending items),
 * an actionable issue list for everything that needs attention, and an on-demand network detail panel.
 */
export function StatusHub({ meta, tiles, issues, networkPanel, rechecking, onRecheck }: StatusHubProps) {
  const [networkOpen, setNetworkOpen] = useState(false);

  return (
    <section className="hub">
      <header className="hub__head">
        <div className="hub__title">
          <span className="hub__icon">
            <Activity size={16} />
          </span>
          <div>
            <strong>状态中枢</strong>
            <span className="hub__meta">{meta}</span>
          </div>
        </div>
        <div className="hub__actions">
          <button type="button" className="btn btn--ghost btn--xs" onClick={onRecheck} disabled={rechecking}>
            重新检测
          </button>
        </div>
      </header>

      <div className="hub__tiles">
        {tiles.map((tile) => (
          <div key={tile.key} className={'hub-tile hub-tile--' + tile.key}>
            <div className="hub-tile__head">
              <span className="hub-tile__icon">{tile.icon}</span>
              <span className="hub-tile__label">{tile.label}</span>
              <span className={'status-dot ' + dotClass(tile.tone)} />
            </div>
            <strong className="hub-tile__value" title={tile.value}>
              {tile.value}
            </strong>
            {tile.meta && (
              <span className="hub-tile__meta" title={tile.meta}>
                {tile.meta}
              </span>
            )}
            {tile.actions && <div className="hub-tile__actions">{tile.actions}</div>}
          </div>
        ))}
      </div>

      {issues.length > 0 ? (
        <ul className="hub__issues">
          {issues.map((issue) => (
            <li key={issue.key} className={'hub-issue hub-issue--' + issue.tone}>
              <div className="hub-issue__text">
                <strong>{issue.title}</strong>
                {issue.detail && <span>{issue.detail}</span>}
              </div>
              {issue.actions && <div className="hub-issue__actions">{issue.actions}</div>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hub__healthy">当前没有需要处理的问题。</p>
      )}

      <div className="hub__panels">
        <button
          type="button"
          className="hub__panel-toggle"
          onClick={() => setNetworkOpen((value) => !value)}
          aria-expanded={networkOpen}
        >
          {networkOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          {networkOpen ? '收起网络详情' : '网络详情'}
        </button>
        {networkOpen && <div className="hub__panel">{networkPanel}</div>}
      </div>
    </section>
  );
}
