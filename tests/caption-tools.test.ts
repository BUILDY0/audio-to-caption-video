import { readFileSync } from 'node:fs';
import { CAPTION_TEXT_MAX, type Caption } from '../src/schema';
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
} from '../web/caption-tools';
import { captionProblem } from '../web/ui-state';

const line = (text: string, startMs: number, endMs: number): Caption => ({
  text,
  startMs,
  endMs,
});
const forms = (text = '一二三四五六七八九十'): CaptionForms => ({
  original: [line(text, 0, 4000), line('短句', 4000, 9000)],
  translation: [line('translated long text', 0, 4000), line('short', 4000, 9000)],
});

describe('快速拆分与字数限制', () => {
  it('按 Unicode 码点计算字数，默认限制为合理值', () => {
    expect(captionLength(' 中文\n译句 ')).toBe(5);
    expect(DEFAULT_CHARS_PER_LINE).toBe(CAPTION_TEXT_MAX);
    expect(splitFactor('一'.repeat(9), 4)).toBe(3);
    expect(splitFactor('短', 4)).toBe(1);
    expect(splitFactor('一'.repeat(9), 0)).toBe(1);
  });
  it('只有文字超长且时间窗够分时符合条件', () => {
    expect(canQuickSplit(line('一'.repeat(9), 0, 4000), 4)).toBe(true);
    expect(canQuickSplit(line('一'.repeat(9), 0, 2), 4)).toBe(false);
    expect(canQuickSplit(line('短', 0, 4000), 4)).toBe(false);
  });
  it('等分时间窗首尾对齐、总时长不变，新行文字留空', () => {
    const source = [line('一'.repeat(9), 1000, 4000), line('尾句', 4000, 9000)];
    const plan = splitPlan(source, 4);
    expect(plan).toEqual([3, 1]);
    const next = applySplitPlan(source, plan);
    expect(next).toHaveLength(4);
    expect(next[0].startMs).toBe(1000);
    expect(next.at(-1)?.endMs).toBe(9000);
    expect(next[0].text).toBe('一'.repeat(9));
    expect(next.slice(1, 3).every((item) => item.text === '')).toBe(true);
    expect(next.slice(0, 3).reduce((sum, item) => sum + item.endMs - item.startMs, 0)).toBe(3000);
    expect(next.every((item) => item.endMs > item.startMs)).toBe(true);
    expect(next.slice(0, 3).map((item) => item.startMs)).toEqual([1000, 2000, 3000]);
  });
  it('行内快速拆分只动该行，批量拆分按计划逐行执行', () => {
    const source = forms().original;
    const one = splitCaptionRow(source, 0, 4);
    expect(one).toHaveLength(4);
    expect(one.at(-1)).toEqual(source[1]);
    const all = applySplitPlan(source, splitPlan(source, 4));
    expect(all).toHaveLength(4);
    expect(splitCaptionRow(source, 0, 500)).toEqual(source);
  });
  it('校验选项支持关闭重叠检查与开启每行字数限制', () => {
    const overlap = [line('A', 0, 2000), line('B', 1000, 3000)];
    expect(captionProblem(overlap, 9000)).toMatch(/不重叠/);
    expect(captionProblem(overlap, 9000, { noOverlap: false })).toBe('');
    expect(captionProblem([line('长长长', 0, 1000)], 9000, { maxChars: 2 })).toContain('每行 2 字限制');
    expect(captionProblem([line('长长长', 0, 1000)], 9000, { maxChars: 5 })).toBe('');
    const overlong = [line('x'.repeat(CAPTION_TEXT_MAX + 1), 0, 1000)];
    expect(captionProblem(overlong, 9000, { noOverlap: false })).toBe('');
    expect(
      captionProblem(overlong, 9000, { noOverlap: false, maxChars: DEFAULT_CHARS_PER_LINE }),
    ).toContain(`每行 ${CAPTION_TEXT_MAX} 字限制`);
    expect(captionProblem([line('', 0, 1000)], 9000, { noOverlap: false })).toMatch(/填写文字/);
    expect(captionProblem([line('A', 0, 10000)], 9000, { noOverlap: false })).toMatch(/不超过音频时长/);
    expect(captionProblem([line('A', 0, 1000), line('', 1000, 2000)], 9000)).toContain('第 2 行');
    expect(captionProblem(overlap, 9000)).toContain('第 2 行');
    expect(captionProblem([line('A', 0, 10000)], 9000)).toContain('第 1 行');
  });
});

describe('校对弹窗功能接线', () => {
  const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const editor = () => read('web/CaptionEditor.tsx');
  it('原始/翻译 tab、预览译文、快速定位与滚动跟随都复用主窗口组件', () => {
    expect(editor()).toContain('role="tablist"');
    expect(editor()).toContain('translationAvailable');
    expect(editor()).toContain('translationPreviewLines');
    expect(editor()).toContain('快速定位');
    expect(editor()).toContain('滚动跟随');
    expect(editor()).toContain('className="caption-edit"');
    expect(editor()).toContain('onFocus={() => seekTo(line.startMs / 1000)}');
    expect(editor()).toContain('caption-time-fill');
    expect(editor()).toContain('填入当前视频时间到第');
    expect(editor()).not.toContain('fillTimestamp');
    expect(editor()).not.toContain('preFocusSeconds');
    expect(read('web/styles.css')).toContain('.caption-time-fill');
    expect(editor()).toContain('caption-char-count');
    expect(read('web/styles.css')).toContain('.caption-char-count.over');
    expect(editor()).toContain('caption-error-row-link');
    expect(editor()).toContain('caption-row-flash');
    expect(read('web/styles.css')).toContain('.caption-table tr.caption-row-flash > td');
    expect(read('web/VideoPreview.tsx')).toContain('translation-preview-toggle');
    expect(read('web/VideoPreview.tsx')).toContain('inlineLines');
    expect(read('web/App.tsx')).toContain('/api/jobs/\' + editor.jobId + \'/translation');
  });
  it('校对工具入口齐全，且服务端落盘端点存在', () => {
    for (const label of [
      '同步时间轴',
      '锁定时间轴',
      '时间轴不重叠',
      '快速拆分',
      '快速拆分时间',
      '每行字数限制',
    ])
      expect(editor()).toContain(label);
    expect(read('server/index.ts')).toContain("app.post('/api/jobs/:id/translation'");
    expect(read('server/batch.ts')).toContain('private skipScheduledTranslation');
    const app = read('web/App.tsx');
    expect(app).toContain('syncSkippedTranslationSetting');
    expect(app).toContain('translationReadUrl');
    expect(app).toContain('captionForms.original, true, settingsOverride');
    expect(app).toContain('if (!captionForm || !editor || !editing?.props || lock) return false;');
    expect(editor()).toContain('暂存与预览不限制字数、也不做表单校验');
    expect(editor()).toContain('暂存与预览不校验字数或表单');
    expect(editor()).toContain('if (!onStage(lockTimeline)) return;');
    expect(editor()).not.toContain('maxLength');
  });
  it('当前行高亮独立按播放位置计算，不受快速定位与滚动跟随开关影响', () => {
    const source = editor();
    expect(source).toContain('当前行高亮独立按播放位置计算');
    expect(source).toContain('}, [forms, translationAvailable, previewProps.fps]);');
    expect(source).toContain('followScroll && player.current?.isPlaying()');
    expect(source).toContain('caption-row-active');
  });
});

describe('双语时间轴同步与锁定', () => {
  it('同步时间轴只覆盖时间，文字不变', () => {
    const source = forms();
    const next = syncTimeline(source.original, source.translation);
    expect(next.map((item) => item.text)).toEqual(source.translation.map((item) => item.text));
    expect(next.map((item) => [item.startMs, item.endMs])).toEqual(
      source.original.map((item) => [item.startMs, item.endMs]),
    );
  });
  it('编辑结束时间把下一行开始顶到当前结束，编辑开始时间把上一行结束收到当前开始', () => {
    const source = [line('A', 0, 2000), line('B', 2000, 4000), line('C', 4000, 6000)];
    const end = patchCaptionTime(source, 0, { endMs: 2500 }, true);
    expect(end[1].startMs).toBe(2500);
    expect(end[1].endMs).toBe(4000);
    const start = patchCaptionTime(source, 2, { startMs: 3500 }, true);
    expect(start[1].endMs).toBe(3500);
    expect(patchCaptionTime(source, 0, { endMs: 2500 }, false)[1].startMs).toBe(2000);
  });
  it('锁定时间轴时增删行、拆分都让翻译 tab 跟随结构与时间轴', () => {
    const source = forms();
    const inserted = insertMirroredRow(source, 0, true);
    expect(inserted.original).toHaveLength(3);
    expect(inserted.translation).toHaveLength(3);
    expect(inserted.translation[1].text).toBe('');
    expect(inserted.translation.map((item) => [item.startMs, item.endMs])).toEqual(
      inserted.original.map((item) => [item.startMs, item.endMs]),
    );
    const deleted = deleteMirroredRow(inserted, 1);
    expect(deleted.translation.map((item) => item.text)).toEqual(
      source.translation.map((item) => item.text),
    );
    const split = splitMirrored(source, [2, 1]);
    expect(split.original).toHaveLength(3);
    expect(split.translation).toHaveLength(3);
    expect(split.translation.map((item) => [item.startMs, item.endMs])).toEqual(
      split.original.map((item) => [item.startMs, item.endMs]),
    );
  });
  it('滚动跟随按播放时间找到当前行，间隙沿用上一行', () => {
    const source = forms().original;
    expect(rowAtTime(source, 1000)).toBe(0);
    expect(rowAtTime(source, 5000)).toBe(1);
    expect(rowAtTime(source, 9500)).toBe(1);
  });
});
