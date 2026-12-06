import { useEffect, useRef, useState } from 'react';
import type { Caption } from '../src/schema';
import {
  captionFileName,
  parseCaptionFile,
  toCaptionFile,
  type CaptionFormat,
} from './caption-files';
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
  const [fileNotice, setFileNotice] = useState<{ text: string; error: boolean } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const download = (format: CaptionFormat) => {
    if (!lines.length) {
      setFileNotice({ text: '当前草稿没有字幕段可导出。', error: true });
      return;
    }
    const url = URL.createObjectURL(
      new Blob([toCaptionFile(lines, format)], {
        type: format === 'srt' ? 'application/x-subrip;charset=utf-8' : 'text/plain;charset=utf-8',
      }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = captionFileName(name, format);
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setFileNotice({
      text: `已导出 ${lines.length} 段为 ${format.toUpperCase()}，修改后可用「导入并覆盖草稿」读回。`,
      error: false,
    });
  };
  const importFile = async (file: File) => {
    if (file.size > 2 * 1024 * 1024) {
      setFileNotice({ text: '字幕文件不能超过 2 MB。', error: true });
      return;
    }
    try {
      const imported = parseCaptionFile(await file.text(), file.name, lines, durationMs);
      setLines(imported);
      setFileNotice({
        text: `已导入 ${imported.length} 段，草稿已覆盖；保存后才影响任务。`,
        error: false,
      });
    } catch (error) {
      setFileNotice({
        text: `导入失败：${error instanceof Error ? error.message : String(error)}`,
        error: true,
      });
    }
  };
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
            'button:not([disabled]),input:not([disabled]):not(.hidden),textarea:not([disabled]),summary',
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
          保留模型原始分段与时间戳。文字和时间修改会先留在草稿中，保存后才影响任务；也可导出 SRT /
          TXT 在专业软件中修改后导入覆盖草稿。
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
          <details className="caption-files">
            <summary>导入 / 导出 SRT、TXT</summary>
            <div className="caption-file-actions">
              <button className="button small" disabled={busy} onClick={() => download('srt')}>
                导出 SRT
              </button>
              <button className="button small" disabled={busy} onClick={() => download('txt')}>
                导出 TXT
              </button>
              <button
                className="button small"
                disabled={busy}
                onClick={() => fileInput.current?.click()}
              >
                导入并覆盖草稿
              </button>
              <input
                ref={fileInput}
                className="hidden"
                type="file"
                accept=".srt,.txt,text/plain,application/x-subrip"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void importFile(file);
                }}
              />
            </div>
            <p className="help">
              SRT 可在专业字幕软件中修改时间轴和文字；TXT 只含纯文本，每段一行，导入后按行覆盖文字、保留原时间轴。
              导入会直接替换当前草稿，不会自动保存。
            </p>
            {fileNotice && (
              <p
                className={'caption-file-feedback' + (fileNotice.error ? ' error-text' : '')}
                role={fileNotice.error ? 'alert' : 'status'}
              >
                {fileNotice.text}
              </p>
            )}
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
