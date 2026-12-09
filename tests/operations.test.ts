import { readFileSync } from 'node:fs';
import { ROOT } from '../server/paths';
import { OperationProgress, type Operation } from '../server/operations';

describe('非 job 级操作进度', () => {
  it('按已完成项与阶段推送快照，结束后移除', async () => {
    const progress = new OperationProgress();
    const snapshots: { total: number; done: number; label: string }[][] = [];
    progress.on('change', (operations: Operation[]) =>
      snapshots.push(operations.map(({ total, done, label }) => ({ total, done, label }))),
    );
    const result = await progress.track('merge-groups', '正在分组合并', 3, async (report) => {
      expect(progress.operations).toHaveLength(1);
      report(0, '正在合并第 1/3 组');
      report(1, '正在合并第 2/3 组');
      report(3, '正在整理结果');
      return { merges: 2, errors: [] };
    });
    expect(result).toEqual({ merges: 2, errors: [] });
    expect(progress.operations).toEqual([]);
    expect(snapshots).toEqual([
      [{ total: 3, done: 0, label: '正在分组合并' }],
      [{ total: 3, done: 0, label: '正在合并第 1/3 组' }],
      [{ total: 3, done: 1, label: '正在合并第 2/3 组' }],
      [{ total: 3, done: 3, label: '正在整理结果' }],
      [],
    ]);
  });

  it('上报值被限制在 0..total，重复状态不重复推送', async () => {
    const progress = new OperationProgress();
    let changes = 0;
    const seen: number[] = [];
    progress.on('change', (operations: Operation[]) => {
      changes++;
      if (operations.length) seen.push(operations[0].done);
    });
    await progress.track('translate-batch', '正在翻译', 2, async (report) => {
      report(-5);
      report(2, '正在翻译');
      report(2, '正在翻译');
      report(99, '翻译完成');
      report(1.8);
    });
    // 开始 + 2 + 99(阶段变化) + 小数(1.8) + 结束；越界、重复状态不推送。
    expect(changes).toBe(5);
    expect(seen).toEqual([0, 2, 2, 1.8]);
    expect(progress.operations).toEqual([]);
  });

  it('异常时同样清理进度并保留错误', async () => {
    const progress = new OperationProgress();
    await expect(
      progress.track('merge', '正在合并', 1, async () => {
        expect(progress.operations).toHaveLength(1);
        throw new Error('ffmpeg failed');
      }),
    ).rejects.toThrow('ffmpeg failed');
    expect(progress.operations).toEqual([]);
  });

  it('并发操作互不干扰，总数至少为 1', async () => {
    const progress = new OperationProgress();
    let first!: (value: string) => void;
    const gate = new Promise<string>((resolve) => (first = resolve));
    const a = progress.track('translate', '正在翻译', 0, async (report) => {
      expect(progress.operations[0].total).toBe(1);
      report(1);
      return gate;
    });
    const b = progress.track('merge', '正在合并', 2, async (report) => {
      report(1, '正在生成字幕');
      return 2;
    });
    expect(await b).toBe(2);
    expect(progress.operations.map((item) => item.kind)).toEqual(['translate']);
    expect(progress.operations[0].done).toBe(1);
    first('done');
    expect(await a).toBe('done');
    expect(progress.operations).toEqual([]);
  });
});

describe('进度事件的 SSE 通道', () => {
  it('进度变化走轻量命名事件，不重复推送任务快照', () => {
    const source = readFileSync(ROOT + '/server/index.ts', 'utf8');
    expect(source).toContain("'event: operations\\ndata: '");
    expect(source).toContain("operationProgress.on('change', sendOperations)");
    expect(source).toContain("operationProgress.off('change', sendOperations)");
    expect(source).toContain('operations: operationProgress.operations');
    const gui = readFileSync(ROOT + '/web/App.tsx', 'utf8');
    expect(gui).toContain("source.addEventListener('operations'");
  });
});
