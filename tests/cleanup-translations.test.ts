import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ROOT } from '../server/paths';
const exec = promisify(execFile);
const files = [
  'a.mp4',
  'a.srt',
  'a.zh.deepl.srt',
  'a.zh.local-llm.srt',
  'a.zh.google.srt',
  'a.zh.baidu.srt',
  'a.zh.baidu-llm.srt',
  'a.zh.baidu-domain.srt',
  'a.en.deepl.srt',
  'a-merge-20261209-120000.mp4',
];
let sandbox = '',
  script = '',
  out = '';
const uploads = () => path.join(sandbox, '.data', 'uploads');
const jobsFile = () => path.join(sandbox, '.data', 'jobs.json');
type FixtureJob = {
  id: string;
  assetId: string;
  name: string;
  status: string;
  createdAt: string;
  settings: object;
  output: string;
  props?: object;
};
const fixtureJob = (id: string, status: string, extra: Partial<FixtureJob> = {}): FixtureJob => ({
  id,
  assetId: id,
  name: id + '.ogg',
  status,
  createdAt: new Date().toISOString(),
  settings: {},
  output: '/outputs/' + id + '.mp4',
  ...extra,
});
async function writeJobs(list: FixtureJob[]) {
  await writeFile(jobsFile(), JSON.stringify(list));
  await writeFile(
    path.join(sandbox, '.data', 'assets.json'),
    JSON.stringify(list.map((job) => ({ id: job.id, filename: job.name }))),
  );
}
beforeEach(async () => {
  await mkdir(path.join(ROOT, '.cache'), { recursive: true });
  sandbox = await mkdtemp(path.join(ROOT, '.cache', 'cleanup-test-'));
  await Promise.all([
    mkdir(path.join(sandbox, 'scripts')),
    mkdir(path.join(sandbox, '.data', 'uploads'), { recursive: true }),
    mkdir(path.join(sandbox, 'out')),
  ]);
  script = path.join(sandbox, 'scripts', 'cleanup.mjs');
  out = path.join(sandbox, 'out');
  // 只替换沙箱副本的存活探测端口：本机若正跑着 dev 服务，apply 也不该被拒绝。
  const source = await readFile(path.join(ROOT, 'scripts', 'cleanup.mjs'), 'utf8');
  await writeFile(
    script,
    source.replace('http://127.0.0.1:3001/api/health', 'http://127.0.0.1:1/api/health'),
  );
  await writeFile(
    path.join(sandbox, '.data', 'jobs.json'),
    JSON.stringify([
      {
        id: 'a',
        assetId: 'a',
        name: 'a.ogg',
        status: 'done',
        settings: {},
        output: '/outputs/a.mp4',
        srt: '/outputs/a.srt',
        translation: { language: 'zh', url: '/outputs/a.zh.deepl.srt', backend: 'deepl' },
      },
    ]),
  );
  for (const file of files) await writeFile(path.join(out, file), file);
});
afterEach(async () => {
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
  sandbox = '';
});
describe('退出清理与译文字幕关联', () => {
  it('预览不删除，apply 只保留任务关联的译文并报告脱离关联文件', async () => {
    const preview = await exec(process.execPath, [script, '--outputs'], { cwd: sandbox });
    expect(preview.stdout).toContain('6 个脱离关联的翻译字幕');
    expect(await readdir(out)).toHaveLength(files.length);
    const applied = await exec(process.execPath, [script, '--outputs', '--apply'], {
      cwd: sandbox,
    });
    expect(applied.stdout).toContain('脱离关联的翻译字幕');
    expect((await readdir(out)).sort()).toEqual(['a.mp4', 'a.srt', 'a.zh.deepl.srt']);
  });
  it('合并字幕记录引用的 SRT 与译文都按引用保留', async () => {
    const name = 'a-captions-20261209-120000.srt',
      translatedName = 'a-captions-20261209-120000.zh.deepl.srt';
    await writeFile(
      path.join(sandbox, '.data', 'caption-merges.json'),
      JSON.stringify([
        {
          id: 'caption-merge',
          name,
          output: '/outputs/' + name,
          translation: { language: 'zh', url: '/outputs/' + translatedName },
        },
      ]),
    );
    await writeFile(path.join(out, name), 'merged');
    await writeFile(path.join(out, translatedName), 'translated');
    await exec(process.execPath, [script, '--outputs', '--apply'], { cwd: sandbox });
    const remaining = await readdir(out);
    expect(remaining).toContain(name);
    expect(remaining).toContain(translatedName);
    expect(remaining).not.toContain('a.zh.local-llm.srt');
    expect(remaining).not.toContain('a.zh.google.srt');
    expect(remaining).not.toContain('a.zh.baidu.srt');
    expect(remaining).not.toContain('a.zh.baidu-llm.srt');
    expect(remaining).not.toContain('a.zh.baidu-domain.srt');
  });
  it('合并字幕记录引用的谷歌译文按引用保留', async () => {
    const name = 'a-captions-20261209-120000.srt',
      translatedName = 'a-captions-20261209-120000.zh.google.srt';
    await writeFile(
      path.join(sandbox, '.data', 'caption-merges.json'),
      JSON.stringify([
        {
          id: 'caption-merge',
          name,
          output: '/outputs/' + name,
          translation: { language: 'zh', url: '/outputs/' + translatedName },
        },
      ]),
    );
    await writeFile(path.join(out, name), 'merged');
    await writeFile(path.join(out, translatedName), 'translated');
    await exec(process.execPath, [script, '--outputs', '--apply'], { cwd: sandbox });
    expect(await readdir(out)).toContain(translatedName);
  });
  for (const backend of ['baidu-llm', 'baidu-domain']) {
    it(`合并字幕记录引用的 ${backend} 译文按引用保留`, async () => {
      const name = 'a-captions-20261209-120000.srt',
        translatedName = `a-captions-20261209-120000.zh.${backend}.srt`;
      await writeFile(
        path.join(sandbox, '.data', 'caption-merges.json'),
        JSON.stringify([
          {
            id: 'caption-merge',
            name,
            output: '/outputs/' + name,
            translation: { language: 'zh', url: '/outputs/' + translatedName },
          },
        ]),
      );
      await writeFile(path.join(out, name), 'merged');
      await writeFile(path.join(out, translatedName), 'translated');
      await exec(process.execPath, [script, '--outputs', '--apply'], { cwd: sandbox });
      expect(await readdir(out)).toContain(translatedName);
    });
  }
  it('合并字幕记录引用的百度译文按引用保留', async () => {
    const name = 'a-captions-20261209-120000.srt',
      translatedName = 'a-captions-20261209-120000.zh.baidu.srt';
    await writeFile(
      path.join(sandbox, '.data', 'caption-merges.json'),
      JSON.stringify([
        {
          id: 'caption-merge',
          name,
          output: '/outputs/' + name,
          translation: { language: 'zh', url: '/outputs/' + translatedName },
        },
      ]),
    );
    await writeFile(path.join(out, name), 'merged');
    await writeFile(path.join(out, translatedName), 'translated');
    await exec(process.execPath, [script, '--outputs', '--apply'], { cwd: sandbox });
    expect(await readdir(out)).toContain(translatedName);
  });
});
describe('任务清理与依赖文件', () => {
  const remainingIds = async () =>
    (JSON.parse(await readFile(jobsFile(), 'utf8')) as FixtureJob[]).map((job) => job.id);

  it('任何状态下素材或音频 WAV 丢失的任务都会被删除', async () => {
    const list = [
      fixtureJob('missing-asset', 'pending'),
      // 待校对任务已有 props，确实依赖归一化 WAV。
      fixtureJob('missing-wav', 'awaiting-review', { props: { audioSrc: '/media/missing-wav.wav' } }),
      fixtureJob('kept', 'ready'),
    ];
    await writeJobs(list);
    await writeFile(path.join(uploads(), 'missing-wav.ogg'), 'audio');
    await writeFile(path.join(uploads(), 'kept.ogg'), 'audio');
    await writeFile(path.join(uploads(), 'kept.wav'), 'wav');
    const preview = await exec(process.execPath, [script, '--jobs'], { cwd: sandbox });
    expect(preview.stdout).toContain('素材丢失 1 条');
    expect(preview.stdout).toContain('音频 WAV 丢失 1 条');
    expect(await remainingIds()).toEqual(['missing-asset', 'missing-wav', 'kept']);
    const applied = await exec(process.execPath, [script, '--jobs', '--apply'], { cwd: sandbox });
    expect(applied.stdout).toContain('删除 2 条');
    expect(await remainingIds()).toEqual(['kept']);
  });

  it('失败/取消/待校对的任务按状态保留，其素材与产物也不会被清理', async () => {
    const list = [
      fixtureJob('failed', 'error'),
      fixtureJob('cancelled', 'cancelled'),
      fixtureJob('review', 'awaiting-review', {
        createdAt: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
      }),
    ];
    await writeJobs(list);
    for (const job of list) {
      await writeFile(path.join(uploads(), job.name), 'audio');
      await writeFile(path.join(uploads(), job.id + '.wav'), 'wav');
      await writeFile(path.join(out, job.id + '.mp4'), 'video');
    }
    await writeFile(path.join(out, 'orphan.mp4'), 'video');
    const preview = await exec(process.execPath, [script], { cwd: sandbox });
    expect(preview.stdout).toContain('保留 3 条');
    expect(preview.stdout).not.toContain('失败/取消');
    expect(preview.stdout).not.toContain('一天前的待校对');
    await exec(process.execPath, [script, '--apply'], { cwd: sandbox });
    expect(await remainingIds()).toEqual(['failed', 'cancelled', 'review']);
    expect((await readdir(out)).sort()).toEqual(['cancelled.mp4', 'failed.mp4', 'review.mp4']);
    expect((await readdir(uploads())).sort()).toEqual([
      'cancelled.ogg',
      'cancelled.wav',
      'failed.ogg',
      'failed.wav',
      'review.ogg',
      'review.wav',
    ]);
  });

  it('已完成但成片视频丢失的任务会被删除，成片存在的保留', async () => {
    const list = [
      fixtureJob('no-video', 'done'),
      fixtureJob('with-video', 'done'),
      fixtureJob('rendering', 'rendering'),
    ];
    await writeJobs(list);
    for (const job of list) {
      await writeFile(path.join(uploads(), job.name), 'audio');
      await writeFile(path.join(uploads(), job.id + '.wav'), 'wav');
    }
    await writeFile(path.join(out, 'with-video.mp4'), 'video');
    const applied = await exec(process.execPath, [script, '--jobs', '--apply'], { cwd: sandbox });
    expect(applied.stdout).toContain('已完成但成片丢失 1 条');
    expect(await remainingIds()).toEqual(['with-video', 'rendering']);
  });

  it('批量取消后重启清理保留尚未生成归一化 WAV 的任务及其素材', async () => {
    const list = [
      fixtureJob('queued', 'cancelled'),
      fixtureJob('transcribed', 'cancelled', { props: { audioSrc: '/media/transcribed.wav' } }),
    ];
    await writeJobs(list);
    for (const job of list) await writeFile(path.join(uploads(), job.name), 'audio');
    // 排队中就被取消的任务没有 WAV；转录完成后才取消的任务有 WAV 和产物。
    await writeFile(path.join(uploads(), 'transcribed.wav'), 'wav');
    await writeFile(path.join(out, 'transcribed.mp4'), 'video');
    await writeFile(path.join(out, 'orphan.mp4'), 'video');
    const preview = await exec(process.execPath, [script], { cwd: sandbox });
    expect(preview.stdout).toContain('保留 2 条');
    await exec(process.execPath, [script, '--apply'], { cwd: sandbox });
    expect(await remainingIds()).toEqual(['queued', 'transcribed']);
    expect((await readdir(uploads())).sort()).toEqual([
      'queued.ogg',
      'transcribed.ogg',
      'transcribed.wav',
    ]);
    expect(await readdir(out)).toEqual(['transcribed.mp4']);
    expect(
      (JSON.parse(await readFile(path.join(sandbox, '.data', 'assets.json'), 'utf8')) as {
        id: string;
      }[]).map((asset) => asset.id),
    ).toEqual(['queued', 'transcribed']);
  });

  it('assets.json 中无对应记录的素材按丢失处理', async () => {
    await writeJobs([fixtureJob('orphan', 'done')]);
    await writeFile(path.join(sandbox, '.data', 'assets.json'), JSON.stringify([]));
    await writeFile(path.join(uploads(), 'orphan.ogg'), 'audio');
    await writeFile(path.join(uploads(), 'orphan.wav'), 'wav');
    await writeFile(path.join(out, 'orphan.mp4'), 'video');
    await exec(process.execPath, [script, '--jobs', '--apply'], { cwd: sandbox });
    expect(await remainingIds()).toEqual([]);
  });

  it('任务条数不设上限，超过 100 条也不会因数量被删', async () => {
    const list = Array.from({ length: 105 }, (_, i) => fixtureJob('job-' + i, 'ready'));
    await writeJobs(list);
    await Promise.all(
      list.flatMap((job) => [
        writeFile(path.join(uploads(), job.name), 'audio'),
        writeFile(path.join(uploads(), job.id + '.wav'), 'wav'),
      ]),
    );
    const preview = await exec(process.execPath, [script, '--jobs'], { cwd: sandbox });
    expect(preview.stdout).toContain('保留 105 条');
    expect(preview.stdout).not.toContain('超出最新');
    await exec(process.execPath, [script, '--jobs', '--apply'], { cwd: sandbox });
    expect(await remainingIds()).toEqual(list.map((job) => job.id));
  });
});

describe('合成产物的批量限制与分类删除', () => {
  it('合并视频 / 字幕不限制单次数量、分组数与记录条数', () => {
    const server = readFileSync(path.join(ROOT, 'server/index.ts'), 'utf8');
    const merge = readFileSync(path.join(ROOT, 'server/merge.ts'), 'utf8');
    const captions = readFileSync(path.join(ROOT, 'server/caption-merge.ts'), 'utf8');
    const app = readFileSync(path.join(ROOT, 'web/App.tsx'), 'utf8');
    expect(server).toContain('const mergeIds = z.array(z.string().min(1).max(100)).min(2);');
    expect(server).not.toContain('groups: z.array(mergeIds).min(1).max(50)');
    expect(merge).not.toContain('一次最多合并 10 个视频');
    expect(captions).not.toContain('一次最多合并 10 个字幕');
    expect(merge).not.toContain('.slice(0, 100)');
    expect(captions).not.toContain('.slice(0, 100)');
    expect(app).not.toContain('slice(0, 10)');
  });
  it('三个一键删除入口分别对应自己的端点与处理方法', () => {
    const server = readFileSync(path.join(ROOT, 'server/index.ts'), 'utf8');
    const merge = readFileSync(path.join(ROOT, 'server/merge.ts'), 'utf8');
    const captions = readFileSync(path.join(ROOT, 'server/caption-merge.ts'), 'utf8');
    const app = readFileSync(path.join(ROOT, 'web/App.tsx'), 'utf8');
    expect(server).toContain("app.post('/api/merges/delete-all'");
    expect(server).toContain("app.post('/api/caption-merges/delete-all'");
    expect(server).toContain("app.post('/api/caption-merges/delete-translations'");
    expect(merge).toContain('async removeAll()');
    expect(captions).toContain('async removeTranslations()');
    expect(app).not.toContain('product-cleanup-bar');
    expect(app).toContain('merges.length > 0 && (');
    expect(app).toContain('captionMerges.length > 0 && (');
    expect(app).toContain('translatedMerges.length > 0 && (');
    expect(app).toContain('一键删除合成视频');
    expect(app).toContain('一键删除合成字幕');
    expect(app).toContain('一键删除翻译合成字幕');
    expect(app).toContain('aria-label="全选当前列表可选任务"');
  });
});

describe('任务数量上限', () => {
  it('提交、上传与批量操作的任务数不再受 100 条限制', () => {
    const server = readFileSync(path.join(ROOT, 'server/index.ts'), 'utf8');
    expect(server).not.toContain('files: 100');
    expect(server).not.toContain('ids: z.array(z.string().min(1).max(100)).max(100).optional()');
    expect(server).not.toContain('ids: z.array(z.string().min(1).max(100)).min(1).max(100)');
    expect(server).toContain('ids: z.array(z.string().min(1).max(100)).optional()');
    expect(server).toContain('ids: z.array(z.string().min(1).max(100)).min(1),');
    expect(server).toContain('files: z.array(z.object({ assetId: z.uuid()');
    expect(server).toContain('limits: { fileSize: 2 * 1024 * 1024 * 1024, fields: 5 }');
  });
});
