import { useEffect, useRef, useState } from 'react';
import {
  documentFormats,
  documentTextFormat,
  translationBackends,
  translationLanguages,
  type TranslationBackend,
  type TranslationBackendStatus,
} from '../src/translation-languages';

export type QuickTranslateFile = { name: string; url: string };
type Props = {
  language: string;
  onLanguage: (value: string) => void;
  backend: TranslationBackend;
  onBackend: (value: TranslationBackend) => void;
  backends: TranslationBackendStatus[];
  busy: boolean;
  error?: string;
  resultText: string;
  resultFile: QuickTranslateFile | null;
  onSubmitText: (text: string) => void;
  onSubmitFile: (file: File) => void;
  onDownload: (url: string, name: string) => void;
  onClose: () => void;
};
const ACCEPT = documentFormats.map((format) => '.' + format).join(',');
const formatOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
const isTextFile = (name: string) => formatOf(name) === documentTextFormat;
const isSupported = (name: string) =>
  documentFormats.includes(formatOf(name) as (typeof documentFormats)[number]);

export function QuickTranslateDialog({
  language,
  onLanguage,
  backend,
  onBackend,
  backends,
  busy,
  error,
  resultText,
  resultFile,
  onSubmitText,
  onSubmitFile,
  onDownload,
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
    element.querySelector<HTMLElement>('select,button,textarea')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !locked.current) {
        event.preventDefault();
        cancel.current();
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, []);
  const [mode, setMode] = useState<'text' | 'file'>('text');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const binaryDocument = Boolean(file && !isTextFile(file.name));
  const effectiveBackend = binaryDocument ? 'baidu-doc' : backend;
  const status = backends.find((entry) => entry.id === effectiveBackend);
  const canSubmit =
    !busy &&
    (mode === 'text' ? Boolean(text.trim()) : Boolean(file && isSupported(file!.name)));
  const note =
    mode === 'text'
      ? '输入多行文本，逐行翻译后保留空行与行数；结果在这里展示，不写入任务队列、不生成文件。'
      : binaryDocument
        ? '非纯文本固定使用百度文档翻译，回执文件不做任何解析（本项目没有 docx/pdf 解析器），仅提供本地下载。'
        : 'TXT 按行翻译并逐行对齐，与 SRT 翻译规则一致；生成纯文本译文文件供本地下载。';
  return (
    <div
      className="modal-overlay translate-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={dialog}
        className="translate-dialog quick-translate-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-translate-title"
      >
        <header className="dialog-header">
          <h2 id="quick-translate-title">快捷翻译</h2>
          <p className="dialog-header-meta">
            <span className="dialog-header-name">不创建任务，只返回文本或译文文件</span>
          </p>
        </header>
        <div className="translate-dialog-body">
          <div className="quick-translate-modes" role="tablist" aria-label="快捷翻译方式">
            <button
              role="tab"
              aria-selected={mode === 'text'}
              className={mode === 'text' ? 'selected' : ''}
              disabled={busy}
              onClick={() => setMode('text')}
            >
              输入文本
            </button>
            <button
              role="tab"
              aria-selected={mode === 'file'}
              className={mode === 'file' ? 'selected' : ''}
              disabled={busy}
              onClick={() => setMode('file')}
            >
              上传文件
            </button>
          </div>
          <div className="field-grid">
            <label className="field">
              目标语言
              <select
                aria-label="快捷翻译目标语言"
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
                aria-label="快捷翻译后端"
                value={effectiveBackend}
                disabled={busy || binaryDocument}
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
          <p className="help break-word">
            {binaryDocument ? '百度文档翻译' : translationBackends.find((b) => b.id === backend)?.label}：
            {status ? (status.available ? '可用' : '不可用') : '检测中…'}
            {status?.reason ? ' · ' + status.reason : ''}
          </p>
          {mode === 'text' ? (
            <label className="field quick-translate-field">
              原文
              <textarea
                aria-label="快捷翻译原文"
                rows={6}
                value={text}
                disabled={busy}
                onChange={(event) => setText(event.target.value)}
                placeholder="每行一段，可保留空行"
              />
            </label>
          ) : (
            <label className="field quick-translate-field">
              上传文档
              <input
                type="file"
                accept={ACCEPT}
                disabled={busy}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
              {file && (
                <span className="help break-word">
                  {file.name}
                  {isSupported(file.name) ? '' : ' · 不支持的格式'}
                </span>
              )}
            </label>
          )}
          <p className="help break-word">
            支持格式：{documentFormats.join(' / ')}。{note}
          </p>
          {resultText && (
            <label className="field quick-translate-field">
              译文
              <textarea aria-label="快捷翻译译文" rows={6} value={resultText} readOnly />
            </label>
          )}
          {resultFile && (
            <p className="help break-word">
              已生成译文文件：{resultFile.name}
              <button
                className="text-button"
                onClick={() => onDownload(resultFile.url, resultFile.name)}
              >
                本地下载
              </button>
            </p>
          )}
          {error && (
            <div className="inline-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <footer className="dialog-footer">
          <span className="dialog-footer-status">{busy ? '正在翻译…' : '结果不落任务队列'}</span>
          <div className="dialog-footer-actions">
            <button
              className="button primary"
              disabled={!canSubmit}
              onClick={() => (mode === 'text' ? onSubmitText(text) : onSubmitFile(file!))}
            >
              {busy ? '处理中…' : '翻译'}
            </button>
            <button className="button" disabled={busy} onClick={onClose}>
              关闭
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
