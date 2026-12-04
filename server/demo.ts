import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { UPLOADS } from './paths';
export function createDemoWav(seconds = 9) {
  const rate = 16000,
    samples = rate * seconds;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const envelope = t % 3 > 2.1 ? 0 : Math.pow(Math.sin(t * 8), 2) * 0.22;
    const value =
      (Math.sin(t * 2 * Math.PI * 220) + 0.2 * Math.sin(t * 2 * Math.PI * 660)) * envelope;
    wav.writeInt16LE(Math.round(value * 22000), 44 + i * 2);
  }
  return wav;
}
export async function ensureDemo() {
  await writeFile(path.join(UPLOADS, 'demo.wav'), createDemoWav());
}
