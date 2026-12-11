import { SerialGate } from '../server/asr/serial-gate';
describe('GPU 转录串行锁', () => {
  it('任务并发提交时仍顺序运行', async () => {
    const gate = new SerialGate();
    const steps: string[] = [];
    await Promise.all([
      gate.run(async () => {
        steps.push('A start');
        await new Promise((r) => setTimeout(r, 10));
        steps.push('A end');
      }),
      gate.run(async () => {
        steps.push('B');
      }),
    ]);
    expect(steps).toEqual(['A start', 'A end', 'B']);
  });
  it('异常不会阻塞后续任务', async () => {
    const gate = new SerialGate();
    await expect(
      gate.run(async () => {
        throw new Error('GPU failed');
      }),
    ).rejects.toThrow();
    expect(await gate.run(async () => 42)).toBe(42);
  });
  it('lock() 可只申请令牌，等待中取消不阻塞队列', async () => {
    const gate = new SerialGate();
    const releaseFirst = await gate.lock();
    const controller = new AbortController();
    const cancelled = gate.lock(controller.signal);
    controller.abort();
    await expect(cancelled).rejects.toBeDefined();
    let ran = false;
    const next = gate.run(async () => {
      ran = true;
      return 42;
    });
    expect(ran).toBe(false);
    releaseFirst();
    expect(await next).toBe(42);
  });
  it('等待中的取消不会阻塞队列', async () => {
    const gate = new SerialGate();
    const controller = new AbortController();
    const first = gate.run(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
    const cancelled = gate.run(async () => 0, controller.signal);
    controller.abort();
    await expect(cancelled).rejects.toBeDefined();
    await first;
    expect(await gate.run(async () => 42)).toBe(42);
  });
});
