import path from 'node:path';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { DATA, API_ORIGIN } from '../server/paths';
import { ffmpegPath } from '../server/audio';
import { runProcess } from '../server/process';
export async function request<T>(route: string, body?: unknown): Promise<T> {
  const response = await fetch(API_ORIGIN + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'HTTP ' + response.status);
  return result as T;
}
export async function until<T>(
  fn: () => Promise<T | undefined>,
  label: string,
  timeout = 20 * 60 * 1000,
) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fn();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(label + '超时');
}
export async function speechFixture() {
  await mkdir(DATA, { recursive: true });
  const sample = path.join(DATA, 'jfk-source.wav');
  const short = path.join(DATA, 'jfk-smoke.wav');
  try {
    await access(short);
    return short;
  } catch {}
  const url = 'https://raw.githubusercontent.com/ggml-org/whisper.cpp/v1.7.6/samples/jfk.wav';
  const response = await fetch(url);
  if (!response.ok) throw new Error('官方语音样本下载失败：HTTP ' + response.status);
  await writeFile(sample, new Uint8Array(await response.arrayBuffer()));
  await runProcess(ffmpegPath(), [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    sample,
    '-t',
    '4',
    '-ar',
    '16000',
    '-ac',
    '1',
    '-c:a',
    'pcm_s16le',
    '-y',
    short,
  ]);
  return short;
}
export async function uploadSpeechCopies(names: string[]) {
  const file = await speechFixture();
  const audio = await readFile(file);
  const form = new FormData();
  for (const name of names) form.append('files', new Blob([audio], { type: 'audio/wav' }), name);
  const response = await fetch(API_ORIGIN + '/api/upload', { method: 'POST', body: form });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error);
  return json.assets as { id: string }[];
}
