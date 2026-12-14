import path from 'node:path';
import { readFileSync } from 'node:fs';
import type {
  stat as statType,
  readFile as readFileType,
  writeFile as writeFileType,
  rename as renameType,
  rm as rmType,
} from 'node:fs/promises';
import type { runProcess as runProcessType } from '../server/process';
import { OUT, ROOT } from '../server/paths';
import { defaultForm } from '../src/schema';
import type { Job } from '../server/batch';
import {
  MergeManager,
  MERGE_NAME,
  concatList,
  outputFilename,
  parseProbeJson,
  streamSignature,
  type ProbeResult,
} from '../server/merge';

const probe = (duration: string, width = 1920): ProbeResult => ({
  streams: [
    {
      codec_name: 'h264',
      codec_type: 'video',
      width,
      height: 1080,
      r_frame_rate: '24/1',
      pix_fmt: 'yuvj420p',
      sample_aspect_ratio: '1:1',
    },
    { codec_name: 'aac', codec_type: 'audio', sample_rate: '48000', channels: 2 },
  ],
  format: { duration },
});
const job = (id: string, output?: string): Job => ({
  id,
  assetId: id,
  name: id + '.ogg',
  title: '标题 ' + id,
  status: 'done',
  progress: 100,
  stage: '',
  settings: defaultForm,
  output,
  createdAt: '',
  stem: id,
});
const jobs = [job('a', '/outputs/a.mp4'), job('b', '/outputs/b.mp4'), job('c', '/outputs/c.mp4')];

function harness(signatures: Record<string, ProbeResult>, truncateProbe = false) {
  const calls: { command: string; args: string[] }[] = [];
  const removed: string[] = [];
  const saved: string[] = [];
  let list = '';
  const manager = new MergeManager({
    ffmpeg: () => 'ffmpeg.exe',
    ffprobe: () => 'ffprobe.exe',
    run: (async (command: string, args: string[]) => {
      calls.push({ command, args });
      if (command !== 'ffprobe.exe') return '';
      const info = signatures[path.basename(args[args.length - 1])];
      if (!info) throw new Error('未预期的探测文件');
      const json = JSON.stringify(info, null, 4);
      return truncateProbe ? json.slice(0, -2) : json;
    }) as typeof runProcessType,
    stat: (async () => ({ size: 2048 })) as unknown as typeof statType,
    readFile: (async () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }) as unknown as typeof readFileType,
    writeFile: (async (file: string, data: string) => {
      if (file.endsWith('.txt')) list = data;
      else saved.push(data);
    }) as unknown as typeof writeFileType,
    rename: (async () => {}) as unknown as typeof renameType,
    rm: (async (file: string) => {
      removed.push(file);
    }) as unknown as typeof rmType,
  });
  return { manager, calls, removed, saved, list: () => list };
}
const ffmpegCall = (h: ReturnType<typeof harness>) =>
  h.calls.find((call) => call.command === 'ffmpeg.exe');

describe('视频合并顺序与参数', () => {
  it('按 ids 顺序写出 concat 列表，并用流拷贝合并到新的成片', async () => {
    const h = harness({
      'a.mp4': probe('10.5'),
      'b.mp4': probe('20'),
      'c.mp4': probe('5.25'),
    });
    const record = await h.manager.create(['c', 'a', 'b'], jobs);
    const lines = h.list().trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('/out/c.mp4');
    expect(lines[1]).toContain('/out/a.mp4');
    expect(lines[2]).toContain('/out/b.mp4');
    expect(record.sources.map((source) => source.id)).toEqual(['c', 'a', 'b']);
    expect(record.durationMs).toBe(35750);
    // 合并字幕沿用同一组实测时长，保证字幕与成片时间轴一致。
    expect(record.sourceDurations).toEqual([5250, 10500, 20000]);
    expect(record.bytes).toBe(2048);
    expect(record.name).toMatch(/^c-merge-\d{8}-\d{6}\.mp4$/);
    expect(record.output).toBe('/outputs/' + encodeURIComponent(record.name));
    expect(h.manager.merges[0]).toBe(record);
    const call = ffmpegCall(h)!;
    expect(call.args).toContain('-c');
    expect(call.args).toContain('copy');
    expect(call.args).toContain('-safe');
    expect(call.args).toContain('0');
    expect(call.args).toContain('-n');
    expect(call.args[call.args.length - 1]).toContain('merge-');
    expect(h.removed.some((file) => file.endsWith('.txt'))).toBe(true);
  });

  it('编码或分辨率不一致时拒绝合并，且不留下半成品', async () => {
    const h = harness({ 'a.mp4': probe('10'), 'b.mp4': probe('10', 1280) });
    await expect(h.manager.create(['a', 'b'], jobs)).rejects.toThrow('不一致');
    expect(h.manager.merges).toHaveLength(0);
    expect(ffmpegCall(h)).toBeUndefined();
    expect(h.removed.some((file) => file.endsWith('.txt'))).toBe(true);
  });

  it('拒绝重复选择、不足两个、没有成片的任务', async () => {
    const h = harness({ 'a.mp4': probe('10'), 'b.mp4': probe('10') });
    await expect(h.manager.create(['a', 'a'], jobs)).rejects.toThrow('重复');
    await expect(h.manager.create(['a'], jobs)).rejects.toThrow('至少选择两个视频');
    await expect(h.manager.create(['a', 'b'], [job('a', '/outputs/a.mp4'), job('b')])).rejects.toThrow(
      '还没有成片',
    );
  });

  it('产名规则兼容旧合并成片，且清理脚本使用同一正则', () => {
    expect(MERGE_NAME.test('c-merge-20261209-172342.mp4')).toBe(true);
    expect(MERGE_NAME.test('中文 视频-merge-20261209-172342.mp4')).toBe(true);
    expect(MERGE_NAME.test('merge-20261209-172342-17ab9f46.mp4')).toBe(true);
    expect(MERGE_NAME.test('c.mp4')).toBe(false);
    expect(readFileSync(path.join(ROOT, 'scripts/cleanup.mjs'), 'utf8')).toContain(MERGE_NAME.source);
  });

  it('ffprobe 输出缺少顶层闭合括号时仍能合并', async () => {
    const h = harness({ 'a.mp4': probe('10'), 'b.mp4': probe('20') }, true);
    const record = await h.manager.create(['a', 'b'], jobs);
    expect(record.durationMs).toBe(30000);
    expect(ffmpegCall(h)).toBeDefined();
  });

  it('只补全缺失的容器闭合符，不掩盖其他 JSON 错误', () => {
    const info = probe('10');
    const pretty = JSON.stringify(info, null, 4);
    expect(parseProbeJson(pretty)).toEqual(info);
    expect(parseProbeJson(pretty.slice(0, -2))).toEqual(info);
    expect(() => parseProbeJson('{"format": {"duration": "1')).toThrow();
    expect(() => parseProbeJson('{"streams": []} trailing')).toThrow();
  });

  it('concat 列表转义单引号与 Windows 路径', () => {
    expect(concatList(['d:\\out\\a.mp4', "d:/out/it's.mp4"])).toBe(
      "file 'd:/out/a.mp4'\nfile 'd:/out/it'\\''s.mp4'\n",
    );
  });

  it('只接受 /outputs 下的单层文件名', () => {
    expect(outputFilename('/outputs/中文 视频.mp4')).toBe('中文 视频.mp4');
    expect(outputFilename('/outputs/a%20b.mp4')).toBe('a b.mp4');
    expect(() => outputFilename('http://elsewhere/a.mp4')).toThrow();
    expect(() => outputFilename('/outputs/../jobs.json')).toThrow();
    expect(() => outputFilename('/outputs/sub/a.mp4')).toThrow();
    expect(() => outputFilename('/outputs/a.mp4%00.mp4')).toThrow();
  });

  it('签名要求视频与音频流都存在且参数一致', () => {
    expect(streamSignature(probe('1'))).toBe(streamSignature(probe('99')));
    expect(streamSignature(probe('1'))).not.toBe(streamSignature(probe('1', 1280)));
    expect(() => streamSignature({ streams: [] })).toThrow('缺少视频或音频流');
  });

  it('删除只移除记录引用的合并成片', async () => {
    const h = harness({ 'a.mp4': probe('10'), 'b.mp4': probe('10') });
    const record = await h.manager.create(['a', 'b'], jobs);
    await h.manager.remove(record.id);
    expect(h.manager.merges).toHaveLength(0);
    expect(h.removed).toContain(path.join(OUT, record.name));
  });
  it('一次合并的视频数量不设上限', async () => {
    const ids = Array.from({ length: 11 }, (_, index) => 'j' + index);
    const manyJobs = ids.map((id) => job(id, '/outputs/' + id + '.mp4'));
    const signatures = Object.fromEntries(ids.map((id) => [id + '.mp4', probe('10')]));
    const h = harness(signatures);
    const record = await h.manager.create(ids, manyJobs);
    expect(record.sources).toHaveLength(11);
    expect(record.durationMs).toBe(110000);
    expect(h.list().trim().split('\n')).toHaveLength(11);
  });
  it('一键删除全部合成视频只删记录引用的成片', async () => {
    const h = harness({ 'a.mp4': probe('10'), 'b.mp4': probe('10') });
    const first = await h.manager.create(['a', 'b'], jobs);
    const second = await h.manager.create(['b', 'a'], jobs);
    expect(await h.manager.removeAll()).toEqual({ deleted: 2 });
    expect(h.manager.merges).toEqual([]);
    expect(h.removed).toContain(path.join(OUT, first.name));
    expect(h.removed).toContain(path.join(OUT, second.name));
    expect(h.removed).not.toContain(path.join(OUT, 'a.mp4'));
    expect(await h.manager.removeAll()).toEqual({ deleted: 0 });
  });
  it('同一秒内批量合并同前缀成片不会重名', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05Z'));
    try {
      const signatures = Object.fromEntries(
        ['a', 'b', 'c', 'd'].map((id) => [id + '.mp4', probe('10')]),
      );
      const h = harness(signatures);
      const sameStemJobs = [
        { ...job('a', '/outputs/a.mp4'), name: 'same.ogg' },
        job('b', '/outputs/b.mp4'),
        { ...job('c', '/outputs/c.mp4'), name: 'same.ogg' },
        job('d', '/outputs/d.mp4'),
      ];
      const first = await h.manager.create(['a', 'b'], sameStemJobs);
      const second = await h.manager.create(['c', 'd'], sameStemJobs);
      expect(new Set([first.name, second.name]).size).toBe(2);
      expect(h.manager.merges).toHaveLength(2);
      expect(MERGE_NAME.test(first.name)).toBe(true);
      expect(MERGE_NAME.test(second.name)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it('合并记录加载不限制 100 条', async () => {
    const name = 'a-merge-20261209-172342.mp4';
    const records = Array.from({ length: 105 }, (_, index) => ({
      id: 'r' + index,
      name,
      output: '/outputs/' + encodeURIComponent(name),
      sources: [],
      createdAt: '',
    }));
    const manager = new MergeManager({
      readFile: (async () => JSON.stringify(records)) as unknown as typeof readFileType,
    });
    await manager.load();
    expect(manager.merges).toHaveLength(105);
  });
});
