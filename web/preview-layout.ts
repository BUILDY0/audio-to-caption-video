export function fitPreview(
  width: number,
  height: number,
  videoWidth: number,
  videoHeight: number,
  padding = 16,
) {
  const availableWidth = Math.max(1, width - padding * 2),
    availableHeight = Math.max(1, height - padding * 2);
  const scale = Math.min(availableWidth / videoWidth, availableHeight / videoHeight);
  return { width: videoWidth * scale, height: videoHeight * scale };
}
