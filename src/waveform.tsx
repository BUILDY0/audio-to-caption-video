import { useWindowedAudioData, visualizeAudio } from '@remotion/media-utils';
import { useId } from 'react';
import { useCurrentFrame, useVideoConfig } from 'remotion';
import type { VideoProps } from './schema';
import { AudioWaveformProgress } from './waveform-progress.element';
const ReactiveWaveform = ({ audioSrc, waveform }: VideoProps) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const gradient = 'reactive-' + useId().replaceAll(':', '');
  const { audioData, dataOffsetInSeconds } = useWindowedAudioData({
    src: audioSrc,
    frame,
    fps,
    windowInSeconds: 30,
  });
  const samples = 2 ** Math.ceil(Math.log2(waveform.numberOfBars));
  const values = audioData
    ? visualizeAudio({
        audioData,
        dataOffsetInSeconds,
        frame,
        fps,
        numberOfSamples: samples,
        smoothing: true,
      }).slice(0, waveform.numberOfBars)
    : Array.from({ length: waveform.numberOfBars }, () => 0);
  const progress = Math.min(1, frame / Math.max(1, durationInFrames - 1));
  const barWidth = (900 - waveform.barGap * (values.length - 1)) / values.length;
  return (
    <svg width="100%" height="100%" viewBox="0 0 900 180" preserveAspectRatio="none">
      <defs>
        <linearGradient id={gradient} x1="0" x2="900" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={waveform.playedColor} />
          <stop offset={progress * 100 + '%'} stopColor={waveform.playedColor} />
          <stop offset={progress * 100 + '%'} stopColor={waveform.unplayedColor} />
          <stop offset="100%" stopColor={waveform.unplayedColor} />
        </linearGradient>
      </defs>
      {values.map((v, i) => {
        const h = Math.max(4, Math.min(170, Math.sqrt(v) * 170 * waveform.amplitude));
        return (
          <rect
            key={i}
            x={i * (barWidth + waveform.barGap)}
            y={90 - h / 2}
            width={barWidth}
            height={h}
            rx={Math.min(5, barWidth / 2)}
            fill={'url(#' + gradient + ')'}
          />
        );
      })}
    </svg>
  );
};
export const Waveform = (props: VideoProps) =>
  props.waveformType === 'reactive' ? (
    <ReactiveWaveform {...props} />
  ) : (
    <AudioWaveformProgress src={props.audioSrc} {...props.waveform} />
  );
