import { Fragment, useEffect, useRef } from 'react';
import type { Operation } from '../server/operations';
import { OperationProgress } from './OperationProgress';
import {
  translationBackends,
  translationLanguages,
  type TranslationBackend,
  type TranslationBackendStatus,
  type TranslationUsage,
} from '../src/translation-languages';
type Props = {
  name: string;
  segments: number;
  /** 传入时进入批量模式：一次翻译多个勾选任务。 */
  count?: number;
  /** 目标是已生成的合并字幕而非任务字幕时，切换标题与说明文案。 */
  captionMerge?: boolean;
  language: string;
  onLanguage: (value: string) => void;
  backend: TranslationBackend;
  onBackend: (value: TranslationBackend) => void;
  backends: TranslationBackendStatus[];
  busy: boolean;
  operation?: Operation;
  error?: string;
  onSubmit: () => void;
  onClose: () => void;
};
/** Reused by the settings panel: /v2/usage is near-real-time, not a live counter. */
export function TranslateUsage({ usage }: { usage?: TranslationUsage }) {
  if (!usage) return null;
  const { used, limit } = usage;
  const percent = limit === null || limit <= 0 ? 0 : Math.round((used / limit) * 100);
  return (
    <div className="translate-usage">
      <p className="help" role="status">
        DeepL 本账期额度（近实时）：已用 {used.toLocaleString('zh-CN')} 字符
        {limit === null
          ? ' · 账户未设置成本上限，无法显示用量进度'
          : ` / ${limit.toLocaleString('zh-CN')} 字符（${percent}%），剩余 ${Math.max(0, limit - used).toLocaleString('zh-CN')} 字符`}
      </p>
      {limit !== null && (
        <progress value={Math.min(used, limit)} max={limit} aria-label="DeepL 本账期用量" />
      )}
    </div>
  );
}

export function TranslateDialog({
  name,
  segments,
  count,
  captionMerge,
  language,
  onLanguage,
  backend,
  onBackend,
  backends,
  busy,
  operation,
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
  const batch = count !== undefined;
  const note = captionMerge
    ? '译文逐段保持合并字幕的时间轴，另存为新的 SRT 并挂在该合并字幕下，原合并字幕、画面字幕与成片不变。每条合并字幕只保留最新生成的一份译文字幕，旧译文在退出程序后按引用清理。'
    : '译文逐段保持原时间轴，另存为新的 SRT 并出现在任务行，原字幕、画面字幕与成片不变。' +
      (batch ? `逐个翻译选中的 ${count} 个任务，单个任务失败不影响其余任务；` : '') +
      '每个任务只保留最新生成的一份译文字幕，旧译文在退出程序后按引用清理。';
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
          <h2 id="translate-dialog-title">
            {captionMerge ? '翻译合并字幕' : batch ? '批量翻译字幕' : '翻译字幕'}
          </h2>
          <p className="dialog-header-meta">
            <span className="dialog-header-name" title={name}>
              {batch ? `已选中 ${count} 个任务` : `${name} · ${segments} 段`}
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
                <Fragment key={item.id}>
                  <p className="help break-word">
                    <b>{item.label}</b>：
                    {status ? (status.available ? '可用' : '不可用') : '检测中…'}
                    {status?.reason ? ' · ' + status.reason : ''}
                  </p>
                  {item.id === 'deepl' && <TranslateUsage usage={status?.usage} />}
                </Fragment>
              );
            })}
          </div>
          {backend.startsWith('baidu') && (
            <p className="help">
              百度额度需在控制台登录查看：
              <a
                className="text-button"
                href="https://fanyi-api.baidu.com/manage/overview"
                target="_blank"
                rel="noreferrer"
              >
                控制台总览 ↗
              </a>
            </p>
          )}
          <p className="help">
            {selected?.privacy ?? ''}
            {note}
            弹窗选择保存在本机浏览器；「设置 → 翻译」配置的是渲染后翻译与弹窗的默认值。
          </p>
          {error && (
            <div className="inline-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <OperationProgress busy={busy} operation={operation} fallback="正在翻译…" />
        <footer className="dialog-footer">
          <span className="dialog-footer-status">{`当前后端：${selected?.label ?? backend}`}</span>
          <div className="dialog-footer-actions">
            <button className="button primary" disabled={busy} onClick={onSubmit}>
              {busy ? '处理中…' : batch ? `批量生成 ${count} 份译文` : '生成译文'}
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
