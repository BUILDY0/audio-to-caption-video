import path from 'node:path';
import os from 'node:os';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.join(ROOT, '.data');
export const UPLOADS = path.join(DATA, 'uploads');
export const OUT = path.join(ROOT, 'out');
export const CACHE = path.join(os.homedir(), '.cache', 'audio-caption-tool');
export const CPU_MODELS = path.join(CACHE, 'whisper-cpp');
export const CT2_MODELS = path.join(CACHE, 'ct2');
export const WHISPER_HOME = path.join(CACHE, 'whisper.cpp');
export const API_ORIGIN = 'http://127.0.0.1:3001';
export const initPaths = () =>
  Promise.all([UPLOADS, OUT, CPU_MODELS, CT2_MODELS].map((p) => mkdir(p, { recursive: true })));
