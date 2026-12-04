import path from 'node:path';
import net from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { access, mkdir, writeFile, rename } from 'node:fs/promises';
import { videoPropsSchema, type VideoProps } from '../src/schema';
import { validateTimeline } from '../src/caption-utils';
import { ROOT, DATA, UPLOADS, API_ORIGIN } from './paths';
import { assets } from './assets';
const PORT = 3002;
export const STUDIO_URL = 'http://localhost:' + PORT + '/Audiogram';
export function normalizeStudioProps(raw: unknown): VideoProps {
  const props = videoPropsSchema.parse(raw);
  const url = new URL(props.audioSrc, API_ORIGIN);
  if (url.origin !== API_ORIGIN || !/^\/media\/(demo|[a-f0-9-]{36})\.wav$/.test(url.pathname))
    throw new Error('工作台音频必须是已上传并归一化的本机音频');
  props.audioSrc = url.href;
  for (const key of ['titleImage', 'bgImage'] as const) {
    if (!props[key]) continue;
    const absolute = new URL(props[key]!, API_ORIGIN).href;
    if (!Array.from(assets.values()).some((a) => a.kind === 'image' && a.url === absolute))
      throw new Error('工作台图片必须来自本机上传');
    props[key] = absolute;
  }
  validateTimeline(props.lines, props.durationMs);
  return props;
}
export class StudioManager {
  private child?: ChildProcess;
  private chain = Promise.resolve();
  private logs = '';
  open(raw: unknown) {
    const inputProps = normalizeStudioProps(raw);
    const request = this.chain.then(() => this.openSnapshot(inputProps));
    this.chain = request.then(
      () => {},
      () => {},
    );
    return request;
  }
  private async openSnapshot(inputProps: VideoProps) {
    await access(path.join(UPLOADS, path.basename(new URL(inputProps.audioSrc).pathname)));
    const folder = path.join(DATA, 'studio');
    await mkdir(folder, { recursive: true });
    const propsFile = path.join(folder, 'input-props.json');
    const temporary = propsFile + '.tmp';
    if (!this.child) {
      await new Promise<void>((resolve, reject) => {
        const check = net.createServer();
        check.once('error', () =>
          reject(new Error('工作台端口3002已被其他服务占用，请关闭该服务后重试')),
        );
        check.listen(PORT, '127.0.0.1', () => check.close(() => resolve()));
      });
    }
    await writeFile(temporary, JSON.stringify(inputProps, null, 2), 'utf8');
    await rename(temporary, propsFile);
    if (!this.child) {
      this.logs = '';
      const child = spawn(
        process.execPath,
        [
          '--require',
          path.join(ROOT, 'scripts/studio-loopback.cjs'),
          path.join(ROOT, 'node_modules/@remotion/cli/remotion-cli.js'),
          'studio',
          path.join(ROOT, 'src/index.ts'),
          '--props=' + propsFile,
          '--port=' + PORT,
          '--no-open',
          '--ipv4',
        ],
        { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      this.child = child;
      const record = (chunk: Buffer) => {
        this.logs = (this.logs + chunk.toString()).slice(-16000);
      };
      child.stdout?.on('data', record);
      child.stderr?.on('data', record);
      child.on('error', (e) => {
        this.logs += e.message;
        if (this.child === child) this.child = undefined;
      });
      child.on('exit', () => {
        if (this.child === child) this.child = undefined;
      });
    }
    const started = Date.now();
    while (Date.now() - started < 60000) {
      if (!this.child) throw new Error('工作台启动失败：' + this.logs.slice(-2500));
      try {
        const response = await fetch('http://127.0.0.1:' + PORT, {
          signal: AbortSignal.timeout(1500),
        });
        if (response.ok)
          return {
            url: STUDIO_URL,
            compositionId: 'Audiogram',
            inputProps,
            notice: '工作台携带当前预览快照；其中的改动不会自动写回批量任务。',
          };
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    await this.stop();
    throw new Error('工作台启动超时：' + this.logs.slice(-2500));
  }
  async stop() {
    const child = this.child;
    if (!child) return;
    this.child = undefined;
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      child.kill();
      setTimeout(() => resolve(), 3000).unref();
    });
  }
}
export const studioManager = new StudioManager();
