import { measureText } from '@remotion/layout-utils';
import { VIDEO_FONT_STACK } from './font-config';
export const TITLE_FONT_SIZE = 64;
export const TITLE_FONT_WEIGHT = 700;
export const TITLE_LINE_HEIGHT = 1.18;
export function fitTitleFont(text: string, width: number, height: number, scale: number) {
  const maximum = TITLE_FONT_SIZE * scale;
  const measure = (fontSize: number) =>
    measureText({
      text,
      fontFamily: VIDEO_FONT_STACK,
      fontSize,
      fontWeight: TITLE_FONT_WEIGHT,
      letterSpacing: '-0.012em',
      // Constrained width + explicit line height can match fallback box dimensions.
      // Video already waits for the actual local FontFaces before measuring.
      validateFontIsLoaded: false,
      additionalStyles: {
        width: Math.max(1, width) + 'px',
        whiteSpace: 'normal',
        overflowWrap: 'anywhere',
        lineHeight: String(TITLE_LINE_HEIGHT),
        fontKerning: 'normal',
        fontFeatureSettings: '"kern" 1, "liga" 1',
      },
    }).height;
  if (measure(maximum) <= height) return maximum;
  let low = Math.max(1, 12 * scale),
    high = maximum;
  for (let i = 0; i < 10; i++) {
    const mid = (low + high) / 2;
    if (measure(mid) <= height) low = mid;
    else high = mid;
  }
  return low;
}
