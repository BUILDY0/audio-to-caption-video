import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

/** 非 job 级的异步操作：一次请求内串行处理若干项，不进 pump() 队列。 */
export type OperationKind =
  | 'translate'
  | 'translate-batch'
  | 'merge'
  | 'merge-groups'
  | 'caption-merge'
  | 'caption-merge-groups'
  | 'caption-merge-translate';

export type Operation = {
  id: string;
  kind: OperationKind;
  /** 当前正在做的事，随进度一起推送。 */
  label: string;
  total: number;
  /** 已完成项数；可为小数，表示当前项内部的批次 / 阶段比例。 */
  done: number;
  startedAt: number;
};

export type ProgressReporter = (done: number, label?: string) => void;

/**
 * 只保存进行中的操作，不落盘：随 /api/batch/status 的 SSE 快照推送，
 * 请求结束（含失败）后立即移除，因此服务重启不会残留进度。
 */
export class OperationProgress extends EventEmitter {
  readonly operations: Operation[] = [];

  async track<T>(
    kind: OperationKind,
    label: string,
    total: number,
    task: (report: ProgressReporter) => Promise<T>,
  ): Promise<T> {
    const operation: Operation = {
      id: randomUUID(),
      kind,
      label,
      total: Math.max(1, Math.floor(total)),
      done: 0,
      startedAt: Date.now(),
    };
    this.operations.unshift(operation);
    this.emit('change', this.operations);
    try {
      return await task((done, current) => this.update(operation.id, done, current));
    } finally {
      const index = this.operations.indexOf(operation);
      if (index >= 0) this.operations.splice(index, 1);
      this.emit('change', this.operations);
    }
  }

  private update(id: string, done: number, label?: string) {
    const operation = this.operations.find((item) => item.id === id);
    if (!operation) return;
    const next = Number.isFinite(done)
      ? Math.max(0, Math.min(operation.total, done))
      : operation.done;
    if (operation.done === next && (!label || operation.label === label)) return;
    operation.done = next;
    if (label) operation.label = label;
    this.emit('change', this.operations);
  }
}

export const operationProgress = new OperationProgress();
