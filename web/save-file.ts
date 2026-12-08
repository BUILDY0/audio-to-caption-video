// Chromium's File System Access API gives a real "Save As" dialog. Other browsers keep <a download>.
type SaveWritable = {
  write(data: Blob | Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
};
type SaveHandle = { createWritable(): Promise<SaveWritable> };
export type SavePicker = (options: { suggestedName: string }) => Promise<SaveHandle>;
export type SaveScope = {
  isSecureContext?: boolean;
  showSaveFilePicker?: SavePicker;
  fetch?: typeof fetch;
};
export type SaveOutcome = 'unsupported' | 'cancelled' | 'saved' | 'error';
const currentScope = (): SaveScope => globalThis as unknown as SaveScope;

export function canSaveAs(scope: SaveScope = currentScope()) {
  return Boolean(scope?.isSecureContext && typeof scope.showSaveFilePicker === 'function');
}
export function fileNameFromUrl(url: string) {
  const raw = url.split('/').pop() ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
const aborted = (error: unknown) => (error as { name?: string } | null)?.name === 'AbortError';
const failed = (error: unknown) => {
  console.error('另存为失败', error);
  return 'error' as const;
};
async function writeHandle(handle: SaveHandle, write: (writable: SaveWritable) => Promise<void>) {
  const writable = await handle.createWritable();
  try {
    await write(writable);
    await writable.close();
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
}
/** Streams a server file into the picked path; 'unsupported' leaves the caller's <a download> alone. */
export async function saveAs(
  url: string,
  suggestedName: string,
  scope: SaveScope = currentScope(),
): Promise<SaveOutcome> {
  if (!canSaveAs(scope)) return 'unsupported';
  try {
    const handle = await scope.showSaveFilePicker!({ suggestedName });
    const response = await (scope.fetch ?? fetch)(url);
    if (!response.ok || !response.body) throw new Error('下载失败（HTTP ' + response.status + '）');
    await writeHandle(handle, async (writable) => {
      const reader = response.body!.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await writable.write(value);
      }
    });
    return 'saved';
  } catch (error) {
    return aborted(error) ? 'cancelled' : failed(error);
  }
}
/** Same dialog for locally generated captions (SRT / TXT blob). */
export async function saveBlob(
  blob: Blob,
  suggestedName: string,
  scope: SaveScope = currentScope(),
): Promise<SaveOutcome> {
  if (!canSaveAs(scope)) return 'unsupported';
  try {
    const handle = await scope.showSaveFilePicker!({ suggestedName });
    await writeHandle(handle, (writable) => writable.write(blob));
    return 'saved';
  } catch (error) {
    return aborted(error) ? 'cancelled' : failed(error);
  }
}
