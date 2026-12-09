import { captionSchema, formSchema, type FormSettings, type Caption } from '../src/schema';
import { validateTimeline } from '../src/caption-utils';
import type { Job } from '../server/batch';
export type Model = {
  id: string;
  engine: string;
  bytes: number | null;
  installed: boolean;
  cpuModelId: string;
  download: null | {
    status: string;
    downloadedBytes: number;
    totalBytes: number | null;
    error?: string;
  };
};
export type Backend = { cpu: boolean; gpu: boolean; reason: string; cpuEngineInstalled: boolean };
export type SettingsTab = 'video' | 'asr' | 'render' | 'translation';
export type JobFilter = 'all' | 'active' | 'review' | 'done' | 'error';
export const jobLabels: Record<Job['status'], string> = {
  pending: '排队中',
  normalizing: '处理音频',
  transcribing: '转录中',
  ready: '待渲染',
  'awaiting-review': '待校对',
  'render-pending': '等待渲染',
  rendering: '渲染中',
  translating: '翻译中',
  done: '已完成',
  error: '失败',
  cancelled: '已取消',
};
export const isRunning = (job: Job) =>
  ['pending', 'normalizing', 'transcribing', 'render-pending', 'rendering', 'translating'].includes(
    job.status,
  );
export const canEditJob = (job: Job) => !isRunning(job);
/** 转录完成前可调整「需校对」，与 server/batch.ts setReview 的状态白名单一致。 */
export const canSetReview = (job: Job) =>
  ['pending', 'normalizing', 'transcribing'].includes(job.status);
/** 渲染完成前可调整「需翻译」，与 server/batch.ts setTranslateAfterRender 的状态白名单一致。 */
export const canSetTranslation = (job: Job) =>
  [
    'pending',
    'normalizing',
    'transcribing',
    'ready',
    'awaiting-review',
    'render-pending',
    'rendering',
  ].includes(job.status);
export function matchesJobFilter(job: Job, filter: JobFilter) {
  if (filter === 'all') return true;
  if (filter === 'active') return isRunning(job);
  if (filter === 'review') return ['ready', 'awaiting-review'].includes(job.status);
  if (filter === 'done') return job.status === 'done';
  return ['error', 'cancelled'].includes(job.status);
}
export const localUrl = (url: string) => url.replace('http://127.0.0.1:3001', '');
export function formatDuration(ms?: number) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 60_000) return (ms / 1000).toFixed(1) + ' 秒';
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes} 分 ${totalSeconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}
export function totalDurationMs(job: Job) {
  if (job.transcriptionMs === undefined || job.renderMs === undefined) return undefined;
  return job.transcriptionMs + job.renderMs;
}
/** 音频时长 / 机器耗时的实时倍率：1× 表示与音频等长，越大越快。 */
export function efficiencyRatio(audioMs?: number, costMs?: number) {
  if (
    audioMs === undefined ||
    costMs === undefined ||
    !Number.isFinite(audioMs) ||
    !Number.isFinite(costMs) ||
    audioMs <= 0 ||
    costMs <= 0
  )
    return undefined;
  return audioMs / costMs;
}
export function formatEfficiencyRatio(ratio?: number) {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) return '—';
  if (ratio >= 100) return Math.round(ratio) + '× 实时';
  if (ratio >= 10) return ratio.toFixed(1) + '× 实时';
  return ratio.toFixed(2) + '× 实时';
}
/** 任务耗时的 hover 说明：RTF = 机器耗时 / 音频时长，与实时倍率互为倒数。 */
export function durationTooltip(job: Job, costMs: number | undefined, costLabel: string) {
  const audioMs = job.props?.durationMs;
  const base = `音频时长 ${formatDuration(audioMs)} ÷ ${costLabel} ${formatDuration(costMs)}`;
  const ratio = efficiencyRatio(audioMs, costMs);
  if (ratio === undefined) return base + '，时长或耗时未记录，暂无效率比值';
  const rtf = 1 / ratio;
  return `${base} = ${formatEfficiencyRatio(ratio)}（RTF ${rtf < 0.001 ? '< 0.001' : rtf.toFixed(3)}）`;
}
export function videoFileName(job: Job) {
  if (!job.output) return job.stem + '.mp4';
  const raw = job.output.split('/').pop() ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
/** 任务关联字幕的产物文件名；还没有字幕时给预定名。 */
export function srtFileName(job: Job) {
  if (!job.srt) return job.stem + '.srt';
  const raw = job.srt.split('/').pop() ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
/** 任务创建时间（本地时间）；缺失或非 ISO 时间时显示占位符。 */
export function createdAtLabel(iso?: string) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(date.getFullYear()) +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}
export function bytes(value: number | null) {
  return value === null
    ? '体积待确认'
    : value >= 1e9
      ? (value / 1e9).toFixed(2) + ' GB'
      : (value / 1e6).toFixed(1) + ' MB';
}
export const draftSignature = (settings: FormSettings, lines: Caption[]) =>
  JSON.stringify({ settings: formSchema.parse(settings), lines });
/** 编辑区字幕的可读校验提示，空文字与越界时间分别说明。 */
export function captionProblem(lines: Caption[], durationMs: number) {
  const parsed = captionSchema.array().safeParse(lines);
  if (!parsed.success) return '每行字幕都要填写文字，且结束时间必须晚于开始时间。';
  try {
    validateTimeline(parsed.data, durationMs);
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : '字幕时间不合法';
  }
}
/** 在当前段的半程插入空行，自动平分时间轴，避免产生重叠或越界。 */
export function insertCaptionRow(lines: Caption[], index: number, below: boolean) {
  const line = lines[index];
  if (!line || line.endMs - line.startMs < 2) return lines;
  const mid = line.startMs + Math.floor((line.endMs - line.startMs) / 2);
  const current = below ? { ...line, endMs: mid } : { ...line, startMs: mid };
  const inserted = below
    ? { text: '', startMs: mid, endMs: line.endMs }
    : { text: '', startMs: line.startMs, endMs: mid };
  return [
    ...lines.slice(0, index),
    ...(below ? [current, inserted] : [inserted, current]),
    ...lines.slice(index + 1),
  ];
}
// Preset image URLs that must survive server-side pruning of copied preset assets.
export function presetImageUrls(presets: Record<string, FormSettings>, exclude?: string) {
  return Object.entries(presets)
    .filter(([name]) => name !== exclude)
    .flatMap(([, settings]) => [settings.bgImage, settings.titleImage])
    .filter((url): url is string => Boolean(url));
}
export function hasAsrChanges(job: Job, settings: FormSettings) {
  const source = job.transcriptionConfig ?? job.settings;
  return (['backend', 'modelId', 'language', 'speechStartSec'] as const).some(
    (key) => settings[key] !== source[key],
  );
}
export function transcriptionProblem(settings: FormSettings, models: Model[], backend?: Backend) {
  const model = models.find((m) => m.id === settings.modelId);
  if (!model) return '模型列表正在加载。';
  if (settings.modelId.endsWith('.en') && !['en', 'auto'].includes(settings.language))
    return '该 .en 模型只支持英语，请选择多语言模型。';
  if (settings.backend === 'cpu' && model.engine !== 'cpu') return 'CPU 模式需要选择 ggml 模型。';
  if (settings.backend === 'gpu' && backend && !backend.gpu)
    return 'GPU 当前不可用，请选择 CPU 或自动模式。';
  if (!model.installed) return '选中的模型未安装，请先下载。';
  if (
    settings.backend === 'auto' &&
    model.engine === 'gpu' &&
    !models.find((m) => m.id === model.cpuModelId)?.installed
  )
    return '自动模式需要安装对应 CPU 模型，以便 GPU 不可用时回退。';
  return '';
}
export function backendModel(
  settings: FormSettings,
  backend: FormSettings['backend'],
  models: Model[],
) {
  const selected = models.find((m) => m.id === settings.modelId);
  if (backend === 'auto') return settings.modelId;
  const desired = backend === 'cpu' ? 'cpu' : 'gpu';
  if (selected?.engine === desired) return selected.id;
  const corresponding =
    backend === 'cpu'
      ? selected?.cpuModelId
      : (models.find((m) => m.engine === 'gpu' && m.cpuModelId === selected?.id && m.installed)
          ?.id ?? models.find((m) => m.engine === 'gpu' && m.cpuModelId === selected?.id)?.id);
  return (
    models.find((m) => m.id === corresponding)?.id ??
    models.find((m) => m.engine === desired && m.installed)?.id ??
    (backend === 'cpu' ? 'small.en' : 'fw-large-v3-turbo')
  );
}
