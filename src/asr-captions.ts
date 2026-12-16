import { CAPTION_TEXT_MAX, captionDraftSchema, captionSchema, type Caption } from './schema';
import { validateTimeline } from './caption-utils';
// Preserve ASR-adapter segment boundaries and times. Do not infer sentence cuts.
export function preserveAsrCaptions(captions: Caption[], durationMs: number): Caption[] {
  const validated = captionSchema.array().parse(captions);
  validateTimeline(validated, durationMs);
  return validated.map((c) => ({ ...c }));
}
/**
 * 转录结束后的原始稿：仍保留模型分段和时间，只放宽单行字符上限。
 * 超长段不切割、不丢弃，转为待校对草稿由人工拆分。
 */
export function preserveAsrDraftCaptions(captions: Caption[], durationMs: number): Caption[] {
  const validated = captionDraftSchema.array().parse(captions);
  validateTimeline(validated, durationMs);
  return validated.map((c) => ({ ...c }));
}
/** 与 zod 的 .max() 一致按 Unicode 码点计数；返回 1-based 行号。 */
export function overlongCaptionLines(lines: Caption[]): number[] {
  return lines.flatMap((line, index) =>
    [...line.text.trim()].length > CAPTION_TEXT_MAX ? [index + 1] : [],
  );
}
