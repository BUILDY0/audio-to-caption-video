import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT, API_ORIGIN } from './paths';
// Runs after the API has released port 3001: cleanup.mjs refuses --apply while it is up.
export function runCleanupOnExit({ detached = false }: { detached?: boolean } = {}) {
  return new Promise<void>((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/cleanup.mjs'), '--apply'], {
      cwd: ROOT,
      stdio: detached ? 'ignore' : 'inherit',
      windowsHide: true,
      detached,
    });
    child.on('error', (err) => {
      console.error('退出清理失败: ' + err.message);
      resolve();
    });
    if (detached) {
      // DETACHED_PROCESS on Windows keeps the cleaner alive when its console is closed.
      child.unref();
      resolve();
      return;
    }
    child.on('exit', (code) => {
      if (code) console.error('退出清理未完成，退出码 ' + code);
      resolve();
    });
  });
}
// Hard-killing the terminal gives no chance to clean up; make up for it on the next startup.
export async function runStartupCleanup() {
  try {
    const response = await fetch(`${API_ORIGIN}/api/health`, {
      signal: AbortSignal.timeout(600),
    });
    if (response.ok) return;
  } catch {}
  await runCleanupOnExit();
}
export function runProcess(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    onLine?: (line: string) => void;
    onStderr?: (text: string) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: options.signal,
    });
    let stdout = '',
      stderr = '',
      pending = '';
    const timer = setTimeout(
      () => {
        child.kill();
        reject(new Error('外部进程超时'));
      },
      options.timeoutMs ?? 24 * 3600000,
    );
    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stdout += text;
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const l of lines) options.onLine?.(l);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-16000);
      options.onStderr?.(chunk.toString());
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (pending) options.onLine?.(pending);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} 执行失败 (${code}): ${stderr || stdout.slice(-2000)}`));
    });
  });
}
export function parseJsonLine<T>(text: string): T {
  const line = text
    .trim()
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.startsWith('{'));
  if (!line) throw new Error('外部进程未返回有效 JSON');
  return JSON.parse(line) as T;
}
