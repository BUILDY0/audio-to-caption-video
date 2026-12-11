// A GPU can transcribe one audio at a time; render concurrency remains independent.
export class SerialGate {
  private tail = Promise.resolve();
  /**
   * Acquires the token without running the task, so the caller can wait for the GPU
   * without holding a queue compute slot. The returned release() must be called once.
   */
  async lock(signal?: AbortSignal): Promise<() => void> {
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
      return release;
    } catch (e) {
      // The chain node exists even when waiting was cancelled: resolve it so
      // queued tasks are not blocked forever.
      release();
      throw e;
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.lock(signal);
    try {
      return await task();
    } finally {
      release();
    }
  }
}
export const gpuGate = new SerialGate();
