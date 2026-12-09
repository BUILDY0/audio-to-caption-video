import { execFile } from 'node:child_process';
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
  'a.en.deepl.srt',
  'a-merge-20261209-120000.mp4',
];
let sandbox = '',
  script = '',
  out = '';
beforeEach(async () => {
  await mkdir(path.join(ROOT, '.cache'), { recursive: true });
  sandbox = await mkdtemp(path.join(ROOT, '.cache', 'cleanup-test-'));
  await Promise.all([
    mkdir(path.join(sandbox, 'scripts')),
    mkdir(path.join(sandbox, '.data')),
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
    expect(preview.stdout).toContain('2 个脱离关联的翻译字幕');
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
  });
});
