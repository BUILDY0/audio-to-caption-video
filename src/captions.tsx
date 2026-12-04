import { interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { getCaptionWindow } from './caption-utils';
import { measureText } from '@remotion/layout-utils';
import { VIDEO_FONT_STACK } from './font-config';
import type { VideoProps } from './schema';
import { getCaptionGeometry } from './layout';
type Props = Pick<
  VideoProps,
  'lines' | 'highlightColor' | 'captionColor' | 'historyLines' | 'upcomingLines'
> & { availableWidth: number; availableHeight: number; scale: number };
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
  return (
    <div data-caption-viewport style={{ height: '100%', position: 'relative', overflow: 'hidden' }}>
      {window.map(({ line, index, role, offset }) => {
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
        const entrance = interpolate(now - line.startMs, [0, 240], [0, 1], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });
        const active = role === 'current';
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
              fontWeight: active ? 600 : 400,
              fontFamily: VIDEO_FONT_STACK,
              whiteSpace: 'nowrap',
              color: active ? highlightColor : captionColor,
              opacity: role === 'upcoming' ? 0.23 : active ? 0.5 + 0.5 * entrance : 0.38,
              textShadow: '0 2px 12px rgba(0,0,0,.3)',
            }}
          >
            {line.text}
          </div>
        );
      })}
    </div>
  );
};
