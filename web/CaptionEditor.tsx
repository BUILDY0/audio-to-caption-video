import { useEffect, useRef } from 'react';
import type { Caption } from '../src/schema';
type Props = {
  name: string;
  durationMs: number;
  lines: Caption[];
  setLines: (lines: Caption[]) => void;
  busy: boolean;
  error: string;
  serverError?: string;
  renderDisabled: boolean;
  onCancel: () => void;
  onDone: () => void;
  onSave: () => void;
  onRender: () => void;
  onRestore: () => void;
  hasOriginal: boolean;
};
export function CaptionEditor({
  name,
  durationMs,
  lines,
  setLines,
  busy,
  error,
  serverError,
  renderDisabled,
  onCancel,
  onDone,
  onSave,
  onRender,
  onRestore,
  hasOriginal,
}: Props) {
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  const locked = useRef(busy);
  locked.current = busy;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current!;
    element.querySelector<HTMLElement>('input,button')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !locked.current) {
        event.preventDefault();
        cancel.current();
      }
      if (event.key === 'Tab') {
        const focusable = Array.from(
          element.querySelectorAll<HTMLElement>(
            'button:not([disabled]),input:not([disabled]),textarea:not([disabled]),summary',
          ),
        );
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
      previous?.focus();
    };
  }, []);
  const patch = (index: number, values: Partial<Caption>) =>
    setLines(lines.map((line, i) => (i === index ? { ...line, ...values } : line)));
  return (
    <div className="modal-overlay">
      <section
        ref={dialog}
        className="caption-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="caption-dialog-title"
      >
        <header className="dialog-header">
          <div>
            <h2 id="caption-dialog-title">字幕校对</h2>
            <p>
              {name} · {lines.length} 段
            </p>
          </div>
          <button className="button small" aria-label="关闭校对" disabled={busy} onClick={onDone}>
            完成校对
          </button>
        </header>
        <div className="dialog-info">
          保留模型原始分段与时间戳。文字和时间修改会先留在草稿中，保存后才影响任务。
        </div>
        {(error || serverError) && (
          <div className="inline-error" role="alert">
            {error || serverError}
          </div>
        )}
        <div className="caption-table-wrap">
          <table className="caption-table">
            <thead>
              <tr>
                <th>#</th>
                <th>开始 / 秒</th>
                <th>结束 / 秒</th>
                <th>字幕</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((line, index) => (
                <tr key={index}>
                  <td>{index + 1}</td>
                  <td>
                    <input
                      disabled={busy}
                      aria-label={'第' + (index + 1) + '行开始时间'}
                      type="number"
                      min={0}
                      step={0.001}
                      value={line.startMs / 1000}
                      onChange={(e) =>
                        patch(index, { startMs: Math.round(Number(e.target.value) * 1000) })
                      }
                    />
                  </td>
                  <td>
                    <input
                      disabled={busy}
                      aria-label={'第' + (index + 1) + '行结束时间'}
                      type="number"
                      min={0}
                      step={0.001}
                      value={line.endMs / 1000}
                      onChange={(e) =>
                        patch(index, { endMs: Math.round(Number(e.target.value) * 1000) })
                      }
                    />
                  </td>
                  <td>
                    <textarea
                      disabled={busy}
                      className="caption-edit"
                      aria-label={'第' + (index + 1) + '行字幕'}
                      rows={2}
                      maxLength={500}
                      value={line.text}
                      onChange={(e) => patch(index, { text: e.target.value })}
                    />
                  </td>
                  <td>
                    <button
                      disabled={busy}
                      className="text-button danger"
                      aria-label={'删除第' + (index + 1) + '行字幕'}
                      onClick={() => setLines(lines.filter((_, i) => i !== index))}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="caption-tools">
          <button
            className="button small"
            disabled={busy}
            onClick={() => {
              const start = lines.at(-1)?.endMs ?? 0;
              if (start >= durationMs) return;
              setLines([...lines, { text: '', startMs: start, endMs: durationMs }]);
            }}
          >
            添加一行
          </button>
          <details>
            <summary>原始分段</summary>
            <button className="button small" disabled={busy || !hasOriginal} onClick={onRestore}>
              恢复模型原始分段
            </button>
            <p className="help">
              会替换当前字幕草稿，包括文字校对；没有原始分段的旧任务需重新转录。
            </p>
          </details>
        </div>
        <footer className="dialog-footer">
          <button className="button" disabled={busy} onClick={onCancel}>
            取消字幕修改
          </button>
          <div>
            <button className="button" disabled={busy || Boolean(error)} onClick={onSave}>
              保存字幕
            </button>
            <button className="button primary" disabled={busy || renderDisabled} onClick={onRender}>
              {busy ? '处理中…' : '保存并渲染'}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
