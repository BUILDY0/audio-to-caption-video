import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ROOT } from '../server/paths';
import { VIDEO_FONTS, needsCjkFont, VIDEO_FONT_STACK, NUMBER_FONT_STACK } from '../src/font-config';
function table(data: Buffer, tag: string) {
  const count = data.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const row = 12 + i * 16;
    if (data.toString('ascii', row, row + 4) === tag) return data.readUInt32BE(row + 8);
  }
  throw new Error('Missing font table ' + tag);
}
function glyph(data: Buffer, code: number) {
  const cmap = table(data, 'cmap');
  const count = data.readUInt16BE(cmap + 2);
  let format4: number | undefined;
  for (let i = 0; i < count; i++) {
    const offset = cmap + data.readUInt32BE(cmap + 4 + i * 8 + 4);
    const format = data.readUInt16BE(offset);
    if (format === 12) {
      const groups = data.readUInt32BE(offset + 12);
      for (let j = 0; j < groups; j++) {
        const row = offset + 16 + j * 12,
          start = data.readUInt32BE(row),
          end = data.readUInt32BE(row + 4);
        if (code >= start && code <= end) return data.readUInt32BE(row + 8) + code - start;
      }
    }
    if (format === 4) format4 = offset;
  }
  if (format4 !== undefined && code <= 0xffff) {
    const offset = format4,
      n = data.readUInt16BE(offset + 6) / 2;
    const ends = offset + 14,
      starts = ends + 2 * n + 2,
      deltas = starts + 2 * n,
      ranges = deltas + 2 * n;
    for (let i = 0; i < n; i++) {
      if (code < data.readUInt16BE(starts + i * 2) || code > data.readUInt16BE(ends + i * 2))
        continue;
      const range = data.readUInt16BE(ranges + i * 2),
        delta = data.readInt16BE(deltas + i * 2);
      if (!range) return (code + delta) & 0xffff;
      const id = data.readUInt16BE(
        ranges + i * 2 + range + (code - data.readUInt16BE(starts + i * 2)) * 2,
      );
      return id ? (id + delta) & 0xffff : 0;
    }
  }
  return 0;
}
const folder = path.join(ROOT, 'public/fonts');
describe('播客本地字体资产与字形覆盖', () => {
  it('字体资产完整且OFL许可随项目提供', () => {
    const manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
    for (const entry of manifest.fonts) {
      const bytes = readFileSync(path.join(folder, entry.file));
      expect(bytes.byteLength).toBe(entry.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256);
      expect(readFileSync(path.join(folder, entry.license), 'utf8')).toContain(
        'SIL OPEN FONT LICENSE',
      );
    }
  });
  it('Source Sans3完整覆盖英文和西/意/法的常见重音字形', () => {
    const data = readFileSync(path.join(folder, VIDEO_FONTS[0].file));
    for (const char of 'English áéíóúüñ¿¡ ÀÂÆÇÈÉÊËÎÏÔŒÙÛÜŸàâæçèéêëîïôœùûüÿ ÀÈÉÌÒÓÙàèéìòóù’—') {
      if (char === ' ') continue;
      expect(glyph(data, char.codePointAt(0)!), 'missing ' + char).toBeGreaterThan(0);
    }
  });
  it('Noto Sans SC包含常用简体与中文标点', () => {
    const data = readFileSync(path.join(folder, VIDEO_FONTS[1].file));
    for (const char of '中文播客字幕你好世界，。！？“”')
      expect(glyph(data, char.codePointAt(0)!), 'missing ' + char).toBeGreaterThan(0);
  });
  it('时间数字0–9和冒号具有相同advance width，倒计时不会跳动', () => {
    const data = readFileSync(path.join(folder, VIDEO_FONTS[2].file));
    const hmtx = table(data, 'hmtx');
    const metrics = data.readUInt16BE(table(data, 'hhea') + 34);
    const widths = Array.from('0123456789:').map((char) =>
      data.readUInt16BE(hmtx + Math.min(glyph(data, char.codePointAt(0)!), metrics - 1) * 4),
    );
    expect(new Set(widths).size).toBe(1);
  });
  it('英文/西意法不必加载中文字体，出现中文时加载本地CJK回退', () => {
    expect(needsCjkFont('English, café, mañana, perché')).toBe(false);
    expect(needsCjkFont('Hello，中文')).toBe(true);
    expect(VIDEO_FONT_STACK).toContain('Source Sans 3');
    expect(NUMBER_FONT_STACK).toContain('IBM Plex Mono');
  });
});
