import type { readFile as readFileType } from 'node:fs/promises';
import { BatchQueue, type Job } from '../server/batch';
import { CAPTION_TEXT_MAX, defaultForm } from '../src/schema';
const until = async (check: () => boolean) => {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('状态没有按预期推进');
};
function createQueue(overrides: ConstructorParameters<typeof BatchQueue>[0] = {}) {
  return new BatchQueue({
    getAsset: (id) => {
      if (id === 'missing') throw new Error('文件不存在');
      return {
        id,
        name: 'sample.wav',
        filename: 'sample.wav',
        kind: 'audio',
        url: '/media/sample.wav',
        bytes: 100,
      };
    },
    safeOutputName: () => 'sample',
    normalizeAudio: async () => ({ path: 'normalized.wav', durationMs: 1000 }),
    trimForAsr: async () => 'trimmed.wav',
    selectAdapter: async () => ({
      adapter: {
        id: 'whisper-cpp',
        isAvailable: async () => true,
        transcribe: async () => [{ text: 'original', startMs: 0, endMs: 1000 }],
      },
      modelId: 'tiny.en',
    }),
    renderVideo: async () => {},
    writeFile: async () => {},
    rename: async () => {},
    readFile: async () => {
      throw Object.assign(new Error(), { code: 'ENOENT' });
    },
    ...overrides,
  });
}
describe('批量队列状态机（注入模拟外部引擎）', () => {
  it('校对暂停不占用队列，并能处理三个文件', async () => {
    const queue = createQueue();
    const jobs = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }, { assetId: 'c' }],
      settings: defaultForm,
    });
    await until(() => jobs.every((j) => j.status === 'awaiting-review'));
    expect(jobs).toHaveLength(3);
    expect(jobs.every((j) => j.progress === 40)).toBe(true);
  });
  it('改字后确认，渲染使用修改后的字幕', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    queue.approve(job.id, [{ text: 'corrected', startMs: 0, endMs: 1000 }]);
    await until(() => job.status === 'done');
    expect(job.props?.lines[0].text).toBe('corrected');
    expect(job.output).toMatch(/mp4$/);
    expect(job.progress).toBe(100);
  });
  it('只允许校对状态确认', () => {
    const queue = createQueue();
    expect(() => queue.approve('missing', [])).toThrow();
  });
  it('关闭校对直接渲染', async () => {
    const queue = createQueue();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false, width: 1280, height: 720, fps: 24 },
    });
    await until(() => job.status === 'done');
    expect(job.props?.width).toBe(1280);
    expect(job.props?.height).toBe(720);
    expect(job.props?.fps).toBe(24);
  });
  it('转录单行超限仍保留原始稿并强制待校对，关闭字数限制后越界也能确认渲染', async () => {
    const long = 'x'.repeat(CAPTION_TEXT_MAX + 20);
    const queue = createQueue({
      selectAdapter: async () => ({
        adapter: {
          id: 'whisper-cpp',
          isAvailable: async () => true,
          transcribe: async () => [{ text: long, startMs: 0, endMs: 1000 }],
        },
        modelId: 'tiny.en',
      }),
    });
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'awaiting-review');
    expect(job.stage).toContain(`超过单行 ${CAPTION_TEXT_MAX} 字`);
    expect(job.notice).toContain('第 1 段');
    expect(job.props?.lines[0].text).toBe(long);
    queue.approve(job.id, job.props!.lines);
    await until(() => job.status === 'done');
    expect(job.props?.lines[0].text).toBe(long);
  });
  it('拒绝空批次、缺失资产和过量并发', () => {
    const queue = createQueue();
    expect(() => queue.submit({ files: [], settings: defaultForm })).toThrow();
    expect(() =>
      queue.submit({ files: [{ assetId: 'missing' }], settings: defaultForm }),
    ).toThrow();
    expect(() =>
      queue.submit({ files: [{ assetId: 'a' }], settings: { ...defaultForm, jobConcurrency: 20 } }),
    ).toThrow();
  });
  it('输出名称唯一，不覆盖同名音频', async () => {
    const queue = createQueue();
    const jobs = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }],
      settings: defaultForm,
    });
    await until(() => jobs.every((j) => j.status === 'awaiting-review'));
    expect(jobs[0].stem).not.toBe(jobs[1].stem);
  });
});
describe('转录完成前调整是否等待校对', () => {
  const gated = () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = createQueue({
      selectAdapter: async () => ({
        adapter: {
          id: 'whisper-cpp',
          isAvailable: async () => true,
          transcribe: async () => {
            await gate;
            return [{ text: 'original', startMs: 0, endMs: 1000 }];
          },
        },
        modelId: 'tiny.en',
      }),
    });
    return { queue, release };
  };
  it('转录中关闭需校对，完成后直接渲染并推送队列变更', async () => {
    const { queue, release } = gated();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'transcribing');
    const changes: boolean[] = [];
    queue.on('change', (jobs: typeof queue.jobs) => changes.push(jobs[0].settings.review));
    queue.setReview(job.id, false);
    expect(job.settings.review).toBe(false);
    expect(changes).toEqual([false]);
    release();
    await until(() => job.status === 'done');
    expect(job.output).toMatch(/mp4$/);
  });
  it('转录中重新开启需校对，完成后停在待校对', async () => {
    const { queue, release } = gated();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'transcribing');
    queue.setReview(job.id, true);
    expect(job.settings.review).toBe(true);
    release();
    await until(() => job.status === 'awaiting-review');
    expect(job.props?.lines[0].text).toBe('original');
    queue.approve(job.id, job.props!.lines);
    await until(() => job.status === 'done');
  });
  it('排队中/处理音频阶段也能调整，转录完成后按新值停在待校对', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = createQueue({
      normalizeAudio: async () => {
        await gate;
        return { path: 'normalized.wav', durationMs: 1000 };
      },
    });
    const [first, second] = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => first.status === 'normalizing');
    expect(second.status).toBe('pending');
    queue.setReview(first.id, true);
    queue.setReview(second.id, true);
    expect(first.settings.review).toBe(true);
    expect(second.settings.review).toBe(true);
    release();
    await until(() => first.status === 'awaiting-review' && second.status === 'awaiting-review');
  });
  it('转录完成后拒绝调整，且不改动任务', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    const before = JSON.stringify(job);
    expect(() => queue.setReview(job.id, false)).toThrow('转录完成前');
    expect(JSON.stringify(job)).toBe(before);
  });
});
describe('删除任务', () => {
  it('从队列移除并推送变更，重复删除被拒绝', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    const snapshots: string[][] = [];
    queue.on('change', (jobs: typeof queue.jobs) => snapshots.push(jobs.map((j) => j.id)));
    expect(queue.remove(job.id).id).toBe(job.id);
    expect(queue.jobs).toHaveLength(0);
    expect(snapshots).toEqual([[]]);
    expect(() => queue.get(job.id)).toThrow('任务不存在');
    expect(() => queue.remove(job.id)).toThrow('任务不存在');
  });
  it('删除转录中的任务会中止转录，且不会回到队列', async () => {
    let signal: AbortSignal | undefined;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = createQueue({
      selectAdapter: async (req) => {
        signal = req.signal;
        return {
          adapter: {
            id: 'whisper-cpp',
            isAvailable: async () => true,
            transcribe: async () => {
              await gate;
              return [{ text: 'original', startMs: 0, endMs: 1000 }];
            },
          },
          modelId: 'tiny.en',
        };
      },
    });
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'transcribing');
    const snapshots: string[][] = [];
    queue.on('change', (jobs: typeof queue.jobs) => snapshots.push(jobs.map((j) => j.id)));
    queue.remove(job.id);
    expect(signal?.aborted).toBe(true);
    release();
    await until(() => snapshots.length >= 2);
    expect(snapshots.every((ids) => !ids.includes(job.id))).toBe(true);
    expect(queue.jobs).toHaveLength(0);
  });
});
describe('单任务编辑和重新渲染', () => {
  it('已完成任务支持修改画布/标题/字幕并生成新输出', async () => {
    const queue = createQueue();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    const oldOutput = job.output;
    const oldStem = job.stem;
    queue.edit(job.id, {
      settings: { ...job.settings, title: 'edited', width: 720, height: 1280, fps: 24 },
      lines: [{ text: 'corrected', startMs: 0, endMs: 1000 }],
    });
    expect(job.status).toBe('ready');
    expect(job.output).toBe(oldOutput);
    expect(job.outputStale).toBe(true);
    expect(job.props?.width).toBe(720);
    expect(job.props?.title).toBe('edited');
    expect(job.props?.lines[0].text).toBe('corrected');
    queue.retry(job.id);
    await until(() => job.status === 'done');
    expect(job.stem).not.toBe(oldStem);
    expect(job.output).not.toBe(oldOutput);
    expect(job.outputStale).toBe(false);
  });
  it('重新渲染保留人工校对，不重新调用ASR', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    queue.edit(job.id, {
      settings: job.settings,
      lines: [{ text: 'keep edits', startMs: 0, endMs: 1000 }],
      render: true,
    });
    await until(() => job.status === 'done');
    queue.edit(job.id, { settings: { ...job.settings, title: 'new title' }, render: true });
    await until(() => job.status === 'done');
    expect(job.props?.lines[0].text).toBe('keep edits');
  });
  it('更换ASR参数必须明确重新转录，普通渲染拒绝且不改变任务', async () => {
    const queue = createQueue();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    expect(() =>
      queue.edit(job.id, { settings: { ...job.settings, language: 'auto' }, render: true }),
    ).toThrow('重新转录');
    expect(job.status).toBe('done');
    expect(job.settings.language).toBe('en');
    queue.edit(job.id, { settings: { ...job.settings, language: 'auto' } });
    expect(job.needsTranscription).toBe(true);
    queue.edit(job.id, { settings: job.settings, render: true, retranscribe: true });
    await until(() => job.status === 'done');
    expect(job.needsTranscription).toBe(false);
  });
  it('重新转录与保存共用一次 edit，未保存的转录设置会一并落盘', async () => {
    const queue = createQueue();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    expect(job.transcriptionConfig?.language).toBe('en');
    queue.edit(job.id, {
      settings: { ...job.settings, language: 'auto' },
      render: true,
      retranscribe: true,
    });
    expect(job.settings.language).toBe('auto');
    expect(job.needsTranscription).toBe(true);
    await until(() => job.status === 'done');
    expect(job.transcriptionConfig?.language).toBe('auto');
    expect(job.needsTranscription).toBe(false);
  });
  it('转录失败任务保存设置后仍待重新转录，重试沿用已保存设置', async () => {
    const failed: Job = {
      id: 'failed',
      assetId: 'a',
      name: 'sample.wav',
      title: '失败任务',
      status: 'error',
      progress: 0,
      stage: '转录失败',
      settings: { ...defaultForm, review: false },
      createdAt: '2026-01-01T00:00:00.000Z',
      stem: 'failed',
    };
    const queue = createQueue({
      readFile: (async () => JSON.stringify([failed])) as unknown as typeof readFileType,
    });
    await queue.load();
    const job = queue.jobs[0];
    expect(job.needsTranscription).toBe(true);
    queue.edit(job.id, { settings: { ...job.settings, language: 'auto' } });
    expect(job.settings.language).toBe('auto');
    expect(job.status).toBe('error');
    expect(job.stage).toBe('修改已保存，请重新转录');
    expect(job.needsTranscription).toBe(true);
    queue.retry(job.id);
    await until(() => job.status === 'done');
    expect(job.settings.language).toBe('auto');
    expect(job.transcriptionConfig?.language).toBe('auto');
  });
  it('转录参数改回后不残留待重新转录，重试只重新渲染', async () => {
    let transcribeCalls = 0;
    const queue = createQueue({
      selectAdapter: async () => ({
        adapter: {
          id: 'whisper-cpp',
          isAvailable: async () => true,
          transcribe: async () => {
            transcribeCalls++;
            return [{ text: 'original', startMs: 0, endMs: 1000 }];
          },
        },
        modelId: 'tiny.en',
      }),
    });
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    expect(transcribeCalls).toBe(1);
    queue.edit(job.id, { settings: { ...job.settings, language: 'auto' } });
    expect(job.needsTranscription).toBe(true);
    queue.edit(job.id, { settings: { ...job.settings, language: 'en' } });
    expect(job.needsTranscription).toBe(false);
    queue.retry(job.id);
    await until(() => job.status === 'done');
    expect(transcribeCalls).toBe(1);
  });
  it('转录参数纯往返不把成片标旧版，也不退回待渲染', async () => {
    const queue = createQueue();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    const before = {
      output: job.output,
      stem: job.stem,
      stage: job.stage,
      progress: job.progress,
    };
    queue.edit(job.id, { settings: { ...job.settings, language: 'auto' } });
    expect(job.outputStale).toBeFalsy();
    expect(job.status).toBe('done');
    queue.edit(job.id, { settings: { ...job.settings, language: 'en' } });
    expect(job.outputStale).toBeFalsy();
    expect(job.status).toBe('done');
    expect(job.needsTranscription).toBe(false);
    expect(job.output).toBe(before.output);
    expect(job.stem).toBe(before.stem);
    expect(job.stage).toBe(before.stage);
    expect(job.progress).toBe(before.progress);
  });
  it('载入旧队列按当前设置重算待重新转录，不信任落盘历史标记', async () => {
    const source = createQueue();
    const [job] = source.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    const snapshot = JSON.parse(JSON.stringify(job));
    snapshot.needsTranscription = true;
    const restored = createQueue({ readFile: (async () => JSON.stringify([snapshot])) as unknown as typeof readFileType });
    await restored.load();
    expect(restored.jobs[0].needsTranscription).toBe(false);
    snapshot.settings.language = 'auto';
    const drifted = createQueue({ readFile: (async () => JSON.stringify([snapshot])) as unknown as typeof readFileType });
    await drifted.load();
    expect(drifted.jobs[0].needsTranscription).toBe(true);
  });
  it('处理中的任务不允许改设置', () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    expect(() => queue.edit(job.id, { settings: job.settings })).toThrow('正在处理');
  });
  it('拒绝没有上传的标题图片及无效画布', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    expect(() =>
      queue.edit(job.id, {
        settings: { ...job.settings, titleImage: 'http://example.com/cover.png' },
      }),
    ).toThrow('标题图片');
    expect(() => queue.edit(job.id, { settings: { ...job.settings, width: 721 } })).toThrow();
  });
});
describe('新任务保留模型原始分段', () => {
  it('多句/超长片段和时间原样输出，不调用估算切句', async () => {
    const raw = [
      {
        text: 'Good evening. My name is Fabio, I will be your waiter for tonight. May I take your order?',
        startMs: 127,
        endMs: 893,
      },
      { text: 'One very long model segment '.repeat(8).trim(), startMs: 910, endMs: 1000 },
    ];
    const queue = createQueue({
      selectAdapter: async () => ({
        adapter: { id: 'whisper-cpp', isAvailable: async () => true, transcribe: async () => raw },
        modelId: 'tiny.en',
      }),
    });
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: defaultForm,
    });
    await until(() => job.status === 'awaiting-review');
    expect(job.props?.lines).toEqual(raw);
    expect(job.sourceCaptions).toEqual(raw);
    expect(job.props?.lines).toHaveLength(2);
  });
  it('恢复原模型分段只返回草稿，不覆盖已校对内容', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    queue.edit(job.id, {
      settings: job.settings,
      lines: [{ text: 'manual correction', startMs: 100, endMs: 900 }],
    });
    const before = JSON.stringify(job);
    const result = queue.originalSegments(job.id);
    expect(result.lines).toEqual([{ text: 'original', startMs: 0, endMs: 1000 }]);
    expect(JSON.stringify(job)).toBe(before);
  });
  it('无原始分段的旧任务要求重新转录，不能反推时间', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    job.sourceCaptions = undefined;
    expect(() => queue.originalSegments(job.id)).toThrow('重新转录');
  });
});
describe('任务展示用的计时与模型字段', () => {
  it('完成的任务记录实际模型、转录耗时、渲染耗时与起止时间', async () => {
    const queue = createQueue();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    expect(job.modelUsed).toBe('tiny.en');
    expect(job.transcriptionMs).toBeGreaterThanOrEqual(0);
    expect(job.renderMs).toBeGreaterThanOrEqual(0);
    expect(job.startedAt).toMatch(/^\d{4}-/);
    expect(job.finishedAt).toMatch(/^\d{4}-/);
  });
  it('待校对时只完成转录计时，确认后才补上渲染耗时', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    expect(job.modelUsed).toBe('tiny.en');
    expect(job.transcriptionMs).toBeGreaterThanOrEqual(0);
    expect(job.renderMs).toBeUndefined();
    expect(job.finishedAt).toBeUndefined();
    queue.approve(job.id, job.props!.lines);
    await until(() => job.status === 'done');
    expect(job.renderMs).toBeGreaterThanOrEqual(0);
    expect(job.finishedAt).toBeTruthy();
  });
  it('重新渲染保留转录信息，重新转录后重新记录模型与耗时', async () => {
    const queue = createQueue();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    const firstTranscriptionMs = job.transcriptionMs;
    const firstStartedAt = job.startedAt;
    queue.edit(job.id, { settings: { ...job.settings, title: 'edited' }, render: true });
    await until(() => job.status === 'done');
    expect(job.modelUsed).toBe('tiny.en');
    expect(job.transcriptionMs).toBe(firstTranscriptionMs);
    expect(job.renderMs).toBeGreaterThanOrEqual(0);
    expect(job.startedAt).toBe(firstStartedAt);
    queue.edit(job.id, { settings: job.settings, render: true, retranscribe: true });
    await until(() => job.status === 'done');
    expect(job.modelUsed).toBe('tiny.en');
    expect(job.transcriptionMs).toBeGreaterThanOrEqual(0);
    expect(job.renderMs).toBeGreaterThanOrEqual(0);
  });
});

describe('任务只关联一份译文字幕', () => {
  const ready = async (queue: BatchQueue) => {
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    return job;
  };
  const translationQueue = () => {
    const files: string[] = [];
    const queue = createQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async (texts: string[]) => texts.map(() => '译文'),
      }),
      writeFile: async (file) => {
        files.push(String(file));
      },
    });
    return { queue, files };
  };
  it('新译文覆盖关联，不区分本地或联网翻译', async () => {
    const { queue, files } = translationQueue();
    const job = await ready(queue);
    await queue.translate(job.id, 'zh', 'deepl');
    expect(job.translation?.language).toBe('zh');
    expect(job.translation?.backend).toBe('deepl');
    const first = job.translation?.url;
    await queue.translate(job.id, 'en', 'local-llm');
    expect(job.translation?.language).toBe('en');
    expect(job.translation?.backend).toBe('local-llm');
    expect(job.translation?.url).toBe(
      '/outputs/' + encodeURIComponent(job.stem + '.en.local-llm.srt'),
    );
    expect(job.translation?.url).not.toBe(first);
    expect((job as Job & { translations?: unknown }).translations).toBeUndefined();
    expect(files.some((file) => file.endsWith('.zh.deepl.srt'))).toBe(true);
    expect(files.some((file) => file.endsWith('.en.local-llm.srt'))).toBe(true);
    expect(job.props?.lines[0].text).toBe('original');
  });
  it('手动与批量翻译都按任务记录最近一次翻译耗时', async () => {
    const queue = createQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async (texts: string[]) => {
          await new Promise((resolve) => setTimeout(resolve, 12));
          return texts.map(() => '译文');
        },
      }),
    });
    const job = await ready(queue);
    expect(job.translationMs).toBeUndefined();
    await queue.translate(job.id, 'zh', 'deepl');
    expect(job.translationMs).toBeGreaterThanOrEqual(10);
    await queue.translateMany([job.id], 'ja');
    expect(job.translation?.language).toBe('ja');
    expect(job.translationMs).toBeGreaterThanOrEqual(10);
  });
  it('批量翻译逐个生成，单个失败不影响其余任务', async () => {
    const { queue } = translationQueue();
    const job = await ready(queue);
    const progress: [number, string | undefined][] = [];
    const result = await queue.translateMany([job.id, 'missing'], 'ja', 'deepl', (done, label) =>
      progress.push([done, label]),
    );
    expect(result.results).toHaveLength(1);
    expect(result.results[0].id).toBe(job.id);
    expect(result.errors[0].error).toContain('任务不存在');
    expect(job.translation?.language).toBe('ja');
    expect(progress).toEqual([
      [0, '正在翻译第 1/2 个任务'],
      [1, '正在翻译第 2/2 个任务'],
      [2, '正在整理翻译结果'],
    ]);
  });
  it('批量翻译把后端批次比例映射到当前任务的进度区间', async () => {
    const queue = createQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async (texts: string[], _target, onProgress?: (ratio: number) => void) => {
          onProgress?.(0.5);
          onProgress?.(1);
          return texts.map(() => '译文');
        },
      }),
    });
    const job = await ready(queue);
    const progress: number[] = [];
    await queue.translateMany([job.id, 'missing'], 'ja', 'deepl', (done) => progress.push(done));
    expect(progress).toEqual([0, 0.5, 1, 1, 2]);
  });
  it('加载旧版多后端译文时只保留最新一份', async () => {
    const legacy = [
      {
        id: 'old',
        assetId: 'a',
        name: 'a.ogg',
        title: '旧任务',
        status: 'done',
        progress: 100,
        stage: '',
        settings: defaultForm,
        createdAt: '2026-01-01T00:00:00.000Z',
        stem: 'old',
        translations: [
          {
            language: 'zh',
            url: '/outputs/old.zh.deepl.srt',
            backend: 'deepl',
            createdAt: '2026-01-01',
          },
          {
            language: 'en',
            url: '/outputs/old.en.local-llm.srt',
            backend: 'local-llm',
            createdAt: '2026-02-01',
          },
        ],
      },
    ];
    const queue = createQueue({
      readFile: (async () => JSON.stringify(legacy)) as unknown as typeof readFileType,
    });
    await queue.load();
    expect(queue.jobs[0].translation?.url).toBe('/outputs/old.en.local-llm.srt');
    expect((queue.jobs[0] as Job & { translations?: unknown }).translations).toBeUndefined();
  });
});
describe('渲染后翻译列入任务调度', () => {
  const translatedQueue = (overrides: ConstructorParameters<typeof BatchQueue>[0] = {}) => {
    const calls: string[] = [];
    const files: string[] = [];
    const queue = createQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async (texts: string[], target: string) => {
          calls.push(target);
          return texts.map(() => '译文');
        },
      }),
      writeFile: async (file) => {
        files.push(String(file));
      },
      ...overrides,
    });
    return { queue, calls, files };
  };
  const settings = {
    ...defaultForm,
    review: false,
    translateAfterRender: true,
  };
  it('渲染完成后按任务设置的语言与后端生成译文', async () => {
    const { queue, calls, files } = translatedQueue();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...settings, translateLanguage: 'ja', translateBackend: 'local-llm' },
    });
    await until(() => job.status === 'done');
    expect(calls).toEqual(['ja']);
    expect(job.translation?.language).toBe('ja');
    expect(job.translation?.backend).toBe('local-llm');
    expect(job.translation?.url).toBe(
      '/outputs/' + encodeURIComponent(job.stem + '.ja.local-llm.srt'),
    );
    expect(job.output).toMatch(/mp4$/);
    expect(job.progress).toBe(100);
    expect(job.translationMs).toBeGreaterThanOrEqual(0);
    expect(files.some((file) => file.endsWith('.ja.local-llm.srt'))).toBe(true);
    expect(job.props?.lines[0].text).toBe('original');
  });
  it('默认不开启渲染后翻译', async () => {
    const { queue, calls } = translatedQueue();
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'done');
    expect(calls).toEqual([]);
    expect(job.translation).toBeUndefined();
    expect(job.translationMs).toBeUndefined();
  });
  it('渲染期间临时打开「需翻译」，渲染结束后按新值执行', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { queue, calls } = translatedQueue({
      renderVideo: async () => {
        await gate;
      },
    });
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'rendering');
    queue.setTranslateAfterRender(job.id, true);
    expect(job.settings.translateAfterRender).toBe(true);
    release();
    await until(() => job.status === 'done');
    expect(calls).toEqual(['zh']);
    expect(job.translation?.backend).toBe('deepl');
  });
  it('校对阶段临时关闭「需翻译」，确认后不再翻译', async () => {
    const { queue, calls } = translatedQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: { ...settings, review: true } });
    await until(() => job.status === 'awaiting-review');
    // 校对阶段仍在渲染完成前，「需翻译」可临时调整。
    expect(() => queue.setTranslateAfterRender(job.id, false)).not.toThrow();
    queue.approve(job.id, job.props!.lines);
    await until(() => job.status === 'done');
    expect(calls).toEqual([]);
    expect(job.translation).toBeUndefined();
  });
  it('翻译中与已完成都拒绝调整，且不改动任务', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { queue } = translatedQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async (texts: string[]) => {
          await gate;
          return texts.map(() => '译文');
        },
      }),
    });
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings });
    await until(() => job.status === 'translating');
    const before = JSON.stringify(job);
    expect(() => queue.setTranslateAfterRender(job.id, false)).toThrow('渲染完成前');
    expect(JSON.stringify(job)).toBe(before);
    release();
    await until(() => job.status === 'done');
    expect(() => queue.setTranslateAfterRender(job.id, false)).toThrow('渲染完成前');
  });
  it('自动翻译失败保留成片与已完成状态，只记处理提示', async () => {
    const { queue } = translatedQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async () => {
          throw new Error('DeepL 不可用');
        },
      }),
    });
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings });
    await until(() => job.status === 'done');
    expect(job.output).toMatch(/mp4$/);
    expect(job.notice).toContain('DeepL 不可用');
    expect(job.error).toBeUndefined();
    expect(job.translation).toBeUndefined();
    expect(job.translationMs).toBeUndefined();
  });
  it('在线翻译不占计算槽，jobConcurrency=1 时下一任务继续推进', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { queue } = translatedQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async (texts: string[]) => {
          await gate;
          return texts.map(() => '译文');
        },
      }),
    });
    const [first, second] = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }],
      settings: { ...settings, jobConcurrency: 1 },
    });
    await until(() => first.status === 'translating');
    // I/O 准入池与计算槽分离：首个任务等在翻译上，第二个任务仍能渲染完并进入翻译。
    await until(() => second.status === 'translating');
    expect(first.status).toBe('translating');
    release();
    await until(() => first.status === 'done' && second.status === 'done');
    expect(second.translation?.language).toBe('zh');
  });
  it('I/O 准入池最多同时执行两个在线翻译', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let active = 0;
    let peak = 0;
    const { queue } = translatedQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async (texts: string[]) => {
          active++;
          peak = Math.max(peak, active);
          await gate;
          active--;
          return texts.map(() => '译文');
        },
      }),
    });
    const jobs = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }, { assetId: 'c' }],
      settings: { ...settings, jobConcurrency: 2 },
    });
    await until(() => active === 2);
    expect(jobs.filter((job) => job.status === 'translating')).toHaveLength(3);
    expect(peak).toBe(2);
    release();
    await until(() => jobs.every((job) => job.status === 'done'));
    expect(peak).toBe(2);
    expect(jobs.every((job) => job.translation?.language === 'zh')).toBe(true);
  });
  it('旧任务加载时补齐配置默认值，翻译中任务按重启中断处理', async () => {
    const legacy = [
      {
        id: 'old',
        assetId: 'a',
        name: 'a.ogg',
        title: '旧任务',
        status: 'translating',
        progress: 99,
        stage: '正在生成译文字幕',
        settings: { review: false },
        createdAt: '2026-01-01T00:00:00.000Z',
        stem: 'old',
        output: '/outputs/old.mp4',
      },
    ];
    const queue = createQueue({
      readFile: (async () => JSON.stringify(legacy)) as unknown as typeof readFileType,
    });
    await queue.load();
    expect(queue.jobs[0].settings.translateAfterRender).toBe(false);
    expect(queue.jobs[0].settings.translateLanguage).toBe('zh');
    expect(queue.jobs[0].settings.translateBackend).toBe('deepl');
    expect(queue.jobs[0].status).toBe('error');
    expect(queue.jobs[0].stage).toBe('服务重启，任务已中断');
  });
});
describe('批量任务调度', () => {
  it('按勾选取消、开始、删除，省略 ids 时作用于全部任务', async () => {
    const queue = createQueue();
    const jobs = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }, { assetId: 'c' }],
      settings: defaultForm,
    });
    await until(() => jobs.every((job) => job.status === 'awaiting-review'));
    expect(queue.batchAction('cancel', [jobs[0].id]).changed).toBe(1);
    expect(jobs[0].status).toBe('cancelled');
    expect(jobs[1].status).toBe('awaiting-review');
    expect(queue.batchAction('start', [jobs[0].id, jobs[1].id]).changed).toBe(2);
    // 取消过的任务回到待校对；未取消的待校对任务按原设计由批量开始确认渲染。
    await until(() => jobs[0].status === 'awaiting-review' && jobs[1].status === 'done');
    queue.approve(jobs[0].id, jobs[0].props!.lines);
    await until(() => jobs[0].status === 'done');
    expect(queue.batchAction('delete', [jobs[2].id]).changed).toBe(1);
    expect(queue.jobs).toHaveLength(2);
    expect(queue.batchAction('cancel').changed).toBe(0);
    expect(queue.batchAction('delete').changed).toBe(2);
    expect(queue.jobs).toHaveLength(0);
  });
  it('单批任务数不再限制 100 条', () => {
    // 挂住首个任务的归一化，避免 101 个任务在断言期间跑完整个流程。
    const queue = createQueue({
      normalizeAudio: () => new Promise<{ path: string; durationMs: number }>(() => {}),
    });
    const files = Array.from({ length: 101 }, (_, i) => ({ assetId: 'a' + i }));
    expect(queue.submit({ files, settings: defaultForm })).toHaveLength(101);
    expect(queue.jobs).toHaveLength(101);
    expect(() => queue.submit({ files: [], settings: defaultForm })).toThrow(
      '每批至少需包含 1 个音频',
    );
  });
  it('删除时任务已不存在视为幂等成功，不让前端残留幽灵任务行', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    queue.remove(job.id);
    expect(queue.batchAction('delete', [job.id])).toEqual({ changed: 0, errors: [] });
    expect(queue.batchAction('cancel', [job.id])).toEqual({
      changed: 0,
      errors: [{ id: job.id, error: '任务不存在' }],
    });
  });
  it('重复的 id 只处理一次，不虚增计数或产生虚假错误', async () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    expect(queue.batchAction('delete', [job.id, job.id])).toEqual({ changed: 1, errors: [] });
    expect(queue.jobs).toHaveLength(0);
  });
  it('未知任务 id 记入失败列表而不是中断整批', () => {
    const queue = createQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    const result = queue.batchAction('cancel', [job.id, 'missing']);
    expect(result.changed).toBe(1);
    expect(result.errors).toEqual([{ id: 'missing', error: '任务不存在' }]);
  });
});

describe('取消与开始进行中的任务', () => {
  /** 首个转录像真实子进程一样挂住，直到信号 abort 才 reject。 */
  const abortableQueue = () => {
    let calls = 0;
    const signals: AbortSignal[] = [];
    const queue = createQueue({
      selectAdapter: async () => {
        const held = calls++ === 0;
        return {
          adapter: {
            id: 'whisper-cpp' as const,
            isAvailable: async () => true,
            transcribe: async (req: { signal?: AbortSignal }) => {
              if (!held) return [{ text: 'original', startMs: 0, endMs: 1000 }];
              return new Promise<never>((_resolve, reject) => {
                signals.push(req.signal!);
                req.signal?.addEventListener('abort', () => reject(new Error('已取消')), {
                  once: true,
                });
              });
            },
          },
          modelId: 'tiny.en',
        };
      },
    });
    const internals = queue as unknown as {
      running: number;
      slotWaiters: unknown[];
      active: Set<string>;
      controllers: Map<string, AbortController>;
    };
    return { queue, signals, internals };
  };
  const settled = async (internals: { active: Set<string>; running: number }) =>
    until(() => internals.active.size === 0 && internals.running === 0);

  it('取消单个转录中的任务归还计算槽，排队任务继续处理', async () => {
    const { queue, signals, internals } = abortableQueue();
    const [first, second] = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }],
      settings: { ...defaultForm, jobConcurrency: 1 },
    });
    await until(() => first.status === 'transcribing');
    expect(signals).toHaveLength(1);
    expect(internals.slotWaiters).toHaveLength(1);
    queue.cancel(first.id);
    expect(first.status).toBe('cancelled');
    expect(signals[0].aborted).toBe(true);
    await until(() => second.status === 'awaiting-review');
    await settled(internals);
    expect(internals.slotWaiters).toEqual([]);
    expect(internals.controllers.size).toBe(0);
  });
  it('取消所有任务不重启队列，随后开始所有任务可重新跑完', async () => {
    const { queue, signals, internals } = abortableQueue();
    const jobs = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }, { assetId: 'c' }],
      settings: { ...defaultForm, review: false, jobConcurrency: 1 },
    });
    await until(() => jobs[0].status === 'transcribing');
    const result = queue.batchAction('cancel');
    expect(result.changed).toBe(3);
    expect(result.errors).toEqual([]);
    expect(jobs.every((job) => job.status === 'cancelled')).toBe(true);
    expect(signals[0].aborted).toBe(true);
    await settled(internals);
    expect(queue.batchAction('start').changed).toBe(3);
    await until(() => jobs.every((job) => job.status === 'done'));
    await settled(internals);
  });
  it('取消后立即开始不把重启的任务打回取消态', async () => {
    const { queue, internals } = abortableQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'transcribing');
    expect(queue.batchAction('cancel').changed).toBe(1);
    const result = queue.batchAction('start');
    expect(result.errors).toEqual([]);
    await until(() => job.status === 'awaiting-review');
    await settled(internals);
  });
});

describe('待校对任务取消后重新开始', () => {
  // 「需校对」开关与「转录后先校对」批次都落到 settings.review=true，共用同一条恢复规则。
  it('需校对任务批量取消再批量开始仍停在待校对，确认后才渲染', async () => {
    const queue = createQueue();
    const jobs = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }],
      settings: { ...defaultForm, review: true },
    });
    await until(() => jobs.every((job) => job.status === 'awaiting-review'));
    expect(queue.batchAction('cancel').changed).toBe(2);
    expect(jobs.every((job) => job.status === 'cancelled')).toBe(true);
    expect(queue.batchAction('start').changed).toBe(2);
    expect(jobs.every((job) => job.status === 'awaiting-review')).toBe(true);
    expect(jobs.every((job) => job.stage === '等待人工校对')).toBe(true);
    expect(jobs.every((job) => job.props?.lines[0].text === 'original')).toBe(true);
    expect(jobs.every((job) => job.reviewPending === undefined)).toBe(true);
    queue.approve(jobs[0].id, [{ text: 'corrected', startMs: 0, endMs: 1000 }]);
    await until(() => jobs[0].status === 'done');
    expect(jobs[0].props?.lines[0].text).toBe('corrected');
    expect(jobs[1].status).toBe('awaiting-review');
  });
  it('超长行强制待校对的任务取消再开始仍停在待校对，并保留超长提示', async () => {
    const long = 'x'.repeat(CAPTION_TEXT_MAX + 20);
    const queue = createQueue({
      selectAdapter: async () => ({
        adapter: {
          id: 'whisper-cpp',
          isAvailable: async () => true,
          transcribe: async () => [{ text: long, startMs: 0, endMs: 1000 }],
        },
        modelId: 'tiny.en',
      }),
    });
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => job.status === 'awaiting-review');
    expect(job.notice).toContain('第 1 段');
    expect(queue.batchAction('cancel', [job.id]).changed).toBe(1);
    expect(queue.batchAction('start', [job.id]).changed).toBe(1);
    expect(job.status).toBe('awaiting-review');
    expect(job.stage).toContain(`超过单行 ${CAPTION_TEXT_MAX} 字`);
    expect(job.notice).toContain('第 1 段');
    expect(job.props?.lines[0].text).toBe(long);
    queue.approve(job.id, job.props!.lines);
    await until(() => job.status === 'done');
  });
  it('单任务重试同样恢复待校对；非待校对态取消不误恢复', async () => {
    const queue = createQueue();
    const [reviewJob] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    const [readyJob] = queue.submit({
      files: [{ assetId: 'b' }],
      settings: { ...defaultForm, review: false },
    });
    await until(() => reviewJob.status === 'awaiting-review' && readyJob.status === 'done');
    queue.cancel(reviewJob.id);
    queue.retry(reviewJob.id);
    expect(reviewJob.status).toBe('awaiting-review');
    queue.edit(readyJob.id, { settings: { ...readyJob.settings, title: 'new title' } });
    expect(readyJob.status).toBe('ready');
    queue.cancel(readyJob.id);
    expect(readyJob.reviewPending).toBeUndefined();
    expect(queue.batchAction('start', [readyJob.id]).changed).toBe(1);
    await until(() => readyJob.status === 'done');
    expect(reviewJob.status).toBe('awaiting-review');
  });
  it('落盘的取消态跨服务重启后仍能恢复待校对', async () => {
    const first = createQueue();
    const [job] = first.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    first.cancel(job.id);
    const snapshot = JSON.parse(JSON.stringify(job));
    const second = createQueue({
      readFile: (async () => JSON.stringify([snapshot])) as unknown as typeof readFileType,
    });
    await second.load();
    expect(second.jobs[0].status).toBe('cancelled');
    expect(second.jobs[0].reviewPending).toBe(true);
    expect(second.batchAction('start').changed).toBe(1);
    expect(second.jobs[0].status).toBe('awaiting-review');
    expect(second.jobs[0].stage).toBe('等待人工校对');
  });
});

describe('阶段级计算槽', () => {
  it('等待 GPU 串行锁不占计算槽，其它任务仍可完成', async () => {
    let releaseGpu = () => {};
    const gpuWork = new Promise<void>((resolve) => {
      releaseGpu = resolve;
    });
    let selections = 0;
    const captions = [{ text: 'original', startMs: 0, endMs: 1000 }];
    const queue = createQueue({
      selectAdapter: async () => {
        const index = ++selections;
        const id = index <= 2 ? ('faster-whisper' as const) : ('whisper-cpp' as const);
        return {
          adapter: {
            id,
            isAvailable: async () => true,
            transcribe: async () => {
              if (index === 1) await gpuWork;
              return captions;
            },
          },
          modelId: 'tiny.en',
        };
      },
    });
    const [first, second, third] = queue.submit({
      files: [{ assetId: 'a' }, { assetId: 'b' }, { assetId: 'c' }],
      settings: { ...defaultForm, review: false, jobConcurrency: 2 },
    });
    // 第一个任务持有 GPU 转录、第二个任务在等锁，两者都不应挡住第三个任务的 CPU 阶段。
    await until(() => third.status === 'done');
    expect(first.status).toBe('transcribing');
    expect(second.status).toBe('transcribing');
    expect(second.stage).toBe('等待 GPU 转录空闲');
    releaseGpu();
    await until(() => first.status === 'done' && second.status === 'done');
    expect(first.props?.lines[0].text).toBe('original');
  });
  it('CPU-only 批量任务转录完成后优先渲染，不卡在转录中 40%', async () => {
    const gates: (() => void)[] = [];
    let transcribeCalls = 0;
    const renderAt: number[] = [];
    const captions = [{ text: 'original', startMs: 0, endMs: 1000 }];
    const queue = createQueue({
      selectAdapter: async () => ({
        adapter: {
          id: 'whisper-cpp' as const,
          isAvailable: async () => true,
          transcribe: async () => {
            // 前两次转录由测试放闸，之后的行为完全由队列调度决定。
            if (++transcribeCalls <= 2)
              await new Promise<void>((resolve) => {
                gates.push(resolve);
              });
            return captions;
          },
        },
        modelId: 'tiny.en',
      }),
      renderVideo: async () => {
        renderAt.push(transcribeCalls);
      },
    });
    const jobs = queue.submit({
      files: Array.from({ length: 6 }, (_, i) => ({ assetId: 'a' + i })),
      settings: { ...defaultForm, review: false, jobConcurrency: 1 },
    });
    await until(() => gates.length === 1);
    gates.shift()!();
    // 转录完成后等渲染槽，状态应是「等待渲染」，而不是停在「转录中 40%」。
    await until(() => jobs[0].status === 'render-pending');
    expect(jobs[0].progress).toBe(40);
    expect(jobs[0].stage).toContain('等待渲染');
    await until(() => gates.length === 1);
    gates.shift()!();
    await until(() => jobs.every((job) => job.status === 'done'));
    // 第一次渲染在剩下 4 个转录启动前就拿到了计算槽，且整批都渲染完成。
    expect(renderAt).toHaveLength(jobs.length);
    expect(renderAt[0]).toBeLessThan(jobs.length);
    const internals = queue as unknown as { running: number; slotWaiters: unknown[] };
    await until(() => internals.running === 0 && internals.slotWaiters.length === 0);
  });
  it('大批量混合阶段完成后不残留计算槽或准入等待者', async () => {
    const queue = createQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async (texts: string[]) => {
          await new Promise((r) => setTimeout(r, 1));
          return texts.map(() => '译文');
        },
      }),
      renderVideo: async () => {
        await new Promise((r) => setTimeout(r, 1));
      },
    });
    const jobs = queue.submit({
      files: Array.from({ length: 20 }, (_, i) => ({ assetId: 'a' + i })),
      settings: {
        ...defaultForm,
        review: false,
        translateAfterRender: true,
        jobConcurrency: 2,
      },
    });
    await until(() => jobs.every((job) => job.status === 'done'));
    expect(jobs.every((job) => job.translation?.language === 'zh')).toBe(true);
    const internals = queue as unknown as {
      running: number;
      ioRunning: number;
      slotWaiters: unknown[];
      ioWaiters: unknown[];
    };
    expect([
      internals.running,
      internals.ioRunning,
      internals.slotWaiters.length,
      internals.ioWaiters.length,
    ]).toEqual([0, 0, 0, 0]);
  });
});

describe('译文落盘与编排翻译子任务', () => {
  const translationQueue = (
    files: { file: string; content: string }[] = [],
    translate: (texts: string[]) => Promise<string[]> = async (texts) =>
      texts.map(() => '译文'),
  ) =>
    createQueue({
      getTranslator: () => ({ id: 'deepl', translate }),
      writeFile: async (file, content) => {
        files.push({ file: String(file), content: String(content) });
      },
    });
  it('手动翻译先产出关联译文时跳过编排翻译并置为完成态，任务状态不变', async () => {
    let finishRender!: () => void;
    const gate = new Promise<void>((resolve) => {
      finishRender = resolve;
    });
    let calls = 0;
    const queue = createQueue({
      getTranslator: () => ({
        id: 'deepl',
        translate: async (texts: string[]) => {
          calls++;
          return texts.map(() => '译文');
        },
      }),
      renderVideo: async () => {
        await gate;
      },
    });
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false, translateAfterRender: true },
    });
    await until(() => job.status === 'rendering');
    expect(job.settings.translateAfterRender).toBe(true);
    await queue.translate(job.id, 'zh', 'deepl');
    expect(job.status).toBe('rendering');
    expect(job.translation?.url).toContain('.zh.deepl.srt');
    expect(job.settings.translateAfterRender).toBe(false);
    finishRender();
    await until(() => job.status === 'done');
    expect(job.stage).toBe('已完成');
    expect(calls).toBe(1);
  });
  it('人工保存译文只覆盖关联 SRT，不改状态与原字幕，并跳过编排翻译', async () => {
    const files: { file: string; content: string }[] = [];
    const queue = translationQueue(files);
    const [job] = queue.submit({
      files: [{ assetId: 'a' }],
      settings: { ...defaultForm, review: false, translateAfterRender: true },
    });
    await until(() => job.status === 'done');
    const url = job.translation?.url!;
    expect(job.settings.translateAfterRender).toBe(true);
    const result = await queue.saveTranslation(job.id, [
      { text: '人工译文', startMs: 0, endMs: 1000 },
    ]);
    expect(result.status).toBe('done');
    expect(result.props?.lines[0].text).toBe('original');
    expect(result.output).toBe(job.output);
    expect(job.settings.translateAfterRender).toBe(false);
    const written = files.filter((item) => item.content.includes('人工译文'));
    expect(written).toHaveLength(1);
    expect(written[0].file.endsWith(url.slice('/outputs/'.length))).toBe(true);
    await expect(queue.saveTranslation(job.id, [{ text: '', startMs: 0, endMs: 1000 }])).rejects.toThrow();
  });
  it('译文正在生成时拒绝人工落盘，避免写到同一份文件', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = translationQueue(undefined, async () => {
      await gate;
      return ['译文'];
    });
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => Boolean(job.props));
    const translating = queue.translate(job.id, 'zh', 'deepl');
    await expect(queue.saveTranslation(job.id, [])).rejects.toThrow('正在生成');
    release();
    await translating;
  });
  it('没有关联译文或路径不合法时拒绝写入', async () => {
    const queue = translationQueue();
    const [job] = queue.submit({ files: [{ assetId: 'a' }], settings: defaultForm });
    await until(() => job.status === 'awaiting-review');
    await expect(queue.saveTranslation(job.id, [])).rejects.toThrow('还没有关联译文字幕');
    job.translation = { language: 'zh', url: '/media/escape.srt', createdAt: '' };
    await expect(queue.saveTranslation(job.id, [])).rejects.toThrow('地址不合法');
  });
});
