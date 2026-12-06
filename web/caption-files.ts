import { captionSchema, type Caption } from '../src/schema';
import { toSrt, validateTimeline } from '../src/caption-utils';

export type CaptionFormat = 'srt' | 'txt';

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

function parseSrt(text: string): Caption[] {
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

/** TXT is plain text only: one line per caption, reusing the draft's timeline. */
function parseTxt(text: string, current: Caption[]): Caption[] {
  const rows = normalize(text)
    .split('\n')
    .filter((row) => row.trim() !== '');
  if (rows.length !== current.length)
    throw new Error(
      `纯文本共 ${rows.length} 行，当前草稿为 ${current.length} 段；增删分段或修改时间轴请导入 SRT，或在弹窗中手动调整`,
    );
  return current.map((line, i) => ({ ...line, text: rows[i].trim() }));
}

export function toTxt(lines: Caption[]) {
  if (!lines.length) return '';
  const rows = lines.map((line) => line.text.replace(/\s*[\r\n]+\s*/g, ' ').trim());
  return rows.join('\n') + '\n';
}

export function toCaptionFile(lines: Caption[], format: CaptionFormat) {
  return format === 'srt' ? toSrt(lines) : toTxt(lines);
}

export function captionFileName(name: string, format: CaptionFormat) {
  const stem =
    name
      .replace(/\.[^./\\]+$/, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/[. ]+$/, '')
      .slice(0, 80) || 'captions';
  return `${stem}.${format}`;
}

/** Imports an SRT/TXT file and returns captions that already satisfy the render contract. */
export function parseCaptionFile(
  text: string,
  fileName: string,
  current: Caption[],
  durationMs: number,
): Caption[] {
  const content = normalize(text);
  const raw = /\.srt$/i.test(fileName) ? parseSrt(content) : parseTxt(content, current);
  if (!raw.length) throw new Error('文件中没有可导入的字幕段');
  const parsed = captionSchema.array().safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const index = typeof issue.path[0] === 'number' ? issue.path[0] + 1 : 1;
    const detail =
      issue.path.length > 1
        ? issue.path[1] === 'text'
          ? '文字不能为空且不超过 500 字'
          : '开始/结束时间必须为非负有限数'
        : issue.message;
    throw new Error(`第 ${index} 段字幕不合法：${detail}`);
  }
  return validateTimeline(parsed.data, durationMs);
}
