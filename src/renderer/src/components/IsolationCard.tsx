import { Activity, FileText, KeyRound, MessageSquare } from 'lucide-react';
import type { AccountView, HistorySummary } from '@shared/types';

interface IsolationCardProps {
  account: AccountView;
  meta: { dataDir: string; codexHome: string };
  history?: HistorySummary;
}

export function IsolationCard({ account, meta, history }: IsolationCardProps) {
  const preserved = history ? history.sessionFiles + history.archivedFiles : null;
  return (
    <section className="card">
      <div className="card-head">
        <h2>隔离空间</h2>
        <code className="code-chip">{account.spaceId}</code>
      </div>

      <div className="iso-list">
        <div className="iso-row">
          <span className="iso-row__icon"><KeyRound size={15} /></span>
          <div>
            <strong>登录凭证</strong>
            <span>credential.enc</span>
          </div>
        </div>
        <div className="iso-row">
          <span className="iso-row__icon"><Activity size={15} /></span>
          <div>
            <strong>额度缓存</strong>
            <span>独立</span>
          </div>
        </div>
        <div className="iso-row">
          <span className="iso-row__icon"><FileText size={15} /></span>
          <div>
            <strong>别名与备注</strong>
            <span>独立</span>
          </div>
        </div>
        <div className="iso-row">
          <span className="iso-row__icon"><MessageSquare size={15} /></span>
          <div>
            <strong>聊天记录与项目</strong>
            <span>{preserved !== null && preserved > 0 ? preserved + ' 个会话文件' : '共享'}</span>
          </div>
        </div>
      </div>

      <div className="iso-path">
        <span>空间目录</span>
        <code title={meta.dataDir + '  ·  spaces/' + account.spaceId}>{'spaces/' + account.spaceId}</code>
      </div>
    </section>
  );
}
