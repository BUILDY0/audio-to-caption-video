import { Easing, interpolateColors, useCurrentFrame, useVideoConfig } from 'remotion';
import { getCaptionAnchor, getCaptionRole, getCaptionTransition } from './caption-utils';
import {
  getCaptionFlow,
  getFlowColumnTop,
  getVisibleBlocks,
  type CaptionBlock,
} from './caption-flow';
import { measureText } from '@remotion/layout-utils';
import { VIDEO_FONT_STACK } from './font-config';
import type { VideoProps } from './schema';
import { getCaptionGeometry } from './layout';

type Props = Pick<VideoProps, 'lines' | 'highlightColor' | 'captionColor'> & {
  availableWidth: number;
  availableHeight: number;
  scale: number;
};

// Always measure at the emphasized weight: font-weight animations must never
// change the wrapped height that the flow layout was built from.
const MEASURE_WEIGHT = 600;

const mixColor = (base: string, highlight: string, weight: number) => {
  if (weight <= 0) return base;
  if (weight >= 1) return highlight;
  try {
    return interpolateColors(weight, [0, 1], [base, highlight]);
  } catch {
    return weight > 0.5 ? highlight : base;
  }
};

// measureText has its own bounded cache; long podcasts can exceed it, so keep
// one entry per text/size pair for the lifetime of the render.
const blockHeights = new Map<string, number>();

/** Height of a caption wrapped into the transcript width, with local fonts loaded. */
const measureBlock = (text: string, fontSize: number, width: number, lineHeight: number) => {
  const key = `${text}\0${fontSize}\0${width}\0${lineHeight}`;
  const cached = blockHeights.get(key);
  if (cached !== undefined) return cached;
  const height = measureText({
    text,
    fontFamily: VIDEO_FONT_STACK,
    fontSize,
    fontWeight: MEASURE_WEIGHT,
    // A fixed-width wrapped box has the same box dimensions for many fonts, so
    // measureText's fallback heuristic would report a false negative here.
    // Video waits for the actual local FontFaces before mounting this component.
    validateFontIsLoaded: false,
    additionalStyles: {
      width: Math.max(1, width) + 'px',
      whiteSpace: 'normal',
      overflowWrap: 'anywhere',
      lineHeight: String(lineHeight),
      fontKerning: 'normal',
      fontFeatureSettings: '"kern" 1, "liga" 1',
    },
  }).height;
  blockHeights.set(key, height);
  return height;
};

/** Opacity of a line in a settled column, before the active highlight is applied. */
const restingOpacity = (index: number, center: number, anchor: number) =>
  index === center ? 0.5 : index < anchor ? 0.38 : 0.23;

export const CumulativeCaptions = ({
  lines,
  highlightColor,
  captionColor,
  availableWidth,
  availableHeight,
  scale,
}: Props) => {
  const frame = useCurrentFrame(),
    { fps } = useVideoConfig(),
    now = (frame / fps) * 1000;
  const geometry = getCaptionGeometry(availableHeight, scale);
  const { current, anchor } = getCaptionAnchor(lines, now);
  const { fromIndex, toIndex, progress } = getCaptionTransition(lines, now);
  // At the switch instant the column still occupies its previous position; easing
  // pulls it up by exactly the outgoing (wrapped) block height.
  const eased = Easing.out(Easing.cubic)(progress);
  const flow: CaptionBlock[] = getCaptionFlow(
    lines.map((line) =>
      measureBlock(line.text, geometry.fontSize, availableWidth, geometry.lineHeight),
    ),
    geometry.blockGap,
  );
  const columnTop = getFlowColumnTop(flow, anchor, eased, geometry.anchorY, geometry.blockGap);
  const visible = getVisibleBlocks(flow, columnTop, availableHeight, geometry.fontSize * 2);
  const fade = geometry.edgeFade * 100;
  const edgeMask = `linear-gradient(to bottom, transparent 0%, #000 ${fade}%, #000 ${100 - fade}%, transparent 100%)`;
  const oldAnchor = fromIndex >= 0 ? fromIndex : anchor;
  return (
    <div
      data-caption-viewport
      data-caption-anchor-y={geometry.anchorY}
      style={{
        height: '100%',
        position: 'relative',
        overflow: 'hidden',
        maskImage: edgeMask,
        WebkitMaskImage: edgeMask,
      }}
    >
      <div
        data-caption-column
        style={{ position: 'absolute', inset: 0, transform: `translateY(${columnTop}px)` }}
      >
        {Array.from({ length: visible.end - visible.start }, (_, n) => visible.start + n).map(
          (index) => {
            // Highlight, weight, color and opacity travel from the outgoing line to
            // the incoming one instead of flipping in a single frame.
            const activeWeight =
              (index === fromIndex ? 1 - eased : 0) + (index === toIndex ? eased : 0);
            const oldOpacity = restingOpacity(index, fromIndex, oldAnchor);
            const newOpacity = restingOpacity(index, toIndex, anchor);
            const baseOpacity = oldOpacity + (newOpacity - oldOpacity) * eased;
            return (
              <div
                key={index}
                data-caption-role={getCaptionRole(index, current, anchor)}
                data-caption-index={index}
                data-caption-offset={index - anchor}
                style={{
                  position: 'absolute',
                  top: flow[index].top,
                  left: 0,
                  width: '100%',
                  height: flow[index].height,
                  overflow: 'hidden',
                  fontSize: geometry.fontSize,
                  lineHeight: geometry.lineHeight,
                  fontWeight: Math.round(400 + (MEASURE_WEIGHT - 400) * activeWeight),
                  fontFamily: VIDEO_FONT_STACK,
                  whiteSpace: 'normal',
                  overflowWrap: 'anywhere',
                  color: mixColor(captionColor, highlightColor, activeWeight),
                  opacity: baseOpacity + (1 - baseOpacity) * activeWeight,
                  textShadow: '0 2px 12px rgba(0,0,0,.3)',
                }}
              >
                {lines[index].text}
              </div>
            );
          },
        )}
      </div>
    </div>
  );
};
