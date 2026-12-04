import path from 'node:path';
import { ROOT } from '../paths';
import { runProcess, parseJsonLine } from '../process';
import { getModel, isModelInstalled, modelPath } from '../models/manager';
import type { AsrAdapter, TranscribeRequest, Caption } from './types';
export class FasterWhisperAdapter implements AsrAdapter {
  readonly id = 'faster-whisper' as const;
  private cached?: { at: number; value: { available: boolean; reason: string } };
  async probe() {
    if (this.cached && Date.now() - this.cached.at < 30000) return this.cached.value;
    let value: { available: boolean; reason: string };
    try {
      value = parseJsonLine(
        await runProcess(
          process.env.ACV_PYTHON ?? 'python',
          [path.join(ROOT, 'server/asr/gpu_bridge.py'), 'probe'],
          { timeoutMs: 20000 },
        ),
      );
    } catch (e) {
      value = { available: false, reason: e instanceof Error ? e.message : String(e) };
    }
    this.cached = { at: Date.now(), value };
    return value;
  }
  async isAvailable() {
    return (await this.probe()).available;
  }
  async transcribe(req: TranscribeRequest) {
    const model = getModel(req.modelId);
    if (model.engine !== 'gpu' || !(await isModelInstalled(model)))
      throw new Error('请先下载 CT2 模型');
    const output = await runProcess(
      process.env.ACV_PYTHON ?? 'python',
      [
        path.join(ROOT, 'server/asr/gpu_bridge.py'),
        'transcribe',
        '--model',
        modelPath(model),
        '--audio',
        req.audioPath,
        '--language',
        req.language,
        '--batch-size',
        '4',
      ],
      {
        signal: req.signal,
        onLine: (line) => {
          try {
            const e = JSON.parse(line);
            if (e.event === 'progress') req.onProgress?.(e.progress);
          } catch {}
        },
      },
    );
    const result = parseJsonLine<{ lines: Caption[] }>(output);
    const shift = req.speechStartSec * 1000;
    return result.lines
      .map((c) => ({
        ...c,
        startMs: c.startMs + shift,
        endMs: Math.min(req.durationMs, c.endMs + shift),
      }))
      .filter((c) => c.text && c.endMs > c.startMs);
  }
}
