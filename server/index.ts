import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import { access, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ROOT, UPLOADS, PRESETS, OUT, initPaths } from './paths';
import { loadAssets, saveUpload } from './assets';
import { loadPresetAssets, queuePresetSave } from './presets';
import { batchQueue } from './batch';
import { mergeManager, type MergeRecord } from './merge';
import { captionMergeManager, type CaptionMergeRecord } from './caption-merge';
import { operationProgress } from './operations';
import { getTranslator, probeTranslators } from './translate';
import {
  BAIDU_DOC_MAX_CONTENT_BYTES,
  baiduDocFormatOf,
  translateDocument,
} from './translate-baidu-doc';
import { MAX_QUICK_TEXT_CHARS, quickFileName, translateQuickText } from './quick-translate';
import { studioManager } from './studio';
import { modelManager } from './models/manager';
import { gpuAdapter } from './asr/router';
import { ensureDemo } from './demo';
import { videoPropsDraftSchema, formSchema } from '../src/schema';
import {
  isTranslationBackend,
  isTranslationLanguage,
  translationBackendIds,
  translationBackendShort,
  type TranslationBackend,
  type TranslationLanguage,
} from '../src/translation-languages';
import { getWhisperExecutablePath } from './asr/whisper-cpp';
import { WHISPER_HOME } from './paths';
import { WHISPER_VERSION } from './asr/whisper-cpp';
import { runCleanupOnExit, runStartupCleanup } from './process';
import { installCrashLogger, logError } from './error-log';
const idSchema = z.object({ id: z.string().min(1).max(100) });
const batchSchema = z.object({
  files: z.array(z.object({ assetId: z.uuid(), title: z.string().max(200).optional() })).min(1),
  settings: formSchema,
});
const presetAssetSchema = z.object({
  settings: z.unknown(),
  keep: z.array(z.string().max(500)).max(1000).default([]),
  replace: z.array(z.string().max(500)).max(1000).default([]),
});
// ids are the play order: the first selected video plays first; no batch size limit.
const mergeIds = z.array(z.string().min(1).max(100)).min(2);
const translateOption = z.object({
  targetLanguage: z.string().max(20),
  backend: z.enum(translationBackendIds).default('deepl'),
});
// 成片优先：勾选后先创建合并成片，再用同一套成片时长生成字幕。
const captionOptions = z.object({ translate: translateOption.optional() });
const mergeSchema = z.object({ ids: mergeIds, captions: captionOptions.optional() });
const mergeGroupsSchema = z.object({
  groups: z.array(mergeIds).min(1),
  captions: captionOptions.optional(),
});
const jobActionSchema = z.object({
  action: z.enum(['cancel', 'start', 'delete']),
  ids: z.array(z.string().min(1).max(100)).optional(),
});
const translateBatchSchema = z.object({
  ids: z.array(z.string().min(1).max(100)).min(1),
  targetLanguage: z.string().max(20),
  backend: z.enum(translationBackendIds).default('deepl'),
});
const captionMergeSchema = z.object({
  ids: mergeIds,
  translate: translateOption.optional(),
  mergeId: z.string().max(100).optional(),
});
const captionMergeGroupsSchema = z.object({
  groups: z.array(mergeIds).min(1),
  translate: translateOption.optional(),
});
const quickTextSchema = z.object({
  text: z.string().min(1).max(MAX_QUICK_TEXT_CHARS),
  targetLanguage: z.string().max(20),
  backend: z.enum(translationBackendIds).default('deepl'),
});
export async function buildApp() {
  // Node 22 loads local credentials without a dependency; existing env vars take precedence.
  for (const name of ['.env.local', '.env']) {
    try {
      process.loadEnvFile(path.join(ROOT, name));
    } catch {}
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' && !process.env.NODE_USE_ENV_PROXY)
    console.warn(
      '检测到 NODE_TLS_REJECT_UNAUTHORIZED=0（HTTPS 证书校验被关闭）；建议用 npm run dev / npm run server 启动以自动清理',
    );
  await initPaths();
  await loadAssets();
  await loadPresetAssets();
  await batchQueue.load();
  await mergeManager.load();
  await captionMergeManager.load();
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
    logError('http', e, { method: req.method, url: req.url.split('?')[0] });
    return reply.code(e.statusCode ?? 400).send({ error: e.message });
  });
  await app.register(multipart, {
    limits: { fileSize: 2 * 1024 * 1024 * 1024, fields: 5 },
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
  app.post('/api/merges', async (req) => {
    const { ids, captions } = mergeSchema.parse(req.body);
    return operationProgress.track(
      'merge',
      '正在校验并合并成片',
      captions ? 2 : 1,
      async (report) => {
        const merge = await mergeManager.create(ids, batchQueue.jobs, (ratio) =>
          report(Math.max(0, Math.min(1, ratio))),
        );
        if (!captions) {
          report(1, '合并成片已完成');
          return { merge };
        }
        report(1, '正在生成对应合并字幕');
        try {
          const result = await captionMergeManager.create(
            ids,
            batchQueue.jobs,
            captions.translate,
            { mergeId: merge.id, durations: merge.sourceDurations },
            (ratio) => report(1 + Math.max(0, Math.min(1, ratio))),
          );
          report(2, '合并字幕已完成');
          return { merge, captionMerge: result.merge, warning: result.warning };
        } catch (e) {
          // 成片已完成：字幕失败单独报告，不回滚视频。
          logError('merge-caption', e, { mergeId: merge.id });
          report(2, '合并字幕未完成，成片已保留');
          return { merge, captionError: e instanceof Error ? e.message : String(e) };
        }
      },
    );
  });
  app.post('/api/merges/:id/delete', async (req) =>
    mergeManager.remove((req.params as { id: string }).id),
  );
  // 分类一键删除：三个入口各自只删除对应类别的产物与记录。
  app.post('/api/merges/delete-all', async () => mergeManager.removeAll());
  // 分组合并：每组按给定顺序创建一条合并记录，单组失败不影响其余分组。
  app.post('/api/merges/groups', async (req) => {
    const { groups, captions } = mergeGroupsSchema.parse(req.body);
    return operationProgress.track(
      'merge-groups',
      `正在分组合并 ${groups.length} 组${captions ? '成片与对应字幕' : '成片'}`,
      groups.length,
      async (report) => {
        const merges: MergeRecord[] = [];
        const captionMerges: CaptionMergeRecord[] = [];
        const errors: { group: number; error: string }[] = [];
        for (const [index, ids] of groups.entries()) {
          // done 即已处理完的组数（包含失败的组），单项失败不中断整批。
          report(index, `正在合并第 ${index + 1}/${groups.length} 组`);
          try {
            // 带对应字幕时，一组的前半段给成片、后半段给字幕，避免进度回退。
            const scale = captions ? 0.5 : 1;
            const merge = await mergeManager.create(ids, batchQueue.jobs, (ratio) =>
              report(index + scale * Math.max(0, Math.min(1, ratio))),
            );
            merges.push(merge);
            if (captions) {
              try {
                const result = await captionMergeManager.create(
                  ids,
                  batchQueue.jobs,
                  captions.translate,
                  { mergeId: merge.id, durations: merge.sourceDurations },
                  (ratio) => report(index + 0.5 + 0.5 * Math.max(0, Math.min(1, ratio))),
                );
                captionMerges.push(result.merge);
                if (result.warning)
                  errors.push({ group: index + 1, error: result.warning });
              } catch (e) {
                logError('merge-group-caption', e, { group: index + 1 });
                errors.push({
                  group: index + 1,
                  error: '合并字幕失败：' + (e instanceof Error ? e.message : String(e)),
                });
              }
            }
          } catch (e) {
            logError('merge-group', e, { group: index + 1 });
            errors.push({ group: index + 1, error: e instanceof Error ? e.message : String(e) });
          }
        }
        report(groups.length, '正在整理分组结果');
        return { merges, captionMerges, errors };
      },
    );
  });
  app.get('/api/caption-merges', async () => ({ captionMerges: captionMergeManager.merges }));
  app.post('/api/caption-merges', async (req) => {
    const { ids, translate, mergeId } = captionMergeSchema.parse(req.body);
    return operationProgress.track(
      'caption-merge',
      translate ? '正在合并字幕并生成译文' : '正在读取时长并合并字幕',
      1,
      async (report) => {
        let durations: number[] | undefined;
        if (mergeId) {
          const record = mergeManager.merges.find((item) => item.id === mergeId);
          if (!record) throw new Error('找不到合并成片记录');
          if (record.sources.map((source) => source.id).join(',') !== ids.join(','))
            throw new Error('选中顺序与合并成片不一致，无法生成对应字幕');
          durations = record.sourceDurations;
        }
        const result = await captionMergeManager.create(
          ids,
          batchQueue.jobs,
          translate,
          { mergeId, durations },
          (ratio) => report(Math.max(0, Math.min(1, ratio))),
        );
        report(1, '合并字幕已完成');
        return result;
      },
    );
  });
  app.post('/api/caption-merges/groups', async (req) => {
    const { groups, translate } = captionMergeGroupsSchema.parse(req.body);
    return operationProgress.track(
      'caption-merge-groups',
      `正在分组合并 ${groups.length} 组字幕`,
      groups.length,
      async (report) =>
        captionMergeManager.createGroups(groups, batchQueue.jobs, translate, (done, label) =>
          report(done, label),
        ),
    );
  });
  app.post('/api/caption-merges/:id/translate', async (req) => {
    const { id } = idSchema.parse(req.params);
    const { targetLanguage, backend } = translateOption.parse(req.body);
    return operationProgress.track(
      'caption-merge-translate',
      `正在用 ${translationBackendShort(backend)} 翻译合并字幕`,
      1,
      async (report) => {
        const merge = await captionMergeManager.translateRecord(
          id,
          targetLanguage,
          backend,
          (ratio) => report(Math.max(0, Math.min(1, ratio))),
        );
        report(1, '合并字幕译文已生成');
        return { merge };
      },
    );
  });
  app.post('/api/caption-merges/:id/delete', async (req) =>
    captionMergeManager.remove((req.params as { id: string }).id),
  );
  app.post('/api/caption-merges/delete-all', async () => captionMergeManager.removeAll());
  app.post('/api/caption-merges/delete-translations', async () =>
    captionMergeManager.removeTranslations(),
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
  // 校对弹窗「翻译」tab 的落盘入口：只写回已关联的译文 SRT，不改任务状态。
  app.post('/api/jobs/:id/translation', async (req) => {
    const { lines } = z.object({ lines: z.unknown() }).parse(req.body);
    return batchQueue.saveTranslation((req.params as { id: string }).id, lines);
  });
  app.get('/api/translate/backends', async () => ({ backends: await probeTranslators() }));
  /** 快捷翻译：把非空行逐行交给选中的后端，再按原位置回填，保持行数与空行。 */
  const quickTranslate = (
    texts: string[],
    target: TranslationLanguage,
    backend: TranslationBackend,
  ) => getTranslator(backend).translate(texts, target);
  app.post('/api/quick-translate/text', async (req) => {
    const { text, targetLanguage, backend } = quickTextSchema.parse(req.body);
    if (!isTranslationLanguage(targetLanguage)) throw new Error('不支持的翻译目标语言');
    return {
      text: await translateQuickText(text, targetLanguage, backend, quickTranslate),
    };
  });
  // TXT 与 SRT 翻译一致：逐行对齐、可选后端、输出纯文本文件；其它文档固定 baidu-doc，译文不解析直接下载。
  app.post('/api/quick-translate/file', async (req) => {
    let targetLanguage = '';
    let backend: TranslationBackend = 'deepl';
    let filename = '';
    let buffer: Buffer | null = null;
    for await (const part of req.parts()) {
      if (part.type === 'field') {
        if (part.fieldname === 'targetLanguage') targetLanguage = String(part.value);
        if (part.fieldname === 'backend' && isTranslationBackend(String(part.value)))
          backend = String(part.value) as TranslationBackend;
      } else if (part.type === 'file' && part.fieldname === 'file') {
        filename = part.filename;
        buffer = await part.toBuffer();
      }
    }
    if (!buffer || !filename) throw new Error('没有收到文件');
    if (!isTranslationLanguage(targetLanguage)) throw new Error('不支持的翻译目标语言');
    const format = baiduDocFormatOf(filename);
    if (!format)
      throw new Error('仅支持 doc/docx/xls/xlsx/ppt/pptx/xml/html/htm/txt/pdf 文件');
    if (buffer.byteLength > BAIDU_DOC_MAX_CONTENT_BYTES) throw new Error('文档超过 50M 上限');
    let content: Buffer;
    let text: string | undefined;
    let effectiveBackend: TranslationBackend = backend;
    let outFormat = format;
    if (format === 'txt') {
      text = await translateQuickText(buffer.toString('utf8'), targetLanguage, backend, quickTranslate);
      content = Buffer.from(text, 'utf8');
    } else {
      effectiveBackend = 'baidu-doc';
      const result = await translateDocument(filename, buffer, targetLanguage);
      content = result.buffer;
      outFormat = result.format;
    }
    const name = quickFileName(targetLanguage, effectiveBackend, outFormat);
    await writeFile(path.join(OUT, name), content);
    return {
      name,
      url: '/outputs/' + encodeURIComponent(name),
      ...(text === undefined ? {} : { text }),
    };
  });
  app.post('/api/jobs/:id/translate', async (req) => {
    const { targetLanguage, backend } = z
      .object({
        targetLanguage: z.string().max(20),
        backend: z.enum(translationBackendIds).default('deepl'),
      })
      .parse(req.body);
    return operationProgress.track(
      'translate',
      `正在用 ${translationBackendShort(backend)} 生成译文字幕`,
      1,
      async (report) => {
        const result = await batchQueue.translate(
          (req.params as { id: string }).id,
          targetLanguage,
          backend,
          (ratio) => report(Math.max(0, Math.min(1, ratio))),
        );
        report(1, '译文字幕已生成');
        return result;
      },
    );
  });
  app.post('/api/jobs/actions', async (req) => {
    const { action, ids } = jobActionSchema.parse(req.body);
    return batchQueue.batchAction(action, ids);
  });
  app.post('/api/jobs/translate-batch', async (req) => {
    const { ids, targetLanguage, backend } = translateBatchSchema.parse(req.body);
    return operationProgress.track(
      'translate-batch',
      `正在翻译 ${ids.length} 个任务`,
      ids.length,
      async (report) =>
        batchQueue.translateMany(ids, targetLanguage, backend, (done, label) => report(done, label)),
    );
  });
  app.post('/api/jobs/:id/review', async (req) => {
    const { review } = z.object({ review: z.boolean() }).parse(req.body);
    return batchQueue.setReview((req.params as { id: string }).id, review);
  });
  app.post('/api/jobs/:id/translate-after-render', async (req) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    return batchQueue.setTranslateAfterRender((req.params as { id: string }).id, enabled);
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
    return { inputProps: videoPropsDraftSchema.parse(job.props), compositionId: 'Audiogram' };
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
          'data: ' +
            JSON.stringify({
              jobs: batchQueue.jobs,
              merges: mergeManager.merges,
              captionMerges: captionMergeManager.merges,
              operations: operationProgress.operations,
            }) +
            '\n\n',
        );
    };
    // jobs 快照可能接近 1MB，进度上报又很频繁：只发几十字节的独立事件，
    // 避免每个批次都重复推送全量任务数据。
    const sendOperations = () => {
      if (!reply.raw.destroyed)
        reply.raw.write(
          'event: operations\ndata: ' +
            JSON.stringify({ operations: operationProgress.operations }) +
            '\n\n',
        );
    };
    send();
    batchQueue.on('change', send);
    mergeManager.on('change', send);
    captionMergeManager.on('change', send);
    operationProgress.on('change', sendOperations);
    const heartbeat = setInterval(() => {
      if (!reply.raw.destroyed) reply.raw.write(': keepalive\n\n');
    }, 15000);
    reply.raw.on('close', () => {
      clearInterval(heartbeat);
      batchQueue.off('change', send);
      mergeManager.off('change', send);
      captionMergeManager.off('change', send);
      operationProgress.off('change', sendOperations);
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
  installCrashLogger();
  // The start wrapper already cleaned up before spawning us.
  if (!process.env.ACV_START_WRAPPER) await runStartupCleanup();
  const app = await buildApp();
  await app.listen({ port: 3001, host: '127.0.0.1' });
  let stopping = false;
  const stop = async (detached = false) => {
    if (stopping) return;
    stopping = true;
    for (const job of batchQueue.jobs)
      if (['normalizing', 'transcribing', 'rendering', 'translating'].includes(job.status))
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
