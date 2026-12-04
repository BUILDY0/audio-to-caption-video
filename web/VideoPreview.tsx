import { useLayoutEffect, useRef, useState } from 'react';
import { Player } from '@remotion/player';
import { Video } from '../src/Video';
import type { VideoProps } from '../src/schema';
import { fitPreview } from './preview-layout';
export const VideoPreview = ({ inputProps }: { inputProps: VideoProps }) => {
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
    <div ref={stage} className="player-wrap" data-preview-stage>
      {size.width > 0 && (
        <Player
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
