import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readFile, writeFile, rename } from 'node:fs/promises';
import {
  CAPTION_TEXT_MAX,
  formSchema,
  videoPropsDraftSchema,
  captionDraftSchema,
  type FormSettings,
  type VideoProps,
  type Caption,
} from '../src/schema';
import { toSrt, validateTimeline } from '../src/caption-utils';
import { overlongCaptionLines, preserveAsrDraftCaptions } from '../src/asr-captions';
import {
  isTranslationLanguage,
  translationLanguageLabel,
  type TranslationBackend,
  type TranslationLanguage,
} from '../src/translation-languages';
import { applyTranslations, getTranslator } from './translate';
import { getAsset, safeOutputName } from './assets';
import { isKnownImageUrl } from './presets';
import { normalizeAudio, trimForAsr } from './audio';
import { selectAdapter, cpuAdapter } from './asr/router';
import { gpuGate } from './asr/serial-gate';
import { getModel, isModelInstalled } from './models/manager';
import { renderVideo, encodingOptionsFrom } from './render';
import { DATA, UPLOADS, OUT, API_ORIGIN } from './paths';
import { logError } from './error-log';
export type JobStatus =
  | 'pending'
  | 'normalizing'
  | 'transcribing'
  | 'ready'
  | 'awaiting-review'
  | 'render-pending'
  | 'rendering'
  | 'translating'
  | 'done'
  | 'error'
  | 'cancelled';
export type JobTranslation = {
  language: string;
  url: string;
  backend?: TranslationBackend;
  createdAt: string;
};
export type Job = {
  id: string;
  assetId: string;
  name: string;
  title: string;
  status: JobStatus;
  progress: number;
  stage: string;
  settings: FormSettings;
  props?: VideoProps;
  backendUsed?: string;
  modelUsed?: string;
  transcriptionMs?: number;
  renderMs?: number;
  /** 最近一次为该任务生成译文字幕的机器耗时；手动、批量与渲染后调度翻译共用。 */
  translationMs?: number;
  startedAt?: string;
  finishedAt?: string;
  notice?: string;
  error?: string;
  output?: string;
  srt?: string;
  /** 一个任务只关联最新生成的一份译文字幕，不区分翻译后端。 */
  translation?: JobTranslation;
  createdAt: string;
  stem: string;
  outputStale?: boolean;
  /** 由 settings / transcriptionConfig / props 派生的镜像值，任何写入路径都会重算。 */
  needsTranscription?: boolean;
  /** 待校对任务被取消：重试 / 批量开始时回到 awaiting-review，而不是跳过人工校对直接渲染。 */
  reviewPending?: boolean;
  sourceCaptions?: Caption[];
  transcriptionConfig?: TranscriptionConfig;
};
type TranscriptionConfig = Pick<FormSettings, 'backend' | 'modelId' | 'language' | 'speechStartSec'>;
const transcriptionKeys = ['backend', 'modelId', 'language', 'speechStartSec'] as const;
const runningStatuses: JobStatus[] = [
  'pending',
  'normalizing',
  'transcribing',
  'render-pending',
  'rendering',
  'translating',
];
/** 计算槽硬上限，与 formSchema.jobConcurrency.max(2) 一致。 */
const MAX_COMPUTE_SLOTS = 2;
/** 在线翻译是 I/O 型阶段，不占计算槽，只限制同时发出的请求数。 */
const TRANSLATION_SLOTS = 2;
type Admission = {
  job: Job;
  signal: AbortSignal;
  release: () => void;
  fail: () => void;
  /** 同一任务已开工后的后续阶段（渲染、GPU 等锁后恢复），优先于新任务的转录准入。 */
  priority: boolean;
};
/** 一个计算阶段当前是否持有计算槽；等待 GPU 令牌时会临时归还。 */
type StageSlot = { held: boolean };
/** 渲染完成前可临时调整渲染后翻译动作；与 web/ui-state.ts canSetTranslation 一致。 */
const postRenderStatuses: JobStatus[] = [
  'pending',
  'normalizing',
  'transcribing',
  'ready',
  'awaiting-review',
  'render-pending',
  'rendering',
];
function getTranscriptionConfig(settings: FormSettings): TranscriptionConfig {
  return {
    backend: settings.backend,
    modelId: settings.modelId,
    language: settings.language,
    speechStartSec: settings.speechStartSec,
  };
}
function asrConfigChanged(config: TranscriptionConfig, settings: FormSettings) {
  return transcriptionKeys.some((key) => settings[key] !== config[key]);
}
/** 与 web/ui-state.ts hasAsrChanges 同源：当前设置是否已偏离产生现有字幕的转录配置。 */
function needsTranscription(job: Job) {
  return (
    !job.props ||
    asrConfigChanged(job.transcriptionConfig ?? getTranscriptionConfig(job.settings), job.settings)
  );
}
/** 待校对的阶段说明：超长行与空结果都从现有字幕推导，取消后恢复时沿用同一套文案。 */
function reviewStage(lines: Caption[]) {
  const overlong = overlongCaptionLines(lines);
  return {
    forced: overlong.length > 0,
    stage: overlong.length
      ? `等待人工校对：第 ${overlong.join('、')} 段转录文字超过单行 ${CAPTION_TEXT_MAX} 字，请拆分后再渲染`
      : lines.length
        ? '等待人工校对'
        : '未识别到语音，请校对或检查模型 / 语言',
  };
}
/** 去掉只影响转录的四项，用于判断成片内容是否真的需要重新渲染。 */
function contentSettings(settings: FormSettings) {
  const rest: Partial<FormSettings> = { ...settings };
  for (const key of transcriptionKeys) delete rest[key];
  return rest;
}
/** 译文产物只允许写回 job 已关联的 /outputs/*.srt，防止任意路径写入。 */
function translationOutputFile(url: string) {
  if (!url.startsWith('/outputs/')) throw new Error('译文字幕地址不合法');
  const name = decodeURIComponent(url.slice('/outputs/'.length)).split('/').at(-1) ?? '';
  if (!name || name.includes('..') || !/\.srt$/i.test(name))
    throw new Error('译文字幕文件名不合法');
  return name;
}
function validateSettings(settings: FormSettings) {
  for (const key of ['bgImage', 'titleImage'] as const) {
    if (settings[key] && !isKnownImageUrl(settings[key]))
      throw new Error((key === 'bgImage' ? '背景图片' : '标题图片') + '必须先通过本机上传');
  }
  if (settings.modelId.endsWith('.en') && !['en', 'auto'].includes(settings.language))
    throw new Error('当前 .en 模型只支持英语，请选择多语言模型');
}
const queueServices = {
  getTranslator,
  getAsset,
  safeOutputName,
  normalizeAudio,
  trimForAsr,
  selectAdapter,
  renderVideo,
  writeFile,
  readFile,
  rename,
};
export class BatchQueue extends EventEmitter {
  private services: typeof queueServices;
  constructor(overrides: Partial<typeof queueServices> = {}) {
    super();
    this.services = { ...queueServices, ...overrides };
  }
  jobs: Job[] = [];
  /** 只统计真正在执行 CPU/GPU 阶段的槽位；等待 GPU 令牌与在线翻译不占槽。 */
  private running = 0;
  private slotWaiters: Admission[] = [];
  private ioRunning = 0;
  private ioWaiters: Admission[] = [];
  private active = new Set<string>();
  private controllers = new Map<string, AbortController>();
  private writes = Promise.resolve();
  private translating = new Set<string>();
  private persistTimer?: ReturnType<typeof setTimeout>;
  async load() {
    try {
      this.jobs = JSON.parse(await this.services.readFile(path.join(DATA, 'jobs.json'), 'utf8'));
      for (const job of this.jobs) {
        job.settings = formSchema.parse(job.settings);
        // 旧版按「语言 + 后端」保留多份译文；升级后以最新生成的一份为准。
        const legacy = job as Job & { translations?: JobTranslation[] };
        if (!job.translation && Array.isArray(legacy.translations)) {
          const latest = [...legacy.translations]
            .filter((item) => item && typeof item.url === 'string')
            .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))
            .at(-1);
          if (latest) job.translation = latest;
          delete legacy.translations;
        }
        if (job.props) {
          // 存量任务字幕按旧上限生成：放宽 lines 的单行上限，其余渲染契约照旧；不改写存量数据。
          job.props = videoPropsDraftSchema.parse(job.props);
          job.transcriptionConfig ??= getTranscriptionConfig(job.settings);
        }
        if (
          [
            'pending',
            'normalizing',
            'transcribing',
            'render-pending',
            'rendering',
            'translating',
          ].includes(job.status)
        ) {
          job.status = 'error';
          job.stage = '服务重启，任务已中断';
          job.error = '可点击重试继续处理';
        }
        // 旧队列里可能残留历史标记，载入时按当前设置重新派生。
        job.needsTranscription = needsTranscription(job);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  private emitChange() {
    this.emit('change', this.jobs);
    if (!this.persistTimer)
      this.persistTimer = setTimeout(() => {
        this.persistTimer = undefined;
        const json = JSON.stringify(this.jobs, null, 2);
        this.writes = this.writes
          .then(async () => {
            const temp = path.join(DATA, 'jobs.tmp');
            await this.services.writeFile(temp, json);
            await this.services.rename(temp, path.join(DATA, 'jobs.json'));
          })
          .catch((e) => {
            console.error('队列保存失败', e);
            logError('persist:jobs', e);
          });
      }, 250);
  }
  private update(job: Job, patch: Partial<Job>) {
    Object.assign(job, patch);
    job.needsTranscription = needsTranscription(job);
    this.emitChange();
  }
  submit(input: { files: { assetId: string; title?: string }[]; settings: unknown }) {
    const settings = formSchema.parse(input.settings);
    validateSettings(settings);
    if (!input.files.length) throw new Error('每批至少需包含 1 个音频');
    const prepared = input.files.map((file) => ({
      file,
      asset: this.services.getAsset(file.assetId, 'audio'),
    }));
    const newJobs: Job[] = prepared.map(({ file, asset }) => {
      const id = randomUUID();
      return {
        id,
        assetId: asset.id,
        name: asset.name,
        title: file.title ?? settings.title,
        status: 'pending' as const,
        progress: 0,
        stage: '等待处理',
        settings: { ...settings },
        createdAt: new Date().toISOString(),
        stem: this.services.safeOutputName(asset.name) + '-' + id.slice(0, 8),
      };
    });
    for (const job of newJobs) job.needsTranscription = needsTranscription(job);
    this.jobs.push(...newJobs);
    this.emitChange();
    this.pump();
    return newJobs;
  }
  approve(id: string, rawLines: unknown) {
    const job = this.get(id);
    if (job.status !== 'awaiting-review' || !job.props) throw new Error('任务当前不在校对阶段');
    // 人工校对可越界：【每行字数限制】只在前端作为可选工具，服务端不再按字数拒绝。
    const parsed = captionDraftSchema.array().parse(rawLines);
    const lines = validateTimeline(parsed, job.props.durationMs);
    this.update(job, {
      props: { ...job.props, lines },
      status: 'render-pending',
      stage: '校对已确认，等待渲染',
      progress: 40,
      notice: undefined,
    });
    this.pump();
    return job;
  }

  /** Saves a translated SRT only: job.props.lines and the rendered video stay untouched. */
  private async writeTranslation(
    job: Job,
    language: TranslationLanguage,
    backend: TranslationBackend,
    onRatio?: (ratio: number) => void,
  ) {
    const translationStart = Date.now();
    const lines = job.props!.lines;
    const translated = applyTranslations(
      lines,
      await this.services.getTranslator(backend).translate(
        lines.map((line) => line.text),
        language,
        onRatio,
      ),
      job.props!.durationMs,
    );
    // 后端仍参与文件名，避免重新生成时覆盖同一任务的上一份关联译文；旧文件退出时按引用清理。
    const file = `${job.stem}.${language}.${backend}.srt`;
    await this.services.writeFile(path.join(OUT, file), toSrt(translated), 'utf8');
    const url = '/outputs/' + encodeURIComponent(file);
    const entry: JobTranslation = { language, url, backend, createdAt: new Date().toISOString() };
    this.update(job, { translation: entry, translationMs: Date.now() - translationStart });
    return { language, url, backend };
  }
  /**
   * 手动生成或人工保存译文都已产出 job 关联译文产物：编排里的翻译子任务视为完成并跳过。
   * execute() 在渲染结束后才读取这个开关，因此只动 settings，不改 Job.status。
   */
  private skipScheduledTranslation(job: Job) {
    if (!job.settings.translateAfterRender) return;
    this.update(job, { settings: { ...job.settings, translateAfterRender: false } });
  }
  /**
   * 人工校对译文落盘：只覆盖 job 已关联的译文 SRT，不改 job.props、成片与 Job.status。
   * 与暂存草稿无关，前端只在「保存字幕」/「保存并渲染」时调用。
   */
  async saveTranslation(id: string, rawLines: unknown) {
    const job = this.get(id);
    // 编排翻译正在写同一份文件时拒绝人工落盘，避免刚保存的译文被随后覆盖。
    if (this.translating.has(job.id)) throw new Error('该任务的译文正在生成，请稍候再保存');
    if (!job.translation?.url || !job.props)
      throw new Error('任务还没有关联译文字幕，无法保存译文');
    const lines = validateTimeline(captionDraftSchema.array().parse(rawLines), job.props.durationMs);
    await this.services.writeFile(
      path.join(OUT, translationOutputFile(job.translation.url)),
      toSrt(lines),
      'utf8',
    );
    this.skipScheduledTranslation(job);
    return job;
  }
  /** 手动翻译是独立任务：不改 Job 状态、不进 pump()，只用 translating 集合防重复点击。 */
  async translate(
    id: string,
    language: string,
    backend: TranslationBackend = 'deepl',
    onRatio?: (ratio: number) => void,
  ) {
    if (!isTranslationLanguage(language)) throw new Error('不支持的目标语言：' + language);
    const job = this.get(id);
    if (!job.props?.lines.length) throw new Error('任务还没有字幕，转录完成后才能翻译');
    if (this.translating.has(id)) throw new Error('该任务的译文正在生成，请稍候');
    this.translating.add(id);
    try {
      const result = await this.writeTranslation(job, language, backend, onRatio);
      this.skipScheduledTranslation(job);
      return result;
    } finally {
      this.translating.delete(id);
    }
  }
  /** 渲染完成后的调度步骤：运行在 execute 内，但走 I/O 准入池，不占 pump 计算槽。 */
  private async runScheduledTranslation(job: Job, signal: AbortSignal) {
    if (!job.props?.lines.length) return;
    if (this.translating.has(job.id)) throw new Error('该任务的译文正在生成，请稍候');
    this.translating.add(job.id);
    try {
      await this.writeTranslation(
        job,
        job.settings.translateLanguage,
        job.settings.translateBackend,
      );
      signal.throwIfAborted();
    } finally {
      this.translating.delete(job.id);
    }
  }
  /** 批量翻译逐个生成，单个任务失败不影响其余任务；新译文始终是任务唯一关联的译文。 */
  async translateMany(
    ids: string[],
    language: string,
    backend: TranslationBackend = 'deepl',
    onProgress?: (done: number, label?: string) => void,
  ) {
    if (!isTranslationLanguage(language)) throw new Error('不支持的目标语言：' + language);
    const results: {
      id: string;
      language: string;
      url: string;
      backend: TranslationBackend;
    }[] = [];
    const errors: { id: string; error: string }[] = [];
    for (const [index, id] of ids.entries()) {
      // done 即已处理完的任务数（含失败任务），单项失败不中断整批。
      onProgress?.(index, `正在翻译第 ${index + 1}/${ids.length} 个任务`);
      try {
        // 翻译后端按批次回报比例，映射到当前这一项的区间，进度条在单项内也会推进。
        results.push({
          id,
          ...(await this.translate(id, language, backend, (ratio) =>
            onProgress?.(index + Math.max(0, Math.min(1, ratio))),
          )),
        });
      } catch (e) {
        logError('translate-batch', e, { id, language, backend });
        errors.push({ id, error: e instanceof Error ? e.message : String(e) });
      }
    }
    onProgress?.(ids.length, '正在整理翻译结果');
    return { results, errors };
  }

  originalSegments(id: string) {
    const job = this.get(id);
    if (
      this.active.has(id) ||
      !['done', 'ready', 'awaiting-review', 'error', 'cancelled'].includes(job.status) ||
      !job.props
    )
      throw new Error('任务处理结束后才能恢复原始分段');
    if (!job.sourceCaptions)
      throw new Error(
        '旧任务没有保留原始模型分段，需要重新转录才能获取，不能从切过的字幕反推准确时间',
      );
    return {
      lines: preserveAsrDraftCaptions(job.sourceCaptions, job.props.durationMs),
      notice: '仅恢复为草稿，未保存；将替换当前文字校对，请确认后再保存。',
    };
  }
  edit(
    id: string,
    input: { settings: unknown; lines?: unknown; render?: boolean; retranscribe?: boolean },
  ) {
    const job = this.get(id);
    // 取消后旧 execute() 还在收尾时，active 尚未清除：已中止的旧执行可以安全重启，
    // pump() 的 catch/finally 会跳过过期状态并接着启动新一轮。
    if (
      (this.active.has(id) && !this.controllers.get(id)?.signal.aborted) ||
      !['done', 'ready', 'awaiting-review', 'error', 'cancelled'].includes(job.status)
    )
      throw new Error('任务正在处理，请等结束或取消后再编辑');
    const settings = formSchema.parse(input.settings);
    validateSettings(settings);
    const config = job.transcriptionConfig ?? getTranscriptionConfig(job.settings);
    const changed = asrConfigChanged(config, settings);
    if (job.props && settings.speechStartSec * 1000 >= job.props.durationMs)
      throw new Error('语音起点不能超出音频时长');
    if (input.render && changed && !input.retranscribe)
      throw new Error('后端、模型、语言或语音起点已改变，请选择重新转录');
    if (input.render && !job.props && !input.retranscribe)
      throw new Error('该任务还没有字幕，请先重新转录');
    const lines = job.props
      ? validateTimeline(
          captionDraftSchema.array().parse(input.lines ?? job.props.lines),
          job.props.durationMs,
        )
      : undefined;
    const props = job.props
      ? videoPropsDraftSchema.parse({ ...job.props, ...settings, title: settings.title, lines })
      : undefined;
    // 成片是否过期只看会影响渲染内容的改动；转录参数变化由派生的 needsTranscription 表达。
    // 误改转录参数再改回来属于纯往返，不应把成片标为「旧版」或退回待渲染。
    const contentChanged =
      JSON.stringify(contentSettings(settings)) !== JSON.stringify(contentSettings(job.settings)) ||
      JSON.stringify(props) !== JSON.stringify(job.props);
    const patch: Partial<Job> = {
      settings,
      title: settings.title,
      props,
      transcriptionConfig: config,
      outputStale: job.outputStale || (Boolean(job.output) && contentChanged),
      status: props ? (contentChanged ? 'ready' : job.status) : 'error',
      stage: props
        ? contentChanged
          ? '修改已保存，等待重新渲染'
          : job.stage
        : '修改已保存，请重新转录',
      error: undefined,
      progress: props ? (contentChanged ? 40 : job.progress) : 0,
    };
    if (input.render) {
      const transcribe = input.retranscribe || !props;
      Object.assign(patch, {
        props: transcribe ? undefined : props,
        status: transcribe ? 'pending' : 'render-pending',
        stage: transcribe ? '等待重新转录' : '等待重新渲染',
        progress: transcribe ? 0 : 40,
        stem: this.services.safeOutputName(job.name) + '-' + randomUUID().slice(0, 8),
        finishedAt: undefined,
        renderMs: undefined,
        // 明确要求渲染（含重新转录）即视为确认，不再保留「恢复待校对」标记。
        reviewPending: undefined,
        ...(transcribe ? { transcriptionMs: undefined, modelUsed: undefined } : {}),
      });
    }
    this.update(job, patch);
    if (input.render) this.pump();
    return job;
  }
  /** 转录完成前调整是否等待人工校对；execute 在写入 props 后读取最新的 settings.review。 */
  setReview(id: string, review: boolean) {
    const job = this.get(id);
    if (!['pending', 'normalizing', 'transcribing'].includes(job.status))
      throw new Error('只有转录完成前可以调整是否等待校对');
    if (job.settings.review === review) return job;
    this.update(job, { settings: { ...job.settings, review } });
    return job;
  }
  /** 渲染完成前临时调整本任务的渲染后翻译动作；execute 在渲染结束后读取最新的 settings。 */
  setTranslateAfterRender(id: string, enabled: boolean) {
    const job = this.get(id);
    if (!postRenderStatuses.includes(job.status))
      throw new Error('只有渲染完成前可以调整是否需翻译');
    if (job.settings.translateAfterRender === enabled) return job;
    this.update(job, { settings: { ...job.settings, translateAfterRender: enabled } });
    return job;
  }
  retry(id: string) {
    const job = this.get(id);
    // 待校对任务取消后恢复校对态：不论待校对来自「需校对」开关还是超长行强制，
    // 都不能让一次取消 / 开始把未经人工确认的字幕推去渲染。
    if (job.reviewPending && job.props && !needsTranscription(job)) {
      this.update(job, {
        status: 'awaiting-review',
        stage: reviewStage(job.props.lines).stage,
        progress: 40,
        finishedAt: undefined,
        reviewPending: undefined,
      });
      return job;
    }
    return this.edit(id, {
      settings: { ...job.settings, title: job.title },
      render: true,
      retranscribe: needsTranscription(job),
    });
  }
  cancel(id: string) {
    const job = this.get(id);
    if (['done', 'error', 'cancelled'].includes(job.status)) return job;
    this.controllers.get(id)?.abort();
    this.update(job, {
      status: 'cancelled',
      stage: '已取消',
      finishedAt: new Date().toISOString(),
      // 只在待校对态取消时留下标记；其它阶段取消会清掉历史标记。
      reviewPending: job.status === 'awaiting-review' ? true : undefined,
    });
    this.pump();
    return job;
  }
  /** 批量任务调度：ids 省略时作用于全部任务；单个任务失败不影响其余任务。 */
  batchAction(action: 'cancel' | 'start' | 'delete', ids?: string[]) {
    const errors: { id: string; error: string }[] = [];
    const targets: Job[] = [];
    // 同一 id 只处理一次：删除后再次命中会误报「任务不存在」，并让前端保留已删任务。
    for (const id of new Set(ids ?? this.jobs.map((job) => job.id))) {
      try {
        targets.push(this.get(id));
      } catch (e) {
        // 删除是幂等的：任务已被其它标签页删掉时不算失败，前端会把该 id 从本地列表剔除。
        if (action === 'delete' && e instanceof Error && e.message === '任务不存在') continue;
        errors.push({ id, error: e instanceof Error ? e.message : String(e) });
      }
    }
    let changed = 0;
    for (const job of targets) {
      try {
        if (action === 'cancel') {
          if (
            runningStatuses.includes(job.status) ||
            ['ready', 'awaiting-review'].includes(job.status)
          ) {
            this.cancel(job.id);
            changed++;
          }
        } else if (action === 'start') {
          if (runningStatuses.includes(job.status) || job.status === 'done') continue;
          if (job.status === 'awaiting-review' && job.props) this.approve(job.id, job.props.lines);
          else this.retry(job.id);
          changed++;
        } else {
          this.remove(job.id);
          changed++;
        }
      } catch (e) {
        logError('job-action', e, { id: job.id, action });
        errors.push({ id: job.id, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return { changed, errors };
  }
  /** 删除任务记录：先中止进行中的计算，再移出队列并落盘；产物文件由清理脚本按引用回收。 */
  remove(id: string) {
    const job = this.get(id);
    this.controllers.get(id)?.abort();
    this.jobs.splice(this.jobs.indexOf(job), 1);
    this.emitChange();
    return job;
  }
  get(id: string) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) throw new Error('任务不存在');
    return job;
  }
  /** 通用准入等待：取消时把自己从队列摘除，不占已发放的额度。 */
  private enqueue(waiters: Admission[], job: Job, signal: AbortSignal, priority = false) {
    signal.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
      const entry: Admission = { job, signal, release: () => {}, fail: () => {}, priority };
      const cleanup = () => {
        const index = waiters.indexOf(entry);
        if (index >= 0) waiters.splice(index, 1);
        signal.removeEventListener('abort', entry.fail);
      };
      entry.release = () => {
        cleanup();
        resolve();
      };
      entry.fail = () => {
        cleanup();
        reject(signal.reason ?? new Error('已取消'));
      };
      signal.addEventListener('abort', entry.fail, { once: true });
      waiters.push(entry);
    });
  }
  private canGrantSlot(job: Job) {
    return this.running < MAX_COMPUTE_SLOTS && this.running < job.settings.jobConcurrency;
  }
  private grantSlots() {
    // 大批量提交时所有新任务的转录等待者会一次性入队，若纯 FIFO，转录已完成任务的
    // 渲染要等整批转录跑完才拿到槽；CPU-only 机器上转录很慢，看起来就是卡在转录 40%。
    // 先按入队顺序发放后续阶段，再发放新任务的转录，让每个任务尽快走完整个流水线。
    const waiting = [...this.slotWaiters];
    const ordered = [
      ...waiting.filter((entry) => entry.priority),
      ...waiting.filter((entry) => !entry.priority),
    ];
    for (const entry of ordered) {
      if (this.running >= MAX_COMPUTE_SLOTS) break;
      if (this.running >= entry.job.settings.jobConcurrency) continue;
      this.running++;
      entry.release();
    }
  }
  private releaseSlot() {
    this.running--;
    this.grantSlots();
  }
  private async acquireSlot(job: Job, signal: AbortSignal, priority = false) {
    signal.throwIfAborted();
    if (this.canGrantSlot(job)) {
      this.running++;
      return;
    }
    // 大批量排队不逐条 update()，避免 SSE 全量快照风暴；状态仍由 status/progress 表达。
    await this.enqueue(this.slotWaiters, job, signal, priority);
    try {
      signal.throwIfAborted();
    } catch (e) {
      // grantSlots() 已为这个等待者加了额度，取消后必须归还。
      this.releaseSlot();
      throw e;
    }
  }
  /** 计算阶段：只有真正在执行 CPU/GPU 工作时才持槽。 */
  private async runStage<T>(
    job: Job,
    signal: AbortSignal,
    run: (slot: StageSlot) => Promise<T>,
    priority = false,
  ): Promise<T> {
    await this.acquireSlot(job, signal, priority);
    const slot: StageSlot = { held: true };
    try {
      return await run(slot);
    } finally {
      if (slot.held) {
        slot.held = false;
        this.releaseSlot();
      }
    }
  }
  private releaseStageSlot(slot: StageSlot) {
    if (!slot.held) return;
    slot.held = false;
    this.releaseSlot();
  }
  private async reacquireStageSlot(job: Job, signal: AbortSignal, slot: StageSlot) {
    if (slot.held) return;
    // 等锁期间归还过槽，恢复时同样按后续阶段优先，避免被新任务的转录插队。
    await this.acquireSlot(job, signal, true);
    slot.held = true;
  }
  private grantTranslationSlots() {
    for (const entry of [...this.ioWaiters]) {
      if (this.ioRunning >= TRANSLATION_SLOTS) break;
      this.ioRunning++;
      entry.release();
    }
  }
  private releaseTranslationSlot() {
    this.ioRunning--;
    this.grantTranslationSlots();
  }
  /** 在线翻译等 I/O 阶段：不占计算槽，只受独立准入池限流。 */
  private async runTranslationStage<T>(job: Job, signal: AbortSignal, run: () => Promise<T>) {
    signal.throwIfAborted();
    if (this.ioRunning >= TRANSLATION_SLOTS) {
      await this.enqueue(this.ioWaiters, job, signal);
      try {
        signal.throwIfAborted();
      } catch (e) {
        this.releaseTranslationSlot();
        throw e;
      }
    } else this.ioRunning++;
    try {
      return await run();
    } finally {
      this.releaseTranslationSlot();
    }
  }
  private pump() {
    for (const job of this.jobs) {
      if (!['pending', 'render-pending'].includes(job.status) || this.active.has(job.id)) continue;
      this.active.add(job.id);
      const controller = new AbortController();
      this.controllers.set(job.id, controller);
      void this.execute(job, controller.signal)
        .catch((e) => {
          // 取消后立刻重启时状态已不是 cancelled：旧执行的收尾不能把它打回取消态。
          // 已删除的任务仍需走一次 update() 推送队列快照，只是不再写回队列。
          if (controller.signal.aborted && this.jobs.includes(job) && job.status !== 'cancelled')
            return;
          if (controller.signal.aborted) {
            this.update(job, {
              status: 'cancelled',
              stage: '已取消',
              finishedAt: new Date().toISOString(),
            });
          } else {
            logError('job', e, { id: job.id, name: job.name, stage: job.stage });
            this.update(job, {
              status: 'error',
              stage: '处理失败',
              error: e instanceof Error ? e.message : String(e),
              finishedAt: new Date().toISOString(),
            });
          }
        })
        .finally(() => {
          this.active.delete(job.id);
          this.controllers.delete(job.id);
          this.pump();
        });
    }
    this.grantSlots();
  }
  private async execute(job: Job, signal: AbortSignal) {
    this.update(job, {
      startedAt: job.startedAt ?? new Date().toISOString(),
      finishedAt: undefined,
    });
    if (!job.props) {
      await this.runStage(job, signal, (slot) => this.transcribeStage(job, signal, slot));
      // 转录结果超长不终止任务：保留原始稿并强制进入待校对，由人工拆分后再渲染。
      const { forced, stage } = reviewStage(job.props!.lines);
      if (forced || job.settings.review) {
        this.update(job, {
          status: 'awaiting-review',
          stage,
          ...(forced ? { notice: stage } : {}),
        });
        return;
      }
      // 转录已经结束，等渲染槽期间不能再显示「转录中 40%」。
      this.update(job, { status: 'render-pending', stage: '字幕已就绪，等待渲染' });
    }
    const renderMs = await this.runStage(job, signal, () => this.renderStage(job, signal), true);
    signal.throwIfAborted();
    // 渲染完成后才读取开关：渲染期间通过任务行「需翻译」的临时修改在这里生效。
    const translate = job.settings.translateAfterRender;
    this.update(job, {
      status: translate ? 'translating' : 'done',
      stage: translate
        ? `正在生成${translationLanguageLabel(job.settings.translateLanguage)}译文字幕`
        : '已完成',
      progress: translate ? 99 : 100,
      output: '/outputs/' + encodeURIComponent(job.stem + '.mp4'),
      outputStale: false,
      renderMs,
      finishedAt: new Date().toISOString(),
    });
    if (!translate) return;
    try {
      await this.runTranslationStage(job, signal, () => this.runScheduledTranslation(job, signal));
      signal.throwIfAborted();
    } catch (e) {
      if (signal.aborted) throw e;
      // 成片已经完成：翻译失败只记录提示，不把任务打回失败态。
      logError('auto-translate', e, { id: job.id, name: job.name });
      this.update(job, {
        notice: '渲染已完成，自动翻译失败：' + (e instanceof Error ? e.message : String(e)),
      });
    }
    this.update(job, {
      status: 'done',
      stage: '已完成',
      progress: 100,
      finishedAt: new Date().toISOString(),
    });
  }
  /** 归一化 → 转录 → 写 props；GPU 转录等待串行锁时不占计算槽。 */
  private async transcribeStage(job: Job, signal: AbortSignal, slot: StageSlot) {
    this.update(job, {
      status: 'normalizing',
      stage: '音频归一化（16kHz / 单声道）',
      progress: 2,
    });
    const asset = this.services.getAsset(job.assetId, 'audio');
    const normalized = await this.services.normalizeAudio(
      path.join(UPLOADS, asset.filename),
      job.id,
      signal,
    );
    if (job.settings.speechStartSec * 1000 >= normalized.durationMs)
      throw new Error('语音起点不能超出音频时长');
    const asrPath = await this.services.trimForAsr(
      normalized.path,
      job.id,
      job.settings.speechStartSec,
      signal,
    );
    const req = {
      audioPath: asrPath,
      durationMs: normalized.durationMs,
      speechStartSec: job.settings.speechStartSec,
      language: job.settings.language,
      modelId: job.settings.modelId,
      backend: job.settings.backend,
      signal,
      onProgress: (p: number) => this.update(job, { progress: Math.round(5 + p * 30) }),
    };
    let selection = await this.services.selectAdapter(req);
    signal.throwIfAborted();
    const transcriptionStart = Date.now();
    this.update(job, {
      status: 'transcribing',
      stage: '离线语音转录（首次会安装 CPU 引擎）',
      progress: 5,
      backendUsed: selection.adapter.id,
      modelUsed: selection.modelId,
      notice: selection.notice,
    });
    let captions: Caption[];
    try {
      if (selection.adapter.id === 'faster-whisper') {
        // 等待 GPU 令牌是纯排队：先归还计算槽，让其它任务的 CPU 阶段先跑。
        this.update(job, { stage: '等待 GPU 转录空闲' });
        this.releaseStageSlot(slot);
        let unlock: (() => void) | undefined;
        try {
          unlock = await gpuGate.lock(signal);
          await this.reacquireStageSlot(job, signal, slot);
          this.update(job, { stage: '离线语音转录（GPU 批处理）' });
          captions = await selection.adapter.transcribe({ ...req, modelId: selection.modelId });
        } finally {
          unlock?.();
        }
      } else
        captions = await selection.adapter.transcribe({ ...req, modelId: selection.modelId });
    } catch (e) {
      if (
        signal.aborted ||
        job.settings.backend !== 'auto' ||
        selection.adapter.id !== 'faster-whisper'
      )
        throw e;
      const cpuModel = getModel(getModel(job.settings.modelId).cpuModelId);
      if (!(await isModelInstalled(cpuModel)))
        throw new Error('GPU 失败且回退 CPU 模型未安装：' + String(e));
      logError('gpu-fallback', e, { id: job.id, name: job.name });
      selection = { adapter: cpuAdapter, modelId: cpuModel.id };
      this.update(job, {
        backendUsed: 'whisper-cpp',
        modelUsed: cpuModel.id,
        notice: 'GPU 转录失败，已回退 CPU：' + String(e),
      });
      captions = await cpuAdapter.transcribe({ ...req, modelId: cpuModel.id });
    }
    // Model timing takes priority: no character-proportional splitting for new jobs.
    // 超长行只保留为待校对草稿，不切割、不丢弃，由 execute() 转人工校对并提示。
    const lines = preserveAsrDraftCaptions(captions, normalized.durationMs);
    signal.throwIfAborted();
    const props = videoPropsDraftSchema.parse({
      ...job.settings,
      audioSrc: API_ORIGIN + '/media/' + job.id + '.wav',
      durationMs: normalized.durationMs,
      title: job.title,
      lines,
    });
    const srt = job.stem + '.srt';
    await this.services.writeFile(path.join(OUT, srt), toSrt(lines), 'utf8');
    this.update(job, {
      props,
      srt: '/outputs/' + encodeURIComponent(srt),
      progress: 40,
      transcriptionMs: Date.now() - transcriptionStart,
      sourceCaptions: captions.map((c) => ({ ...c })),
      transcriptionConfig: getTranscriptionConfig(job.settings),
    });
  }
  /** 渲染是纯 CPU 阶段，独占一个计算槽直到 renderVideo 返回。 */
  private async renderStage(job: Job, signal: AbortSignal) {
    signal.throwIfAborted();
    const props = job.props!;
    await this.services.writeFile(path.join(OUT, job.stem + '.srt'), toSrt(props.lines), 'utf8');
    const renderStart = Date.now();
    this.update(job, {
      status: 'rendering',
      stage: `正在渲染 ${props.width} × ${props.height} / ${props.fps}fps MP4`,
      progress: 42,
      srt: '/outputs/' + encodeURIComponent(job.stem + '.srt'),
    });
    await this.services.renderVideo(props, path.join(OUT, job.stem + '.mp4'), {
      signal,
      concurrency: job.settings.renderConcurrency,
      encoding: encodingOptionsFrom(job.settings),
      onProgress: (p) => this.update(job, { progress: Math.round(42 + p * 57) }),
    });
    signal.throwIfAborted();
    return Date.now() - renderStart;
  }
}
export const batchQueue = new BatchQueue();
