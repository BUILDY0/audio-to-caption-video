import { defaultForm } from '../src/schema';
import type { Job } from '../server/batch';
import {
  isRunning,
  matchesJobFilter,
  hasAsrChanges,
  backendModel,
  transcriptionProblem,
  draftSignature,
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
    expect(hasAsrChanges(source, { ...defaultForm, width: 720, historyLines: 3 })).toBe(false);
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
