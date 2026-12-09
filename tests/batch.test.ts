import { BatchQueue } from '../server/batch';
import { defaultForm } from '../src/schema';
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
