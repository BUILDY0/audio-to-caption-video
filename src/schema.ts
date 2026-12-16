import { z } from 'zod';
import { zColor } from '@remotion/zod-types';
import { translationBackendIds, translationLanguageCodes } from './translation-languages';
/** 单行字幕（转录文稿与译文共用）的字符上限，按 Unicode 码点计。 */
export const CAPTION_TEXT_MAX = 250;
export const captionSchema = z
  .object({
    text: z.string().trim().min(1).max(CAPTION_TEXT_MAX),
    startMs: z.number().finite().nonnegative(),
    endMs: z.number().finite().positive(),
  })
  .refine((c) => c.endMs > c.startMs, { message: '结束时间必须晚于开始时间' });
export type Caption = z.infer<typeof captionSchema>;
/** 待校对草稿：只放宽单行字符上限，结构与时间轴校验不变。用于载入存量任务、保存转录原始稿。 */
export const captionDraftSchema = captionSchema.safeExtend({ text: z.string().trim().min(1) });
const evenDimension = z
  .number()
  .int()
  .min(320)
  .max(3840)
  .refine((n) => n % 2 === 0, { message: 'H.264 分辨率宽高必须为偶数' });
export const videoPropsSchema = z.object({
  audioSrc: z.string().min(1),
  durationMs: z.number().finite().positive(),
  lines: z.array(captionSchema),
  width: evenDimension.default(1920),
  height: evenDimension.default(1080),
  fps: z.number().int().min(15).max(60).default(30),
  title: z.string().max(200).default(''),
  titleColor: zColor().default('#f8fafc'),
  titleImage: z.string().nullable().default(null),
  bgImage: z.string().nullable().default(null),
  backgroundColor: zColor().default('#101827'),
  highlightColor: zColor().default('#a3e635'),
  captionColor: zColor().default('#f8fafc'),
  // null keeps the remaining-time digits in sync with captionColor.
  remainingTimeColor: zColor().nullable().default(null),
  showRemainingTime: z.boolean().default(true),
  waveformType: z.preprocess(
    (v) => (v === 'none' ? 'voicenote' : v),
    z.enum(['voicenote', 'reactive']).default('voicenote'),
  ),
  waveform: z
    .object({
      playedColor: zColor().default('#a3e635'),
      unplayedColor: zColor().default('#475569'),
      numberOfBars: z.number().int().min(12).max(96).default(64),
      barGap: z.number().min(0).max(8).default(5),
      amplitude: z.number().min(0.25).max(2).default(1),
    })
    .prefault({}),
  mode: z.literal('B-cumulative').default('B-cumulative'),
});
/** 与 videoPropsSchema 同构，仅 lines 允许超出单行上限的待校对草稿 / 存量字幕。 */
export const videoPropsDraftSchema = videoPropsSchema.safeExtend({
  lines: z.array(captionDraftSchema),
});
export type VideoProps = z.infer<typeof videoPropsSchema>;
// Mirrors @remotion/renderer's own default: round(min(8, max(1, cores / 2))).
// Callers supply the core count: navigator.hardwareConcurrency in the browser,
// os.availableParallelism() on the server.
export const defaultRenderConcurrency = (cores: number) =>
  Math.round(Math.min(8, Math.max(1, cores / 2)));
const browserCores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
// Remotion renderMedia knobs. Kept out of videoPropsSchema so the browser preview
// and Studio never receive encoder-only settings; zod strips them on parse.
export const renderSettingsSchema = z.object({
  codec: z.enum(['h264', 'h265']).default('h264'),
  crf: z.number().int().min(1).max(51).default(18),
  // Full x264PresetOptions list from @remotion/renderer.
  x264Preset: z
    .enum([
      'ultrafast',
      'superfast',
      'veryfast',
      'faster',
      'fast',
      'medium',
      'slow',
      'slower',
      'veryslow',
      'placebo',
    ])
    .default('faster'),
  audioCodec: z.enum(['aac', 'mp3']).default('aac'),
  audioBitrateKbps: z.number().int().min(32).max(512).nullable().default(null),
  jpegQuality: z.number().int().min(0).max(100).default(80),
  // validPixelFormats minus yuva420p (vp8/vp9 only) and yuva444p10le (alpha
  // requires PNG intermediate frames, while this tool uses the default JPEG).
  pixelFormat: z
    .enum([
      'yuv420p',
      'yuv422p',
      'yuv444p',
      'yuv420p10le',
      'yuv422p10le',
      'yuv444p10le',
    ])
    .default('yuv420p'),
});
export type RenderSettings = z.infer<typeof renderSettingsSchema>;
export const formSchema = videoPropsSchema
  .omit({ audioSrc: true, durationMs: true, lines: true })
  .extend({
    backend: z.enum(['auto', 'cpu', 'gpu']).default('cpu'),
    modelId: z.string().min(1).default('small.en'),
    language: z
      .string()
      .regex(/^(auto|[a-z]{2,3})$/)
      .default('en'),
    speechStartSec: z.number().finite().nonnegative().default(0),
    review: z.boolean().default(true),
    // 渲染完成后的动作：随任务提交并持久化，渲染结束前都可由任务行「需翻译」临时调整。
    translateAfterRender: z.boolean().default(false),
    translateLanguage: z.enum(translationLanguageCodes).default('zh'),
    translateBackend: z.enum(translationBackendIds).default('deepl'),
    jobConcurrency: z.number().int().min(1).max(2).default(1),
    renderConcurrency: z
      .number()
      .int()
      .min(1)
      .max(8)
      .default(defaultRenderConcurrency(browserCores)),
  })
  .merge(renderSettingsSchema);
export type FormSettings = z.infer<typeof formSchema>;
export const defaultForm = formSchema.parse({});
export const demoProps: VideoProps = videoPropsSchema.parse({
  audioSrc: '/media/demo.wav',
  durationMs: 9000,
  title: '让每一句话，都被看见。',
  lines: [
    { text: '从声音开始，把表达变成画面。', startMs: 0, endMs: 2800 },
    { text: '逐行点亮，让重点自然浮现。', startMs: 2800, endMs: 5700 },
    { text: '保留上下文，也保留声音的节奏。', startMs: 5700, endMs: 9000 },
  ],
});
