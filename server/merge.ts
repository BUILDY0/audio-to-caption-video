import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { RenderInternals } from '@remotion/renderer';
import { DATA, OUT, CACHE } from './paths';
import { runProcess } from './process';
import { safeOutputName } from './assets';
import type { Job } from './batch';
import { logError } from './error-log';

export type MergeSource = { id: string; name: string; title: string };
export type MergeRecord = {
  id: string;
  name: string;
  output: string;
  sources: MergeSource[];
  /** 与 sources 一一对应的成片实测时长（ms），供合并字幕沿用 concat demuxer 的同一套偏移。 */
  sourceDurations?: number[];
  durationMs?: number;
  bytes?: number;
  createdAt: string;
};
type StreamInfo = {
  codec_name?: string;
  codec_type?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  pix_fmt?: string;
  sample_aspect_ratio?: string;
  sample_rate?: string;
  channels?: number;
};
export type ProbeResult = {
  streams?: StreamInfo[];
  format?: { duration?: string };
};
export const executable = (type: 'ffmpeg' | 'ffprobe') =>
  RenderInternals.getExecutablePath({ type, binariesDirectory: null, logLevel: 'error', indent: false });
const mergeServices = {
  ffmpeg: () => executable('ffmpeg'),
  ffprobe: () => executable('ffprobe'),
  run: runProcess,
  readFile,
  writeFile,
  rename,
  rm,
  stat,
};
type MergeServices = typeof mergeServices;
const MERGE_FILE = path.join(DATA, 'merges.json');
/** <first clip>-merge-<time>.mp4, plus the older merge-<time>-<id>.mp4 for existing records. */
export const MERGE_NAME = /^(?:merge-[\w-]+|[^/\\\x00-\x1f]*-merge-\d{8}-\d{6})\.mp4$/;

/** Only /outputs/<merge-name>.mp4 is accepted: never let a URL point outside out/. */
export function outputFilename(url: string) {
  if (!url.startsWith('/outputs/')) throw new Error('成片地址无效');
  let name: string;
  try {
    name = decodeURIComponent(url.slice('/outputs/'.length));
  } catch {
    throw new Error('成片地址无效');
  }
  if (
    !name.endsWith('.mp4') ||
    name.includes('..') ||
    /[/\\\x00-\x1f]/.test(name) ||
    path.basename(name) !== name
  )
    throw new Error('成片文件名无效');
  return name;
}
/** Absolute paths with forward slashes; ffmpeg's concat demuxer needs -safe 0 for these. */
export function concatList(files: string[]) {
  return (
    files
      .map((file) => "file '" + file.replace(/\\/g, '/').replace(/'/g, "'\\''") + "'")
      .join('\n') + '\n'
  );
}
/** Stream copy is only safe when every clip shares the same codec, geometry and audio layout. */
export function streamSignature(info: ProbeResult) {
  const video = info.streams?.find((stream) => stream.codec_type === 'video');
  const audio = info.streams?.find((stream) => stream.codec_type === 'audio');
  if (!video || !audio) throw new Error('成片缺少视频或音频流，无法合并');
  return JSON.stringify({
    video: [
      video.codec_name,
      video.width,
      video.height,
      video.r_frame_rate,
      video.pix_fmt,
      video.sample_aspect_ratio,
    ],
    audio: [audio.codec_name, audio.sample_rate, audio.channels],
  });
}
/**
 * Remotion's bundled ffprobe (Windows, n7.1) exits 0 but drops the final `}` of
 * its `-of json` output, so close any unterminated containers before parsing.
 */
export function parseProbeJson(text: string): ProbeResult {
  try {
    return JSON.parse(text) as ProbeResult;
  } catch (e) {
    const stack: string[] = [];
    let inString = false;
    let escaped = false;
    for (const ch of text) {
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{' || ch === '[') stack.push(ch);
      else if (ch === '}' || ch === ']') stack.pop();
    }
    // A string cut in half cannot be repaired without guessing its value.
    if (inString || !stack.length) throw e;
    const closers = stack.reverse().map((open) => (open === '{' ? '}' : ']'));
    return JSON.parse(text + closers.join('')) as ProbeResult;
  }
}
/** 上次发号时刻（ms）；分组合并在同一秒连开多个产物时顺延，避免同前缀产物重名。 */
let lastStampMs = 0;
/** YYYYMMDD-HHmmss，仍是整秒格式，产物名正则与清理脚本不需要改动。 */
export function timestamp() {
  const ms = Math.max(Date.now(), Math.floor(lastStampMs / 1000) * 1000 + 1000);
  lastStampMs = ms;
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(date.getFullYear()) +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}
export class MergeManager extends EventEmitter {
  private services: MergeServices;
  records: MergeRecord[] = [];
  private writes = Promise.resolve();
  private busy = false;
  constructor(overrides: Partial<MergeServices> = {}) {
    super();
    this.services = { ...mergeServices, ...overrides };
  }
  get merges() {
    return this.records;
  }
  async load() {
    try {
      const list = JSON.parse(await this.services.readFile(MERGE_FILE, 'utf8')) as MergeRecord[];
      this.records = list
        .filter(
          (record) =>
            record &&
            typeof record.id === 'string' &&
            typeof record.name === 'string' &&
            MERGE_NAME.test(record.name) &&
            record.output === '/outputs/' + encodeURIComponent(record.name) &&
            Array.isArray(record.sources),
        );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  private emitChange() {
    this.emit('change', this.records);
    const json = JSON.stringify(this.records, null, 2);
    this.writes = this.writes
      .then(async () => {
        const temp = path.join(DATA, 'merges.tmp');
        await this.services.writeFile(temp, json);
        await this.services.rename(temp, MERGE_FILE);
      })
      .catch((e) => {
        console.error('合并记录保存失败', e);
        logError('persist:merges', e);
      });
  }
  private async probe(file: string) {
    const text = await this.services.run(
      this.services.ffprobe(),
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,codec_type,width,height,r_frame_rate,pix_fmt,sample_rate,channels,sample_aspect_ratio:format=duration',
        '-of',
        'json',
        file,
      ],
      {},
    );
    return parseProbeJson(text);
  }
  /** ids are the play order; the result is a new file, existing clips are never overwritten. */
  async create(ids: string[], jobs: Job[], onRatio?: (ratio: number) => void) {
    if (this.busy) throw new Error('已有合并正在进行，请稍候');
    if (ids.length < 2) throw new Error('至少选择两个视频');
    if (new Set(ids).size !== ids.length) throw new Error('不能重复选择同一个视频');
    this.busy = true;
    const listFile = path.join(CACHE, 'merge-' + randomUUID() + '.txt');
    let createdFile = '';
    try {
      const jobsById = new Map(jobs.map((job) => [job.id, job]));
      const files: string[] = [];
      const sources: MergeSource[] = [];
      const sourceDurations: number[] = [];
      let signature = '';
      let firstName = '';
      let durationMs = 0;
      for (const [index, id] of ids.entries()) {
        const job = jobsById.get(id);
        if (!job?.output) throw new Error('所选任务还没有成片，只能合并已生成的视频');
        const name = outputFilename(job.output);
        const file = path.join(OUT, name);
        try {
          await this.services.stat(file);
        } catch {
          throw new Error('成片文件不存在：' + name);
        }
        const info = await this.probe(file);
        const current = streamSignature(info);
        if (index === 0) {
          signature = current;
          firstName = safeOutputName(job.name);
        } else if (current !== signature)
          throw new Error('「' + job.name + '」的编码、分辨率或帧率与第一段不一致，无法快速合并');
        const currentDuration = (Number(info.format?.duration) || 0) * 1000;
        if (currentDuration <= 0) throw new Error('无法读取成片时长：' + name);
        sourceDurations.push(currentDuration);
        durationMs += currentDuration;
        files.push(file);
        sources.push({ id: job.id, name: job.name, title: job.title });
        // 前半段是逐段 ffprobe 校验，后半段是 ffmpeg 拼接与产物登记。
        onRatio?.(0.5 * ((index + 1) / ids.length));
      }
      onRatio?.(0.55);
      await this.services.writeFile(listFile, concatList(files), 'utf8');
      const name = firstName + '-merge-' + timestamp() + '.mp4';
      createdFile = path.join(OUT, name);
      await this.services.run(
        this.services.ffmpeg(),
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-n',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          listFile,
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          createdFile,
        ],
        {},
      );
      onRatio?.(0.9);
      const record: MergeRecord = {
        id: randomUUID(),
        name,
        output: '/outputs/' + encodeURIComponent(name),
        sources,
        sourceDurations,
        durationMs: Math.round(durationMs),
        bytes: (await this.services.stat(createdFile)).size,
        createdAt: new Date().toISOString(),
      };
      this.records.unshift(record);
      this.emitChange();
      return record;
    } catch (e) {
      if (createdFile) await this.services.rm(createdFile, { force: true }).catch(() => {});
      throw e;
    } finally {
      await this.services.rm(listFile, { force: true }).catch(() => {});
      this.busy = false;
    }
  }
  async remove(id: string) {
    const index = this.records.findIndex((record) => record.id === id);
    if (index < 0) throw new Error('找不到合并记录');
    const record = this.records[index];
    if (!MERGE_NAME.test(record.name) || outputFilename(record.output) !== record.name)
      throw new Error('合并记录无效');
    await this.services.rm(path.join(OUT, record.name), { force: true });
    this.records.splice(index, 1);
    this.emitChange();
    return { ok: true };
  }
  /** 一键删除全部合成视频：只删记录引用的 MP4，不动任务、原始成片与字幕。 */
  async removeAll() {
    for (const record of this.records)
      if (!MERGE_NAME.test(record.name) || outputFilename(record.output) !== record.name)
        throw new Error('合并记录无效');
    for (const record of this.records)
      await this.services.rm(path.join(OUT, record.name), { force: true });
    const deleted = this.records.length;
    if (deleted) {
      this.records = [];
      this.emitChange();
    }
    return { deleted };
  }
}
export const mergeManager = new MergeManager();
