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
export function activeCaptionIndex(lines: Caption[], nowMs: number) {
  let result = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startMs > nowMs) break;
    result = i;
  }
  return result;
}
export type CaptionRole = 'history' | 'current' | 'upcoming';

export type CaptionWindowLine = { line: Caption; index: number; role: CaptionRole; offset: number };
export function getCaptionWindow(
  lines: Caption[],
  nowMs: number,
  maxHistory = 2,
  maxUpcoming = 2,
): CaptionWindowLine[] {
  const last = activeCaptionIndex(lines, nowMs);
  // Keep the last line highlighted through the silence gap up to the next line's
  // start, so captions do not blink out when ASR timestamps are not adjacent.
  // After the final line ends there is nothing to hand over to, so it becomes history.
  const handsOverToNextLine = last >= 0 && last + 1 < lines.length;
  const current = last >= 0 && (nowMs < lines[last].endMs || handsOverToNextLine) ? last : -1;
  const anchor = current >= 0 ? current : last + 1;
  const historyEnd = anchor - 1;
  const result: CaptionWindowLine[] = [];
  for (let i = Math.max(0, historyEnd - maxHistory + 1); i <= historyEnd; i++)
    result.push({ line: lines[i], index: i, role: 'history', offset: i - anchor });
  if (current >= 0)
    result.push({ line: lines[current], index: current, role: 'current', offset: 0 });
  // Before the first line and after the last one, the center slot stays empty; previews remain below it.
  const upcomingStart = current >= 0 ? current + 1 : anchor;
  for (let i = upcomingStart; i < Math.min(lines.length, upcomingStart + maxUpcoming); i++)
    result.push({ line: lines[i], index: i, role: 'upcoming', offset: i - upcomingStart + 1 });
  return result;
}
