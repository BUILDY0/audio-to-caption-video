import { defaultForm, videoPropsSchema } from '../src/schema';
import { validateTimeline } from '../src/caption-utils';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/paths';
import type { Job } from '../server/batch';
import {
  isRunning,
  canSetReview,
  canSetTranslation,
  translationPreviewUrl,
  jobLabels,
  matchesJobFilter,
  hasAsrChanges,
  hasUnsavedAsrRestore,
  backendModel,
  transcriptionProblem,
  draftSignature,
  captionProblem,
  insertCaptionRow,
  presetImageUrls,
  formatDuration,
  formatDurationCompact,
  totalDurationMs,
  efficiencyRatio,
  formatEfficiencyRatio,
  durationTooltip,
  videoFileName,
  createdAtLabel,
  operationPercent,
  operationKindForBusy,
  jobDetailSections,
  isJobSelectable,
  toggleSceneSelection,
  type Model,
  type BatchScene,
} from '../web/ui-state';
const job = (status: Job['status']): Job => ({
  id: 'a',
  name: 'a.wav',
  assetId: 'a',
  title: 'test',
  status,
  settings: defaultForm,
  progress: 40,
  stage: 'test',
  createdAt: '',
  stem: 'test',
});
const models: Model[] = [
  {
    id: 'tiny.en',
    engine: 'cpu',
    installed: true,
    bytes: 1,
    cpuModelId: 'tiny.en',
    download: null,
  },
  {
    id: 'fw-tiny.en',
    engine: 'gpu',
    installed: false,
    bytes: null,
    cpuModelId: 'tiny.en',
    download: null,
  },
];
describe('本地GUI模式与动作', () => {
  it('待校对/待渲染不误计为正在处理', () => {
    expect(isRunning(job('awaiting-review'))).toBe(false);
    expect(isRunning(job('ready'))).toBe(false);
    expect(isRunning(job('rendering'))).toBe(true);
    expect(matchesJobFilter(job('ready'), 'review')).toBe(true);
    expect(matchesJobFilter(job('cancelled'), 'error')).toBe(true);
  });
  it('转录完成前的每个状态都可操作需校对开关', () => {
    const statuses: Job['status'][] = [
      'pending',
      'normalizing',
      'transcribing',
      'ready',
      'awaiting-review',
      'render-pending',
      'rendering',
      'done',
      'error',
      'cancelled',
    ];
    expect(statuses.filter((status) => canSetReview(job(status)))).toEqual([
      'pending',
      'normalizing',
      'transcribing',
    ]);
  });
  it('渲染完成前的每个状态都可操作需翻译，翻译中/完成/失败不可见', () => {
    const statuses: Job['status'][] = [
      'pending',
      'normalizing',
      'transcribing',
      'ready',
      'awaiting-review',
      'render-pending',
      'rendering',
      'translating',
      'done',
      'error',
      'cancelled',
    ];
    expect(statuses.filter((status) => canSetTranslation(job(status)))).toEqual([
      'pending',
      'normalizing',
      'transcribing',
      'ready',
      'awaiting-review',
      'render-pending',
      'rendering',
    ]);
    expect(isRunning(job('translating'))).toBe(true);
    expect(jobLabels.translating).toBe('翻译中');
  });
  describe('翻译字幕预览前置条件', () => {
    const props = videoPropsSchema.parse({ audioSrc: 'a.wav', durationMs: 127_054.5, lines: [] });
    const translated = (status: Job['status']): Job => ({
      ...job(status),
      props,
      translation: { language: 'zh', url: '/outputs/a.zh.deepl.srt', createdAt: '' },
    });
    it('不要求已完成，资源齐全的任何状态都能预览', () => {
      const statuses: Job['status'][] = [
        'ready',
        'render-pending',
        'awaiting-review',
        'rendering',
        'translating',
        'done',
        'error',
        'cancelled',
      ];
      for (const status of statuses)
        expect(translationPreviewUrl(translated(status))).toBe('/outputs/a.zh.deepl.srt');
    });
    it('缺少译文、音频或时长时才不提供预览', () => {
      expect(translationPreviewUrl()).toBeUndefined();
      expect(translationPreviewUrl(job('done'))).toBeUndefined();
      expect(
        translationPreviewUrl({ ...translated('ready'), translation: undefined }),
      ).toBeUndefined();
      expect(translationPreviewUrl({ ...translated('done'), props: undefined })).toBeUndefined();
    });
  });
  it('仅改画面/上下文不触发ASR，恢复原参数不被旧needsTranscription误阻止', () => {
    const source = {
      ...job('ready'),
      needsTranscription: true,
      transcriptionConfig: {
        backend: defaultForm.backend,
        modelId: defaultForm.modelId,
        language: 'en',
        speechStartSec: 0,
      },
    };
    expect(hasAsrChanges(source, { ...defaultForm, width: 720, highlightColor: '#ffffff' })).toBe(
      false,
    );
    expect(hasAsrChanges(source, { ...defaultForm, language: 'es' })).toBe(true);
  });
  it('转录参数改回但未保存时提示，已保存或表单仍偏离时不提示', () => {
    const source = {
      ...job('done'),
      needsTranscription: true,
      props: videoPropsSchema.parse({ audioSrc: '/media/a.wav', durationMs: 1000, lines: [] }),
      settings: { ...defaultForm, language: 'auto' },
      transcriptionConfig: {
        backend: defaultForm.backend,
        modelId: defaultForm.modelId,
        language: 'en',
        speechStartSec: 0,
      },
    };
    const restored = { ...defaultForm, language: 'en' };
    expect(hasUnsavedAsrRestore(source, restored, true)).toBe(true);
    expect(hasUnsavedAsrRestore(source, restored, false)).toBe(false);
    expect(hasUnsavedAsrRestore({ ...source, settings: restored }, restored, true)).toBe(false);
    expect(hasUnsavedAsrRestore(source, { ...restored, language: 'es' }, true)).toBe(false);
    expect(hasUnsavedAsrRestore({ ...source, props: undefined }, restored, true)).toBe(false);
    expect(
      hasUnsavedAsrRestore({ ...source, transcriptionConfig: undefined }, restored, true),
    ).toBe(false);
  });
  it('切换后端保留对应模型，不无条件重置small.en', () => {
    const form = { ...defaultForm, modelId: 'tiny.en' };
    expect(backendModel(form, 'auto', models)).toBe('tiny.en');
    expect(backendModel(form, 'gpu', models)).toBe('fw-tiny.en');
    expect(backendModel({ ...form, modelId: 'fw-tiny.en' }, 'cpu', models)).toBe('tiny.en');
  });
  it('未安装/错误语言提前说明，模型就绪可用', () => {
    expect(transcriptionProblem({ ...defaultForm, modelId: 'tiny.en' }, models)).toBe('');
    expect(
      transcriptionProblem({ ...defaultForm, modelId: 'tiny.en', language: 'fr' }, models),
    ).toContain('只支持英语');
    expect(
      transcriptionProblem({ ...defaultForm, backend: 'gpu', modelId: 'fw-tiny.en' }, models, {
        cpu: true,
        cpuEngineInstalled: true,
        gpu: false,
        reason: 'missing',
      }),
    ).toContain('GPU');
  });
  it('草稿签名检测设置和字幕变化', () => {
    const lines = [{ text: 'test', startMs: 0, endMs: 1000 }];
    expect(draftSignature(defaultForm, lines)).not.toBe(
      draftSignature({ ...defaultForm, title: 'new' }, lines),
    );
    expect(draftSignature(defaultForm, lines)).not.toBe(
      draftSignature(defaultForm, [{ ...lines[0], text: 'edited' }]),
    );
  });
  it('字幕编辑校验区分空文字和越界时间', () => {
    const lines = [{ text: 'test', startMs: 0, endMs: 1000 }];
    expect(captionProblem(lines, 2000)).toBe('');
    expect(captionProblem([{ ...lines[0], text: '' }], 2000)).toContain('填写文字');
    expect(captionProblem([{ ...lines[0], startMs: 1200 }], 2000)).toContain('结束时间');
    expect(captionProblem([{ ...lines[0], endMs: 3000 }], 2000)).toContain('不超过音频时长');
    expect(captionProblem([...lines, { text: 'next', startMs: 900, endMs: 1500 }], 2000)).toContain(
      '不重叠',
    );
  });
  it('上/下增加一行平分当前段时间轴且不产生重叠', () => {
    const lines = [
      { text: 'A', startMs: 0, endMs: 1000 },
      { text: 'B', startMs: 1000, endMs: 3000 },
    ];
    const above = insertCaptionRow(lines, 1, false);
    expect(above.map((l) => [l.startMs, l.endMs])).toEqual([
      [0, 1000],
      [1000, 2000],
      [2000, 3000],
    ]);
    expect(above.map((l) => l.text)).toEqual(['A', '', 'B']);
    expect(() => validateTimeline(above, 3000)).not.toThrow();
    const below = insertCaptionRow(lines, 0, true);
    expect(below.map((l) => [l.startMs, l.endMs])).toEqual([
      [0, 500],
      [500, 1000],
      [1000, 3000],
    ]);
    expect(below.map((l) => l.text)).toEqual(['A', '', 'B']);
    expect(() => validateTimeline(below, 3000)).not.toThrow();
    expect(insertCaptionRow([{ text: 'tiny', startMs: 0, endMs: 1 }], 0, true)).toHaveLength(1);
  });
  it('多个GPU模型共享CPU回退时优先已安装的', () => {
    const shared: Model[] = [
      {
        id: 'large-v3',
        engine: 'cpu',
        installed: true,
        bytes: 1,
        cpuModelId: 'large-v3',
        download: null,
      },
      {
        id: 'fw-large-v3',
        engine: 'gpu',
        installed: true,
        bytes: 1,
        cpuModelId: 'large-v3',
        download: null,
      },
      {
        id: 'fw-distil-large-v3.5.en',
        engine: 'gpu',
        installed: false,
        bytes: 1,
        cpuModelId: 'large-v3',
        download: null,
      },
    ];
    expect(backendModel({ ...defaultForm, modelId: 'large-v3' }, 'gpu', shared)).toBe(
      'fw-large-v3',
    );
  });
});
describe('任务详情展示辅助函数', () => {
  it('耗时按秒/分/小时格式化，缺失显示占位', () => {
    expect(formatDuration(undefined)).toBe('—');
    expect(formatDuration(-1)).toBe('—');
    expect(formatDuration(1234)).toBe('1.2 秒');
    expect(formatDuration(83_000)).toBe('1 分 23 秒');
    expect(formatDuration(3_723_000)).toBe('1 小时 2 分');
  });
  it('任务行紧凑时长用秒 / 分:秒 / 时:分:秒，不损失完整读法', () => {
    expect(formatDurationCompact(undefined)).toBe('—');
    expect(formatDurationCompact(-1)).toBe('—');
    expect(formatDurationCompact(1234)).toBe('1.2s');
    expect(formatDurationCompact(83_000)).toBe('1:23');
    expect(formatDurationCompact(765_000)).toBe('12:45');
    expect(formatDurationCompact(3_723_000)).toBe('1:02:03');
    expect(formatDuration(765_000)).toBe('12 分 45 秒');
  });
  it('总耗时为转录加渲染的处理时间，缺任一阶段或旧任务显示占位', () => {
    expect(
      totalDurationMs({
        ...job('done'),
        transcriptionMs: 5_600,
        renderMs: 51_600,
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:01:23.000Z',
      }),
    ).toBe(57_200);
    expect(
      totalDurationMs({
        ...job('done'),
        transcriptionMs: 5_600,
        renderMs: 51_600,
        translationMs: 2_400,
      }),
    ).toBe(59_600);
    expect(totalDurationMs({ ...job('awaiting-review'), transcriptionMs: 5_600 })).toBeUndefined();
    expect(
      totalDurationMs({
        ...job('done'),
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:01:23.000Z',
      }),
    ).toBeUndefined();
  });
  it('效率比值为音频时长除以机器耗时，缺数据或零耗时不计算', () => {
    expect(efficiencyRatio(127_054.5, 5_593)).toBeCloseTo(22.7168, 3);
    expect(efficiencyRatio(100_000, 200_000)).toBe(0.5);
    expect(efficiencyRatio(undefined, 5_593)).toBeUndefined();
    expect(efficiencyRatio(127_054.5, undefined)).toBeUndefined();
    expect(efficiencyRatio(127_054.5, 0)).toBeUndefined();
    expect(efficiencyRatio(0, 5_593)).toBeUndefined();
    expect(efficiencyRatio(NaN, 5_593)).toBeUndefined();
    expect(formatEfficiencyRatio(efficiencyRatio(127_054.5, 5_593))).toBe('22.7× 实时');
    expect(formatEfficiencyRatio(0.5)).toBe('0.50× 实时');
    expect(formatEfficiencyRatio(150)).toBe('150× 实时');
    expect(formatEfficiencyRatio(undefined)).toBe('—');
  });
  it('耗时的 hover 说明给出音频时长、当前耗时、实时倍率与 RTF', () => {
    const props = videoPropsSchema.parse({ audioSrc: 'a.wav', durationMs: 127_054.5, lines: [] });
    const done = { ...job('done'), props };
    expect(durationTooltip(done, 5_593, '转录耗时')).toBe(
      '音频时长 2 分 7 秒 ÷ 转录耗时 5.6 秒 = 22.7× 实时（RTF 0.044）',
    );
    expect(durationTooltip(done, 200_000, '总耗时')).toBe(
      '音频时长 2 分 7 秒 ÷ 总耗时 3 分 20 秒 = 0.64× 实时（RTF 1.574）',
    );
    expect(durationTooltip(done, undefined, '渲染耗时')).toBe(
      '音频时长 2 分 7 秒 ÷ 渲染耗时 —，时长或耗时未记录，暂无效率比值',
    );
    expect(durationTooltip(job('pending'), 5_593, '转录耗时')).toBe(
      '音频时长 — ÷ 转录耗时 5.6 秒，时长或耗时未记录，暂无效率比值',
    );
  });
  it('视频文件名取自实际产物，未渲染时显示预定名', () => {
    expect(
      videoFileName({ ...job('done'), output: '/outputs/audio-ab12cd34.mp4', stem: 'other' }),
    ).toBe('audio-ab12cd34.mp4');
    expect(videoFileName({ ...job('done'), output: '/outputs/%E4%B8%AD%E6%96%87.mp4' })).toBe(
      '中文.mp4',
    );
    expect(videoFileName({ ...job('pending'), stem: 'audio-ab12cd34' })).toBe('audio-ab12cd34.mp4');
  });
  it('任务行显示名与下载名统一以产物文件名为基准', () => {
    const app = readFileSync(path.join(ROOT, 'web/App.tsx'), 'utf8');
    expect(app).not.toContain('videoDisplayName');
    expect(app).toContain('download={videoFileName(job)}');
    expect(app).toContain('{videoFileName(job)}');
    expect(app).toContain('title={job.title || job.name}');
  });
  it('创建时间按本地时间展示，缺失或无效时用占位符', () => {
    const iso = '2026-03-04T05:06:07.000Z';
    const date = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    expect(createdAtLabel(iso)).toBe(
      `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`,
    );
    expect(createdAtLabel(iso, true)).toBe(
      `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`,
    );
    expect(createdAtLabel('')).toBe('—');
    expect(createdAtLabel(undefined)).toBe('—');
    expect(createdAtLabel('not-a-date')).toBe('—');
  });
  it('覆盖预设时保留其他预设的图片地址', () => {
    const presets = {
      A: { ...defaultForm, bgImage: '/presets/bg.png', titleImage: null },
      B: { ...defaultForm, bgImage: null, titleImage: '/presets/title.png' },
      C: { ...defaultForm, bgImage: '/media/old.png', titleImage: '/presets/title.png' },
    };
    expect(presetImageUrls(presets, 'A')).toEqual([
      '/presets/title.png',
      '/media/old.png',
      '/presets/title.png',
    ]);
    expect(presetImageUrls(presets)).toContain('/presets/bg.png');
  });
});
describe('任务详情真实 JSON 键值', () => {
  const rowAt = (sections: ReturnType<typeof jobDetailSections>, path: string, key: string) =>
    sections.find((section) => section.path === path)!.rows.find((row) => row.key === key)!;
  it('按对象路径派生分组，键为「中文说明（真实 key）」且值保持原始 JSON', () => {
    const sections = jobDetailSections(job('pending'));
    expect(sections.map((section) => section.path)).toEqual([
      'job',
      'settings',
      'settings.waveform',
    ]);
    expect(sections[0].title).toBe('job · 任务');
    expect(sections[1].title).toBe('settings · 任务配置快照');
    expect(rowAt(sections, 'job', 'name')).toMatchObject({
      label: '文件名（name）',
      value: '"a.wav"',
    });
    expect(rowAt(sections, 'job', 'status').value).toBe('"pending"');
    expect(rowAt(sections, 'job', 'status').hint).toBe('状态名称：排队中');
    expect(rowAt(sections, 'settings', 'width').label).toBe('宽度（width）');
    expect(rowAt(sections, 'settings', 'width').value).toBe('1920');
    expect(rowAt(sections, 'settings', 'bgImage').value).toBe('null');
    expect(rowAt(sections, 'settings', 'review').value).toBe('true');
    expect(rowAt(sections, 'settings', 'translateAfterRender').value).toBe('false');
    expect(rowAt(sections, 'settings', 'translateLanguage').label).toBe(
      '目标语言（translateLanguage）',
    );
    expect(rowAt(sections, 'settings', 'waveform').json).toContain('"numberOfBars": 64');
    expect(rowAt(sections, 'settings.waveform', 'numberOfBars')).toMatchObject({
      label: '波形柱数（numberOfBars）',
      value: '64',
    });
    expect(rowAt(sections, 'job', 'translationMs')).toBeUndefined();
  });
  it('嵌套对象、数组与耗时 hover 能效随真实任务数据更新', () => {
    const props = videoPropsSchema.parse({
      audioSrc: 'a.wav',
      durationMs: 127_054.5,
      lines: [{ text: 'Hi', startMs: 0, endMs: 1000 }],
    });
    const done: Job = {
      ...job('done'),
      props,
      modelUsed: 'tiny.en',
      backendUsed: 'whisper-cpp',
      transcriptionMs: 5_593,
      renderMs: 51_600,
      translationMs: 5_593,
      transcriptionConfig: {
        backend: 'cpu',
        modelId: 'tiny.en',
        language: 'en',
        speechStartSec: 0,
      },
      settings: {
        ...defaultForm,
        translateAfterRender: true,
        bgImage: 'http://127.0.0.1:3001/media/bg%20image.png',
      },
      translation: {
        language: 'zh',
        url: '/outputs/test.zh.deepl.srt',
        backend: 'deepl',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    };
    const sections = jobDetailSections(done);
    expect(sections.map((section) => section.path)).toEqual([
      'job',
      'settings',
      'props',
      'transcriptionConfig',
      'translation',
      'settings.waveform',
      'props.waveform',
    ]);
    expect(rowAt(sections, 'job', 'settings').value).toBe(
      `对象 · ${Object.keys(done.settings).length} 个字段`,
    );
    expect(rowAt(sections, 'job', 'settings').json).toContain('"translateAfterRender": true');
    expect(rowAt(sections, 'settings', 'bgImage').value).toBe(
      '"http://127.0.0.1:3001/media/bg%20image.png"',
    );
    expect(rowAt(sections, 'props', 'lines').value).toBe('数组 · 1 项');
    expect(rowAt(sections, 'props', 'lines').json).toContain('"text": "Hi"');
    expect(rowAt(sections, 'translation', 'language').label).toBe('译文语言（language）');
    expect(rowAt(sections, 'translation', 'url').value).toBe('"/outputs/test.zh.deepl.srt"');
    expect(rowAt(sections, 'transcriptionConfig', 'modelId').value).toBe('"tiny.en"');
    expect(rowAt(sections, 'job', 'translationMs').value).toBe('5593');
    expect(rowAt(sections, 'job', 'translationMs').hint).toContain(
      '音频时长 2 分 7 秒 ÷ 翻译耗时 5.6 秒 = 22.7× 实时（RTF 0.044）',
    );
    expect(rowAt(sections, 'props', 'durationMs').hint).toContain('音频时长 2 分 7 秒');
    expect(rowAt(sections, 'job', 'output')).toBeUndefined();
  });
});

describe('非 job 级操作进度展示', () => {
  it('单步操作只在拿到细分阶段后给出百分比，且限制在 0..100', () => {
    expect(operationPercent(undefined)).toBeUndefined();
    expect(operationPercent({ done: 0, total: 1 })).toBeUndefined();
    expect(operationPercent({ done: 0.5, total: 1 })).toBe(50);
    expect(operationPercent({ done: 1, total: 1 })).toBe(100);
    expect(operationPercent({ done: 1.3, total: 4 })).toBe(33);
    expect(operationPercent({ done: 0, total: 4 })).toBe(0);
    expect(operationPercent({ done: 1, total: 4 })).toBe(25);
    expect(operationPercent({ done: 2, total: 3 })).toBe(67);
    expect(operationPercent({ done: -2, total: 4 })).toBe(0);
    expect(operationPercent({ done: 9, total: 4 })).toBe(100);
    expect(operationPercent({ done: 1, total: 0 })).toBeUndefined();
  });
  it('busy 标签映射到服务端操作类型', () => {
    expect(operationKindForBusy(null)).toBeNull();
    expect(operationKindForBusy('translate-batch')).toBe('translate-batch');
    expect(operationKindForBusy('merge-groups')).toBe('merge-groups');
    expect(operationKindForBusy('caption-for-merge')).toBe('caption-merge');
    expect(operationKindForBusy('upload')).toBeNull();
    expect(operationKindForBusy('batch-action')).toBeNull();
  });
});

describe('批量操作全选当前列表', () => {
  const sceneJob = (id: string, options: { output?: boolean; lines?: boolean } = {}): Job => ({
    ...job('done'),
    id,
    name: id + '.wav',
    ...(options.output ? { output: '/outputs/' + id + '.mp4' } : {}),
    ...(options.lines
      ? {
          props: videoPropsSchema.parse({
            audioSrc: '/media/' + id + '.wav',
            durationMs: 1000,
            lines: [{ text: 'A', startMs: 0, endMs: 500 }],
          }),
        }
      : {}),
  });
  const list = [
    sceneJob('a', { output: true, lines: true }),
    sceneJob('b', { output: true }),
    sceneJob('c', { lines: true }),
    sceneJob('d'),
  ];
  it('可选项按场景区分，与行内 checkbox 一致', () => {
    expect(list.filter((item) => isJobSelectable(item, 'schedule')).map((item) => item.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
    expect(list.filter((item) => isJobSelectable(item, 'merge')).map((item) => item.id)).toEqual([
      'a',
      'b',
    ]);
    expect(
      list.filter((item) => isJobSelectable(item, 'translate')).map((item) => item.id),
    ).toEqual(['a', 'c']);
    expect(list.filter((item) => isJobSelectable(item, 'captions')).map((item) => item.id)).toEqual([
      'a',
      'c',
    ]);
  });
  it('全选只勾选当前列表可选项，保留列表外选择并按列表顺序追加', () => {
    const scenes: [BatchScene, string[]][] = [
      ['schedule', ['a', 'b', 'c', 'd']],
      ['translate', ['a', 'c']],
      ['merge', ['a', 'b']],
      ['captions', ['a', 'c']],
    ];
    for (const [scene, ids] of scenes) {
      expect(toggleSceneSelection(scene, [], list)).toEqual(ids);
      expect(toggleSceneSelection(scene, ['outside', 'a'], list)).toEqual([
        'outside',
        'a',
        ...ids.slice(1),
      ]);
    }
    expect(toggleSceneSelection('merge', [], list.slice(2))).toEqual([]);
  });
  it('四个批量场景各用一份独立选中列表', () => {
    const app = readFileSync(path.join(ROOT, 'web/App.tsx'), 'utf8');
    for (const name of ['schedule', 'translate', 'merge', 'caption'])
      expect(app).toContain(`[${name}Selection, set${name[0].toUpperCase() + name.slice(1)}Selection]`);
    const setter = app.match(/function sceneSelectionSetter\(\)[\s\S]*?\n  }/)?.[0] ?? '';
    for (const name of [
      'setScheduleSelection',
      'setTranslateSelection',
      'setMergeSelection',
      'setCaptionSelection',
    ])
      expect(setter).toContain(name);
    const derived = app.match(/const sceneSelection =[\s\S]*?: captionSelection;/)?.[0] ?? '';
    for (const name of [
      'scheduleSelection',
      'translateSelection',
      'mergeSelection',
      'captionSelection',
    ])
      expect(derived).toContain(name);
    expect(app).toContain('const selectionCount = sceneSelection.length;');
    expect(app).toContain('const selectedTranslateJobs = translateSelection');
    expect(app).toContain('onChange={() => toggleSceneJob(job.id)}');
  });
  it('已全选时再点一次只取消当前列表的可选项', () => {
    expect(toggleSceneSelection('merge', ['outside', 'a', 'b'], list)).toEqual(['outside']);
    expect(toggleSceneSelection('merge', ['outside', 'a', 'b'], list.slice(0, 1))).toEqual([
      'outside',
      'b',
    ]);
    expect(toggleSceneSelection('schedule', ['a', 'b', 'c', 'd'], list)).toEqual([]);
  });
});
