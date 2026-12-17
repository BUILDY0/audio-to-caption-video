import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PlayerRef } from '@remotion/player';
import type { Caption, VideoProps } from '../src/schema';
import { CaptionPreview } from './VideoPreview';
import {
  captionFileName,
  parseCaptionFile,
  toCaptionFile,
  type CaptionFormat,
} from './caption-files';
import { captionProblem, insertCaptionRow } from './ui-state';
import {
  DEFAULT_CHARS_PER_LINE,
  applySplitPlan,
  canQuickSplit,
  captionLength,
  deleteMirroredRow,
  insertMirroredRow,
  patchCaptionTime,
  rowAtTime,
  splitCaptionRow,
  splitFactor,
  splitMirrored,
  splitPlan,
  syncTimeline,
  type CaptionForms,
  type CaptionTab,
} from './caption-tools';
import { saveBlob } from './save-file';

type Props = {
  name: string;
  durationMs: number;
  tab: CaptionTab;
  onTab: (tab: CaptionTab) => void;
  /** 两份表单的临时数据；暂存前只影响编辑区。 */
  forms: CaptionForms;
  setForms: (forms: CaptionForms) => void;
  /** 各自已暂存的草稿，null 表示没有草稿。 */
  drafts: Record<CaptionTab, Caption[] | null>;
  /** 各自已保存（落盘）的字幕，用于判断修改与丢弃。 */
  saved: CaptionForms;
  translationAvailable: boolean;
  translationLoadError?: string;
  previewProps: VideoProps;
  /** 弹窗内预览叠加使用的译文字幕：翻译草稿优先，否则已保存译文。 */
  translationPreviewLines: Caption[] | null;
  busy: boolean;
  error: string;
  serverError?: string;
  renderDisabled: boolean;
  /** 返回是否成功暂存，供「暂存并切换」决定是否切 tab。 */
  onStage: (lockTimeline: boolean) => boolean;
  onDiscard: (tab: CaptionTab) => void;
  onSave: (tab: CaptionTab) => void;
  onRender: () => void;
  onCancel: () => void;
  onRestore: (tab: CaptionTab) => void;
  hasOriginal: boolean;
};
/** 时间输入框旁的「填入当前视频时间」小图标。 */
const TimestampIcon = () => (
  <svg width={13} height={13} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth={2} />
    <path
      d="M12 7v5l3.5 2"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
const tabLabel = (tab: CaptionTab) => (tab === 'original' ? '原始' : '翻译');
const otherTab = (tab: CaptionTab): CaptionTab => (tab === 'original' ? 'translation' : 'original');

export function CaptionEditor({
  name,
  durationMs,
  tab,
  onTab,
  forms,
  setForms,
  drafts,
  saved,
  translationAvailable,
  translationLoadError,
  previewProps,
  translationPreviewLines,
  busy,
  error,
  serverError,
  renderDisabled,
  onStage,
  onDiscard,
  onSave,
  onRender,
  onCancel,
  onRestore,
  hasOriginal,
}: Props) {
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  const [quickLocate, setQuickLocate] = useState(true);
  const [followScroll, setFollowScroll] = useState(true);
  // 锁定时间轴：翻译 tab 只改文字；原始 tab 的结构操作与暂存要同步翻译 tab。
  const [lockTimeline, setLockTimeline] = useState(false);
  const [noOverlap, setNoOverlap] = useState(true);
  const [limitOn, setLimitOn] = useState(true);
  const [charLimit, setCharLimit] = useState(DEFAULT_CHARS_PER_LINE);
  const [splitPrompt, setSplitPrompt] = useState<{ mode: 'row' | 'all'; index?: number } | null>(
    null,
  );
  const [splitLimit, setSplitLimit] = useState(String(DEFAULT_CHARS_PER_LINE));
  const [pendingTab, setPendingTab] = useState<CaptionTab | null>(null);
  const [toolNotice, setToolNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [activeRows, setActiveRows] = useState<Record<CaptionTab, number>>({
    original: -1,
    translation: -1,
  });
  const [flashRow, setFlashRow] = useState<number | null>(null);
  const [fileNotice, setFileNotice] = useState<{ text: string; error: boolean } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const player = useRef<PlayerRef | null>(null);
  const tableWrap = useRef<HTMLDivElement>(null);
  // Escape 优先关闭弹窗内的小对话框，没有小对话框且未锁定时才退出校对。
  const prompts = useRef({ split: false, tab: false, busy: false });
  prompts.current = { split: Boolean(splitPrompt), tab: Boolean(pendingTab), busy };

  const lines = forms[tab];
  const countsMatch = forms.original.length === forms.translation.length;
  const crossTabAvailable = translationAvailable && countsMatch;
  const lockedTextOnly = lockTimeline && tab === 'translation';
  const durationInFrames = Math.max(1, Math.ceil((durationMs / 1000) * previewProps.fps));
  const setLines = (next: Caption[]) => setForms({ ...forms, [tab]: next });
  const baseline = (which: CaptionTab) => drafts[which] ?? saved[which];
  const changed = (which: CaptionTab) =>
    JSON.stringify(forms[which]) !== JSON.stringify(baseline(which));
  const problem = (which: CaptionTab) =>
    captionProblem(forms[which], durationMs, {
      noOverlap,
      maxChars: limitOn ? charLimit : undefined,
    });
  const paneError = error || problem(tab) || '';
  const renderError = problem('original') || (translationAvailable ? problem('translation') : '');
  const canRender = !busy && !renderDisabled && !renderError;
  const status = (which: CaptionTab) =>
    drafts[which]
      ? changed(which)
        ? '草稿已暂存 · 还有未暂存的修改'
        : '草稿已暂存 · 尚未保存'
      : changed(which)
        ? '编辑尚未暂存 · 预览仍为已保存字幕'
        : '编辑区与已保存字幕一致';
  const notice = (text: string, isError = false) => setToolNotice({ text, error: isError });

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current!;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    element.querySelector<HTMLElement>('input,button')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (prompts.current.split) {
          event.preventDefault();
          setSplitPrompt(null);
          return;
        }
        if (prompts.current.tab) {
          event.preventDefault();
          setPendingTab(null);
          return;
        }
        if (!prompts.current.busy) {
          event.preventDefault();
          cancel.current();
        }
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

  // 当前行高亮独立按播放位置计算：播放/暂停、快速定位、滚动跟随开关都不影响它。
  useEffect(() => {
    const sync = () => {
      const instance = player.current;
      if (!instance) return;
      const nowMs = (instance.getCurrentFrame() / previewProps.fps) * 1000;
      const next = {
        original: rowAtTime(forms.original, nowMs),
        translation: translationAvailable ? rowAtTime(forms.translation, nowMs) : -1,
      };
      setActiveRows((old) =>
        old.original === next.original && old.translation === next.translation ? old : next,
      );
    };
    sync();
    const timer = setInterval(sync, 1000);
    return () => clearInterval(timer);
  }, [forms, translationAvailable, previewProps.fps]);
  const scrollToRow = (index: number) => {
    const wrap = tableWrap.current;
    const row = wrap?.querySelector<HTMLElement>(`tr[data-row="${index}"]`);
    if (!wrap || !row) return;
    const wrapRect = wrap.getBoundingClientRect(),
      rowRect = row.getBoundingClientRect();
    wrap.scrollTop += rowRect.top - wrapRect.top - (wrap.clientHeight - rowRect.height) / 2;
  };
  // 点击校验提示里的行号：滚到对应行、短暂闪一下并把光标放到该行文字框。
  const focusRow = (index: number) => {
    scrollToRow(index);
    setFlashRow(index);
    tableWrap.current
      ?.querySelector<HTMLElement>(`tr[data-row="${index}"] textarea`)
      ?.focus({ preventScroll: true });
    window.setTimeout(() => setFlashRow((old) => (old === index ? null : old)), 1600);
  };
  /** 把提示里的「第 N 行 / 第 N 段」渲染成可点击跳转到该行的按钮。 */
  const linkedText = (text: string) => {
    const pieces: ReactNode[] = [];
    let last = 0;
    for (const match of text.matchAll(/第\s*(\d+)\s*[行段]/g)) {
      const start = match.index ?? 0;
      if (start > last) pieces.push(text.slice(last, start));
      const index = Number(match[1]) - 1;
      pieces.push(
        <button
          key={`${start}:${index}`}
          type="button"
          className="text-button caption-error-row-link"
          title={`滚动到第 ${index + 1} 行`}
          onClick={() => focusRow(index)}
        >
          {match[0]}
        </button>,
      );
      last = start + match[0].length;
    }
    pieces.push(text.slice(last));
    return pieces;
  };
  // 自动滚动只在播放时生效；暂停后用户可以自由滚动，高亮仍保留当前行。
  useEffect(() => {
    if (followScroll && player.current?.isPlaying() && activeRows[tab] >= 0)
      scrollToRow(activeRows[tab]);
  }, [activeRows, tab, followScroll]);

  const seekTo = (seconds: number) => {
    if (!quickLocate) return;
    const instance = player.current;
    if (!instance) return;
    instance.pause();
    // 向上取整，避免落在该时间戳之前的一帧（字幕行的开始时间尤其敏感）。
    const frame = Math.min(durationInFrames - 1, Math.max(0, Math.ceil(seconds * previewProps.fps)));
    instance.seekTo(frame);
  };
  /** 只由输入框旁的小图标触发：把播放器当前时间戳填入对应的时间输入框。 */
  const fillTimeInto = (index: number, key: 'startMs' | 'endMs') => {
    const instance = player.current;
    if (!instance) return;
    const seconds = Math.round((instance.getCurrentFrame() / previewProps.fps) * 10) / 10;
    patchTime(index, { [key]: Math.round(seconds * 1000) });
  };

  const patchTime = (index: number, values: Partial<Caption>) =>
    setLines(patchCaptionTime(lines, index, values, noOverlap));
  const requireMatch = () => {
    if (!translationAvailable) {
      notice('任务还没有翻译字幕，此功能不可用。', true);
      return false;
    }
    if (!countsMatch) {
      notice(
        `两边字幕行数不一致（原始 ${forms.original.length} 行 / 翻译 ${forms.translation.length} 行），此功能不可用。`,
        true,
      );
      return false;
    }
    return true;
  };
  const toggleLock = (enabled: boolean) => {
    if (enabled && !requireMatch()) return;
    setLockTimeline(enabled);
    if (enabled) notice('已锁定时间轴：翻译 tab 只可编辑文字，原始 tab 增删行与暂存会同步翻译 tab。');
    else notice('已解除时间轴锁定。');
  };
  const syncTimelineNow = () => {
    if (!requireMatch() || lockedTextOnly) return;
    const from = forms[tab];
    const to = syncTimeline(from, forms[otherTab(tab)]);
    setForms({ ...forms, [otherTab(tab)]: to });
    notice(`已用${tabLabel(tab)}字幕的时间轴覆盖${tabLabel(otherTab(tab))}字幕，文字不变；暂存后可在预览中查看。`);
  };
  // 增删行：锁定时间轴且处于原始 tab 时，同步操作翻译 tab 对应行。
  const insertRow = (index: number, below: boolean) => {
    if (lockTimeline && tab === 'original') {
      if (!requireMatch()) return;
      setForms(insertMirroredRow(forms, index, below));
      return;
    }
    setLines(insertCaptionRow(lines, index, below));
  };
  const deleteRow = (index: number) => {
    if (lockTimeline && tab === 'original') {
      if (!requireMatch()) return;
      setForms(deleteMirroredRow(forms, index));
      return;
    }
    setLines(lines.filter((_, i) => i !== index));
  };
  const doSplit = (limit: number) => {
    if (!Number.isFinite(limit) || limit < 1) {
      notice('每行限制字符数需为正整数。', true);
      return;
    }
    if (splitPrompt?.mode === 'row' && splitPrompt.index !== undefined) {
      const index = splitPrompt.index;
      if (lockTimeline && tab === 'original') {
        if (!requireMatch()) return;
        const plan = forms.original.map(() => 1);
        const source = forms.original[index];
        if (source && canQuickSplit(source, limit)) plan[index] = splitFactor(source.text, limit);
        const before = forms.original.length;
        setForms(splitMirrored(forms, plan));
        notice(`已按每行 ${limit} 字拆分第 ${index + 1} 行，新增 ${applySplitPlan(forms.original, plan).length - before} 行；空行文字需手动拆分。`);
      } else {
        const next = splitCaptionRow(lines, index, limit);
        setLines(next);
        notice(`已按每行 ${limit} 字拆分第 ${index + 1} 行，新增 ${next.length - lines.length} 行；空行文字需手动拆分。`);
      }
    } else {
      const plan = splitPlan(lockTimeline && tab === 'original' ? forms.original : lines, limit);
      const before = lines.length;
      if (lockTimeline && tab === 'original') {
        if (!requireMatch()) return;
        const next = splitMirrored(forms, plan);
        setForms(next);
        notice(`已按每行 ${limit} 字检查 ${plan.filter((n) => n > 1).length} 行，新增 ${next.original.length - before} 行；空行文字需手动拆分。`);
      } else {
        const next = applySplitPlan(lines, plan);
        setLines(next);
        notice(`已按每行 ${limit} 字检查 ${plan.filter((n) => n > 1).length} 行，新增 ${next.length - before} 行；空行文字需手动拆分。`);
      }
    }
    setSplitPrompt(null);
  };
  const requestTab = (next: CaptionTab) => {
    if (next === tab || busy || prompts.current.split) return;
    if (next === 'translation' && !translationAvailable) return;
    if (changed(tab)) {
      setPendingTab(next);
      return;
    }
    onTab(next);
  };
  const exportName = (format: CaptionFormat) => {
    const file = captionFileName(name, format);
    return tab === 'translation' ? file.replace(/\.(srt|txt)$/, '.翻译.$1') : file;
  };
  const download = async (format: CaptionFormat) => {
    if (saving.current) return;
    if (!lines.length) {
      setFileNotice({ text: `${tabLabel(tab)}编辑区没有字幕段可导出。`, error: true });
      return;
    }
    saving.current = true;
    const fileName = exportName(format);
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
          text: `已导出${tabLabel(tab)}字幕 ${lines.length} 段为 ${format.toUpperCase()}，修改后可再用「导入并覆盖编辑内容」读回。`,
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
      if (lockedTextOnly && !noTimelineEqual(imported, lines))
        setFileNotice({ text: '锁定时间轴时翻译 tab 只能编辑文字，不能导入改变时间轴的文件。', error: true });
      else {
        setLines(imported);
        setFileNotice({
          text: `已导入 ${imported.length} 段到${tabLabel(tab)}编辑区；暂存并保存后才影响任务。`,
          error: false,
        });
      }
    } catch (error) {
      setFileNotice({
        text: `导入失败：${error instanceof Error ? error.message : String(error)}`,
        error: true,
      });
    }
  };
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
          <div className="caption-tabs" role="tablist" aria-label="字幕类型">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'original'}
              className={tab === 'original' ? 'active' : ''}
              onClick={() => requestTab('original')}
            >
              原始
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'translation'}
              className={tab === 'translation' ? 'active' : ''}
              disabled={!translationAvailable}
              title={
                !translationAvailable
                  ? translationLoadError || '任务还没有关联翻译字幕，先在任务行点「翻译」生成'
                  : undefined
              }
              onClick={() => requestTab('translation')}
            >
              翻译
            </button>
          </div>
          <p className="dialog-header-meta">
            <span className="dialog-header-name" title={name}>
              {name} · {lines.length} 段
            </span>
            <span className={'draft-badge' + (drafts[tab] ? ' staged' : '')}>
              {drafts[tab] ? `${tabLabel(tab)}草稿已暂存` : '读取已保存字幕'}
            </span>
          </p>
        </header>
        <div className="dialog-body">
          <section className="caption-editor-pane">
            <div className="caption-pane-head">
              <div className="caption-pane-title">
                <h3>{tabLabel(tab)}字幕列表</h3>
                <span>秒 · 步进 0.1</span>
              </div>
              <div className="caption-pane-actions">
                <button
                  className="button small"
                  disabled={busy || lockedTextOnly}
                  title="检查符合条件的行，按每行限制字符数在下方新增行并等分时间窗"
                  onClick={() => {
                    setSplitLimit(String(charLimit));
                    setSplitPrompt({ mode: 'all' });
                  }}
                >
                  快速拆分时间
                </button>
                <button
                  className="button small"
                  disabled={busy || !translationAvailable || lockedTextOnly}
                  title="两边行数一致时，把当前 tab 的时间轴覆盖另一个 tab，文字不变"
                  onClick={syncTimelineNow}
                >
                  同步时间轴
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
                  title={`导入 SRT / TXT 并覆盖当前${tabLabel(tab)}编辑内容，不会自动保存`}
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
            <div className="caption-toolbar">
              <label className="checkbox tool-check" title="编辑时间时自动消除相邻行重叠，并校验时间轴">
                <input
                  type="checkbox"
                  checked={noOverlap}
                  onChange={(e) => setNoOverlap(e.target.checked)}
                />
                时间轴不重叠
              </label>
              <label
                className="checkbox tool-check"
                title={crossTabAvailable ? '锁定后翻译 tab 仅可编辑文字' : '两边字幕行数一致时才可用'}
              >
                <input
                  type="checkbox"
                  checked={lockTimeline}
                  disabled={!crossTabAvailable}
                  onChange={(e) => toggleLock(e.target.checked)}
                />
                锁定时间轴
              </label>
              <label className="checkbox tool-check" title="开启后表单校验每行字数；关闭则允许校对时越界">
                <input
                  type="checkbox"
                  checked={limitOn}
                  onChange={(e) => setLimitOn(e.target.checked)}
                />
                每行字数限制
              </label>
              <input
                className="tool-number"
                type="number"
                min={1}
                aria-label="每行限制字符数"
                value={charLimit}
                onChange={(e) => setCharLimit(Math.max(1, Number(e.target.value) || 1))}
              />
              {!countsMatch && translationAvailable && (
                <span className="tool-warning">两边行数不一致，锁定时间轴 / 同步时间轴不可用</span>
              )}
              <div className="caption-toolbar-actions">
                <button
                  className="button small"
                  disabled={busy || (tab === 'original' ? !hasOriginal : !translationAvailable)}
                  title={
                    tab === 'original'
                      ? '用模型原始分段替换编辑区内容，暂存并保存后才生效'
                      : '用任务已保存的译文替换编辑区内容，暂存并保存后才生效'
                  }
                  onClick={() => onRestore(tab)}
                >
                  还原原始分段
                </button>
                <button
                  className="button small primary"
                  // 暂存与预览不限制字数、也不做表单校验：先能看到画面才能调时间轴，保存时才校验。
                  disabled={busy}
                  title={`把当前${tabLabel(tab)}编辑内容存为草稿并刷新右侧预览，不关闭弹窗；暂存与预览不校验字数或表单`}
                  onClick={() => onStage(lockTimeline)}
                >
                  暂存并预览
                </button>
              </div>
            </div>
            {[fileNotice, toolNotice].map(
              (item, index) =>
                item && (
                  <span
                    key={index}
                    className={'caption-file-feedback' + (item.error ? ' error-text' : '')}
                    role={item.error ? 'alert' : 'status'}
                  >
                    {linkedText(item.text)}
                  </span>
                ),
            )}
            <div className="caption-pane-info">
              暂存、还原、保存、导入导出只操作当前 tab；「保存并渲染」两边字幕都落盘。点「暂存并预览」生成草稿、刷新右侧预览；点「保存字幕」才写入任务。
            </div>
            {(paneError || serverError) && (
              <div className="inline-error pane-error" role="alert">
                {linkedText(paneError || serverError || '')}
              </div>
            )}
            <div className="caption-table-wrap" ref={tableWrap}>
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
                    <tr
                      key={index}
                      data-row={index}
                      className={
                        [
                          activeRows[tab] === index ? 'caption-row-active' : '',
                          flashRow === index ? 'caption-row-flash' : '',
                        ]
                          .filter(Boolean)
                          .join(' ') || undefined
                      }
                    >
                      <td>{index + 1}</td>
                      <td>
                        <div className="caption-time-field">
                          <input
                            disabled={busy || lockedTextOnly}
                            aria-label={'第' + (index + 1) + '行开始时间'}
                            title="获得焦点时定位到该时间并暂停"
                            type="number"
                            min={0}
                            step={0.1}
                            value={line.startMs / 1000}
                            onFocus={() => seekTo(line.startMs / 1000)}
                            onChange={(e) =>
                              patchTime(index, { startMs: Math.round(Number(e.target.value) * 1000) })
                            }
                          />
                          <button
                            type="button"
                            className="caption-time-fill"
                            disabled={busy || lockedTextOnly}
                            aria-label={'填入当前视频时间到第' + (index + 1) + '行开始时间'}
                            title="把当前视频时间戳填入开始时间（不会触发快速定位）"
                            onClick={() => fillTimeInto(index, 'startMs')}
                          >
                            <TimestampIcon />
                          </button>
                        </div>
                      </td>
                      <td>
                        <div className="caption-time-field">
                          <input
                            disabled={busy || lockedTextOnly}
                            aria-label={'第' + (index + 1) + '行结束时间'}
                            title="获得焦点时定位到该时间并暂停"
                            type="number"
                            min={0}
                            step={0.1}
                            value={line.endMs / 1000}
                            onFocus={() => seekTo(line.endMs / 1000)}
                            onChange={(e) =>
                              patchTime(index, { endMs: Math.round(Number(e.target.value) * 1000) })
                            }
                          />
                          <button
                            type="button"
                            className="caption-time-fill"
                            disabled={busy || lockedTextOnly}
                            aria-label={'填入当前视频时间到第' + (index + 1) + '行结束时间'}
                            title="把当前视频时间戳填入结束时间（不会触发快速定位）"
                            onClick={() => fillTimeInto(index, 'endMs')}
                          >
                            <TimestampIcon />
                          </button>
                        </div>
                      </td>
                      <td>
                        <textarea
                          disabled={busy}
                          className="caption-edit"
                          aria-label={'第' + (index + 1) + '行字幕'}
                          rows={2}
                          // 不截断输入：粘贴超长文本也要完整保留，越界由表单校验与错误提示告知。
                          value={line.text}
                          onFocus={() => seekTo(line.startMs / 1000)}
                          onChange={(e) => patchTime(index, { text: e.target.value })}
                        />
                        <span
                          className={
                            'caption-char-count' +
                            (limitOn && captionLength(line.text) > charLimit ? ' over' : '')
                          }
                          aria-label={'第' + (index + 1) + '行字符数'}
                        >
                          {captionLength(line.text)}
                          {limitOn ? ' / ' + charLimit : ''} 字
                        </span>
                      </td>
                      <td>
                        <div className="caption-row-actions">
                          <button
                            disabled={busy || lockedTextOnly}
                            className="text-button"
                            aria-label={'第' + (index + 1) + '行上方增加一行'}
                            onClick={() => insertRow(index, false)}
                          >
                            上增加一行
                          </button>
                          <button
                            disabled={busy || lockedTextOnly}
                            className="text-button"
                            aria-label={'第' + (index + 1) + '行下方增加一行'}
                            onClick={() => insertRow(index, true)}
                          >
                            下增加一行
                          </button>
                          <button
                            disabled={busy || lockedTextOnly}
                            className="text-button"
                            aria-label={'快速拆分第' + (index + 1) + '行'}
                            onClick={() => {
                              setSplitLimit(String(charLimit));
                              setSplitPrompt({ mode: 'row', index });
                            }}
                          >
                            快速拆分
                          </button>
                          <button
                            disabled={busy || lockedTextOnly}
                            className="text-button danger"
                            aria-label={'删除第' + (index + 1) + '行字幕'}
                            onClick={() => deleteRow(index)}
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
              时间输入框获得焦点会定位并暂停预览，字幕文本框获得焦点会定位到所在行开始时间并暂停（需开启「快速定位」）；时间输入框旁的时钟图标可把当前视频时间戳填入该框（不会触发快速定位）；「快速拆分」按每行字数在下方新增空行并等分时间窗，文字拆分由用户完成。 TXT
              导入只按行覆盖文字且段数需一致；导入不会自动保存。
            </p>
          </section>
          <aside className="caption-preview-pane">
            <div className="caption-preview-head">
              <h3>视频预览</h3>
              <span className="preview-kind">{drafts[tab] ? '草稿版本' : '任务已保存字幕'}</span>
            </div>
            <div className="caption-preview-options">
              <label
                className="checkbox"
                title="时间轴输入框 focus 时定位到该时间并暂停；字幕文本框 focus 时定位到所在行开始时间并暂停"
              >
                <input
                  type="checkbox"
                  checked={quickLocate}
                  onChange={(e) => setQuickLocate(e.target.checked)}
                />
                快速定位
              </label>
              <label className="checkbox" title="视频播放时每秒把两边字幕表单滚动到对应行；暂停后可自由滚动">
                <input
                  type="checkbox"
                  checked={followScroll}
                  onChange={(e) => setFollowScroll(e.target.checked)}
                />
                滚动跟随
              </label>
              <span className="help">
                当前行始终按播放位置高亮，与「快速定位」「滚动跟随」无关；播放时表单跟随滚动，暂停后可自由滚动。播放器上可勾选「翻译字幕预览」。
              </span>
            </div>
            <CaptionPreview
              inputProps={previewProps}
              translationLines={translationPreviewLines}
              playerRef={player}
            />
            <p className="help">
              {drafts[tab]
                ? `当前预览使用已暂存的${tabLabel(tab)}草稿；点击「保存字幕」后工作台预览同步更新。`
                : `当前预览显示任务已保存字幕；点击「暂存并预览」后切换为${tabLabel(tab)}草稿版本。`}
            </p>
          </aside>
        </div>
        <footer className="dialog-footer">
          <span className="dialog-footer-status">
            {translationAvailable ? `原始：${status('original')} · 翻译：${status('translation')}` : status('original')}
          </span>
          <div className="dialog-footer-actions">
            <button
              className="button"
              disabled={busy || !drafts[tab] || Boolean(paneError)}
              title={`用${tabLabel(tab)}草稿覆盖任务已保存的字幕，不关闭弹窗`}
              onClick={() => onSave(tab)}
            >
              保存字幕
            </button>
            <button className="button primary" disabled={!canRender} onClick={onRender}>
              {busy ? '处理中…' : '保存并渲染'}
            </button>
            <button className="button" disabled={busy} onClick={onCancel}>
              完成编辑
            </button>
          </div>
        </footer>
        {splitPrompt && (
          <div className="caption-dialog-prompt">
            <div className="caption-dialog-card" role="dialog" aria-label="快速拆分">
              <h3>{splitPrompt.mode === 'row' ? '快速拆分当前行' : '快速拆分时间'}</h3>
              <label className="field-label" htmlFor="split-limit">
                每行限制字符数
              </label>
              <input
                id="split-limit"
                className="tool-number wide"
                type="number"
                min={1}
                value={splitLimit}
                onChange={(e) => setSplitLimit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') doSplit(Number(splitLimit));
                }}
              />
              <p className="help">
                符合条件的行按字数计算需要行数，在下方新增空行并等分原时间窗，首尾对齐、总时长不变；空行文字需要手动拆分。
              </p>
              <div className="caption-dialog-card-actions">
                <button className="button small" onClick={() => setSplitPrompt(null)}>
                  取消
                </button>
                <button className="button small primary" onClick={() => doSplit(Number(splitLimit))}>
                  确认拆分
                </button>
              </div>
            </div>
          </div>
        )}
        {pendingTab && (
          <div className="caption-dialog-prompt">
            <div className="caption-dialog-card" role="dialog" aria-label="切换字幕 tab">
              <h3>{tabLabel(tab)}字幕还有未暂存的修改</h3>
              <p className="help">切换 tab 前请先暂存，或丢弃这部分修改。</p>
              <div className="caption-dialog-card-actions">
                <button className="button small" onClick={() => setPendingTab(null)}>
                  取消
                </button>
                <button
                  className="button small"
                  onClick={() => {
                    onDiscard(tab);
                    onTab(pendingTab);
                    setPendingTab(null);
                  }}
                >
                  丢弃修改并切换
                </button>
                <button
                  className="button small primary"
                  onClick={() => {
                    if (!onStage(lockTimeline)) return;
                    onTab(pendingTab);
                    setPendingTab(null);
                  }}
                >
                  暂存并切换
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

/** 锁定时间轴时翻译 tab 的导入不能改变时间轴。 */
function noTimelineEqual(imported: Caption[], current: Caption[]) {
  return (
    imported.length === current.length &&
    imported.every((line, i) => line.startMs === current[i].startMs && line.endMs === current[i].endMs)
  );
}
