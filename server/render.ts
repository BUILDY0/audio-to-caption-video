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
  renderSettingsSchema,
  videoPropsDraftSchema,
  type RenderSettings,
  type VideoProps,
} from '../src/schema';

// Normalize UI settings into renderMedia options. h265 does not accept an x264
// preset (Remotion throws) and only aac fits the .mp4 output, so those two are
// derived here instead of trusting a possibly stale preset / saved job.
export function encodingOptionsFrom(settings: RenderSettings) {
  const codec = settings.codec;
  return {
    codec,
    audioCodec: codec === 'h264' ? settings.audioCodec : ('aac' as const),
    audioBitrate:
      settings.audioBitrateKbps === null
        ? null
        : (`${settings.audioBitrateKbps}k` as `${number}k`),
    x264Preset: codec === 'h264' ? settings.x264Preset : null,
    crf: settings.crf,
    jpegQuality: settings.jpegQuality,
    pixelFormat: settings.pixelFormat,
  };
}
export type EncodingOptions = ReturnType<typeof encodingOptionsFrom>;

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
    encoding?: EncodingOptions;
    signal?: AbortSignal;
    onProgress?: (progress: number) => void;
  } = {},
) {
  const inputProps = videoPropsDraftSchema.parse(rawProps);
  const encoding = options.encoding ?? encodingOptionsFrom(renderSettingsSchema.parse({}));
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
        ...encoding,
        outputLocation: output,
        concurrency: options.concurrency ?? defaultRenderConcurrency(availableParallelism()),
        cancelSignal,
        timeoutInMilliseconds: 120000,
        onProgress: ({ progress }) => options.onProgress?.(progress),
        overwrite: false,
        puppeteerInstance: browser,
      });
    });
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}
export async function renderPreview(props: VideoProps, output: string, frame = 0) {
  const inputProps = videoPropsDraftSchema.parse(props);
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
