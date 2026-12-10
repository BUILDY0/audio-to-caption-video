/** Client-side guard only: aborting a request does not stop a server-side operation. */
const DEFAULT_TIMEOUT_MS = 300000;

export async function api<T>(
  url: string,
  body?: unknown,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error ?? '请求失败');
    return json as T;
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      const limit = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} 秒` : `${timeoutMs} 毫秒`;
      throw new Error(`请求超时（${limit}）：服务端可能仍在处理，请稍后刷新查看结果`);
    }
    throw error;
  }
}
export function uploadFiles(files: File[], onProgress: (p: number) => void) {
  return new Promise<{ assets: import('../server/assets').Asset[] }>((resolve, reject) => {
    const data = new FormData();
    files.forEach((file) => data.append('files', file));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      try {
        const response = JSON.parse(xhr.responseText);
        if (xhr.status >= 400) reject(new Error(response.error ?? '上传失败'));
        else resolve(response);
      } catch {
        reject(new Error('上传失败'));
      }
    };
    xhr.onerror = () => reject(new Error('网络连接失败'));
    xhr.send(data);
  });
}
