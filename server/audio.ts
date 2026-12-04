import path from 'node:path';
import { stat, open } from 'node:fs/promises';
import { RenderInternals } from '@remotion/renderer';
import { runProcess } from './process';
import { UPLOADS } from './paths';
export const ffmpegPath = () =>
  RenderInternals.getExecutablePath({
    type: 'ffmpeg',
    binariesDirectory: null,
    logLevel: 'error',
    indent: false,
  });
// The normalized WAV is PCM16 mono/16k; derive duration without system ffprobe.
export async function wavDurationMs(file: string) {
  const handle = await open(file, 'r');
  try {
    const header = Buffer.alloc(12);
    await handle.read(header, 0, 12, 0);
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE')
      throw new Error('无效的 WAV 音频');
    let offset = 12,
      byteRate = 0,
      dataSize = 0;
    const size = (await stat(file)).size;
    while (offset + 8 <= size) {
      const chunk = Buffer.alloc(8);
      await handle.read(chunk, 0, 8, offset);
      const id = chunk.toString('ascii', 0, 4),
        len = chunk.readUInt32LE(4);
      if (id === 'fmt ') {
        const fmt = Buffer.alloc(16);
        await handle.read(fmt, 0, 16, offset + 8);
        byteRate = fmt.readUInt32LE(8);
      }
      if (id === 'data') {
        dataSize = len;
        break;
      }
      offset += 8 + len + (len % 2);
    }
    if (!byteRate || !dataSize) throw new Error('音频为空或没有可解码音轨');
    return (dataSize / byteRate) * 1000;
  } finally {
    await handle.close();
  }
}
export async function normalizeAudio(input: string, id: string, signal?: AbortSignal) {
  const output = path.join(UPLOADS, id + '.wav');
  await runProcess(
    ffmpegPath(),
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      input,
      '-vn',
      '-ar',
      '16000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      '-y',
      output,
    ],
    { signal },
  );
  return { path: output, durationMs: await wavDurationMs(output) };
}
export async function trimForAsr(
  input: string,
  id: string,
  startSec: number,
  signal?: AbortSignal,
) {
  if (!startSec) return input;
  const output = path.join(UPLOADS, id + '-asr.wav');
  await runProcess(
    ffmpegPath(),
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      String(startSec),
      '-i',
      input,
      '-c:a',
      'pcm_s16le',
      '-y',
      output,
    ],
    { signal },
  );
  return output;
}
