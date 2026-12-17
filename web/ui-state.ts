import {
  captionDraftSchema,
  formSchema,
  type FormSettings,
  type Caption,
} from '../src/schema';
import { translationBackends, translationLanguageLabel } from '../src/translation-languages';
import { validateTimeline } from '../src/caption-utils';
import type { Job } from '../server/batch';
import type { Operation, OperationKind } from '../server/operations';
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
/** batch bar 的批量场景；默认停在任务调度。 */
export type BatchScene = 'schedule' | 'translate' | 'merge' | 'captions';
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
/**
 * 翻译字幕预览只看资源：任务有关联译文 SRT，且预览所需的音频与时长已就绪即可。
 * 不检查 Job.status，待渲染 / 等待渲染 / 已完成等状态都能预览；状态变化不会影响这个地址。
 */
export function translationPreviewUrl(job?: Job) {
  if (!job?.translation?.url || !job.props?.audioSrc || !job.props?.durationMs) return undefined;
  return job.translation.url;
}
export function matchesJobFilter(job: Job, filter: JobFilter) {
  if (filter === 'all') return true;
  if (filter === 'active') return isRunning(job);
  if (filter === 'review') return ['ready', 'awaiting-review'].includes(job.status);
  if (filter === 'done') return job.status === 'done';
  return ['error', 'cancelled'].includes(job.status);
}
/** 批量场景的行内 checkbox 可用性：合并成片要有视频，翻译 / 合并字幕要有字幕。 */
export function isJobSelectable(job: Job, scene: BatchScene) {
  if (scene === 'merge') return Boolean(job.output);
  if (scene === 'translate' || scene === 'captions') return Boolean(job.props?.lines.length);
  return true;
}
/**
 * 全选 / 取消全选当前列表里的所有可选项：列表外的已选项保持不变，
 * 合并场景的有序选择按列表顺序追加，不会打乱既有序号。
 */
export function toggleSceneSelection(scene: BatchScene, selection: string[], jobs: Job[]) {
  const ids = jobs.filter((job) => isJobSelectable(job, scene)).map((job) => job.id);
  const selected = new Set(selection);
  if (ids.length && ids.every((id) => selected.has(id))) {
    const visible = new Set(ids);
    return selection.filter((id) => !visible.has(id));
  }
  return [...selection, ...ids.filter((id) => !selected.has(id))];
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
/** 任务行用的紧凑时长：秒 / 分:秒 / 时:分:秒，完整读法仍在 hover 与详情弹窗里。 */
export function formatDurationCompact(ms?: number) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 60_000) return (ms / 1000).toFixed(1) + 's';
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (minutes < 60) return `${minutes}:${pad(totalSeconds % 60)}`;
  return `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(totalSeconds % 60)}`;
}
/**
 * 非 job 级操作的完成百分比；done 可为小数（当前项内部的批次 / 阶段比例）。
 * 单步操作还没有细分进度时不返回百分比，由不确定进度条表示，避免伪造刻度。
 */
export function operationPercent(operation?: Pick<Operation, 'done' | 'total'> | null) {
  if (!operation || !Number.isFinite(operation.total) || operation.total <= 0) return undefined;
  if (operation.total === 1 && operation.done <= 0) return undefined;
  return Math.max(0, Math.min(100, Math.round((operation.done / operation.total) * 100)));
}
const operationKinds: OperationKind[] = [
  'translate',
  'translate-batch',
  'merge',
  'merge-groups',
  'caption-merge',
  'caption-merge-groups',
  'caption-merge-translate',
];
/** busy 标签到服务端操作类型；同一端点可由多个入口触发。 */
export function operationKindForBusy(busy: string | null): OperationKind | null {
  if (busy === 'caption-for-merge') return 'caption-merge';
  return operationKinds.find((kind) => kind === busy) ?? null;
}
export function totalDurationMs(job: Job) {
  if (job.transcriptionMs === undefined || job.renderMs === undefined) return undefined;
  return job.transcriptionMs + job.renderMs + (job.translationMs ?? 0);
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
export function createdAtLabel(iso?: string, compact = false) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    (compact ? '' : String(date.getFullYear()) + '-') +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}
export type JobDetailRow = {
  key: string;
  label: string;
  value: string;
  hint?: string;
  /** 对象 / 数组的原始 JSON，弹窗内可展开查看。 */
  json?: string;
};
export type JobDetailSection = { path: string; title: string; rows: JobDetailRow[] };
/** 真实 key 的中文注释；弹窗仍按原始 JSON 取值，不做人类化转换。 */
export const jobKeyLabels: Record<string, string> = {
  id: '任务 ID',
  assetId: '素材 ID',
  name: '文件名',
  title: '标题',
  status: '状态',
  progress: '进度',
  stage: '阶段',
  settings: '配置',
  props: '视频参数',
  backendUsed: '实际转录后端',
  modelUsed: '实际模型',
  transcriptionMs: '转录耗时',
  renderMs: '渲染耗时',
  translationMs: '翻译耗时',
  startedAt: '开始时间',
  finishedAt: '结束时间',
  notice: '处理提示',
  error: '失败原因',
  output: '成片地址',
  srt: '字幕地址',
  translation: '关联译文',
  createdAt: '创建时间',
  stem: '产物名前缀',
  outputStale: '成片已过期',
  needsTranscription: '待重新转录',
  reviewPending: '待恢复校对',
  sourceCaptions: '原始模型分段',
  transcriptionConfig: '实际转录配置',
  width: '宽度',
  height: '高度',
  fps: '帧率',
  titleColor: '标题色',
  titleImage: '标题图片',
  bgImage: '背景图片',
  backgroundColor: '背景色',
  highlightColor: '高亮色',
  captionColor: '字幕色',
  remainingTimeColor: '倒计时颜色',
  showRemainingTime: '显示倒计时',
  waveformType: '波形样式',
  waveform: '波形参数',
  mode: '字幕模式',
  backend: '转录后端',
  modelId: '选择模型',
  language: '音频语言',
  speechStartSec: '语音起点',
  review: '转录后校对',
  translateAfterRender: '渲染后翻译',
  translateLanguage: '目标语言',
  translateBackend: '翻译后端',
  jobConcurrency: '任务并发',
  renderConcurrency: '渲染线程',
  codec: '视频编码',
  crf: '画质 CRF',
  x264Preset: '编码预设',
  audioCodec: '音频编码',
  audioBitrateKbps: '音频码率',
  jpegQuality: '抓帧质量',
  pixelFormat: '像素格式',
  audioSrc: '音频地址',
  durationMs: '音频时长',
  lines: '字幕行',
  playedColor: '已播色',
  unplayedColor: '未播色',
  numberOfBars: '柱数',
  barGap: '柱间距',
  amplitude: '振幅',
  url: '下载地址',
};
const sectionNotes: Record<string, string> = {
  settings: '任务配置快照',
  'settings.waveform': '波形参数',
  props: '视频参数与字幕',
  translation: '关联译文',
  transcriptionConfig: '实际转录参数',
};
/** 同名 key 在不同对象下含义不同的少数情况，例如 translation.language 是目标语言。 */
const pathLabels: Record<string, string> = {
  'translation.language': '译文语言',
  'translation.backend': '译文后端',
  'translation.url': '译文地址',
  'settings.waveform.numberOfBars': '波形柱数',
};
const detailLabel = (path: string, key: string) => {
  const label = (path ? pathLabels[`${path}.${key}`] : undefined) ?? jobKeyLabels[key];
  return label ? `${label}（${key}）` : key;
};
const scalarText = (value: unknown) => JSON.stringify(value) ?? 'null';
const jsonText = (value: unknown) => JSON.stringify(value, null, 2) ?? 'null';
/** 只在 hover 里补充可读信息，行内 value 始终保持原始 JSON 值。 */
function detailHint(job: Job, path: string, key: string, raw: unknown): string | undefined {
  const costLabels: Record<string, string> = {
    transcriptionMs: '转录耗时',
    renderMs: '渲染耗时',
    translationMs: '翻译耗时',
  };
  if (!path && costLabels[key] && typeof raw === 'number')
    return '单位：毫秒；效率比值 = 音频时长 / 机器耗时，RTF 为其倒数 · ' +
      durationTooltip(job, raw, costLabels[key]);
  if (key === 'durationMs' && typeof raw === 'number')
    return `单位：毫秒；音频时长 ${formatDuration(raw)}（归一化后的音频）；效率比值 = 音频时长 / 机器耗时`;
  if (
    typeof raw === 'number' &&
    ['progress', 'speechStartSec', 'audioBitrateKbps'].includes(key)
  )
    return { progress: '单位：%', speechStartSec: '单位：秒', audioBitrateKbps: '单位：kbps' }[key];
  if (['createdAt', 'startedAt', 'finishedAt'].includes(key) && typeof raw === 'string')
    return '本地时间：' + createdAtLabel(raw);
  if (key === 'status' && typeof raw === 'string')
    return '状态名称：' + (jobLabels[raw as Job['status']] ?? raw);
  if (key === 'translateLanguage' && typeof raw === 'string')
    return '目标语言：' + translationLanguageLabel(raw);
  if (key === 'translateBackend' && typeof raw === 'string')
    return '翻译后端：' + (translationBackends.find((item) => item.id === raw)?.label ?? raw);
  if (key === 'output' && typeof raw === 'string') return '成片文件：' + videoFileName(job);
  if (key === 'srt' && typeof raw === 'string') return '字幕文件：' + srtFileName(job);
  return undefined;
}
/** 详情弹窗数据：按落盘 JSON 的对象路径派生分组，key 带中文注释、value 为原始 JSON 值。 */
export function jobDetailSections(job: Job): JobDetailSection[] {
  const sections: JobDetailSection[] = [];
  const queue: { path: string; value: Record<string, unknown> }[] = [
    { path: '', value: job as unknown as Record<string, unknown> },
  ];
  while (queue.length) {
    const { path, value } = queue.shift()!;
    const rows: JobDetailRow[] = Object.entries(value).flatMap(([key, raw]) => {
      // JSON 落盘会丢掉 undefined，弹窗也不展示。
      if (raw === undefined) return [];
      const hint = detailHint(job, path, key, raw);
      const base = { key, label: detailLabel(path, key), ...(hint ? { hint } : {}) };
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const object = raw as Record<string, unknown>;
        queue.push({ path: path ? `${path}.${key}` : key, value: object });
        return [
          {
            ...base,
            value: `对象 · ${Object.keys(object).length} 个字段`,
            json: jsonText(object),
          },
        ];
      }
      if (Array.isArray(raw))
        return [{ ...base, value: `数组 · ${raw.length} 项`, json: jsonText(raw) }];
      return [{ ...base, value: scalarText(raw) }];
    });
    sections.push({
      path: path || 'job',
      title: path ? `${path}${sectionNotes[path] ? ' · ' + sectionNotes[path] : ''}` : 'job · 任务',
      rows,
    });
  }
  return sections;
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
/** 字符数按 Unicode 码点计算，连续空白按一个空格计，避免换行符影响字数判断。 */
export function captionLength(text: string) {
  return [...text.replace(/\s+/g, ' ').trim()].length;
}
export type CaptionProblemOptions = {
  /** 关闭「时间轴不重叠」时跳过顺序/重叠校验，但仍检查是否超出音频时长。 */
  noOverlap?: boolean;
  /** 开启「每行字数限制」后校验每行字符数上限。 */
  maxChars?: number;
};
/** 编辑区字幕的可读校验提示，空文字、字数与越界/重叠时间分别说明。 */
export function captionProblem(
  lines: Caption[],
  durationMs: number,
  options: CaptionProblemOptions = {},
) {
  const parsed = captionDraftSchema.array().safeParse(lines);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path[0];
    const index = typeof path === 'number' ? path + 1 : 1;
    return `第 ${index} 行字幕要填写文字，且结束时间必须晚于开始时间。`;
  }
  if (options.maxChars && Number.isFinite(options.maxChars) && options.maxChars >= 1) {
    const index = parsed.data.findIndex((line) => captionLength(line.text) > options.maxChars!);
    if (index >= 0) return `第 ${index + 1} 行超出每行 ${options.maxChars} 字限制，请拆分或调整限制。`;
  }
  const timelineProblem = (index: number) =>
    `第 ${index + 1} 行字幕时间必须按顺序排列、不重叠且不超过音频时长`;
  const beyond = parsed.data.findIndex((line) => line.endMs > durationMs + 50);
  if (beyond >= 0) return timelineProblem(beyond);
  if (options.noOverlap === false) return '';
  let previousEnd = 0;
  const overlap = parsed.data.findIndex((line) => {
    const bad = line.startMs < previousEnd - 1;
    previousEnd = line.endMs;
    return bad;
  });
  if (overlap >= 0) return timelineProblem(overlap);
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
/**
 * 服务端保存的转录参数已偏离现有字幕的配置，而编辑区把它们改回去了但还没保存。
 * 此时放弃草稿，任务会继续按已保存参数处理，开始任务时可能重新转录。
 */
export function hasUnsavedAsrRestore(job: Job, settings: FormSettings, dirty: boolean) {
  if (!dirty || !job.props || !job.transcriptionConfig) return false;
  return hasAsrChanges(job, job.settings) && !hasAsrChanges(job, settings);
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
