import type { Caption } from './schema';
export function validateTimeline(lines: Caption[], durationMs: number) {
  let previousEnd = 0;
  for (const line of lines) {
    if (line.startMs < previousEnd - 1 || line.endMs > durationMs + 50)
      throw new Error('字幕时间必须按顺序排列、不重叠且不超过音频时长');
    previousEnd = line.endMs;
  }
  return lines;
}
export function srtTimestamp(ms: number) {
  const value = Math.max(0, Math.round(ms));
  const h = Math.floor(value / 3600000),
    m = Math.floor(value / 60000) % 60,
    s = Math.floor(value / 1000) % 60;
  return (
    [h, m, s].map((n) => String(n).padStart(2, '0')).join(':') +
    ',' +
    String(value % 1000).padStart(3, '0')
  );
}
export function toSrt(lines: Caption[]) {
  return lines
    .map((l, i) => `${i + 1}\n${srtTimestamp(l.startMs)} --> ${srtTimestamp(l.endMs)}\n${l.text}\n`)
    .join('\n');
}
/** The line visible at a point in time; gaps between segments show nothing. */
export function captionAtTime(lines: Caption[], nowMs: number) {
  return lines.find((line) => nowMs >= line.startMs && nowMs < line.endMs);
}
export function activeCaptionIndex(lines: Caption[], nowMs: number) {
  let result = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startMs > nowMs) break;
    result = i;
  }
  return result;
}
export type CaptionRole = 'history' | 'current' | 'upcoming';

/** Role depends on the anchor slot only, so a wrapped block never changes it. */
export function getCaptionRole(index: number, current: number, anchor: number): CaptionRole {
  if (current >= 0 && index === current) return 'current';
  return index < anchor ? 'history' : 'upcoming';
}

/** The line that owns the anchor slot (-1 when it is empty) and the flow anchor. */
export function getCaptionAnchor(lines: Caption[], nowMs: number) {
  const last = activeCaptionIndex(lines, nowMs);
  // Keep the last line highlighted through the silence gap up to the next line's
  // start, so captions do not blink out when ASR timestamps are not adjacent.
  // After the final line ends there is nothing to hand over to, so it becomes history.
  const handsOverToNextLine = last >= 0 && last + 1 < lines.length;
  const current = last >= 0 && (nowMs < lines[last].endMs || handsOverToNextLine) ? last : -1;
  return { current, anchor: current >= 0 ? current : last + 1 };
}

/** How long a handover slides, in milliseconds. */
export const CAPTION_SLIDE_MS = 420;

export type CaptionTransition = {
  /** Line leaving the anchor slot (-1 when it was empty). */
  fromIndex: number;
  /** Line entering the anchor slot (-1 when it empties after the last line). */
  toIndex: number;
  /** 0 at the switch instant, 1 once the column has settled. */
  progress: number;
};

/**
 * A handover starts when a line becomes current, or when the last line ends and
 * the anchor slot empties. During the slide the whole column is one block too
 * low, so lines travel from their previous positions to the new ones.
 */
export function getCaptionTransition(
  lines: Caption[],
  nowMs: number,
  slideMs = CAPTION_SLIDE_MS,
): CaptionTransition {
  const { current } = getCaptionAnchor(lines, nowMs);
  const last = activeCaptionIndex(lines, nowMs);
  // Before the first line the incoming block already sits at the anchor.
  if (current < 0 && last < 0) return { fromIndex: -1, toIndex: -1, progress: 1 };
  const toIndex = current;
  const fromIndex = current >= 0 ? current - 1 : last;
  const startMs = current >= 0 ? lines[current].startMs : lines[last].endMs;
  // Short lines must not start a new slide before the previous one has settled,
  // nor still be sliding when the next handover begins.
  const previousStartMs =
    current > 0 ? lines[current - 1].startMs : current < 0 ? lines[last].startMs : -Infinity;
  const nextEventMs =
    current >= 0 && current + 1 < lines.length
      ? lines[current + 1].startMs
      : current >= 0
        ? lines[current].endMs
        : Infinity;
  const duration = Math.max(
    1,
    Math.min(slideMs, startMs - previousStartMs, nextEventMs - startMs),
  );
  const progress = Math.min(1, Math.max(0, (nowMs - startMs) / duration));
  return { fromIndex, toIndex, progress };
}
