import { existsSync } from 'node:fs';
import { readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const DATA = path.join(root, '.data');
const jobsFile = path.join(DATA, 'jobs.json');
const mergesFile = path.join(DATA, 'merges.json');
const captionMergesFile = path.join(DATA, 'caption-merges.json');
const uploads = path.join(DATA, 'uploads');
const out = path.join(root, 'out');
const DAY_MS = 24 * 3600 * 1000;
const MAX_JOBS = 100;
// 译文 SRT 形如 <stem>.<语言简写>.<后端>.srt；只有 job.translation.url 仍被引用时会保留。
const TRANSLATED_SRT = /\.[a-z]{2}\.(?:deepl|local-llm|google)\.srt$/;
// Keep in sync with CAPTION_MERGE_NAME in server/caption-merge.ts.
const CAPTION_MERGE_NAME =
  /^[^/\\\x00-\x1f]*-captions-\d{8}-\d{6}(?:\.[a-z]{2}\.(?:deepl|local-llm|google))?\.srt$/;
const args = new Set(process.argv.slice(2));
const allowed = ['--jobs', '--uploads', '--outputs', '--apply', '--all'];
const usage = () =>
  console.log(
    [
      '用法: node scripts/cleanup.mjs [--jobs] [--uploads] [--outputs] [--apply] [--all]',
      '  默认按顺序预览任务数据、上传素材和产物；--apply 才真正删除。',
      '  先清理 jobs.json：删除素材或音频 WAV 丢失的任务（任何状态）、已完成但成片丢失的任务，',
      '  再删除失败/取消的任务、创建时间超过一天的待校对任务，最后只保留最新 100 条。',
      '  随后清理上传素材和成片，默认保留剩余任务、合并成片与合并字幕记录引用的文件（含每个任务最新关联的译文字幕）；--all 连这些一起删除。',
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
if (args.has('--jobs') || args.has('--uploads') || args.has('--outputs')) {
  if (args.has('--jobs')) targets.push('jobs');
  if (args.has('--uploads')) targets.push('uploads');
  if (args.has('--outputs')) targets.push('outputs');
} else targets.push('jobs', 'uploads', 'outputs');
async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
let jobs = (await readJson(jobsFile)) ?? [];
const merges = (await readJson(mergesFile)) ?? [];
const captionMerges = (await readJson(captionMergesFile)) ?? [];
const assetIndex = (await readJson(path.join(DATA, 'assets.json'))) ?? [];
const mediaName = (url) => {
  if (typeof url !== 'string' || !url.includes('/media/')) return '';
  try {
    return decodeURIComponent(url.split('/media/')[1].split(/[?#]/)[0]);
  } catch {
    return '';
  }
};
const createdTime = (job) => Date.parse(job.createdAt) || 0;
const filenames = new Map(assetIndex.map((asset) => [asset.id, asset.filename]));
/** 只接受 /outputs/ 下的单层文件名，避免用记录里的地址探测 out/ 之外的路径。 */
const outputName = (url) => {
  if (typeof url !== 'string' || !url.startsWith('/outputs/')) return '';
  try {
    const name = decodeURIComponent(url.slice('/outputs/'.length));
    if (!name || name.includes('..') || /[/\\\x00-\x1f]/.test(name) || path.basename(name) !== name)
      return '';
    return name;
  } catch {
    return '';
  }
};
/** 素材、归一化 WAV 是任何状态任务的前置依赖；已完成的任务还必须有成片视频。 */
function missingReason(job) {
  const assetName = filenames.get(job.assetId);
  if (
    typeof assetName !== 'string' ||
    !/^[\w.-]+$/.test(assetName) ||
    !existsSync(path.join(uploads, assetName))
  )
    return '素材丢失';
  if (
    typeof job.id !== 'string' ||
    !/^[\w.-]+$/.test(job.id) ||
    !existsSync(path.join(uploads, job.id + '.wav'))
  )
    return '音频 WAV 丢失';
  if (job.status === 'done') {
    const name = outputName(job.output);
    if (!name.endsWith('.mp4') || !existsSync(path.join(out, name))) return '已完成但成片丢失';
  }
  return '';
}
/** 先删依赖文件丢失的任务、失败/取消及一天前的待校对任务，再按创建时间只留最新 MAX_JOBS 条。 */
function planJobs(list, now = Date.now()) {
  const cutoff = now - DAY_MS;
  const removed = new Map();
  const remaining = [];
  for (const job of list) {
    const missing = missingReason(job);
    if (missing) removed.set(job, missing);
    else if (job.status === 'error' || job.status === 'cancelled') removed.set(job, '失败/取消');
    else if (job.status === 'awaiting-review' && createdTime(job) < cutoff)
      removed.set(job, '一天前的待校对');
    else remaining.push(job);
  }
  const newest = new Set(
    remaining
      .map((job, index) => ({ job, index }))
      .sort((a, b) => createdTime(b.job) - createdTime(a.job) || a.index - b.index)
      .slice(0, MAX_JOBS)
      .map(({ job }) => job),
  );
  for (const job of remaining)
    if (!newest.has(job)) removed.set(job, '超出最新 ' + MAX_JOBS + ' 条');
  return { kept: list.filter((job) => !removed.has(job)), removed };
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
// Job cleanup comes first: file protection below must use the retained jobs.
if (targets.includes('jobs')) {
  const { kept, removed } = planJobs(jobs);
  const reasons = [...new Set(removed.values())];
  const summary = reasons
    .map((reason) => reason + ' ' + [...removed.values()].filter((r) => r === reason).length + ' 条')
    .join('、');
  console.log(
    (apply ? '清理' : '预览') +
      ' ' +
      jobsFile +
      '：' +
      jobs.length +
      ' 条任务，保留 ' +
      kept.length +
      ' 条，' +
      (apply ? '删除 ' : '待删除 ') +
      removed.size +
      ' 条' +
      (summary ? '（' + summary + '）' : ''),
  );
  for (const [job, reason] of [...removed].slice(0, 8))
    console.log('  ' + reason + ': ' + (job.name ?? job.id));
  if (removed.size > 8) console.log('  … 其余 ' + (removed.size - 8) + ' 条');
  if (apply && removed.size) {
    const temp = path.join(DATA, 'jobs.tmp');
    await writeFile(temp, JSON.stringify(kept, null, 2));
    await rename(temp, jobsFile);
    console.log('已更新 .data/jobs.json，移除 ' + removed.size + ' 条任务。');
  }
  // In preview mode this is in-memory only, so file counts match a later --apply run.
  jobs = kept;
}
const protectedUploads = new Set(['demo.wav']);
const protectedOutputs = new Set();
if (!all && targets.some((target) => target === 'uploads' || target === 'outputs')) {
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
    for (const url of [job.output, job.srt, job.translation?.url]) {
      if (typeof url !== 'string') continue;
      try {
        const name = decodeURIComponent(url.split('/').pop() ?? '');
        if (name) protectedOutputs.add(name);
      } catch {}
    }
  }
  for (const record of merges) {
    if (typeof record?.output !== 'string') continue;
    try {
      const name = decodeURIComponent(record.output.split('/').pop() ?? '');
      // Keep in sync with MERGE_NAME in server/merge.ts (new and legacy merge names).
      if (/^(?:merge-[\w-]+|[^/\\\x00-\x1f]*-merge-\d{8}-\d{6})\.mp4$/.test(name))
        protectedOutputs.add(name);
    } catch {}
  }
  for (const record of captionMerges) {
    for (const url of [record?.output, record?.translation?.url]) {
      if (typeof url !== 'string') continue;
      try {
        const name = decodeURIComponent(url.split('/').pop() ?? '');
        if (CAPTION_MERGE_NAME.test(name) && !name.includes('..')) protectedOutputs.add(name);
      } catch {}
    }
  }
}
for (const target of targets.filter((target) => target !== 'jobs')) {
  const dir = target === 'uploads' ? uploads : out;
  const keep = target === 'uploads' ? protectedUploads : protectedOutputs;
  const candidates = (await filesIn(dir)).filter((file) => !keep.has(file.name));
  const total = candidates.reduce((sum, file) => sum + file.bytes, 0);
  const detached =
    target === 'outputs' && !all ? candidates.filter((file) => TRANSLATED_SRT.test(file.name)) : [];
  console.log(
    (apply ? '清理' : '预览') +
      ' ' +
      dir +
      '：' +
      candidates.length +
      ' 个文件 / ' +
      size(total) +
      (detached.length ? '（含 ' + detached.length + ' 个脱离关联的翻译字幕）' : '') +
      (all ? '' : '（已保留 jobs.json / merges.json 引用的文件）'),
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
