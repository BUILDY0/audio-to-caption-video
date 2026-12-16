import path from 'node:path';
import { readFileSync } from 'node:fs';
import type {
  stat as statType,
  readFile as readFileType,
  writeFile as writeFileType,
  rename as renameType,
  rm as rmType,
} from 'node:fs/promises';
import type { runProcess as runProcessType } from '../server/process';
import {
  CAPTION_MERGE_NAME,
  CaptionMergeManager,
  captionMergeFilename,
  concatCaptions,
} from '../server/caption-merge';
import { CAPTION_TEXT_MAX, defaultForm, videoPropsDraftSchema, type Caption } from '../src/schema';
import { srtTimestamp, toSrt } from '../src/caption-utils';
import type { Job } from '../server/batch';
import { ROOT } from '../server/paths';

const job = (id: string, durationMs: number, lines: Caption[]): Job => ({
  id,
  assetId: id,
  name: id + '.ogg',
  title: '标题 ' + id,
  status: 'done',
  progress: 100,
  stage: '',
  settings: defaultForm,
  props: videoPropsDraftSchema.parse({ audioSrc: '/media/' + id + '.wav', durationMs, lines }),
  output: '/outputs/' + id + '.mp4',
  createdAt: '',
  stem: id,
});
const jobs = [
  job('a', 1000, [
    { text: 'A1', startMs: 0, endMs: 500 },
    { text: 'A2', startMs: 500, endMs: 1000 },
  ]),
  job('b', 2000, [
    { text: 'B1', startMs: 0, endMs: 1000 },
    { text: 'B2', startMs: 1000, endMs: 2000 },
  ]),
  job('c', 1000, []),
];
// 成片实测时长比音频时长略长，模拟 concat demuxer 的真实偏移。
const videoDurations: Record<string, number> = { a: 1100, b: 2100, c: 1050 };
function harness(
  translate?: (texts: string[]) => Promise<string[]>,
  stored?: unknown,
  durations: Record<string, number> = videoDurations,
) {
  const written = new Map<string, string>();
  const removed: string[] = [];
  const probes: string[] = [];
  const manager = new CaptionMergeManager({
    getTranslator: () => ({
      id: 'deepl',
      translate: async (texts: string[]) =>
        translate ? translate(texts) : texts.map((_, index) => '译文' + (index + 1)),
    }),
    ffprobe: () => 'ffprobe.exe',
    run: (async (_command: string, args: string[]) => {
      const name = path.basename(args[args.length - 1]);
      probes.push(name);
      const duration = durations[name.replace(/\.mp4$/, '')];
      if (duration === undefined) throw new Error('未预期的探测文件');
      return JSON.stringify({ format: { duration: duration / 1000 } });
    }) as typeof runProcessType,
    stat: (async () => ({})) as unknown as typeof statType,
    readFile: (async (file: string) => {
      const content = written.get(path.basename(String(file)));
      if (content !== undefined) return content;
      if (stored !== undefined) return JSON.stringify(stored);
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }) as unknown as typeof readFileType,
    writeFile: (async (file: string, data: string) => {
      written.set(path.basename(String(file)), String(data));
    }) as unknown as typeof writeFileType,
    rename: (async () => {}) as unknown as typeof renameType,
    rm: (async (file: string) => {
      removed.push(path.basename(String(file)));
    }) as unknown as typeof rmType,
  });
  return { manager, written, removed, probes };
}
const srtFiles = (h: ReturnType<typeof harness>) =>
  [...h.written.keys()].filter((name) => name.endsWith('.srt'));

describe('合并字幕的文本顺序与成片时间轴偏移', () => {
  it('文本按 ids 顺序追加，时间轴按成片实测时长累计偏移', () => {
    const result = concatCaptions(['b', 'a'], jobs, [2100, 1100]);
    expect(result.lines.map((line) => line.text)).toEqual(['B1', 'B2', 'A1', 'A2']);
    expect(result.lines.map((line) => [line.startMs, line.endMs])).toEqual([
      [0, 1000],
      [1000, 2000],
      [2100, 2600],
      [2600, 3100],
    ]);
    expect(result.durationMs).toBe(3200);
    expect(result.sources.map((source) => [source.id, source.startMs, source.durationMs])).toEqual([
      ['b', 0, 2100],
      ['a', 2100, 1100],
    ]);
    expect(jobs[0].props!.lines.map((line) => line.startMs)).toEqual([0, 500]);
  });
  it('拒绝没有字幕、时长数量不匹配或无效时长的输入', () => {
    expect(() => concatCaptions(['a', 'c'], jobs, [1100, 1050])).toThrow('还没有字幕');
    expect(() => concatCaptions(['a', 'missing'], jobs, [1100, 1050])).toThrow('还没有字幕');
    expect(() => concatCaptions(['a', 'b'], jobs, [1100])).toThrow('时长数量');
    expect(() => concatCaptions(['a', 'b'], jobs, [1100, 0])).toThrow('成片时长');
    expect(jobs[0].props!.lines[1].text).toBe('A2');
  });
  it('合并字幕不受单行字数上限影响', () => {
    const long = 'x'.repeat(CAPTION_TEXT_MAX + 50);
    const longJob = job('long', 1000, [{ text: long, startMs: 0, endMs: 1000 }]);
    expect(concatCaptions(['long'], [longJob], [1000]).lines[0].text).toBe(long);
  });
  it('已合成字幕的译文同样不受单行字数上限影响', async () => {
    const long = 'x'.repeat(CAPTION_TEXT_MAX + 50);
    const longJob = job('long', 1000, [{ text: long, startMs: 0, endMs: 1000 }]);
    const h = harness(
      async (texts) => texts.map((text) => '译' + text),
      undefined,
      { long: 1100, b: 2100 },
    );
    const { merge } = await h.manager.create(['long', 'b'], [longJob, jobs[1]]);
    await h.manager.translateRecord(merge.id, 'en', 'deepl');
    const translated = h.written.get(decodeURIComponent(merge.translation!.url.split('/').pop()!))!;
    expect(translated).toContain('译' + long);
  });
});
describe('合并字幕记录', () => {
  it('逐个成片 ffprobe 后写出 SRT 与可选译文，译文沿用成片时间轴', async () => {
    const h = harness();
    const { merge, warning } = await h.manager.create(['a', 'b'], jobs, {
      targetLanguage: 'zh',
      backend: 'deepl',
    });
    expect(warning).toBe('');
    expect(h.probes).toEqual(['a.mp4', 'b.mp4']);
    expect(merge.name).toMatch(/^a-captions-\d{8}-\d{6}\.srt$/);
    expect(merge.output).toBe('/outputs/' + encodeURIComponent(merge.name));
    expect(merge.lines).toBe(4);
    expect(merge.durationMs).toBe(3200);
    expect(merge.sources.map((source) => source.startMs)).toEqual([0, 1100]);
    expect(merge.translation?.url).toMatch(/^\/outputs\/a-captions-\d{8}-\d{6}\.zh\.deepl\.srt$/);
    expect(h.manager.merges[0]).toBe(merge);
    expect(srtFiles(h)).toHaveLength(2);
    const merged = h.written.get(merge.name)!;
    expect(merged).toContain('A1');
    expect(merged).toContain('B2');
    expect(merged).toContain(srtTimestamp(1100) + ' --> ' + srtTimestamp(2100));
    const translated = h.written.get(decodeURIComponent(merge.translation!.url.split('/').pop()!))!;
    expect(translated).toContain('译文4');
    expect(translated).toContain(srtTimestamp(2100) + ' --> ' + srtTimestamp(3100));
  });
  it('传入合并成片的实测时长时不再探测，并绑定 mergeId', async () => {
    const h = harness();
    const { merge } = await h.manager.create(['a', 'b'], jobs, undefined, {
      mergeId: 'merge-1',
      durations: [1100, 2100],
    });
    expect(h.probes).toEqual([]);
    expect(merge.mergeId).toBe('merge-1');
    expect(merge.durationMs).toBe(3200);
  });
  it('没有成片或时长无法读取时拒绝，保证字幕服务成片', async () => {
    const noVideo = harness();
    const jobsWithoutVideo = jobs.map((item) => ({ ...item, output: undefined }));
    await expect(noVideo.manager.create(['a', 'b'], jobsWithoutVideo)).rejects.toThrow(
      '请先合成视频',
    );
    const bad = harness(undefined, undefined, { a: 0, b: 2100 });
    await expect(bad.manager.create(['a', 'b'], jobs)).rejects.toThrow('无法读取成片时长');
  });
  it('翻译失败不影响合并字幕，返回 warning', async () => {
    const h = harness(async () => {
      throw new Error('后端离线');
    });
    const { merge, warning } = await h.manager.create(['a', 'b'], jobs, {
      targetLanguage: 'en',
      backend: 'local-llm',
    });
    expect(merge.translation).toBeUndefined();
    expect(warning).toContain('后端离线');
    expect(srtFiles(h)).toEqual([merge.name]);
  });
  it('拒绝重复、不足两个与无效语言', async () => {
    const h = harness();
    await expect(h.manager.create(['a', 'a'], jobs)).rejects.toThrow('重复');
    await expect(h.manager.create(['a'], jobs)).rejects.toThrow('至少选择两个');
    await expect(
      h.manager.create(['a', 'b'], jobs, { targetLanguage: 'zz', backend: 'deepl' }),
    ).rejects.toThrow('不支持的目标语言');
    expect(h.manager.merges).toHaveLength(0);
  });
  it('合并字幕记录加载不限制 100 条', async () => {
    const name = 'a-captions-20261209-172342.srt';
    const records = Array.from({ length: 105 }, (_, index) => ({
      id: 'r' + index,
      name,
      output: '/outputs/' + encodeURIComponent(name),
      sources: [],
      lines: 0,
      durationMs: 0,
      createdAt: '',
    }));
    const manager = new CaptionMergeManager({
      readFile: (async () => JSON.stringify(records)) as unknown as typeof readFileType,
    });
    await manager.load();
    expect(manager.merges).toHaveLength(105);
  });
  it('一次合并的份数不设上限，超过十份也按同一套时长偏移', async () => {
    const ids = Array.from({ length: 11 }, (_, index) => 'j' + index);
    const manyJobs = ids.map((id) => job(id, 1000, [{ text: id, startMs: 0, endMs: 500 }]));
    const h = harness();
    const { merge } = await h.manager.create(ids, manyJobs, undefined, {
      durations: ids.map(() => 1100),
    });
    expect(merge.sources).toHaveLength(11);
    expect(merge.sources.map((source) => source.startMs)).toEqual(
      ids.map((_, index) => index * 1100),
    );
    expect(merge.durationMs).toBe(12100);
    expect(h.probes).toEqual([]);
  });
  it('删除记录时移除合并字幕与译文两个文件', async () => {
    const h = harness();
    const { merge } = await h.manager.create(['a', 'b'], jobs, {
      targetLanguage: 'ja',
      backend: 'deepl',
    });
    await h.manager.remove(merge.id);
    expect(h.manager.merges).toHaveLength(0);
    expect(h.removed).toContain(merge.name);
    expect(h.removed).toContain(decodeURIComponent(merge.translation!.url.split('/').pop()!));
  });
  it('一键删除全部翻译合成字幕只清译文，保留合成字幕主文件', async () => {
    const h = harness();
    const { merge: first } = await h.manager.create(['a', 'b'], jobs, {
      targetLanguage: 'ja',
      backend: 'deepl',
    });
    const { merge: plain } = await h.manager.create(['b', 'a'], jobs);
    const translated = decodeURIComponent(first.translation!.url.split('/').pop()!);
    expect(await h.manager.removeTranslations()).toEqual({ deleted: 1 });
    expect(h.removed).toContain(translated);
    expect(h.removed).not.toContain(first.name);
    expect(h.removed).not.toContain(plain.name);
    expect(h.manager.merges).toHaveLength(2);
    expect(h.manager.merges.every((record) => record.translation === undefined)).toBe(true);
    expect(h.written.get(first.name)).toContain('B2');
    expect(await h.manager.removeTranslations()).toEqual({ deleted: 0 });
  });
  it('一键删除全部合成字幕会带上译文但不碰成片', async () => {
    const h = harness();
    const { merge } = await h.manager.create(['a', 'b'], jobs, {
      targetLanguage: 'zh',
      backend: 'deepl',
    });
    const translated = decodeURIComponent(merge.translation!.url.split('/').pop()!);
    expect(await h.manager.removeAll()).toEqual({ deleted: 1 });
    expect(h.manager.merges).toEqual([]);
    expect(h.removed).toContain(merge.name);
    expect(h.removed).toContain(translated);
    expect(h.removed).not.toContain('a.mp4');
    expect(await h.manager.removeAll()).toEqual({ deleted: 0 });
  });
  it('事后翻译已生成的合并字幕，译文沿用合并时间轴并挂到记录上', async () => {
    const h = harness();
    const progress: number[] = [];
    const { merge } = await h.manager.create(['a', 'b'], jobs);
    expect(merge.translation).toBeUndefined();
    const result = await h.manager.translateRecord(merge.id, 'en', 'local-llm', (ratio) =>
      progress.push(ratio),
    );
    expect(result).toBe(merge);
    expect(merge.translation).toMatchObject({ language: 'en', backend: 'local-llm' });
    expect(merge.translation?.url).toMatch(
      /^\/outputs\/a-captions-\d{8}-\d{6}\.en\.local-llm\.srt$/,
    );
    expect(h.manager.merges[0]).toBe(merge);
    expect(srtFiles(h)).toHaveLength(2);
    const translated = h.written.get(decodeURIComponent(merge.translation!.url.split('/').pop()!))!;
    expect(translated).toContain('译文4');
    expect(translated).toContain(srtTimestamp(2100) + ' --> ' + srtTimestamp(3100));
    expect(h.written.get(merge.name)).toContain('B2');
    expect(progress[0]).toBeLessThan(1);
    expect(progress.at(-1)).toBe(1);
  });
  it('事后翻译读回合并字幕文件本身，不重新拼接任务字幕', async () => {
    const h = harness(async (texts) => texts.map((text) => '译:' + text));
    const { merge } = await h.manager.create(['a', 'b'], jobs);
    h.written.set(
      merge.name,
      toSrt([
        { text: '校对后的第一段', startMs: 0, endMs: 1000 },
        { text: '校对后的第二段', startMs: 2100, endMs: 3100 },
      ]),
    );
    await h.manager.translateRecord(merge.id, 'ja', 'deepl');
    const translated = h.written.get(decodeURIComponent(merge.translation!.url.split('/').pop()!))!;
    expect(translated).toContain('译:校对后的第一段');
    expect(translated).toContain(srtTimestamp(2100) + ' --> ' + srtTimestamp(3100));
    expect(translated).not.toContain('A1');
  });
  it('重译只替换关联译文，删除记录时移除最新的译文文件', async () => {
    const h = harness(async (texts) => texts.map((text) => '新译:' + text));
    const { merge } = await h.manager.create(['a', 'b'], jobs, {
      targetLanguage: 'zh',
      backend: 'deepl',
    });
    const firstUrl = merge.translation!.url;
    await h.manager.translateRecord(merge.id, 'en', 'local-llm');
    expect(merge.translation?.url).not.toBe(firstUrl);
    expect(h.removed).toEqual([]);
    await h.manager.remove(merge.id);
    expect(h.removed).toContain(merge.name);
    expect(h.removed).toContain(
      decodeURIComponent(merge.translation!.url.split('/').pop()!),
    );
  });
  it('事后翻译失败保留原合并字幕与已有译文', async () => {
    let fail = false;
    const h = harness(async (texts) => {
      if (fail) throw new Error('后端离线');
      return texts.map((text) => '译:' + text);
    });
    const { merge } = await h.manager.create(['a', 'b'], jobs, {
      targetLanguage: 'zh',
      backend: 'deepl',
    });
    const firstUrl = merge.translation!.url;
    fail = true;
    await expect(h.manager.translateRecord(merge.id, 'en', 'deepl')).rejects.toThrow('后端离线');
    expect(merge.translation?.url).toBe(firstUrl);
    expect(h.removed).toEqual([]);
    expect(srtFiles(h)).toHaveLength(2);
  });
  it('事后翻译拒绝无效记录与语言，并防止重复点击', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    const h = harness(async (texts) => {
      await gate;
      return texts.map((text) => '译:' + text);
    });
    await expect(h.manager.translateRecord('missing', 'zh', 'deepl')).rejects.toThrow(
      '找不到合并字幕记录',
    );
    const { merge } = await h.manager.create(['a', 'b'], jobs);
    await expect(h.manager.translateRecord(merge.id, 'zz', 'deepl')).rejects.toThrow(
      '不支持的目标语言',
    );
    const first = h.manager.translateRecord(merge.id, 'zh', 'deepl');
    await expect(h.manager.translateRecord(merge.id, 'zh', 'deepl')).rejects.toThrow('正在翻译');
    release();
    await first;
    expect(merge.translation?.language).toBe('zh');
  });
  it('分组合并逐组创建，单组失败不中断其余分组', async () => {
    const h = harness();
    const progress: [number, string | undefined][] = [];
    const result = await h.manager.createGroups(
      [['a', 'b'], ['a', 'a'], ['b', 'a']],
      jobs,
      { targetLanguage: 'zh', backend: 'deepl' },
      (done, label) => progress.push([done, label]),
    );
    const done = progress.map(([value]) => value);
    expect(progress.filter(([, label]) => label).map(([, label]) => label)).toEqual([
      '正在合并第 1/3 组字幕',
      '正在合并第 2/3 组字幕',
      '正在合并第 3/3 组字幕',
      '正在整理分组结果',
    ]);
    expect(done[0]).toBe(0);
    expect(done.at(-1)).toBe(3);
    // 组内阶段把整数项拆成小数，进度条在单项执行期间也会推进，且从不回退。
    expect(done.every((value, index) => index === 0 || value >= done[index - 1])).toBe(true);
    // 成功的两组都有组内小数进度；第二组因重复选中直接失败，没有阶段上报。
    expect(done.some((value) => value > 0 && value < 1)).toBe(true);
    expect(done.some((value) => value > 2 && value < 3)).toBe(true);
    expect(done.some((value) => value > 1 && value < 2)).toBe(false);
    expect(result.captionMerges).toHaveLength(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].group).toBe(2);
    expect(result.errors[0].error).toContain('重复');
    expect(result.captionMerges.every((record) => record.durationMs === 3200)).toBe(true);
    expect(result.captionMerges.every((record) => record.translation?.language === 'zh')).toBe(
      true,
    );
    expect(srtFiles(h)).toHaveLength(4);
  });
  it('分组合并把译文失败记入错误但不影响合并字幕', async () => {
    const h = harness(async () => {
      throw new Error('后端离线');
    });
    const result = await h.manager.createGroups([['a', 'b']], jobs, {
      targetLanguage: 'zh',
      backend: 'deepl',
    });
    expect(result.captionMerges).toHaveLength(1);
    expect(result.errors[0]).toEqual({ group: 1, error: expect.stringContaining('后端离线') });
    expect(srtFiles(h)).toHaveLength(1);
  });
  it('同一秒内分组合并同前缀任务不会互相覆盖产物', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05Z'));
    try {
      const h = harness(undefined, undefined, { a: 1100, b: 2100, c: 1100, d: 2100 });
      const sameStemJobs = [
        { ...job('a', 1000, [{ text: 'A', startMs: 0, endMs: 500 }]), name: 'same.ogg' },
        job('b', 2000, [{ text: 'B', startMs: 0, endMs: 1000 }]),
        { ...job('c', 1000, [{ text: 'C', startMs: 0, endMs: 500 }]), name: 'same.ogg' },
        job('d', 2000, [{ text: 'D', startMs: 0, endMs: 1000 }]),
      ];
      const result = await h.manager.createGroups(
        [
          ['a', 'b'],
          ['c', 'd'],
        ],
        sameStemJobs,
      );
      expect(result.errors).toEqual([]);
      expect(result.captionMerges).toHaveLength(2);
      expect(new Set(result.captionMerges.map((merge) => merge.name)).size).toBe(2);
      expect(srtFiles(h)).toHaveLength(2);
      for (const merge of result.captionMerges)
        expect(h.written.get(merge.name)).toContain(merge.sources[0].id.toUpperCase());
    } finally {
      vi.useRealTimers();
    }
  });
  it('产名规则与清理脚本共用同一正则，且只接受单层文件名', () => {
    expect(CAPTION_MERGE_NAME.test('a-captions-20261209-120000.srt')).toBe(true);
    expect(CAPTION_MERGE_NAME.test('a-captions-20261209-120000.zh.deepl.srt')).toBe(true);
    expect(CAPTION_MERGE_NAME.test('a.srt')).toBe(false);
    expect(CAPTION_MERGE_NAME.test('../a-captions-20261209-120000.srt')).toBe(false);
    expect(readFileSync(path.join(ROOT, 'scripts/cleanup.mjs'), 'utf8')).toContain(
      CAPTION_MERGE_NAME.source,
    );
    expect(captionMergeFilename('/outputs/a-captions-20261209-120000.srt')).toBe(
      'a-captions-20261209-120000.srt',
    );
    expect(() => captionMergeFilename('/outputs/../jobs.json')).toThrow();
    expect(() => captionMergeFilename('http://elsewhere/a.srt')).toThrow();
    expect(() => captionMergeFilename('/outputs/sub/a-captions-20261209-120000.srt')).toThrow();
  });
  it('加载时丢弃无效记录', async () => {
    const valid = {
      id: 'valid',
      name: 'a-captions-20261209-120000.srt',
      output: '/outputs/a-captions-20261209-120000.srt',
      sources: [],
      lines: 4,
      durationMs: 3200,
    };
    const h = harness(undefined, [valid, { ...valid, name: 'bad.srt' }, null]);
    await h.manager.load();
    expect(h.manager.merges).toEqual([valid]);
  });
});
