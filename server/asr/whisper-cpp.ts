import { access, mkdtemp, rename, cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { installWhisperCpp, transcribe, type WhisperModel } from '@remotion/install-whisper-cpp';
import type { Language } from '@remotion/install-whisper-cpp/dist/languages';
import { CACHE, WHISPER_HOME, CPU_MODELS } from '../paths';
import { getModel, isModelInstalled } from '../models/manager';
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
export class WhisperCppAdapter implements AsrAdapter {
  readonly id = 'whisper-cpp' as const;
  async isAvailable() {
    return true;
  }
  async transcribe(req: TranscribeRequest) {
    const model = getModel(req.modelId);
    if (model.engine !== 'cpu') throw new Error('CPU 后端需要 ggml 模型');
    if (!(await isModelInstalled(model))) throw new Error('请先在模型管理中下载 ' + model.id);
    await ensureCpuEngine();
    req.signal?.throwIfAborted();
    const result = await transcribe({
      inputPath: req.audioPath,
      whisperPath: WHISPER_HOME,
      whisperCppVersion: WHISPER_VERSION,
      model: model.id as WhisperModel,
      modelFolder: CPU_MODELS,
      ...CPU_TRANSCRIPTION_OPTIONS,
      language: req.language as Language,
      printOutput: false,
      signal: req.signal,
      onProgress: req.onProgress,
      additionalArgs: [
        '-ng',
        '-t',
        String(Math.min(8, Math.max(1, os.availableParallelism() - 1))),
      ],
    });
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
