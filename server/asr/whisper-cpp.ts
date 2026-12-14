import { access, mkdtemp, rename, cp, mkdir, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { installWhisperCpp } from '@remotion/install-whisper-cpp';
import { CACHE, WHISPER_HOME } from '../paths';
import { getModel, isModelInstalled, modelPath } from '../models/manager';
import { runProcess } from '../process';
import type { AsrAdapter, TranscribeRequest } from './types';
export const WHISPER_VERSION = '1.7.6';
// Remotion otherwise defaults tokensPerItem to 1 even with token timestamps disabled.
export const CPU_TRANSCRIPTION_OPTIONS = {
  tokenLevelTimestamps: false,
  splitOnWord: false,
  tokensPerItem: 0,
  translateToEnglish: false,
} as const;
export const getWhisperExecutablePath = (home = WHISPER_HOME, _version = WHISPER_VERSION) =>
  path.join(home, 'build', 'bin', process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli');
let installation: Promise<void> | undefined;
export async function ensureCpuEngine() {
  if (!installation)
    installation = (async () => {
      try {
        await access(getWhisperExecutablePath(WHISPER_HOME, WHISPER_VERSION));
        return;
      } catch {}
      const staging = await mkdtemp(path.join(CACHE, 'engine-'));
      const destination = path.join(staging, 'whisper.cpp');
      await installWhisperCpp({ version: WHISPER_VERSION, to: destination, printOutput: true });
      // Official Windows archive uses Release/, while the Remotion API expects build/bin/.
      if (process.platform === 'win32') {
        try {
          await access(getWhisperExecutablePath(destination));
        } catch {
          const release = path.join(destination, 'Release');
          await access(path.join(release, 'whisper-cli.exe'));
          await mkdir(path.join(destination, 'build'), { recursive: true });
          await cp(release, path.join(destination, 'build', 'bin'), { recursive: true });
        }
      }
      await access(getWhisperExecutablePath(destination));
      await rename(destination, WHISPER_HOME);
    })().catch((e) => {
      installation = undefined;
      throw e;
    });
  return installation;
}
type WhisperResult = {
  transcription: { text: string; offsets: { from: number; to: number } }[];
};
/**
 * 直接跑 whisper-cli，而不是 @remotion/install-whisper-cpp 的 transcribe()：
 * 后者把 AbortSignal 交给 spawn({signal}) 却不监听子进程 'error'，取消时 Node 同步
 * emit AbortError 会变成未捕获异常，直接终止服务。runProcess() 有 'error' 监听，
 * abort 只会让它 reject，由队列把任务置为 cancelled。
 * 每个任务用独立的 JSON 产物，避免并发转录共用 tmp.json 互相覆盖。
 */
async function transcribeWithRunProcess(req: TranscribeRequest): Promise<WhisperResult> {
  const model = getModel(req.modelId);
  await ensureCpuEngine();
  req.signal?.throwIfAborted();
  const base = path.join(CACHE, 'whisper-' + randomUUID());
  const jsonPath = base + '.json';
  // whisper-cli 的 -pp 进度按块到达（stdout / stderr 都可能带），只上报递增的最新比例。
  let pending = '';
  let lastRatio = -1;
  const onOutput = (text: string) => {
    pending = (pending + text).slice(-512);
    const latest = [...pending.matchAll(/progress\s*=\s*(\d+(?:\.\d+)?)/g)].at(-1);
    if (!latest) return;
    const ratio = Math.max(0, Math.min(1, Number(latest[1]) / 100));
    if (ratio > lastRatio) {
      lastRatio = ratio;
      req.onProgress?.(ratio);
    }
  };
  try {
    await runProcess(
      getWhisperExecutablePath(),
      [
        '-f',
        req.audioPath,
        '--output-file',
        base,
        '--output-json',
        '-ojf',
        '-m',
        modelPath(model),
        '-pp',
        ...(req.language ? ['-l', req.language.toLowerCase()] : []),
        '-ng',
        '-t',
        String(Math.min(8, Math.max(1, os.availableParallelism() - 1))),
      ],
      { signal: req.signal, onLine: onOutput, onStderr: onOutput },
    );
    req.signal?.throwIfAborted();
    let text: string;
    try {
      text = await readFile(jsonPath, 'utf8');
    } catch {
      throw new Error('whisper.cpp 未生成转录结果 JSON');
    }
    return JSON.parse(text) as WhisperResult;
  } finally {
    await rm(jsonPath, { force: true });
  }
}
export class WhisperCppAdapter implements AsrAdapter {
  readonly id = 'whisper-cpp' as const;
  async isAvailable() {
    return true;
  }
  async transcribe(req: TranscribeRequest) {
    const model = getModel(req.modelId);
    if (model.engine !== 'cpu') throw new Error('CPU 后端需要 ggml 模型');
    if (!(await isModelInstalled(model))) throw new Error('请先在模型管理中下载 ' + model.id);
    // CPU_TRANSCRIPTION_OPTIONS 对应的固定参数：不做逐词时间戳 / DTW / 分句 / 翻译。
    const result = await transcribeWithRunProcess(req);
    const shift = req.speechStartSec * 1000;
    return result.transcription
      .map((s) => ({
        text: s.text.trim(),
        startMs: s.offsets.from + shift,
        endMs: Math.min(req.durationMs, s.offsets.to + shift),
      }))
      .filter((l) => l.text && l.endMs > l.startMs);
  }
}
