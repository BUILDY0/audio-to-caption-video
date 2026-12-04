import { selectAdapter, type AdapterServices } from '../server/asr/router';
import type { AsrAdapter } from '../server/asr/types';
const req = {
  audioPath: 'test.wav',
  durationMs: 1000,
  speechStartSec: 0,
  language: 'en',
  modelId: 'small.en',
  backend: 'cpu' as const,
};
function services(gpu = false, installed = ['small.en']): AdapterServices {
  const cpu: AsrAdapter = {
    id: 'whisper-cpp',
    isAvailable: async () => true,
    transcribe: async () => [],
  };
  return {
    cpu,
    gpu: {
      id: 'faster-whisper',
      isAvailable: async () => gpu,
      probe: async () => ({ available: gpu, reason: 'GPU 测试原因' }),
      transcribe: async () => [],
    },
    installed: async (m) => installed.includes(m.id),
  };
}
describe('后端路由（注入模拟可用性）', () => {
  it('强制 CPU 不探测 GPU', async () => {
    expect((await selectAdapter(req, services(true))).adapter.id).toBe('whisper-cpp');
  });
  it('auto 无 GPU 时回退 CPU 并给出原因', async () => {
    const result = await selectAdapter({ ...req, backend: 'auto' }, services());
    expect(result.adapter.id).toBe('whisper-cpp');
    expect(result.notice).toContain('自动使用 CPU');
  });
  it('强制 GPU 不静默回退', async () => {
    await expect(selectAdapter({ ...req, backend: 'gpu' }, services())).rejects.toThrow(
      'GPU 不可用',
    );
  });
  it('GPU 可用且兼容 CT2 已安装时使用 GPU', async () => {
    const result = await selectAdapter(
      { ...req, backend: 'auto' },
      services(true, ['small.en', 'fw-small.en']),
    );
    expect(result.adapter.id).toBe('faster-whisper');
    expect(result.modelId).toBe('fw-small.en');
  });
  it('GPU 模型未下载时自动使用已安装 CPU 模型', async () => {
    expect((await selectAdapter({ ...req, backend: 'auto' }, services(true))).adapter.id).toBe(
      'whisper-cpp',
    );
  });
  it('CPU 路径拒绝 CT2 模型', async () => {
    await expect(selectAdapter({ ...req, modelId: 'fw-small.en' }, services())).rejects.toThrow(
      'ggml',
    );
  });
  it('回退模型缺失时给出下载提示', async () => {
    await expect(selectAdapter({ ...req, backend: 'auto' }, services(false, []))).rejects.toThrow(
      '请先下载',
    );
  });
  it('多个CT2模型共享CPU回退时强制GPU尊重选中模型', async () => {
    const result = await selectAdapter(
      { ...req, backend: 'gpu', modelId: 'fw-distil-large-v3.5.en' },
      services(true, ['large-v3', 'fw-large-v3', 'fw-distil-large-v3.5.en']),
    );
    expect(result.adapter.id).toBe('faster-whisper');
    expect(result.modelId).toBe('fw-distil-large-v3.5.en');
  });
  it('auto优先使用已安装的对应CT2模型', async () => {
    const result = await selectAdapter(
      { ...req, backend: 'auto', modelId: 'large-v3' },
      services(true, ['large-v3', 'fw-large-v3']),
    );
    expect(result.adapter.id).toBe('faster-whisper');
    expect(result.modelId).toBe('fw-large-v3');
  });
});
