import type { AsrAdapter, TranscribeRequest } from './types';
import { WhisperCppAdapter } from './whisper-cpp';
import { FasterWhisperAdapter } from './faster-whisper';
import { getModel, modelRegistry, isModelInstalled } from '../models/manager';
export const cpuAdapter = new WhisperCppAdapter();
export const gpuAdapter = new FasterWhisperAdapter();
export type AdapterServices = {
  cpu: AsrAdapter;
  gpu: AsrAdapter & { probe(): Promise<{ available: boolean; reason: string }> };
  installed: typeof isModelInstalled;
};
export async function selectAdapter(
  req: TranscribeRequest,
  services: AdapterServices = { cpu: cpuAdapter, gpu: gpuAdapter, installed: isModelInstalled },
): Promise<{ adapter: AsrAdapter; modelId: string; notice?: string }> {
  const { cpu: cpuAdapter, gpu: gpuAdapter, installed: isModelInstalled } = services;
  const selected = getModel(req.modelId);
  const cpu = getModel(selected.cpuModelId);
  const useCpu = (notice?: string) => ({ adapter: cpuAdapter, modelId: cpu.id, notice });
  // Several CT2 models may share one ggml fallback; prefer an installed matching model.
  const firstInstalledGpu = async () => {
    for (const model of modelRegistry)
      if (model.engine === 'gpu' && model.cpuModelId === cpu.id && (await isModelInstalled(model)))
        return model;
    return undefined;
  };
  if (req.backend === 'cpu') {
    if (selected.engine !== 'cpu') throw new Error('强制 CPU 请选择 ggml 模型');
    return useCpu();
  }
  const availability = await gpuAdapter.probe();
  if (req.backend === 'gpu') {
    if (!availability.available)
      throw new Error('GPU 不可用：' + availability.reason + '。请选择 CPU 或自动模式。');
    if (selected.engine === 'gpu') {
      if (!(await isModelInstalled(selected))) throw new Error('请下载对应 CT2 模型后使用 GPU');
      return { adapter: gpuAdapter, modelId: selected.id };
    }
    const gpu = await firstInstalledGpu();
    if (!gpu) throw new Error('请下载对应 CT2 模型后使用 GPU');
    return { adapter: gpuAdapter, modelId: gpu.id };
  }
  const gpu =
    selected.engine === 'gpu' && (await isModelInstalled(selected))
      ? selected
      : await firstInstalledGpu();
  if (availability.available && gpu) return { adapter: gpuAdapter, modelId: gpu.id };
  if (!(await isModelInstalled(cpu)))
    throw new Error('自动回退需要 CPU 模型 ' + cpu.id + '，请先下载该模型');
  return useCpu(
    availability.available
      ? '对应 CT2 模型尚未安装，自动使用 CPU。'
      : 'GPU 不可用，自动使用 CPU：' + availability.reason,
  );
}
