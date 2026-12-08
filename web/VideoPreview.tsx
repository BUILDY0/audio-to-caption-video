import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { Video } from '../src/Video';
import type { VideoProps } from '../src/schema';
import { fitPreview } from './preview-layout';
export const VideoPreview = ({
  inputProps,
  playerRef,
  stageStyle,
}: {
  inputProps: VideoProps;
  playerRef?: Ref<PlayerRef>;
  stageStyle?: CSSProperties;
}) => {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = stage.current!;
    const update = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const fitted = fitPreview(size.width, size.height, inputProps.width, inputProps.height);
  return (
    <div ref={stage} className="player-wrap" data-preview-stage style={stageStyle}>
      {size.width > 0 && (
        <Player
          ref={playerRef}
          key={inputProps.audioSrc}
          component={Video}
          inputProps={inputProps}
          durationInFrames={Math.max(1, Math.ceil((inputProps.durationMs / 1000) * inputProps.fps))}
          fps={inputProps.fps}
          compositionWidth={inputProps.width}
          compositionHeight={inputProps.height}
          controls
          style={{ width: fitted.width, height: fitted.height, flexShrink: 0 }}
          errorFallback={({ error }) => (
            <div className="player-error">预览加载失败：{error.message}</div>
          )}
        />
      )}
    </div>
  );
};

/** 校对弹窗右侧预览：显示播放位置，并可复制为时间轴可直接使用的秒数。 */
export const CaptionPreview = ({ inputProps }: { inputProps: VideoProps }) => {
  const [player, setPlayer] = useState<PlayerRef | null>(null);
  const [frame, setFrame] = useState(0);
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!player) return;
    const sync = ({ detail }: { detail: { frame: number } }) => setFrame(detail.frame);
    player.addEventListener('frameupdate', sync);
    player.addEventListener('seeked', sync);
    setFrame(player.getCurrentFrame());
    return () => {
      player.removeEventListener('frameupdate', sync);
      player.removeEventListener('seeked', sync);
    };
  }, [player]);
  const seconds = (frame / inputProps.fps).toFixed(1);
  const copyTime = async () => {
    let copied = false;
    try {
      await navigator.clipboard.writeText(seconds);
      copied = true;
    } catch {
      const field = document.createElement('textarea');
      field.value = seconds;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.append(field);
      field.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      field.remove();
    }
    setFeedback(
      copied
        ? `已复制 ${seconds} 秒，可粘贴到开始 / 结束时间。`
        : `复制失败，当前时间为 ${seconds} 秒，可手动填入。`,
    );
  };
  return (
    <div className="caption-preview">
      <VideoPreview
        inputProps={inputProps}
        playerRef={setPlayer}
        stageStyle={{ aspectRatio: inputProps.width / inputProps.height }}
      />
      <div className="caption-preview-tools">
        <span className="caption-preview-time" data-preview-time={seconds}>
          当前时间 <b>{seconds} 秒</b>
        </span>
        <button className="button small" disabled={!player} onClick={() => void copyTime()}>
          复制当前时间
        </button>
      </div>
      {feedback && (
        <p className="help caption-preview-feedback" role="status">
          {feedback}
        </p>
      )}
    </div>
  );
};
