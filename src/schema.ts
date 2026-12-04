import { z } from 'zod';
import { zColor } from '@remotion/zod-types';
export const captionSchema = z
  .object({
    text: z.string().trim().min(1).max(500),
    startMs: z.number().finite().nonnegative(),
    endMs: z.number().finite().positive(),
  })
  .refine((c) => c.endMs > c.startMs, { message: '结束时间必须晚于开始时间' });
export type Caption = z.infer<typeof captionSchema>;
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
  historyLines: z.number().int().min(0).max(6).default(2),
  upcomingLines: z.number().int().min(0).max(6).default(2),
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
export type VideoProps = z.infer<typeof videoPropsSchema>;
// Mirrors @remotion/renderer's own default: round(min(8, max(1, cores / 2))).
// Callers supply the core count: navigator.hardwareConcurrency in the browser,
// os.availableParallelism() on the server.
export const defaultRenderConcurrency = (cores: number) =>
  Math.round(Math.min(8, Math.max(1, cores / 2)));
const browserCores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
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
    jobConcurrency: z.number().int().min(1).max(2).default(1),
    renderConcurrency: z
      .number()
      .int()
      .min(1)
      .max(8)
      .default(defaultRenderConcurrency(browserCores)),
  });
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
