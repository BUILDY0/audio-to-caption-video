import { useEffect, useState } from 'react';
import type { Operation } from '../server/operations';
import { formatDuration, operationPercent } from './ui-state';

type Props = {
  busy: boolean;
  /** 服务端经 SSE 推送的当前操作；未收到时用不确定进度条兜底。 */
  operation?: Operation;
  fallback?: string;
};

/** 非 job 级操作的进度反馈：阶段、已完成项、百分比与已用时。 */
export function OperationProgress({ busy, operation, fallback = '正在处理…' }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!busy) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);
  if (!busy) return null;
  const percent = operationPercent(operation);
  const parts = [
    operation?.label ?? fallback,
    operation && operation.total > 1 ? `${Math.floor(operation.done)}/${operation.total}` : '',
    operation ? `已用时 ${formatDuration(Math.max(0, now - operation.startedAt))}` : '',
  ].filter(Boolean);
  // 第一项还在跑（0%）或尚未收到细分阶段时，用流动条纹表示仍在活动。
  const pending = percent === undefined || percent === 0;
  return (
    <div className="operation-progress" role="status" aria-live="polite">
      <span className="operation-progress-status">{parts.join(' · ')}</span>
      <div className={'operation-progress-bar' + (pending ? ' pending' : '')}>
        {percent === undefined ? (
          <progress aria-label="操作正在进行" />
        ) : (
          <progress value={operation!.done} max={operation!.total} aria-label={parts[0]} />
        )}
        {percent !== undefined && <small>{percent}%</small>}
      </div>
    </div>
  );
}
