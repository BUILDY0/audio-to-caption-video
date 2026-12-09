import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ROOT, UPLOADS, PRESETS, OUT, initPaths } from './paths';
import { loadAssets, saveUpload } from './assets';
import { loadPresetAssets, queuePresetSave } from './presets';
import { batchQueue } from './batch';
import { mergeManager } from './merge';
import { probeTranslators } from './translate';
import { studioManager } from './studio';
import { modelManager } from './models/manager';
import { gpuAdapter } from './asr/router';
import { ensureDemo } from './demo';
import { videoPropsSchema, formSchema } from '../src/schema';
import { getWhisperExecutablePath } from './asr/whisper-cpp';
import { WHISPER_HOME } from './paths';
import { WHISPER_VERSION } from './asr/whisper-cpp';
import { runCleanupOnExit, runStartupCleanup } from './process';
const idSchema = z.object({ id: z.string().min(1).max(100) });
const batchSchema = z.object({
  files: z
    .array(z.object({ assetId: z.uuid(), title: z.string().max(200).optional() }))
    .min(1)
    .max(100),
  settings: formSchema,
});
const presetAssetSchema = z.object({
  settings: z.unknown(),
  keep: z.array(z.string().max(500)).max(1000).default([]),
  replace: z.array(z.string().max(500)).max(1000).default([]),
});
// ids are the play order: the first selected video plays first.
const mergeSchema = z.object({ ids: z.array(z.string().min(1).max(100)).min(2).max(10) });
export async function buildApp() {
  // Node 22 loads local credentials without a dependency; existing env vars take precedence.
  for (const name of ['.env.local', '.env']) {
    try {
      process.loadEnvFile(path.join(ROOT, name));
    } catch {}
  }
  await initPaths();
  await loadAssets();
  await loadPresetAssets();
  await batchQueue.load();
  await mergeManager.load();
  await ensureDemo();
  const app = Fastify({ logger: true, bodyLimit: 4 * 1024 * 1024 });
  app.addHook('onRequest', async (req, reply) => {
    const host = req.headers.host?.split(':')[0];
    if (host && !['localhost', '127.0.0.1'].includes(host))
      return reply.code(403).send({ error: '仅允许本机访问' });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && !/^http:\/\/(localhost|127\.0\.0\.1):(5173|3001)$/.test(origin))
        return reply.code(403).send({ error: '拒绝非本机页面请求' });
    }
    if (/^\/(media|outputs|presets)\//.test(req.url))
      reply.header('Access-Control-Allow-Origin', '*');
  });
  app.setErrorHandler((error, req, reply) => {
    const e = error as Error & { statusCode?: number };
    req.log.error(e);
    return reply.code(e.statusCode ?? 400).send({ error: e.message });
  });
  await app.register(multipart, {
    limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 100, fields: 5 },
  });
  await app.register(fastifyStatic, {
    root: UPLOADS,
    prefix: '/media/',
    decorateReply: true,
    list: false,
  });
  await app.register(fastifyStatic, {
    root: PRESETS,
    prefix: '/presets/',
    decorateReply: false,
    list: false,
  });
  await app.register(fastifyStatic, {
    root: OUT,
    prefix: '/outputs/',
    decorateReply: false,
    list: false,
  });
  await app.register(fastifyStatic, {
    root: path.join(ROOT, 'public/fonts'),
    prefix: '/fonts/',
    decorateReply: false,
    list: false,
  });
  app.addHook('onClose', async () => studioManager.stop());
  app.post('/api/studio/open', async (req) =>
    studioManager.open(z.object({ inputProps: z.unknown() }).parse(req.body).inputProps),
  );
  app.get('/api/health', async () => ({ ok: true, name: 'audio-caption-video', localOnly: true }));
  app.get('/api/backends', async () => {
    let engineInstalled = false;
    try {
      await access(getWhisperExecutablePath(WHISPER_HOME, WHISPER_VERSION));
      engineInstalled = true;
    } catch {}
    const gpu = await gpuAdapter.probe();
    return {
      cpu: true,
      cpuEngineInstalled: engineInstalled,
      gpu: gpu.available,
      reason: gpu.reason,
    };
  });
  app.get('/api/models/list', async () => ({ models: await modelManager.list() }));
  app.post('/api/models/list', async () => ({ models: await modelManager.list() }));
  app.post('/api/models/download', async (req) => modelManager.start(idSchema.parse(req.body).id));
  app.post('/api/models/cancel', async (req) => {
    modelManager.cancel(idSchema.parse(req.body).id);
    return { ok: true };
  });
  app.post('/api/upload', async (req) => {
    const uploaded = [];
    for await (const part of req.parts()) {
      if (part.type === 'file') uploaded.push(await saveUpload(part));
    }
    if (!uploaded.length) throw new Error('没有收到文件');
    return { assets: uploaded };
  });
  app.post('/api/presets/assets', async (req) => {
    const { settings, keep, replace } = presetAssetSchema.parse(req.body);
    return { settings: await queuePresetSave(settings, keep, replace) };
  });
  app.get('/api/batch', async () => ({ jobs: batchQueue.jobs }));
  app.get('/api/merges', async () => ({ merges: mergeManager.merges }));
  app.post('/api/merges', async (req) => ({
    merge: await mergeManager.create(mergeSchema.parse(req.body).ids, batchQueue.jobs),
  }));
  app.post('/api/merges/:id/delete', async (req) =>
    mergeManager.remove((req.params as { id: string }).id),
  );
  app.post('/api/batch', async (req) => ({ jobs: batchQueue.submit(batchSchema.parse(req.body)) }));
  app.post('/api/transcribe', async (req) => {
    const body = batchSchema.parse(req.body);
    return { jobs: batchQueue.submit({ ...body, settings: { ...body.settings, review: true } }) };
  });
  app.post('/api/jobs/:id/approve', async (req) => {
    const { id } = req.params as { id: string };
    const { lines } = z.object({ lines: z.unknown() }).parse(req.body);
    return batchQueue.approve(id, lines);
  });
  app.post('/api/jobs/:id/original-segments', async (req) =>
    batchQueue.originalSegments((req.params as { id: string }).id),
  );
  app.post('/api/jobs/:id/edit', async (req) => {
    const input = z
      .object({
        settings: z.unknown(),
        lines: z.unknown().optional(),
        render: z.boolean().optional(),
        retranscribe: z.boolean().optional(),
      })
      .parse(req.body);
    return batchQueue.edit((req.params as { id: string }).id, input);
  });
  app.get('/api/translate/backends', async () => ({ backends: await probeTranslators() }));
  app.post('/api/jobs/:id/translate', async (req) => {
    const { targetLanguage, backend } = z
      .object({
        targetLanguage: z.string().max(20),
        backend: z.enum(['deepl', 'local-llm']).default('deepl'),
      })
      .parse(req.body);
    return batchQueue.translate((req.params as { id: string }).id, targetLanguage, backend);
  });
  app.post('/api/jobs/:id/review', async (req) => {
    const { review } = z.object({ review: z.boolean() }).parse(req.body);
    return batchQueue.setReview((req.params as { id: string }).id, review);
  });
  app.post('/api/jobs/:id/cancel', async (req) =>
    batchQueue.cancel((req.params as { id: string }).id),
  );
  app.post('/api/jobs/:id/retry', async (req) =>
    batchQueue.retry((req.params as { id: string }).id),
  );
  app.post('/api/jobs/:id/delete', async (req) => {
    batchQueue.remove((req.params as { id: string }).id);
    return { ok: true };
  });
  app.post('/api/render', async (req) => {
    const { id } = idSchema.parse(req.body);
    const job = batchQueue.get(id);
    if (job.status === 'awaiting-review') return batchQueue.approve(id, job.props!.lines);
    return batchQueue.retry(id);
  });
  // Preview shares the exact same component and props via @remotion/player; no extra Studio process per request.
  app.post('/api/preview', async (req) => {
    const { id } = idSchema.parse(req.body);
    const job = batchQueue.get(id);
    if (!job.props) throw new Error('转录完成后才能预览真实字幕');
    return { inputProps: videoPropsSchema.parse(job.props), compositionId: 'Audiogram' };
  });
  app.get('/api/batch/status', async (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const send = () => {
      if (!reply.raw.destroyed)
        reply.raw.write(
          'data: ' + JSON.stringify({ jobs: batchQueue.jobs, merges: mergeManager.merges }) + '\n\n',
        );
    };
    send();
    batchQueue.on('change', send);
    mergeManager.on('change', send);
    const heartbeat = setInterval(() => {
      if (!reply.raw.destroyed) reply.raw.write(': keepalive\n\n');
    }, 15000);
    reply.raw.on('close', () => {
      clearInterval(heartbeat);
      batchQueue.off('change', send);
      mergeManager.off('change', send);
    });
  });
  try {
    await access(path.join(ROOT, 'dist/index.html'));
    await app.register(fastifyStatic, {
      root: path.join(ROOT, 'dist'),
      prefix: '/',
      decorateReply: false,
    });
  } catch {}
  return app;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // The start wrapper already cleaned up before spawning us.
  if (!process.env.ACV_START_WRAPPER) await runStartupCleanup();
  const app = await buildApp();
  await app.listen({ port: 3001, host: '127.0.0.1' });
  let stopping = false;
  const stop = async (detached = false) => {
    if (stopping) return;
    stopping = true;
    for (const job of batchQueue.jobs)
      if (['normalizing', 'transcribing', 'rendering'].includes(job.status))
        batchQueue.cancel(job.id);
    await app.close();
    // scripts/start.ts cleans up itself once all of its children have exited.
    if (!process.env.ACV_START_WRAPPER) await runCleanupOnExit({ detached });
    process.exit(0);
  };
  process.on('SIGTERM', () => stop());
  process.on('SIGINT', () => stop());
  // Closing the console window / Ctrl+Break: the cleaner must outlive the console.
  process.on('SIGHUP', () => stop(true));
  process.on('SIGBREAK', () => stop(true));
}
