export function remainingTimeTypography(
  barHeight: number,
  contentWidth: number,
  characters: number,
) {
  const fontSize = Math.min(barHeight * 0.52, (contentWidth * 0.4) / (characters * 0.62));
  return { fontSize, width: fontSize * characters * 0.62 };
}

export function remainingTimeLabel(durationMs: number, frame: number, fps: number) {
  const lastFrame = Math.max(0, Math.ceil((durationMs / 1000) * fps) - 1);
  const remaining =
    frame >= lastFrame ? 0 : Math.max(0, Math.ceil((durationMs - (frame / fps) * 1000) / 1000));
  const hours = Math.floor(remaining / 3600),
    minutes = Math.floor(remaining / 60) % 60,
    seconds = remaining % 60;
  const parts = hours > 0 ? [hours, minutes, seconds] : [minutes, seconds];
  return parts.map((n) => String(n).padStart(2, '0')).join(':');
}
