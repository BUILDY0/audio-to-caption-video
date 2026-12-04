import { toSrt, srtTimestamp, activeCaptionIndex, validateTimeline } from '../src/caption-utils';
import { captionSchema, formSchema, videoPropsSchema, demoProps } from '../src/schema';
describe('行级字幕契约', () => {
  it('CPU 显式关闭默认逐词拆分', async () => {
    const { CPU_TRANSCRIPTION_OPTIONS } = await import('../server/asr/whisper-cpp');
    expect(CPU_TRANSCRIPTION_OPTIONS.tokensPerItem).toBe(0);
    expect(CPU_TRANSCRIPTION_OPTIONS.tokenLevelTimestamps).toBe(false);
  });
  it('正确格式化毫秒及小时', () => {
    expect(srtTimestamp(3723045)).toBe('01:02:03,045');
    expect(srtTimestamp(0)).toBe('00:00:00,000');
  });
  it('SRT 按原文输出校对文本', () => {
    expect(toSrt([{ text: '校对之后', startMs: 500, endMs: 1000 }])).toBe(
      '1\n00:00:00,500 --> 00:00:01,000\n校对之后\n',
    );
  });
  it('当前行以开始时间选取，间隙仍保留已出现字幕', () => {
    const lines = [
      { text: 'A', startMs: 100, endMs: 300 },
      { text: 'B', startMs: 500, endMs: 900 },
    ];
    expect(activeCaptionIndex(lines, 0)).toBe(-1);
    expect(activeCaptionIndex(lines, 400)).toBe(0);
    expect(activeCaptionIndex(lines, 700)).toBe(1);
  });
  it('拒绝倒序、重叠和越界时间', () => {
    expect(() =>
      validateTimeline(
        [
          { text: 'A', startMs: 500, endMs: 1000 },
          { text: 'B', startMs: 200, endMs: 900 },
        ],
        1500,
      ),
    ).toThrow();
    expect(() => validateTimeline([{ text: 'A', startMs: 0, endMs: 2000 }], 1000)).toThrow();
  });
  it('拒绝无效的单行时间', () => {
    expect(captionSchema.safeParse({ text: 'A', startMs: 100, endMs: 10 }).success).toBe(false);
    expect(captionSchema.safeParse({ text: '', startMs: 0, endMs: 10 }).success).toBe(false);
  });
  it('所有 GUI 默认值可用，无用户配置文件', () => {
    const form = formSchema.parse({});
    expect(form.backend).toBe('cpu');
    expect(form.waveform.numberOfBars).toBe(64);
    expect(form.review).toBe(true);
    expect(form.jobConcurrency).toBe(1);
  });
  it('后端和模型不进入渲染契约', () => {
    const props = videoPropsSchema.parse({ ...demoProps, backend: 'gpu', modelId: 'something' });
    expect(props).not.toHaveProperty('backend');
    expect(props).not.toHaveProperty('modelId');
  });
  it('禁止不合理并发及波形参数', () => {
    expect(formSchema.safeParse({ jobConcurrency: 99 }).success).toBe(false);
    expect(
      videoPropsSchema.safeParse({ ...demoProps, waveform: { numberOfBars: 1000 } }).success,
    ).toBe(false);
  });
});
