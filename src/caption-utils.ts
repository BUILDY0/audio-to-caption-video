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
const normalize = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
const TIME = /^(\d{1,3}:)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})$/;

/** Accepts HH:MM:SS,mmm / HH:MM:SS.mmm and the shorter MM:SS,mmm form. */
export function parseCaptionTime(value: string) {
  const match = TIME.exec(value.trim());
  if (!match) return null;
  const [, hours, minutes, seconds, fraction] = match;
  if (Number(minutes) >= 60 || Number(seconds) >= 60) return null;
  return (
    (Number(hours ? hours.slice(0, -1) : 0) * 3600 + Number(minutes) * 60 + Number(seconds)) *
      1000 +
    Number(fraction.padEnd(3, '0'))
  );
}

/** Parses a timeline line, ignoring SRT position tags after the end timestamp. */
export function parseTimeline(line: string) {
  const parts = line.trim().split(/\s*-->\s*/);
  if (parts.length !== 2) return null;
  const startMs = parseCaptionTime(parts[0]);
  const endMs = parseCaptionTime(parts[1].split(/\s+/)[0]);
  return startMs === null || endMs === null ? null : { startMs, endMs };
}

const isIndex = (row: string) => /^\d+$/.test(row.trim());

/** Parses SRT written by toSrt(); also tolerates blank lines, indices and position tags. */
export function parseSrt(text: string): Caption[] {
  const rows = normalize(text).split('\n');
  const result: Caption[] = [];
  let i = 0;
  while (i < rows.length) {
    while (i < rows.length && (rows[i].trim() === '' || isIndex(rows[i]))) i++;
    if (i >= rows.length) break;
    const timeline = parseTimeline(rows[i]);
    if (!timeline)
      throw new Error(
        `第 ${result.length + 1} 段：SRT 时间轴无法识别，应为 00:00:00,000 --> 00:00:01,000`,
      );
    i++;
    const body: string[] = [];
    while (
      i < rows.length &&
      !parseTimeline(rows[i]) &&
      !(isIndex(rows[i]) && i + 1 < rows.length && parseTimeline(rows[i + 1]))
    ) {
      body.push(rows[i]);
      i++;
    }
    const captionText = body
      .map((row) => row.trim())
      .join('\n')
      .replace(/\n{2,}/g, '\n')
      .trim();
    if (!captionText) throw new Error(`第 ${result.length + 1} 段：SRT 字幕文字为空`);
    result.push({ ...timeline, text: captionText });
  }
  return result;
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
