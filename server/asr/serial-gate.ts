// A GPU can transcribe one audio at a time; render concurrency remains independent.
export class SerialGate {
  private tail = Promise.resolve();
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.tail;
    this.tail = previous.then(() => current);
    let onAbort: (() => void) | undefined;
    try {
      if (signal) {
        signal.throwIfAborted();
        await Promise.race([
          previous,
          new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason ?? new Error('已取消'));
            signal.addEventListener('abort', onAbort, { once: true });
          }),
        ]);
        signal.throwIfAborted();
      } else await previous;
      return await task();
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      release();
    }
  }
}
export const gpuGate = new SerialGate();
