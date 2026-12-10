import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.join(ROOT, '.data');
export const UPLOADS = path.join(DATA, 'uploads');
// Preset images are copied here so cleaning .data/uploads cannot break saved presets.
export const PRESETS = path.join(DATA, 'presets');
export const OUT = path.join(ROOT, 'out');
export const CACHE = path.join(ROOT, '.cache', 'audio-caption-tool');
export const CPU_MODELS = path.join(CACHE, 'whisper-cpp');
export const CT2_MODELS = path.join(CACHE, 'ct2');
export const WHISPER_HOME = path.join(CACHE, 'whisper.cpp');
const venvPython = path.join(
  ROOT,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);
export const PYTHON =
  process.env.ACV_PYTHON ?? (existsSync(venvPython) ? venvPython : 'python');
export const API_ORIGIN = 'http://127.0.0.1:3001';
export const initPaths = () =>
  Promise.all(
    [UPLOADS, PRESETS, OUT, CPU_MODELS, CT2_MODELS].map((p) => mkdir(p, { recursive: true })),
  );
/** IDE/terminal-injected NODE_TLS_REJECT_UNAUTHORIZED=0 silently disables HTTPS cert verification.
 * Strip it when spawning children: deleting it after Node has started leaves TLS state
 * inconsistent and made the first backend probe round time out in practice. */
export function cleanChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  // A proxy launch may depend on a MITM certificate, so keep the exemption there.
  if (env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' || env.NODE_USE_ENV_PROXY) return { ...env };
  const clean = { ...env };
  delete clean.NODE_TLS_REJECT_UNAUTHORIZED;
  return clean;
}
