import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Job } from '../server/batch';
import { defaultForm } from '../src/schema';
import { request, until, uploadSpeechCopies } from './smoke-utils';
import { verifyFinished } from './verify';
await request('/api/health');
console.log('1/4 准备tiny.en CPU模型');
await request('/api/models/download', { id: 'tiny.en' });
await until(async () => {
  const { models } = await request<{
    models: { id: string; installed: boolean; download?: { status: string; error?: string } }[];
  }>('/api/models/list');
  const model = models.find((m) => m.id === 'tiny.en')!;
  if (model.download?.status === 'error') throw new Error(model.download.error);
  return model.installed ? true : undefined;
}, '模型下载');
console.log('2/4 准备公开语音样本并提交3个任务');
const run = randomUUID().slice(0, 8);
const assets = await uploadSpeechCopies([1, 2, 3].map((i) => 'smoke-' + run + '-' + i + '.wav'));
const { jobs } = await request<{ jobs: Job[] }>('/api/batch', {
  files: assets.map((asset, i) => ({ assetId: asset.id, title: 'CPU smoke ' + (i + 1) })),
  settings: {
    ...defaultForm,
    modelId: 'tiny.en',
    backend: 'cpu',
    review: true,
    renderConcurrency: 2,
  },
});
const ids = jobs.map((job) => job.id);
async function snapshot(status: Job['status']) {
  const response = await request<{ jobs: Job[] }>('/api/batch');
  const selected = response.jobs.filter((job) => ids.includes(job.id));
  const failed = selected.find((job) => job.status === 'error');
  if (failed) throw new Error(failed.error);
  console.log(selected.map((job) => job.status + ' ' + job.progress + '%').join(' | '));
  return selected.length === ids.length && selected.every((job) => job.status === status)
    ? selected
    : undefined;
}
const ready = await until(() => snapshot('awaiting-review'), 'CPU转录');
for (const job of ready) {
  assert.equal(job.backendUsed, 'whisper-cpp');
  assert(job.props!.lines.length > 0);
  assert.deepEqual(job.props!.lines, job.sourceCaptions);
}
console.log('3/4 校对并渲染');
for (const [i, job] of ready.entries()) {
  const lines = job.props!.lines.map((line) => ({ ...line }));
  if (i === 0) lines[0].text += ' · 校对已生效';
  await request('/api/jobs/' + job.id + '/approve', { lines });
}
const finished = await until(() => snapshot('done'), '渲染');
console.log('4/4 验证完整解码与音轨');
await verifyFinished(finished, ready[0].id);
