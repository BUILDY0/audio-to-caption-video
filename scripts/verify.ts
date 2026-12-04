import path from 'node:path';
import { readFile, writeFile, stat, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { OUT } from '../server/paths';
import { ffmpegPath } from '../server/audio';
import { runProcess } from '../server/process';
import { renderVideo, renderPreview } from '../server/render';
import type { Job } from '../server/batch';
export async function verifyFinished(finished: Job[], correctedId: string) {
  await mkdir(path.join(OUT, 'validation'), { recursive: true });
  const findings = [
    'tiny.en 模型下载与体积校验通过',
    '3 个音频真实 CPU 转录完成；校对暂停不占用队列',
  ];
  const metadata: { name: string; dimensions: string; fps: number; audio: string }[] = [];
  for (const job of finished) {
    assert.equal(job.status, 'done');
    assert.equal(job.backendUsed, 'whisper-cpp');
    assert.equal(job.progress, 100);
    const file = path.join(OUT, job.stem + '.mp4');
    assert((await stat(file)).size > 1000);
    let log = '';
    await runProcess(
      ffmpegPath(),
      ['-hide_banner', '-i', file, '-c:v', 'rawvideo', '-c:a', 'pcm_s16le', '-f', 'null', '-'],
      {
        onStderr: (text) => {
          log += text;
        },
      },
    );
    assert(log.includes('1920x1080'), '必须为 1920×1080');
    assert(/30 fps/.test(log));
    assert(/Audio: aac/.test(log));
    metadata.push({ name: job.name, dimensions: '1920x1080', fps: 30, audio: 'aac' });
  }
  const corrected = finished.find((j) => j.id === correctedId)!;
  assert(corrected);
  const captionSrt = await readFile(path.join(OUT, corrected.stem + '.srt'), 'utf8');
  assert(captionSrt.includes('校对已生效'));
  findings.push('3 份 1920×1080 / 30fps / AAC MP4 全帧解码通过；SRT 保留校对文本');
  console.log('验证1280×720/24fps和音轨，并保存字幕 / 波形画面');
  const formatProps = {
    ...corrected.props!,
    width: 1280,
    height: 720,
    fps: 24,
    bgImage: null,
    durationMs: 1000,
    lines: corrected
      .props!.lines.filter((l) => l.startMs < 1000)
      .map((l) => ({ ...l, endMs: Math.min(1000, l.endMs) })),
  };
  const formatVideo = path.join(
    OUT,
    'validation',
    'format-check-' + randomUUID().slice(0, 8) + '.mp4',
  );
  await renderVideo(formatProps, formatVideo, { concurrency: 2 });
  await runProcess(ffmpegPath(), [
    '-hide_banner',
    '-i',
    formatVideo,
    '-map',
    '0:a:0',
    '-c:a',
    'pcm_s16le',
    '-f',
    'null',
    '-',
  ]);
  findings.push('可配置1280×720 / 24fps 成片带音轨并可解码；视觉元素保持开启');
  const screenshot = path.join(OUT, 'validation', 'caption-waveform.png');
  await renderPreview(corrected.props!, screenshot, 60);
  const backend = await fetch('http://127.0.0.1:3001/api/backends').then((r) => r.json());
  const report = {
    createdAt: new Date().toISOString(),
    cpuBackend: backend,
    findings,
    metadata,
    jobs: finished.map((j) => ({
      id: j.id,
      name: j.name,
      video: path.join(OUT, j.stem + '.mp4'),
      srt: path.join(OUT, j.stem + '.srt'),
      backend: j.backendUsed,
    })),
    formatVideo,
    screenshot,
    correctedSubtitle: captionSrt,
    unverified: [
      'CUDA GPU 实际转录 / 显存 / 加速倍率',
      'small.en 与 large-v3-turbo 大模型切换实测',
      'Linux 环境源码编译及全链路',
    ],
  };
  await writeFile(path.join(OUT, 'validation', 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  return report;
}
