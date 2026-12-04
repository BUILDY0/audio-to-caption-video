import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { selectComposition, renderMedia, makeCancelSignal, renderStill } from '@remotion/renderer';
import { ROOT } from './paths';
import { videoPropsSchema, type VideoProps } from '../src/schema';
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
  const composition = await selectComposition({
    serveUrl,
    id: 'Audiogram',
    inputProps,
    timeoutInMilliseconds: 120000,
  });
  const { cancel, cancelSignal } = makeCancelSignal();
  const onAbort = () => cancel();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) cancel();
  try {
    await renderMedia({
      composition,
      serveUrl,
      inputProps,
      codec: 'h264',
      audioCodec: 'aac',
      outputLocation: output,
      concurrency: options.concurrency ?? 2,
      cancelSignal,
      timeoutInMilliseconds: 120000,
      onProgress: ({ progress }) => options.onProgress?.(progress),
      overwrite: false,
    });
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}
export async function renderPreview(props: VideoProps, output: string, frame = 0) {
  const inputProps = videoPropsSchema.parse(props);
  const serveUrl = await getBundle();
  const composition = await selectComposition({
    serveUrl,
    id: 'Audiogram',
    inputProps,
    timeoutInMilliseconds: 120000,
  });
  await renderStill({
    composition,
    serveUrl,
    inputProps,
    output,
    frame,
    imageFormat: 'png',
    timeoutInMilliseconds: 120000,
  });
}
