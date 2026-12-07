import { existsSync } from 'node:fs';
import { readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const DATA = path.join(root, '.data');
const uploads = path.join(DATA, 'uploads');
const out = path.join(root, 'out');
const args = new Set(process.argv.slice(2));
const allowed = ['--uploads', '--outputs', '--apply', '--all'];
const usage = () =>
  console.log(
    [
      '用法: node scripts/cleanup.mjs [--uploads] [--outputs] [--apply] [--all]',
      '  默认预览两个目录的待清理文件；--apply 才真正删除。',
      '  默认保留 jobs.json 引用的上传音频/图片与成片；--all 连这些一起删除。',
      '  .data/presets/（预设图片副本）永不清理；执行前请停止 npm run dev / npm run server。',
    ].join('\n'),
  );
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  usage();
  process.exit(0);
}
const invalid = [...args].filter((arg) => !allowed.includes(arg));
if (invalid.length) {
  console.error('未知参数: ' + invalid.join(', '));
  usage();
  process.exit(1);
}
const apply = args.has('--apply'),
  all = args.has('--all');
const targets = [];
if (args.has('--uploads') || args.has('--outputs')) {
  if (args.has('--uploads')) targets.push('uploads');
  if (args.has('--outputs')) targets.push('outputs');
} else targets.push('uploads', 'outputs');
async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
const jobs = (await readJson(path.join(DATA, 'jobs.json'))) ?? [];
const assetIndex = (await readJson(path.join(DATA, 'assets.json'))) ?? [];
const mediaName = (url) => {
  if (typeof url !== 'string' || !url.includes('/media/')) return '';
  try {
    return decodeURIComponent(url.split('/media/')[1].split(/[?#]/)[0]);
  } catch {
    return '';
  }
};
const protectedUploads = new Set(['demo.wav']);
const protectedOutputs = new Set();
if (!all) {
  const filenames = new Map(assetIndex.map((asset) => [asset.id, asset.filename]));
  for (const job of jobs) {
    const filename = filenames.get(job.assetId);
    if (filename) protectedUploads.add(filename);
    protectedUploads.add(job.id + '.wav');
    protectedUploads.add(job.id + '-asr.wav');
    for (const url of [
      job.props?.audioSrc,
      job.settings?.bgImage,
      job.settings?.titleImage,
      job.props?.bgImage,
      job.props?.titleImage,
    ]) {
      const name = mediaName(url);
      if (/^[\w.-]+$/.test(name)) protectedUploads.add(name);
    }
    for (const url of [job.output, job.srt]) {
      if (typeof url !== 'string') continue;
      try {
        const name = decodeURIComponent(url.split('/').pop() ?? '');
        if (name) protectedOutputs.add(name);
      } catch {}
    }
  }
}
async function filesIn(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    // Only plain files directly inside the target directory are ever removed.
    if (!entry.isFile() || path.basename(entry.name) !== entry.name) continue;
    const full = path.join(dir, entry.name);
    files.push({ name: entry.name, full, bytes: (await stat(full)).size });
  }
  return files;
}
if (apply) {
  try {
    const response = await fetch('http://127.0.0.1:3001/api/health', {
      signal: AbortSignal.timeout(600),
    });
    if (response.ok) {
      console.error('本机 API 仍在运行，请先停止 npm run dev / npm run server 再执行清理。');
      process.exit(1);
    }
  } catch {}
}
const size = (bytes) =>
  bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + ' MB' : (bytes / 1e3).toFixed(1) + ' KB';
let failures = 0;
for (const target of targets) {
  const dir = target === 'uploads' ? uploads : out;
  const keep = target === 'uploads' ? protectedUploads : protectedOutputs;
  const candidates = (await filesIn(dir)).filter((file) => !keep.has(file.name));
  const total = candidates.reduce((sum, file) => sum + file.bytes, 0);
  console.log(
    (apply ? '清理' : '预览') +
      ' ' +
      dir +
      '：' +
      candidates.length +
      ' 个文件 / ' +
      size(total) +
      (all ? '' : '（已保留 jobs.json 引用的文件）'),
  );
  for (const file of candidates.slice(0, 8)) console.log('  ' + file.name);
  if (candidates.length > 8) console.log('  … 其余 ' + (candidates.length - 8) + ' 个');
  if (apply)
    for (const file of candidates) {
      try {
        await rm(file.full, { force: false });
      } catch (error) {
        failures++;
        console.error('删除失败 ' + file.name + ': ' + error.message);
      }
    }
}
if (apply && targets.includes('uploads')) {
  const remaining = assetIndex.filter((asset) => existsSync(path.join(uploads, asset.filename)));
  if (remaining.length !== assetIndex.length) {
    await writeFile(path.join(DATA, 'assets.json'), JSON.stringify(remaining, null, 2));
    console.log(
      '已更新 .data/assets.json，移除 ' + (assetIndex.length - remaining.length) + ' 条记录。',
    );
  }
}
console.log(
  apply
    ? '完成。.data/presets/ 中的预设素材副本未改动。'
    : '这是预览，未删除任何文件；确认后追加 --apply。',
);
if (failures) process.exitCode = 1;
