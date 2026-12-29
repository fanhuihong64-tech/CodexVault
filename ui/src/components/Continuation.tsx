import { useState } from 'react';
import { CircleStop, ArrowUpRight, Copy, X, Play, Workflow, LoaderCircle, Check } from 'lucide-react';
import { Modal, IconButton } from './UI';
import type { ResumePoint, ResumeAction } from '../types';
import { useWallTime } from './ResetTimer';

export function Continuation({
  point,
  stop,
  busy,
  resume,
  matches,
}: {
  stop?: () => void;
  point: ResumePoint;
  busy: boolean;
  matches: boolean;
  resume: (point: ResumePoint, action: ResumeAction) => void;
}) {
  const [confirm, ask] = useState(false);
  const at = useWallTime();
  const age = at - Date.parse(point.createdAt);
  const canRun = matches && point.status === 'opened' && point.interruptedTurn && age >= 0 && age <= 3600000;
  const title = point.task.title || '上次任务';
  const inFlight = ['executing', 'queued'].includes(point.status);
  const states: Record<string, string> = {
    continued: '已完成一轮只读分析',
    unconfirmed: '结果待核对 · 不会重试',
    opened: '已请求打开原会话',
    executing: '无人值守 · 正在继续原任务',
    queued: point.holdReason || '正在核验原会话与项目',
    finished: '自动续接已完成一轮',
    interrupted: '再次耗尽额度 · 等待可用账户',
    uncertain: '结果待核对 · 不会重发',
    held: '已暂停 · ' + (point.holdReason || '上次未发送，需重新核验'),
  };
  const status = busy
    ? '正在处理断点…'
    : !matches
      ? '请核对当前登录'
      : canRun
        ? '上轮因额度中断'
        : states[point.status] || '已保存任务断点';
  const Icon =
    busy || inFlight ? LoaderCircle : ['continued', 'finished'].includes(point.status) ? Check : Workflow;
  return (
    <section className="continuation" aria-label="任务续接">
      <div className="resume-glyph">
        <Icon size={19} className={busy || inFlight ? 'spin' : ''} />
      </div>
      <div className="resume-caption">
        <b className="ellipsis" title={title}>
          {title}
        </b>
        <span className="ellipsis" role="status" title={status}>
          {status} · {point.toAccountName}
        </span>
      </div>
      {point.status === 'held' && matches && age >= 0 && age <= 3600000 && (
        <button
          className="btn btn--sm btn--primary"
          title="确认仍是原中断轮次且未发送过后，继续执行项目任务"
          disabled={busy}
          onClick={() => resume(point, 'recheck')}
        >
          <Play size={13} />
          核验并续接
        </button>
      )}
      {canRun && (
        <button className="btn btn--sm btn--primary" disabled={busy || inFlight} onClick={() => ask(true)}>
          <Play size={13} />
          只读续接
        </button>
      )}
      {inFlight && (
        <button
          className="btn btn--sm"
          disabled={!stop || busy}
          onClick={stop}
          title="停止自动切换并请求中断本轮。已执行的操作会保留。"
        >
          <CircleStop size={15} />
          {stop ? '停止值守' : '正在停止'}
        </button>
      )}
      {!inFlight && point.task.threadId && matches && (
        <button className="btn btn--sm" disabled={busy || inFlight} onClick={() => resume(point, 'open')}>
          <ArrowUpRight size={14} />
          打开会话
        </button>
      )}
      <IconButton label="复制续接指令" disabled={busy || inFlight} onClick={() => resume(point, 'resume')}>
        <Copy size={15} />
      </IconButton>
      <IconButton label="忽略续接" disabled={busy || inFlight} onClick={() => resume(point, 'dismiss')}>
        <X size={15} />
      </IconButton>
      <Modal
        open={confirm}
        size="sm"
        title="继续一轮只读分析？"
        onClose={() => ask(false)}
        footer={
          <>
            <button className="btn" onClick={() => ask(false)}>
              取消
            </button>
            <button
              className="btn btn--primary"
              disabled={busy || !canRun}
              onClick={() => {
                ask(false);
                resume(point, 'continue');
              }}
            >
              确认续接一次
            </button>
          </>
        }
      >
        <p className="resume-topic">{title}</p>
        <p>
          将使用 <b>{point.toAccountName}</b> 发送原会话上下文并消耗该账户的
          Token。请确认该账户有权访问这些内容。
        </p>
        <p>Codex 将在只读沙箱中分析进度并给出下一步。失败或超时不会自动重试。</p>
      </Modal>
    </section>
  );
}
