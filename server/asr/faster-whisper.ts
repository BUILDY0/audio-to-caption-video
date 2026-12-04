import path from 'node:path';
import { ROOT, PYTHON } from '../paths';
import { runProcess, parseJsonLine } from '../process';
import { getModel, isModelInstalled, modelPath } from '../models/manager';
import type { AsrAdapter, TranscribeRequest, Caption } from './types';
// Batched VAD decoding sometimes maps a segment start before the previous
// segment's end (notably with distil models). Clamp only invalid boundaries:
// keep text and segment order, never split or merge lines.
export function normalizeGpuTimeline(
  lines: Caption[],
  durationMs: number,
  shiftMs: number,
): Caption[] {
  const result: Caption[] = [];
  let previousEnd = 0;
  for (const line of lines) {
    if (!line.text) continue;
    const startMs = Math.max(previousEnd, line.startMs + shiftMs);
    const endMs = Math.max(startMs, Math.min(durationMs, line.endMs + shiftMs));
    if (endMs <= startMs) continue;
    result.push({ text: line.text, startMs, endMs });
    previousEnd = endMs;
  }
  return result;
}
export class FasterWhisperAdapter implements AsrAdapter {
  readonly id = 'faster-whisper' as const;
  private cached?: { at: number; value: { available: boolean; reason: string } };
  async probe() {
    if (this.cached && Date.now() - this.cached.at < 30000) return this.cached.value;
    let value: { available: boolean; reason: string };
    try {
      value = parseJsonLine(
        await runProcess(
          PYTHON,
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
      PYTHON,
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
        '8',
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
    return normalizeGpuTimeline(result.lines, req.durationMs, req.speechStartSec * 1000);
  }
}
