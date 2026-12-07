/**
 * Geometry of the flowing transcript: each caption is a wrapped block with its
 * own height, and the whole column is translated so the anchor block sits at a
 * fixed position in the viewport.
 */
export type CaptionBlock = { top: number; height: number };

/** Stack measured block heights into absolute column positions. */
export function getCaptionFlow(heights: number[], gap: number): CaptionBlock[] {
  let top = 0;
  return heights.map((height) => {
    const block = { top, height };
    top += height + gap;
    return block;
  });
}

/** Top of a block, or of the virtual slot just past the last one. */
export function getFlowTop(flow: CaptionBlock[], index: number, gap: number) {
  if (index <= 0 || flow.length === 0) return 0;
  if (index >= flow.length) {
    const last = flow[flow.length - 1];
    return last.top + last.height + gap;
  }
  return flow[index].top;
}

/**
 * Column translateY. During a handover the column still sits one block too low
 * and eases up to the new anchor position by exactly the outgoing block height.
 */
export function getFlowColumnTop(
  flow: CaptionBlock[],
  anchor: number,
  eased: number,
  anchorY: number,
  gap: number,
) {
  const settled = anchorY - getFlowTop(flow, anchor, gap);
  if (eased >= 1 || anchor <= 0) return settled;
  const previous = anchorY - getFlowTop(flow, anchor - 1, gap);
  return settled + (previous - settled) * (1 - eased);
}

/** Half-open slice of blocks intersecting the viewport (plus a small buffer). */
export function getVisibleBlocks(
  flow: CaptionBlock[],
  columnTop: number,
  viewportHeight: number,
  buffer = 0,
) {
  const min = -columnTop - buffer,
    max = -columnTop + viewportHeight + buffer;
  let start = -1,
    end = 0;
  for (let i = 0; i < flow.length; i++) {
    if (flow[i].top + flow[i].height > min && flow[i].top < max) {
      if (start < 0) start = i;
      end = i + 1;
    }
  }
  return { start: start < 0 ? 0 : start, end: start < 0 ? 0 : end };
}
