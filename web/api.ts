export async function api<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error ?? '请求失败');
  return json as T;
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
