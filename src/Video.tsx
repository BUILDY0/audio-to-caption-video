import { AbsoluteFill, Audio, Img, useCurrentFrame, useVideoConfig } from 'remotion';
import type { VideoProps } from './schema';
import { CumulativeCaptions } from './captions';
import { Waveform } from './waveform';
import { getVideoLayout } from './layout';
import { remainingTimeLabel, remainingTimeTypography } from './playback-time';
import { useVideoFonts } from './fonts';
import { VIDEO_FONT_STACK, NUMBER_FONT_STACK } from './font-config';
import { fitTitleFont, TITLE_FONT_WEIGHT, TITLE_LINE_HEIGHT } from './title-typography';
export const Video = (props: VideoProps) => {
  const { width, height, fps } = useVideoConfig();
  const frame = useCurrentFrame();
  const fontsReady = useVideoFonts(
    props.title + ' ' + props.lines.map((line) => line.text).join(' '),
  );
  const layout = getVideoLayout(width, height);
  const timeTypography = remainingTimeTypography(
    layout.waveformHeight,
    layout.contentWidth,
    remainingTimeLabel(props.durationMs, 0, fps).length,
  );
  if (!fontsReady) return <AbsoluteFill style={{ backgroundColor: props.backgroundColor }} />;
  const title = props.title || '声音，正在被看见。';
  const titleWidth =
    layout.contentWidth - (props.titleImage ? layout.headerHeight + 36 * layout.scale : 0);
  const titleFontSize = fitTitleFont(
    title,
    titleWidth,
    layout.headerHeight - 16 * layout.scale,
    layout.scale,
  );
  return (
    <AbsoluteFill
      data-video-layout="audiogram"
      style={{
        backgroundColor: props.backgroundColor,
        fontFamily: VIDEO_FONT_STACK,
        fontKerning: 'normal',
        fontFeatureSettings: '"kern" 1, "liga" 1',
        WebkitFontSmoothing: 'antialiased',
        color: props.captionColor,
      }}
    >
      {props.bgImage && (
        <Img
          data-video-background
          src={props.bgImage}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
        />
      )}
      <AbsoluteFill
        style={{
          padding: layout.padding,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div
          data-video-header
          style={{
            height: layout.headerHeight,
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 36 * layout.scale,
          }}
        >
          {props.titleImage && (
            <Img
              data-title-image
              src={props.titleImage}
              style={{
                width: layout.headerHeight,
                height: layout.headerHeight,
                objectFit: 'contain',
                flexShrink: 0,
                borderRadius: 24 * layout.scale,
                overflow: 'hidden',
              }}
            />
          )}
          <div
            data-video-title
            style={{
              fontSize: titleFontSize,
              fontWeight: TITLE_FONT_WEIGHT,
              letterSpacing: '-0.012em',
              lineHeight: TITLE_LINE_HEIGHT,
              color: props.titleColor,
              flex: 1,
              minWidth: 0,
              overflow: 'visible',
              maxHeight: layout.headerHeight,
              overflowWrap: 'anywhere',
              textShadow: '0 2px 12px rgba(0,0,0,.3)',
            }}
          >
            {title}
          </div>
        </div>
        <div data-video-transcript style={{ flex: 1, minHeight: 0, overflow: 'hidden', marginTop: 36 * layout.scale, }}>
          <CumulativeCaptions
            {...props}
            availableWidth={layout.contentWidth}
            availableHeight={layout.transcriptHeight}
            scale={layout.scale}
          />
        </div>
        <div
          data-video-waveform
          style={{
            height: layout.waveformHeight,
            width: '100%',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 28 * layout.scale,
          }}
        >
          <div data-waveform-bars style={{ flex: 1, minWidth: 0, height: '100%' }}>
            <Waveform {...props} />
          </div>
          {props.showRemainingTime && (
            <div
              data-remaining-time
              style={{
                width: timeTypography.width,
                flexShrink: 0,
                textAlign: 'right',
                color: props.remainingTimeColor ?? props.captionColor,
                fontFamily: NUMBER_FONT_STACK,
                fontVariantNumeric: 'tabular-nums lining-nums',
                fontFeatureSettings: '"tnum" 1, "lnum" 1',
                letterSpacing: '-0.025em',
                lineHeight: 1,
                fontSize: timeTypography.fontSize,
                fontWeight: 500,
                opacity: 0.9,
                whiteSpace: 'nowrap',
              }}
            >
              {remainingTimeLabel(props.durationMs, frame, fps)}
            </div>
          )}
        </div>
      </AbsoluteFill>
      <Audio src={props.audioSrc} />
    </AbsoluteFill>
  );
};
