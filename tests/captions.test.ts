import {
  toSrt,
  srtTimestamp,
  activeCaptionIndex,
  captionAtTime,
  validateTimeline,
} from '../src/caption-utils';
import {
  CAPTION_TEXT_MAX,
  captionSchema,
  formSchema,
  videoPropsSchema,
  videoPropsDraftSchema,
  demoProps,
} from '../src/schema';
import { normalizeGpuTimeline } from '../server/asr/faster-whisper';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/paths';
describe('行级字幕契约', () => {
  it('CPU 显式关闭默认逐词拆分', async () => {
    const { CPU_TRANSCRIPTION_OPTIONS } = await import('../server/asr/whisper-cpp');
    expect(CPU_TRANSCRIPTION_OPTIONS.tokensPerItem).toBe(0);
    expect(CPU_TRANSCRIPTION_OPTIONS.tokenLevelTimestamps).toBe(false);
  });
  it('CPU 转录用自带 runProcess 中止子进程，取消不会变成未捕获异常', async () => {
    // 第三方 transcribe() 把 AbortSignal 交给 spawn 却不监听 'error'，Node 在 abort 时
    // 同步 emit AbortError 会终止整个服务；这里同时守住实现来源和中止行为。
    const source = readFileSync(path.join(ROOT, 'server/asr/whisper-cpp.ts'), 'utf8');
    expect(source).toContain('runProcess(');
    expect(source).not.toContain('transcribe, type WhisperModel');
    const { runProcess } = await import('../server/process');
    const controller = new AbortController();
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    try {
      const running = runProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        signal: controller.signal,
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      controller.abort();
      await expect(running).rejects.toThrow(/aborted/i);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });
  it('GPU 批处理显式保留时间戳切句，避免整段语音合成一条长字幕', () => {
    const bridge = readFileSync(path.join(ROOT, 'server/asr/gpu_bridge.py'), 'utf8');
    expect(bridge).toContain('without_timestamps=False');
  });
  it('GPU 时间回退只收敛边界，不改文本、不合并段、不越界', () => {
    const lines = normalizeGpuTimeline(
      [
        { text: 'A', startMs: 100, endMs: 500 },
        { text: 'B', startMs: 400, endMs: 900 },
        { text: 'C', startMs: 950, endMs: 2000 },
      ],
      1000,
      0,
    );
    expect(lines).toEqual([
      { text: 'A', startMs: 100, endMs: 500 },
      { text: 'B', startMs: 500, endMs: 900 },
      { text: 'C', startMs: 950, endMs: 1000 },
    ]);
    expect(() => validateTimeline(lines, 1000)).not.toThrow();
  });
  it('GPU 时间收敛保留语音起点偏移并丢弃超出音频的段', () => {
    const lines = normalizeGpuTimeline(
      [
        { text: 'A', startMs: 100, endMs: 500 },
        { text: 'B', startMs: 450, endMs: 800 },
        { text: 'C', startMs: 800, endMs: 1200 },
        { text: 'D', startMs: 1600, endMs: 2000 },
      ],
      1500,
      500,
    );
    expect(lines).toEqual([
      { text: 'A', startMs: 600, endMs: 1000 },
      { text: 'B', startMs: 1000, endMs: 1300 },
      { text: 'C', startMs: 1300, endMs: 1500 },
    ]);
    expect(() => validateTimeline(lines, 1500)).not.toThrow();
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
  it('译文按时间轴逐段出现，间隙不显示', () => {
    const lines = [
      { text: '片场安静', startMs: 1500, endMs: 3000 },
      { text: '开拍', startMs: 4000, endMs: 5000 },
    ];
    expect(captionAtTime(lines, 1499)).toBeUndefined();
    expect(captionAtTime(lines, 1500)?.text).toBe('片场安静');
    expect(captionAtTime(lines, 2999)?.text).toBe('片场安静');
    expect(captionAtTime(lines, 3000)).toBeUndefined();
    expect(captionAtTime(lines, 4000)?.text).toBe('开拍');
    expect(captionAtTime(lines, 5000)).toBeUndefined();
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
  it('校对草稿 schema 只放宽单行字数，其余渲染契约不变', () => {
    const long = 'x'.repeat(CAPTION_TEXT_MAX + 1);
    const lines = [{ text: long, startMs: 0, endMs: 1000 }];
    expect(videoPropsDraftSchema.safeParse({ ...demoProps, lines }).success).toBe(true);
    expect(videoPropsSchema.safeParse({ ...demoProps, lines }).success).toBe(false);
    expect(
      videoPropsDraftSchema.safeParse({ ...demoProps, lines: [{ ...lines[0], endMs: -1 }] })
        .success,
    ).toBe(false);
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
