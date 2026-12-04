import path from 'node:path';
import { stat, mkdir, rename, readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { downloadWhisperModel, type WhisperModel } from '@remotion/install-whisper-cpp';
import registry from './registry.json';
import { CPU_MODELS, CT2_MODELS, CACHE, ROOT } from '../paths';
import { runProcess } from '../process';
export type ModelDefinition = (typeof registry.models)[number];
export type DownloadState = {
  id: string;
  status: 'downloading' | 'verifying' | 'done' | 'error' | 'cancelled';
  downloadedBytes: number;
  totalBytes: number | null;
  error?: string;
};
export const modelRegistry = registry.models;
export function getModel(id: string) {
  const model = modelRegistry.find((m) => m.id === id);
  if (!model) throw new Error('未知模型: ' + id);
  return model;
}
export const modelPath = (model: ModelDefinition) =>
  model.engine === 'cpu' ? path.join(CPU_MODELS, model.file!) : path.join(CT2_MODELS, model.id);
export async function isModelInstalled(model: ModelDefinition) {
  try {
    if (model.engine === 'cpu') return (await stat(modelPath(model))).size === model.bytes;
    const dir = modelPath(model);
    const marker = JSON.parse(await readFile(path.join(dir, '.verified.json'), 'utf8')) as {
      files: { path: string; bytes: number }[];
    };
    if (
      !marker.files.some((f) => f.path === 'model.bin') ||
      !marker.files.some((f) => f.path === 'config.json')
    )
      return false;
    for (const f of marker.files) {
      if ((await stat(path.join(dir, f.path))).size !== f.bytes) return false;
    }
    return true;
  } catch {
    return false;
  }
}
export class ModelManager {
  readonly downloads = new Map<string, DownloadState>();
  private controllers = new Map<string, AbortController>();
  async list() {
    return Promise.all(
      modelRegistry.map(async (m) => ({
        ...m,
        installed: await isModelInstalled(m),
        download: this.downloads.get(m.id) ?? null,
      })),
    );
  }
  start(id: string) {
    const model = getModel(id);
    if (this.controllers.has(id)) return this.downloads.get(id)!;
    const state: DownloadState = {
      id,
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: model.bytes,
    };
    this.downloads.set(id, state);
    const controller = new AbortController();
    this.controllers.set(id, controller);
    void this.perform(model, state, controller.signal)
      .catch((e) => {
        state.status = controller.signal.aborted ? 'cancelled' : 'error';
        state.error = e instanceof Error ? e.message : String(e);
      })
      .finally(() => this.controllers.delete(id));
    return state;
  }
  cancel(id: string) {
    this.controllers.get(id)?.abort();
  }
  private async perform(model: ModelDefinition, state: DownloadState, signal: AbortSignal) {
    if (await isModelInstalled(model)) {
      state.status = 'done';
      state.downloadedBytes = model.bytes ?? 0;
      return;
    }
    await mkdir(CACHE, { recursive: true });
    if (model.engine === 'cpu') {
      const staging = await mkdtemp(path.join(CACHE, 'download-'));
      await downloadWhisperModel({
        folder: staging,
        model: model.id as WhisperModel,
        printOutput: false,
        signal,
        onProgress: (downloaded, total) => {
          state.downloadedBytes = downloaded;
          state.totalBytes = total;
        },
      });
      state.status = 'verifying';
      const downloaded = path.join(staging, model.file!);
      if ((await stat(downloaded)).size !== model.bytes)
        throw new Error('模型文件体积校验失败，请重试下载');
      await rename(downloaded, modelPath(model));
    } else {
      const staging = await mkdtemp(path.join(CT2_MODELS, '.download-'));
      await runProcess(
        process.env.ACV_PYTHON ?? 'python',
        [
          path.join(ROOT, 'server/asr/gpu_bridge.py'),
          'download',
          '--repo',
          model.repo!,
          '--target',
          staging,
        ],
        {
          signal,
          onLine: (line) => {
            try {
              const p = JSON.parse(line);
              if (p.event === 'progress') {
                state.downloadedBytes = p.downloadedBytes;
                state.totalBytes = p.totalBytes;
              }
            } catch {}
          },
        },
      );
      state.status = 'verifying';
      const marker = JSON.parse(await readFile(path.join(staging, '.verified.json'), 'utf8'));
      for (const file of marker.files) {
        if ((await stat(path.join(staging, file.path))).size !== file.bytes)
          throw new Error('CT2 模型体积校验失败');
      }
      try {
        await stat(modelPath(model));
        throw new Error('CT2 目标目录已存在但未通过校验，请先检查模型缓存');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      await rename(staging, modelPath(model));
    }
    state.status = 'done';
    state.downloadedBytes = state.totalBytes ?? state.downloadedBytes;
  }
}
export const modelManager = new ModelManager();
