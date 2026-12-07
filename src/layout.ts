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
/** Where the current (or incoming) block sits inside the transcript viewport. */
export const CAPTION_ANCHOR_RATIO = 0.4;
export const CAPTION_LINE_HEIGHT = 1.35;
const CAPTION_FONT_SIZE = 56;
const CAPTION_BLOCK_GAP = 0.62;
const CAPTION_EDGE_FADE = 0.12;

/**
 * Captions no longer shrink to fit one row: every line wraps at a fixed size and
 * the number of visible lines is decided by the viewport, not by a setting.
 */
export function getCaptionGeometry(height: number, scale: number) {
  const fontSize = CAPTION_FONT_SIZE * scale;
  return {
    fontSize,
    lineHeight: CAPTION_LINE_HEIGHT,
    blockGap: fontSize * CAPTION_BLOCK_GAP,
    anchorY: height * CAPTION_ANCHOR_RATIO,
    edgeFade: CAPTION_EDGE_FADE,
  };
}
