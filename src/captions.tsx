import { Easing, interpolateColors, useCurrentFrame, useVideoConfig } from 'remotion';
import {
  getCaptionAnchor,
  getCaptionTransition,
  getCaptionWindow,
} from './caption-utils';
import type { CaptionWindowLine } from './caption-utils';
import { measureText } from '@remotion/layout-utils';
import { VIDEO_FONT_STACK } from './font-config';
import type { VideoProps } from './schema';
import { getCaptionGeometry } from './layout';

type Props = Pick<
  VideoProps,
  'lines' | 'highlightColor' | 'captionColor' | 'historyLines' | 'upcomingLines'
> & { availableWidth: number; availableHeight: number; scale: number };

const mixColor = (base: string, highlight: string, weight: number) => {
  if (weight <= 0) return base;
  if (weight >= 1) return highlight;
  try {
    return interpolateColors(weight, [0, 1], [base, highlight]);
  } catch {
    return weight > 0.5 ? highlight : base;
  }
};

/** Opacity of a line in a settled window, before the active highlight is applied. */
const restingOpacity = (index: number, center: number, anchor: number) =>
  index === center ? 0.5 : index < anchor ? 0.38 : 0.23;

export const CumulativeCaptions = ({
  lines,
  highlightColor,
  captionColor,
  historyLines,
  upcomingLines,
  availableWidth,
  availableHeight,
  scale,
}: Props) => {
  const frame = useCurrentFrame(),
    { fps } = useVideoConfig(),
    now = (frame / fps) * 1000;
  const geometry = getCaptionGeometry(availableHeight, scale, historyLines, upcomingLines);
  const window = getCaptionWindow(lines, now, historyLines, upcomingLines);
  const { anchor } = getCaptionAnchor(lines, now);
  const { fromIndex, toIndex, progress } = getCaptionTransition(lines, now);
  // At the switch instant every line still sits one row lower, in its old slot.
  // Easing brings the whole column up to the settled window positions.
  const eased = Easing.out(Easing.cubic)(progress);
  const shift = (1 - eased) * geometry.step;
  const oldAnchor = fromIndex >= 0 ? fromIndex : anchor;
  const items: CaptionWindowLine[] = [...window];
  // The top line of the outgoing window keeps sliding out during the handover.
  if (shift > 0 && fromIndex >= 0) {
    const exitingIndex = fromIndex - historyLines;
    if (
      exitingIndex >= 0 &&
      lines[exitingIndex] &&
      !items.some((item) => item.index === exitingIndex)
    )
      items.push({
        line: lines[exitingIndex],
        index: exitingIndex,
        role: 'history',
        offset: exitingIndex - anchor,
      });
  }
  return (
    <div data-caption-viewport style={{ height: '100%', position: 'relative', overflow: 'hidden' }}>
      <div
        data-caption-column
        style={{ position: 'absolute', inset: 0, transform: `translateY(${shift}px)` }}
      >
        {items.map(({ line, index, role, offset }) => {
          // Fonts are loaded by Video before mounting this component. Always measure
          // the emphasized weight so a line does not resize as it becomes current.
          const measured = measureText({
            text: line.text,
            fontFamily: VIDEO_FONT_STACK,
            fontSize: geometry.fontSize,
            fontWeight: 600,
            validateFontIsLoaded: true,
            additionalStyles: { fontKerning: 'normal', fontFeatureSettings: '"kern" 1, "liga" 1' },
          });
          const fontSize = Math.min(
            geometry.fontSize,
            (geometry.fontSize * Math.max(1, availableWidth - 4 * scale)) /
              Math.max(1, measured.width),
          );
          // Highlight, weight, color and opacity travel from the outgoing line to
          // the incoming one instead of flipping in a single frame.
          const activeWeight =
            (index === fromIndex ? 1 - eased : 0) + (index === toIndex ? eased : 0);
          const oldOpacity = restingOpacity(index, fromIndex, oldAnchor);
          const newOpacity = restingOpacity(index, toIndex, anchor);
          const baseOpacity = oldOpacity + (newOpacity - oldOpacity) * eased;
          // The viewport is taller than the settled rows, so the extra rows at
          // both edges would otherwise show as clipped slivers. Fade them while
          // they travel in and out of the window.
          const edgeOpacity =
            fromIndex >= 0 && index === fromIndex - historyLines
              ? 1 - eased
              : toIndex >= 0 && upcomingLines > 0 && index === toIndex + upcomingLines
                ? eased
                : 1;
          return (
            <div
              key={index}
              data-caption-role={role}
              data-caption-index={index}
              data-caption-offset={offset}
              style={{
                position: 'absolute',
                top: availableHeight / 2 - geometry.rowHeight / 2 + offset * geometry.step,
                left: 0,
                width: '100%',
                height: geometry.rowHeight,
                display: 'flex',
                alignItems: 'center',
                fontSize,
                fontWeight: Math.round(400 + 200 * activeWeight),
                fontFamily: VIDEO_FONT_STACK,
                whiteSpace: 'nowrap',
                color: mixColor(captionColor, highlightColor, activeWeight),
                opacity: (baseOpacity + (1 - baseOpacity) * activeWeight) * edgeOpacity,
                textShadow: '0 2px 12px rgba(0,0,0,.3)',
              }}
            >
              {line.text}
            </div>
          );
        })}
      </div>
    </div>
  );
};
