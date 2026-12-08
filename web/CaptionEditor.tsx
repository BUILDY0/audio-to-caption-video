import { useEffect, useRef, useState } from 'react';
import type { Caption, VideoProps } from '../src/schema';
import { CaptionPreview } from './VideoPreview';
import {
  captionFileName,
  parseCaptionFile,
  toCaptionFile,
  type CaptionFormat,
} from './caption-files';
import { insertCaptionRow } from './ui-state';
import { saveBlob } from './save-file';
type Props = {
  name: string;
  durationMs: number;
  lines: Caption[];
  setLines: (lines: Caption[]) => void;
  previewProps: VideoProps;
  hasDraft: boolean;
  formChanged: boolean;
  busy: boolean;
  error: string;
  serverError?: string;
  renderDisabled: boolean;
  onStage: () => void;
  onSave: () => void;
  onRender: () => void;
  onCancel: () => void;
  onRestore: () => void;
  hasOriginal: boolean;
};
export function CaptionEditor({
  name,
  durationMs,
  lines,
  setLines,
  previewProps,
  hasDraft,
  formChanged,
  busy,
  error,
  serverError,
  renderDisabled,
  onStage,
  onSave,
  onRender,
  onCancel,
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
  const saving = useRef(false);
  const download = async (format: CaptionFormat) => {
    if (saving.current) return;
    if (!lines.length) {
      setFileNotice({ text: '当前编辑区没有字幕段可导出。', error: true });
      return;
    }
    saving.current = true;
    const fileName = captionFileName(name, format);
    const blob = new Blob([toCaptionFile(lines, format)], {
      type: format === 'srt' ? 'application/x-subrip;charset=utf-8' : 'text/plain;charset=utf-8',
    });
    try {
      const outcome = await saveBlob(blob, fileName);
      // Unsupported browsers (and picker failures) keep the original download behaviour.
      if (outcome === 'unsupported' || outcome === 'error') {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = fileName;
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
      if (outcome !== 'cancelled')
        setFileNotice({
          text: `已导出 ${lines.length} 段为 ${format.toUpperCase()}，修改后可再用「导入并覆盖编辑内容」读回。`,
          error: false,
        });
    } finally {
      saving.current = false;
    }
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
        text: `已导入 ${imported.length} 段，编辑区已覆盖；暂存并保存后才影响任务。`,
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
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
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
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, []);
  const patch = (index: number, values: Partial<Caption>) =>
    setLines(lines.map((line, i) => (i === index ? { ...line, ...values } : line)));
  const status = hasDraft
    ? formChanged
      ? '草稿已暂存 · 还有未暂存的修改'
      : '草稿已暂存 · 尚未保存'
    : formChanged
      ? '编辑尚未暂存 · 预览仍为已保存字幕'
      : '编辑区与已保存字幕一致';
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
          <h2 id="caption-dialog-title">字幕校对</h2>
          <p className="dialog-header-meta">
            <span className="dialog-header-name" title={name}>
              {name} · {lines.length} 段
            </span>
            <span className={'draft-badge' + (hasDraft ? ' staged' : '')}>
              {hasDraft ? '草稿已暂存' : '读取已保存字幕'}
            </span>
          </p>
        </header>
        <div className="dialog-body">
          <section className="caption-editor-pane">
            <div className="caption-pane-head">
              <div className="caption-pane-title">
                <h3>字幕列表</h3>
                <span>秒 · 步进 0.1</span>
              </div>
              <div className="caption-pane-actions">
                <button
                  className="button small primary"
                  disabled={busy || Boolean(error)}
                  title="把当前编辑内容存为草稿并刷新右侧预览，不关闭弹窗"
                  onClick={onStage}
                >
                  暂存并预览
                </button>
                <button
                  className="button small"
                  disabled={busy || !hasOriginal}
                  title="用模型原始分段替换编辑区内容，暂存并保存后才生效"
                  onClick={onRestore}
                >
                  还原原始分段
                </button>
                <button className="button small" disabled={busy} onClick={() => void download('srt')}>
                  导出 SRT
                </button>
                <button className="button small" disabled={busy} onClick={() => void download('txt')}>
                  导出 TXT
                </button>
                <button
                  className="button small"
                  disabled={busy}
                  title="导入 SRT / TXT 并覆盖当前编辑内容，不会自动保存"
                  onClick={() => fileInput.current?.click()}
                >
                  导入并覆盖编辑内容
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
            </div>
            {fileNotice && (
              <span
                className={'caption-file-feedback' + (fileNotice.error ? ' error-text' : '')}
                role={fileNotice.error ? 'alert' : 'status'}
              >
                {fileNotice.text}
              </span>
            )}
            <div className="caption-pane-info">
              编辑文字与时间轴后点「暂存并预览」生成草稿、刷新右侧预览；点「保存字幕」才写入任务，工作台预览始终读取已保存字幕。
            </div>
            {(error || serverError) && (
              <div className="inline-error pane-error" role="alert">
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
                    <th>行操作</th>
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
                          step={0.1}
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
                          step={0.1}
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
                        <div className="caption-row-actions">
                          <button
                            disabled={busy}
                            className="text-button"
                            aria-label={'第' + (index + 1) + '行上方增加一行'}
                            onClick={() => setLines(insertCaptionRow(lines, index, false))}
                          >
                            上增加一行
                          </button>
                          <button
                            disabled={busy}
                            className="text-button"
                            aria-label={'第' + (index + 1) + '行下方增加一行'}
                            onClick={() => setLines(insertCaptionRow(lines, index, true))}
                          >
                            下增加一行
                          </button>
                          <button
                            disabled={busy}
                            className="text-button danger"
                            aria-label={'删除第' + (index + 1) + '行字幕'}
                            onClick={() => setLines(lines.filter((_, i) => i !== index))}
                          >
                            删除
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="caption-pane-note">
              用右侧「复制当前时间」把播放位置填入开始 /
              结束；「上增加一行」「下增加一行」会平分当前段生成空行，再手动调整。 SRT
              导入携带时间轴，TXT 只按行覆盖文字且段数需一致；导入不会自动保存。
            </p>
          </section>
          <aside className="caption-preview-pane">
            <div className="caption-preview-head">
              <h3>视频预览</h3>
              <span className="preview-kind">{hasDraft ? '草稿版本' : '任务已保存字幕'}</span>
            </div>
            <CaptionPreview inputProps={previewProps} />
            <p className="help">
              {hasDraft
                ? '当前预览使用已暂存的草稿；点击「保存字幕」后工作台预览同步更新。'
                : '当前预览显示任务已保存字幕；点击「暂存并预览」后切换为草稿版本。'}
            </p>
          </aside>
        </div>
        <footer className="dialog-footer">
          <span className="dialog-footer-status">{status}</span>
          <div className="dialog-footer-actions">
            <button
              className="button"
              disabled={busy || !hasDraft || Boolean(error)}
              title="用草稿覆盖任务已保存的字幕，不关闭弹窗"
              onClick={onSave}
            >
              保存字幕
            </button>
            <button className="button primary" disabled={busy || renderDisabled} onClick={onRender}>
              {busy ? '处理中…' : '保存并渲染'}
            </button>
            <button className="button" disabled={busy} onClick={onCancel}>
              完成编辑
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
