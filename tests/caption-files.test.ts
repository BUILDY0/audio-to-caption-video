import {
  captionFileName,
  parseCaptionFile,
  parseCaptionTime,
  parseTimeline,
  toCaptionFile,
  toTxt,
} from '../web/caption-files';
import { CAPTION_TEXT_MAX, type Caption } from '../src/schema';

const draft: Caption[] = [
  { text: '第一句', startMs: 0, endMs: 2800 },
  { text: '第二句', startMs: 2800, endMs: 9000 },
];
const durationMs = 9000;

describe('校对弹窗的 SRT / TXT 导入导出', () => {
  it('导出标准 SRT 并可原样导入', () => {
    const srt = toCaptionFile(draft, 'srt');
    expect(srt).toBe(
      '1\n00:00:00,000 --> 00:00:02,800\n第一句\n\n2\n00:00:02,800 --> 00:00:09,000\n第二句\n',
    );
    expect(parseCaptionFile(srt, 'edited.srt', draft, durationMs)).toEqual(draft);
  });
  it('SRT 兼容 BOM、CRLF、点号毫秒、无序号、位置标记和多行文字', () => {
    const srt =
      '\uFEFF00:00:00.000 --> 00:00:02.800 X1:0 X2:0\r\n  第一句  \r\n第二行\r\n\r\n' +
      '00:00:02,800 --> 00:00:09,000\r\n  第二句  \r\n';
    expect(parseCaptionFile(srt, 'edited.srt', draft, durationMs)).toEqual([
      { text: '第一句\n第二行', startMs: 0, endMs: 2800 },
      { text: '第二句', startMs: 2800, endMs: 9000 },
    ]);
    expect(parseCaptionTime('01:02:03,045')).toBe(3723045);
    expect(parseCaptionTime('00:01.5')).toBe(1500);
    expect(parseCaptionTime('99:99:99,999')).toBeNull();
    expect(parseTimeline('00:00:01,000 --> 00:00:02,000 X1:0')).toEqual({
      startMs: 1000,
      endMs: 2000,
    });
  });
  it('TXT 只导出纯文本，导入后保留原时间轴', () => {
    const txt = toCaptionFile(draft, 'txt');
    expect(txt).toBe('第一句\n第二句\n');
    expect(txt).not.toMatch(/-->|\[|\]/);
    expect(parseCaptionFile('改过的一句\n第二句\n', 'edited.txt', draft, durationMs)).toEqual([
      { text: '改过的一句', startMs: 0, endMs: 2800 },
      { text: '第二句', startMs: 2800, endMs: 9000 },
    ]);
    expect(toTxt([{ text: '第一行\n第二行', startMs: 0, endMs: 1000 }])).toBe('第一行 第二行\n');
  });
  it('.txt 始终按纯文本处理，不识别时间轴', () => {
    expect(() =>
      parseCaptionFile('1\n00:00:00,000 --> 00:00:09,000\n整段\n', 'edited.txt', draft, durationMs),
    ).toThrow(/纯文本共 3 行/);
    expect(
      parseCaptionFile('00:00:00,000 --> 00:00:09,000\n整段\n', 'edited.txt', draft, durationMs),
    ).toEqual([
      { text: '00:00:00,000 --> 00:00:09,000', startMs: 0, endMs: 2800 },
      { text: '整段', startMs: 2800, endMs: 9000 },
    ]);
  });
  it('纯文本 TXT 按行覆盖文字并保留原时间轴', () => {
    expect(parseCaptionFile('新的第一句\n\n新的第二句\n', 'edited.txt', draft, durationMs)).toEqual([
      { text: '新的第一句', startMs: 0, endMs: 2800 },
      { text: '新的第二句', startMs: 2800, endMs: 9000 },
    ]);
  });
  it('拒绝行数不符和无内容文件', () => {
    expect(() => parseCaptionFile('只有一行', 'edited.txt', draft, durationMs)).toThrow(
      /纯文本共 1 行，当前草稿为 2 段/,
    );
    expect(() => parseCaptionFile('', 'edited.srt', draft, durationMs)).toThrow(
      /文件中没有可导入的字幕段/,
    );
    expect(() => parseCaptionFile('', 'edited.txt', draft, durationMs)).toThrow(
      /纯文本共 0 行，当前草稿为 2 段/,
    );
  });
  it('导入结果必须满足单行与时间轴校验', () => {
    expect(() => parseCaptionFile('1\n错误时间轴\n第一句', 'edited.srt', draft, durationMs)).toThrow(
      /SRT 时间轴无法识别/,
    );
    expect(() =>
      parseCaptionFile(
        '1\n00:00:00,000 --> 00:00:05,000\nA\n\n2\n00:00:04,000 --> 00:00:09,000\nB',
        'edited.srt',
        draft,
        durationMs,
      ),
    ).toThrow(/字幕时间必须按顺序排列/);
    expect(() =>
      parseCaptionFile('1\n00:00:00,000 --> 00:00:10,000\nA', 'edited.srt', draft, durationMs),
    ).toThrow(/不超过音频时长/);
    expect(() =>
      parseCaptionFile('1\n00:00:00,000 --> 00:00:09,000\n\n', 'edited.srt', draft, durationMs),
    ).toThrow(/SRT 字幕文字为空/);
    expect(() =>
      parseCaptionFile('1\n00:00:05,000 --> 00:00:03,000\nA', 'edited.srt', draft, durationMs),
    ).toThrow(/结束时间必须晚于开始时间/);
    // 关闭「每行字数限制」后导入可越界；字数上限只在转录阶段触发待校对。
    expect(
      parseCaptionFile('x'.repeat(CAPTION_TEXT_MAX + 1) + '\n第二句', 'edited.txt', draft, durationMs)[0]
        .text,
    ).toHaveLength(CAPTION_TEXT_MAX + 1);
  });
  it('导出文件名沿用任务名并过滤非法字符', () => {
    expect(captionFileName('我的 音频.wav', 'srt')).toBe('我的 音频.srt');
    expect(captionFileName('a/b:c?.mp3', 'txt')).toBe('a_b_c_.txt');
    expect(captionFileName('', 'srt')).toBe('captions.srt');
  });
});
