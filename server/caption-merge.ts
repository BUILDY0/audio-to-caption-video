import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { captionSchema, type Caption } from '../src/schema';
import { toSrt, validateTimeline } from '../src/caption-utils';
import {
  isTranslationLanguage,
  type TranslationBackend,
  type TranslationLanguage,
} from '../src/translation-languages';
import { applyTranslations, getTranslator } from './translate';
import { runProcess } from './process';
import { safeOutputName } from './assets';
import { executable, outputFilename, parseProbeJson, timestamp, type ProbeResult } from './merge';
import type { Job } from './batch';
import { DATA, OUT } from './paths';

export type CaptionMergeSource = {
  id: string;
  name: string;
  title: string;
  /** 该任务字幕在合并时间轴上的起点，等于前面所有任务时长之和。 */
  startMs: number;
  durationMs: number;
  lines: number;
};
export type CaptionMergeTranslation = {
  language: string;
  url: string;
  backend: TranslationBackend;
  createdAt: string;
};
export type CaptionMergeRecord = {
  id: string;
  name: string;
  output: string;
  sources: CaptionMergeSource[];
  lines: number;
  durationMs: number;
  /** 由「同时合并字幕」生成时，指向它服务的合并成片记录。 */
  mergeId?: string;
  translation?: CaptionMergeTranslation;
  createdAt: string;
};
/** <首段名>-captions-<时间>.srt，以及可选的 <首段名>-captions-<时间>.<语言>.<后端>.srt。 */
export const CAPTION_MERGE_NAME =
  /^[^/\\\x00-\x1f]*-captions-\d{8}-\d{6}(?:\.[a-z]{2}\.(?:deepl|local-llm))?\.srt$/;
const CAPTION_MERGE_FILE = path.join(DATA, 'caption-merges.json');
type MergeTranslation = { targetLanguage: string; backend: TranslationBackend };
type CreateOptions = { mergeId?: string; durations?: number[] };
type Result = { merge: CaptionMergeRecord; warning: string };

/** 只接受 /outputs/<合并字幕名>.srt，绝不让 URL 指向 out/ 之外。 */
export function captionMergeFilename(url: string) {
  if (!url.startsWith('/outputs/')) throw new Error('合并字幕地址无效');
  let name: string;
  try {
    name = decodeURIComponent(url.slice('/outputs/'.length));
  } catch {
    throw new Error('合并字幕地址无效');
  }
  if (
    !CAPTION_MERGE_NAME.test(name) ||
    name.includes('..') ||
    path.basename(name) !== name
  )
    throw new Error('合并字幕文件名无效');
  return name;
}
/**
 * 文本按 ids 顺序追加，每个任务的时间轴右移前面所有成片实测时长的累计和
 * （与 ffmpeg concat demuxer 的偏移一致），使合并字幕能服务对应的合并成片。
 */
export function concatCaptions(ids: string[], jobs: Job[], durations: number[]) {
  if (durations.length !== ids.length) throw new Error('成片时长数量与选中任务不一致');
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const lines: Caption[] = [];
  const sources: CaptionMergeSource[] = [];
  let offset = 0;
  for (const [index, id] of ids.entries()) {
    const job = byId.get(id);
    if (!job?.props?.lines.length) throw new Error('所选任务还没有字幕，转录完成后才能合并');
    const duration = durations[index];
    if (!Number.isFinite(duration) || duration <= 0)
      throw new Error('「' + job.name + '」缺少有效成片时长，无法偏移时间轴');
    for (const line of job.props.lines)
      lines.push({
        ...line,
        startMs: line.startMs + offset,
        endMs: line.endMs + offset,
      });
    sources.push({
      id,
      name: job.name,
      title: job.title,
      startMs: offset,
      durationMs: duration,
      lines: job.props.lines.length,
    });
    offset += duration;
  }
  return {
    lines: validateTimeline(captionSchema.array().parse(lines), offset),
    sources,
    durationMs: offset,
  };
}
const captionMergeServices = {
  getTranslator,
  ffprobe: () => executable('ffprobe'),
  run: runProcess,
  stat,
  readFile,
  writeFile,
  rename,
  rm,
};
type CaptionMergeServices = typeof captionMergeServices;
export class CaptionMergeManager extends EventEmitter {
  private services: CaptionMergeServices;
  records: CaptionMergeRecord[] = [];
  private writes = Promise.resolve();
  private busy = false;
  constructor(overrides: Partial<CaptionMergeServices> = {}) {
    super();
    this.services = { ...captionMergeServices, ...overrides };
  }
  get merges() {
    return this.records;
  }
  async load() {
    try {
      const list = JSON.parse(
        await this.services.readFile(CAPTION_MERGE_FILE, 'utf8'),
      ) as CaptionMergeRecord[];
      this.records = list
        .filter(
          (record) =>
            record &&
            typeof record.id === 'string' &&
            typeof record.name === 'string' &&
            CAPTION_MERGE_NAME.test(record.name) &&
            record.output === '/outputs/' + encodeURIComponent(record.name) &&
            Array.isArray(record.sources),
        )
        .slice(0, 100);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  private emitChange() {
    this.emit('change', this.records);
    const json = JSON.stringify(this.records, null, 2);
    this.writes = this.writes
      .then(async () => {
        const temp = path.join(DATA, 'caption-merges.tmp');
        await this.services.writeFile(temp, json);
        await this.services.rename(temp, CAPTION_MERGE_FILE);
      })
      .catch((e) => console.error('合并字幕记录保存失败', e));
  }
  private async probe(file: string): Promise<ProbeResult> {
    const text = await this.services.run(
      this.services.ffprobe(),
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', file],
      {},
    );
    return parseProbeJson(text);
  }
  /** 未传入视频合并的实测值时，逐个成片 ffprobe，与 concat demuxer 使用同一 format.duration。 */
  private async measureDurations(
    ids: string[],
    jobs: Job[],
    durations?: number[],
    onRatio?: (ratio: number) => void,
  ) {
    if (
      durations?.length === ids.length &&
      durations.every((value) => Number.isFinite(value) && value > 0)
    ) {
      onRatio?.(0.2);
      return [...durations];
    }
    const byId = new Map(jobs.map((job) => [job.id, job]));
    const measured: number[] = [];
    for (const [index, id] of ids.entries()) {
      const job = byId.get(id);
      if (!job?.props?.lines.length) throw new Error('所选任务还没有字幕，转录完成后才能合并');
      if (!job.output)
        throw new Error('「' + job.name + '」还没有成片，请先合成视频再合并字幕');
      const name = outputFilename(job.output),
        file = path.join(OUT, name);
      try {
        await this.services.stat(file);
      } catch {
        throw new Error('成片文件不存在：' + name);
      }
      const duration = (Number((await this.probe(file)).format?.duration) || 0) * 1000;
      if (duration <= 0) throw new Error('无法读取成片时长：' + name);
      measured.push(duration);
      onRatio?.(0.2 * ((index + 1) / ids.length));
    }
    return measured;
  }
  /** ids 即合并顺序；翻译失败不影响合并字幕本身，只在 warning 里返回。 */
  async create(
    ids: string[],
    jobs: Job[],
    translation?: MergeTranslation,
    options: CreateOptions = {},
    onRatio?: (ratio: number) => void,
  ): Promise<Result> {
    if (this.busy) throw new Error('已有合并字幕正在进行，请稍候');
    if (ids.length < 2) throw new Error('至少选择两个字幕');
    if (ids.length > 10) throw new Error('一次最多合并 10 个字幕');
    if (new Set(ids).size !== ids.length) throw new Error('不能重复选择同一个字幕');
    if (translation && !isTranslationLanguage(translation.targetLanguage))
      throw new Error('不支持的目标语言：' + translation.targetLanguage);
    this.busy = true;
    let createdFile = '';
    try {
      const durations = await this.measureDurations(
        ids,
        jobs,
        options.durations,
        (ratio) => onRatio?.(ratio),
      );
      const { lines, sources, durationMs } = concatCaptions(ids, jobs, durations);
      onRatio?.(0.4);
      const stem = safeOutputName(sources[0].name),
        time = timestamp(),
        name = `${stem}-captions-${time}.srt`;
      await this.services.writeFile(path.join(OUT, name), toSrt(lines), 'utf8');
      createdFile = path.join(OUT, name);
      onRatio?.(0.6);
      const record: CaptionMergeRecord = {
        id: randomUUID(),
        name,
        output: '/outputs/' + encodeURIComponent(name),
        sources,
        lines: lines.length,
        durationMs,
        ...(options.mergeId ? { mergeId: options.mergeId } : {}),
        createdAt: new Date().toISOString(),
      };
      let warning = '';
      if (translation) {
        try {
          const translator = this.services.getTranslator(translation.backend);
          const texts = await translator.translate(
            lines.map((line) => line.text),
            translation.targetLanguage as TranslationLanguage,
            (ratio) => onRatio?.(0.6 + 0.3 * Math.max(0, Math.min(1, ratio))),
          );
          const translated = applyTranslations(lines, texts, durationMs);
          const translatedName =
            `${stem}-captions-${time}.${translation.targetLanguage}.` +
            `${translation.backend}.srt`;
          await this.services.writeFile(path.join(OUT, translatedName), toSrt(translated), 'utf8');
          record.translation = {
            language: translation.targetLanguage,
            url: '/outputs/' + encodeURIComponent(translatedName),
            backend: translation.backend,
            createdAt: new Date().toISOString(),
          };
        } catch (e) {
          warning = '译文生成失败：' + (e instanceof Error ? e.message : String(e));
        }
      }
      onRatio?.(0.95);
      this.records.unshift(record);
      this.emitChange();
      onRatio?.(1);
      return { merge: record, warning };
    } catch (e) {
      if (createdFile) await this.services.rm(createdFile, { force: true }).catch(() => {});
      throw e;
    } finally {
      this.busy = false;
    }
  }
  /** 分组合并：逐组按顺序创建，单组失败（或译文 warning）不影响其余分组。 */
  async createGroups(
    groups: string[][],
    jobs: Job[],
    translation?: MergeTranslation,
    onProgress?: (done: number, label?: string) => void,
  ) {
    const captionMerges: CaptionMergeRecord[] = [];
    const errors: { group: number; error: string }[] = [];
    for (const [index, ids] of groups.entries()) {
      // done 即已处理完的组数（含失败组），单项失败不中断整批。
      onProgress?.(index, `正在合并第 ${index + 1}/${groups.length} 组字幕`);
      try {
        const result = await this.create(ids, jobs, translation, {}, (ratio) =>
          onProgress?.(index + Math.max(0, Math.min(1, ratio))),
        );
        captionMerges.push(result.merge);
        if (result.warning) errors.push({ group: index + 1, error: result.warning });
      } catch (e) {
        errors.push({
          group: index + 1,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    onProgress?.(groups.length, '正在整理分组结果');
    return { captionMerges, errors };
  }
  async remove(id: string) {
    const index = this.records.findIndex((record) => record.id === id);
    if (index < 0) throw new Error('找不到合并字幕记录');
    const record = this.records[index];
    if (
      !CAPTION_MERGE_NAME.test(record.name) ||
      captionMergeFilename(record.output) !== record.name
    )
      throw new Error('合并字幕记录无效');
    await this.services.rm(path.join(OUT, record.name), { force: true });
    if (record.translation)
      await this.services.rm(path.join(OUT, captionMergeFilename(record.translation.url)), {
        force: true,
      });
    this.records.splice(index, 1);
    this.emitChange();
    return { ok: true };
  }
}
export const captionMergeManager = new CaptionMergeManager();
