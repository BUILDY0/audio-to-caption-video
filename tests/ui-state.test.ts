import { defaultForm, videoPropsSchema } from '../src/schema';
import { validateTimeline } from '../src/caption-utils';
import type { Job } from '../server/batch';
import {
  isRunning,
  matchesJobFilter,
  hasAsrChanges,
  backendModel,
  transcriptionProblem,
  draftSignature,
  captionProblem,
  insertCaptionRow,
  presetImageUrls,
  formatDuration,
  totalDurationMs,
  efficiencyRatio,
  formatEfficiencyRatio,
  durationTooltip,
  videoFileName,
  videoDisplayName,
  type Model,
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
  it('文件名按标题加完成时间生成，无完成时间的旧任务回退创建时间', () => {
    const stamp = (iso: string) => {
      const date = new Date(iso);
      const pad = (n: number) => String(n).padStart(2, '0');
      return (
        String(date.getFullYear()) +
        pad(date.getMonth() + 1) +
        pad(date.getDate()) +
        '-' +
        pad(date.getHours()) +
        pad(date.getMinutes()) +
        pad(date.getSeconds())
      );
    };
    const finishedAt = '2026-01-02T03:04:05.000Z';
    expect(
      videoDisplayName({
        ...job('done'),
        title: 'RV001 | Difficult Customer',
        finishedAt,
        createdAt: '2020-01-01T00:00:00.000Z',
      }),
    ).toBe('RV001 _ Difficult Customer_' + stamp(finishedAt) + '.mp4');
    expect(videoDisplayName({ ...job('done'), title: 'a/b:c', finishedAt })).toBe(
      'a_b_c_' + stamp(finishedAt) + '.mp4',
    );
    expect(
      videoDisplayName({
        ...job('awaiting-review'),
        title: 'demo2',
        createdAt: '2026-03-04T05:06:07.000Z',
      }),
    ).toBe('demo2_' + stamp('2026-03-04T05:06:07.000Z') + '.mp4');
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
