import type { Caption } from '../../src/schema';
export type { Caption };
export interface TranscribeRequest {
  audioPath: string;
  durationMs: number;
  speechStartSec: number;
  language: string;
  modelId: string;
  backend: 'auto' | 'cpu' | 'gpu';
  signal?: AbortSignal;
  onProgress?: (p: number) => void;
}
export interface AsrAdapter {
  readonly id: 'whisper-cpp' | 'faster-whisper';
  isAvailable(): Promise<boolean>;
  transcribe(req: TranscribeRequest): Promise<Caption[]>;
}
