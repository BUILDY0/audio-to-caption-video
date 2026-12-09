import { useEffect, useRef } from 'react';
import type { Job } from '../server/batch';
import {
  jobDetailSections,
  durationTooltip,
  efficiencyRatio,
  formatDuration,
  formatEfficiencyRatio,
  totalDurationMs,
} from './ui-state';

/** 任务行详情图标打开的只读 JSON 弹窗；键带中文注释，值保持落盘的原始 JSON。 */
export function JobDetailDialog({ job, onClose }: { job: Job; onClose: () => void }) {
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef(onClose);
  cancel.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current!;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    element.querySelector<HTMLElement>('button')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel.current();
      }
      if (event.key === 'Tab') {
        const focusable = Array.from(element.querySelectorAll<HTMLElement>('button:not([disabled])'));
        const first = focusable[0],
          last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="modal-overlay translate-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialog}
        className="translate-dialog job-detail-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="job-detail-title"
      >
        <header className="dialog-header">
          <h2 id="job-detail-title">任务详情 · JSON</h2>
          <p className="dialog-header-meta">
            <span className="dialog-header-name" title={job.name}>
              {job.name}
            </span>
          </p>
        </header>
        <div className="job-detail-body">
          <p className="help">
            按落盘 JSON 的对象路径分组；键为「中文说明（真实 key）」，值是未转换的原始 JSON
            值，对象 / 数组可点开查看。耗时字段悬停显示实时倍率与 RTF，修改配置请用任务行「编辑」。
          </p>
          {jobDetailSections(job).map((section) => (
            <section className="job-detail-group" key={section.path}>
              <h3 className="settings-group-title">{section.title}</h3>
              <dl className="job-detail-grid">
                {section.rows.map((item) => (
                  <div className="job-detail-row" key={item.key}>
                    <dt title={item.key}>{item.label}</dt>
                    <dd className="break-word" title={item.hint ?? item.value}>
                      {item.json ? (
                        <details className="job-detail-json">
                          <summary>{item.value}</summary>
                          <pre>{item.json}</pre>
                        </details>
                      ) : (
                        <code>{item.value}</code>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <footer className="dialog-footer">
          <span
            className="dialog-footer-status"
            title={durationTooltip(job, totalDurationMs(job), '总耗时')}
          >
            计算值（不在 JSON 中）：总耗时 {formatDuration(totalDurationMs(job))} ·{' '}
            {formatEfficiencyRatio(efficiencyRatio(job.props?.durationMs, totalDurationMs(job)))}
          </span>
          <div className="dialog-footer-actions">
            <button className="button" onClick={onClose}>
              关闭
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
