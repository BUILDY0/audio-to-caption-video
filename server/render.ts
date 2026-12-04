import path from 'node:path';
import { availableParallelism } from 'node:os';
import { bundle } from '@remotion/bundler';
import {
  selectComposition,
  renderMedia,
  makeCancelSignal,
  renderStill,
  openBrowser,
  type HeadlessBrowser,
} from '@remotion/renderer';
import { ROOT } from './paths';
import {
  defaultRenderConcurrency,
  videoPropsSchema,
  type VideoProps,
} from '../src/schema';

// x264 defaults to "medium"; "faster" cuts encoder CPU for mostly static caption
// frames at the cost of a larger file. JPEG stays at the renderer default (80)
// so subtitle edges do not soften. Measure time/size on the same audio before tuning.
const ENCODING = { x264Preset: 'faster', jpegQuality: 80 } as const;

let bundlePromise: Promise<string> | undefined;
export function getBundle() {
  if (!bundlePromise)
    bundlePromise = bundle({
      entryPoint: path.join(ROOT, 'src/index.ts'),
      publicDir: path.join(ROOT, 'public'),
      onProgress: () => {},
    }).catch((e) => {
      bundlePromise = undefined;
      throw e;
    });
  return bundlePromise;
}

// Remotion only closes pages of a passed-in browser; we own the browser lifecycle.
async function withBrowser<T>(render: (browser: HeadlessBrowser) => Promise<T>) {
  const browser = await openBrowser('chrome', { logLevel: 'error' });
  try {
    return await render(browser);
  } finally {
    await browser.close({ silent: true }).catch(() => {});
  }
}

export async function renderVideo(
  rawProps: VideoProps,
  output: string,
  options: {
    concurrency?: number;
    signal?: AbortSignal;
    onProgress?: (progress: number) => void;
  } = {},
) {
  const inputProps = videoPropsSchema.parse(rawProps);
  const serveUrl = await getBundle();
  options.signal?.throwIfAborted();
  const { cancel, cancelSignal } = makeCancelSignal();
  const onAbort = () => cancel();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) cancel();
  try {
    await withBrowser(async (browser) => {
      const composition = await selectComposition({
        serveUrl,
        id: 'Audiogram',
        inputProps,
        timeoutInMilliseconds: 120000,
        puppeteerInstance: browser,
      });
      await renderMedia({
        composition,
        serveUrl,
        inputProps,
        codec: 'h264',
        audioCodec: 'aac',
        outputLocation: output,
        concurrency: options.concurrency ?? defaultRenderConcurrency(availableParallelism()),
        cancelSignal,
        timeoutInMilliseconds: 120000,
        onProgress: ({ progress }) => options.onProgress?.(progress),
        overwrite: false,
        puppeteerInstance: browser,
        ...ENCODING,
      });
    });
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}
export async function renderPreview(props: VideoProps, output: string, frame = 0) {
  const inputProps = videoPropsSchema.parse(props);
  const serveUrl = await getBundle();
  await withBrowser(async (browser) => {
    const composition = await selectComposition({
      serveUrl,
      id: 'Audiogram',
      inputProps,
      timeoutInMilliseconds: 120000,
      puppeteerInstance: browser,
    });
    await renderStill({
      composition,
      serveUrl,
      inputProps,
      output,
      frame,
      imageFormat: 'png',
      timeoutInMilliseconds: 120000,
      puppeteerInstance: browser,
    });
  });
}
