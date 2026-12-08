import { useEffect, useRef } from 'react';
import {
  translationBackends,
  translationLanguages,
  type TranslationBackend,
  type TranslationBackendStatus,
} from '../src/translation-languages';
type Props = {
  name: string;
  segments: number;
  language: string;
  onLanguage: (value: string) => void;
  backend: TranslationBackend;
  onBackend: (value: TranslationBackend) => void;
  backends: TranslationBackendStatus[];
  busy: boolean;
  error?: string;
  onSubmit: () => void;
  onClose: () => void;
};
export function TranslateDialog({
  name,
  segments,
  language,
  onLanguage,
  backend,
  onBackend,
  backends,
  busy,
  error,
  onSubmit,
  onClose,
}: Props) {
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef(onClose);
  cancel.current = onClose;
  const locked = useRef(busy);
  locked.current = busy;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current!;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    element.querySelector<HTMLElement>('select,button')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !locked.current) {
        event.preventDefault();
        cancel.current();
      }
      if (event.key === 'Tab') {
        const focusable = Array.from(
          element.querySelectorAll<HTMLElement>('button:not([disabled]),select:not([disabled])'),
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
  const selected = translationBackends.find((item) => item.id === backend);
  return (
    <div
      className="modal-overlay translate-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={dialog}
        className="translate-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="translate-dialog-title"
      >
        <header className="dialog-header">
          <h2 id="translate-dialog-title">翻译字幕</h2>
          <p className="dialog-header-meta">
            <span className="dialog-header-name" title={name}>
              {name} · {segments} 段
            </span>
          </p>
        </header>
        <div className="translate-dialog-body">
          <div className="field-grid">
            <label className="field">
              目标语言
              <select
                aria-label="翻译目标语言"
                value={language}
                disabled={busy}
                onChange={(event) => onLanguage(event.target.value)}
              >
                {translationLanguages.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              翻译后端
              <select
                aria-label="弹窗翻译后端"
                value={backend}
                disabled={busy}
                onChange={(event) => onBackend(event.target.value as TranslationBackend)}
              >
                {translationBackends.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="translate-backends">
            {translationBackends.map((item) => {
              const status = backends.find((entry) => entry.id === item.id);
              return (
                <p className="help break-word" key={item.id}>
                  <b>{item.label}</b>：
                  {status ? (status.available ? '可用' : '不可用') : '检测中…'}
                  {status?.reason ? ' · ' + status.reason : ''}
                </p>
              );
            })}
          </div>
          <p className="help">
            {backend === 'deepl'
              ? '使用 DeepL 在线翻译，字幕文本会发送给第三方；'
              : '使用本机 LLM，字幕文本不出网；'}
            译文逐段保持原时间轴，另存为新的 SRT 并出现在任务行，原字幕、画面字幕与成片不变。后端选择会保存到「设置 → 翻译」。
          </p>
          {error && (
            <div className="inline-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <footer className="dialog-footer">
          <span className="dialog-footer-status">
            {busy ? '正在翻译…' : `当前后端：${selected?.label ?? backend}`}
          </span>
          <div className="dialog-footer-actions">
            <button className="button primary" disabled={busy} onClick={onSubmit}>
              {busy ? '处理中…' : '生成译文'}
            </button>
            <button className="button" disabled={busy} onClick={onClose}>
              取消
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
