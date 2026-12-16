import { CAPTION_TEXT_MAX, type Caption } from '../src/schema';
import { activeCaptionIndex } from '../src/caption-utils';
import { captionLength, insertCaptionRow } from './ui-state';

export { captionLength };

export type CaptionTab = 'original' | 'translation';
export type CaptionForms = Record<CaptionTab, Caption[]>;
/** 「每行字数限制」默认与转录阶段的单行上限同源；关闭该开关才允许越界。 */
export const DEFAULT_CHARS_PER_LINE = CAPTION_TEXT_MAX;
/** 一次快速拆分最多允许分出的行数，避免误填 1 产生成百上千空行。 */
const MAX_SPLIT_ROWS = 20;

export function splitFactor(text: string, limit: number) {
  if (!Number.isFinite(limit) || limit < 1) return 1;
  const length = captionLength(text);
  return length ? Math.max(1, Math.min(MAX_SPLIT_ROWS, Math.ceil(length / limit))) : 1;
}
/** 只有文字确实超长、且时间窗够分成 count 个有效窗口时才符合快速拆分条件。 */
export function canQuickSplit(line: Caption, limit: number) {
  const count = splitFactor(line.text, limit);
  return count > 1 && line.endMs - line.startMs >= count;
}
/** 每行的目标行数；不满足条件的行保持 1 行。 */
export function splitPlan(lines: Caption[], limit: number) {
  return lines.map((line) => (canQuickSplit(line, limit) ? splitFactor(line.text, limit) : 1));
}
/**
 * 按计划把每行的时间窗等分，首尾与原行对齐、总时长不变；
 * 只有每段的第一行保留原文字，新增行文字留空，交给用户完成文字拆分。
 */
export function applySplitPlan(lines: Caption[], plan: number[]) {
  const result: Caption[] = [];
  lines.forEach((line, index) => {
    const count = Math.max(1, Math.min(MAX_SPLIT_ROWS, Math.floor(plan[index] ?? 1)));
    const total = line.endMs - line.startMs;
    if (count === 1 || total < count) {
      result.push({ ...line });
      return;
    }
    for (let part = 0; part < count; part++) {
      const startMs = line.startMs + Math.floor((total * part) / count);
      const endMs = line.startMs + Math.floor((total * (part + 1)) / count);
      result.push(
        part === 0 ? { ...line, startMs, endMs } : { text: '', startMs, endMs },
      );
    }
  });
  return result;
}
export function splitCaptionRow(lines: Caption[], index: number, limit: number) {
  const plan = lines.map(() => 1);
  if (lines[index] && canQuickSplit(lines[index], limit))
    plan[index] = splitFactor(lines[index].text, limit);
  return applySplitPlan(lines, plan);
}
/** 时间轴覆盖：只改另一边的时间，文字原样保留；行数不同时不动多余行。 */
export function syncTimeline(from: Caption[], to: Caption[]) {
  return to.map((line, index) =>
    from[index] ? { ...line, startMs: from[index].startMs, endMs: from[index].endMs } : { ...line },
  );
}
/**
 * 「时间轴不重叠」开启时，编辑结束时间把下一行开始时间顶到当前行结束时间；
 * 编辑开始时间则把上一行结束时间收到当前行开始时间。
 */
export function patchCaptionTime(
  lines: Caption[],
  index: number,
  values: Partial<Caption>,
  noOverlap: boolean,
) {
  const next = lines.map((line, i) => (i === index ? { ...line, ...values } : line));
  if (!noOverlap) return next;
  if (values.endMs !== undefined && next[index + 1] && next[index + 1].startMs < next[index].endMs)
    next[index + 1] = { ...next[index + 1], startMs: next[index].endMs };
  if (values.startMs !== undefined && index > 0 && next[index - 1].endMs > next[index].startMs)
    next[index - 1] = { ...next[index - 1], endMs: next[index].startMs };
  return next;
}
/** 播放位置对应的字幕行；间隙沿用上一行，首行之前为 -1。 */
export function rowAtTime(lines: Caption[], nowMs: number) {
  const exact = lines.findIndex((line) => nowMs >= line.startMs && nowMs < line.endMs);
  return exact >= 0 ? exact : activeCaptionIndex(lines, nowMs);
}
/** 校验每行字数，返回可读提示。 */
export function captionLengthProblem(lines: Caption[], limit: number) {
  if (!Number.isFinite(limit) || limit < 1) return '';
  const index = lines.findIndex((line) => captionLength(line.text) > limit);
  return index < 0 ? '' : `第 ${index + 1} 行超出每行 ${limit} 字限制，请拆分或调整限制。`;
}
/** 锁定时间轴时的增删行：翻译 tab 同步同一位置的空行，时间轴始终以原始 tab 为准。 */
export function insertMirroredRow(forms: CaptionForms, index: number, below: boolean) {
  const original = insertCaptionRow(forms.original, index, below);
  if (original === forms.original) return forms;
  const at = below ? index + 1 : index;
  const translation = [...forms.translation];
  translation.splice(at, 0, {
    text: '',
    startMs: original[at].startMs,
    endMs: original[at].endMs,
  });
  return { original, translation: syncTimeline(original, translation) };
}
export function deleteMirroredRow(forms: CaptionForms, index: number): CaptionForms {
  const original = forms.original.filter((_, i) => i !== index);
  const translation = forms.translation.filter((_, i) => i !== index);
  return { original, translation: syncTimeline(original, translation) };
}
/** 锁定时间轴时按原始 tab 的拆分计划同步翻译 tab 的行数与时间轴。 */
export function splitMirrored(forms: CaptionForms, plan: number[]): CaptionForms {
  const original = applySplitPlan(forms.original, plan);
  const translation = applySplitPlan(forms.translation, plan);
  return { original, translation: syncTimeline(original, translation) };
}
