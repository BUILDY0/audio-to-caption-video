import type { VideoProps } from './schema';
export function getVideoMetadata(props: VideoProps) {
  return {
    width: props.width,
    height: props.height,
    fps: props.fps,
    durationInFrames: Math.max(1, Math.ceil((props.durationMs / 1000) * props.fps)),
  };
}
export function getVideoLayout(width: number, height: number) {
  const scale = Math.min(width, height) / 1080;
  const padding = 72 * scale;
  const gap = 36 * scale;
  const headerHeight = 200 * scale;
  const waveformHeight = 170 * 0.75 * scale;
  const contentWidth = width - 2 * padding;
  const transcriptHeight = height - 2 * padding - headerHeight - waveformHeight - 2 * gap;
  return { scale, padding, gap, headerHeight, waveformHeight, contentWidth, transcriptHeight };
}
export function getCaptionGeometry(
  height: number,
  scale: number,
  history: number,
  upcoming: number,
) {
  const sides = Math.max(history, upcoming),
    baseFont = 56 * scale,
    baseGap = 18 * scale;
  const fit = Math.min(1, height / ((2 * sides + 1) * baseFont * 1.3 + 2 * sides * baseGap));
  const fontSize = baseFont * fit,
    rowHeight = fontSize * 1.3,
    gap = baseGap * fit;
  return { fontSize, rowHeight, gap, step: rowHeight + gap };
}
