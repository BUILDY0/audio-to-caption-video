import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { Video } from '../src/Video';
import type { Caption, VideoProps } from '../src/schema';
import { captionAtTime } from '../src/caption-utils';
import { fitPreview } from './preview-layout';
import { parseCaptionFile } from './caption-files';

// 图标按钮与左右方向键共用的跳转步长（秒）。
const SEEK_STEP_SECONDS = 2;
// 与 Remotion 自带控件按钮保持一致的外观，renderCustomControls 会挂在播放/音量/全屏同一行。
const seekButtonStyle: CSSProperties = {
  appearance: 'none',
  backgroundColor: 'transparent',
  border: 'none',
  cursor: 'pointer',
  padding: '6px 0',
  height: 37,
  display: 'inline-flex',
  alignItems: 'center',
};
const ReloadIcon = () => (
  <svg width={13} height={13} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <g stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 11a8 8 0 1 0-2.4 5.7" />
      <path d="M20 4v7h-7" />
    </g>
  </svg>
);
// 重载时给媒体地址加一次性参数，绕开浏览器与 Remotion 按 src 缓存的旧数据 / 失败请求。
const bustMediaCache = (url: string, token: number) =>
  `${url}${url.includes('?') ? '&' : '?'}acv_reload=${token}`;

const SeekIcon = ({ back }: { back: boolean }) => (
  <svg width={22} height={22} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <g
      transform={back ? undefined : 'translate(24 0) scale(-1 1)'}
      stroke="white"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 4v6h6" />
      <path d="M4.5 15a9 9 0 1 0 2.2-9.4L2 10" />
    </g>
    <text x="12" y="16.5" textAnchor="middle" fontSize="10" fontWeight="700" fill="white">
      {SEEK_STEP_SECONDS}
    </text>
  </svg>
);

export const VideoPreview = ({
  inputProps,
  playerRef,
  stageStyle,
  translationUrl,
  translationLines,
}: {
  inputProps: VideoProps;
  playerRef?: Ref<PlayerRef>;
  stageStyle?: CSSProperties;
  /** 任务已有译文字幕时的 SRT 地址，传入后才会出现「翻译字幕预览」勾选框。 */
  translationUrl?: string;
  /**
   * 校对弹窗的内存译文（暂存草稿或已保存译文）：传入时直接用于预览，不再请求 SRT。
   * 勾选框与叠加字幕仍完全复用主窗口的样式与渲染逻辑。
   */
  translationLines?: Caption[] | null;
}) => {
  const stage = useRef<HTMLDivElement>(null);
  const player = useRef<PlayerRef | null>(null);
  const hovered = useRef(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [playerInstance, setPlayerInstance] = useState<PlayerRef | null>(null);
  // 素材丢失或预览异常后，Player 内部的错误态与媒体标签无法通过 inputProps 更新恢复，
  // 用递增的 token 重挂载整棵播放器子树（等价于切到另一个任务再切回来）。
  const [reloadToken, setReloadToken] = useState(0);
  const reloadProps = useMemo<VideoProps>(() => {
    if (reloadToken === 0) return inputProps;
    return {
      ...inputProps,
      audioSrc: bustMediaCache(inputProps.audioSrc, reloadToken),
      bgImage: inputProps.bgImage ? bustMediaCache(inputProps.bgImage, reloadToken) : null,
      titleImage: inputProps.titleImage ? bustMediaCache(inputProps.titleImage, reloadToken) : null,
    };
  }, [inputProps, reloadToken]);
  const attachPlayer = useCallback(
    (instance: PlayerRef | null) => {
      player.current = instance;
      setPlayerInstance(instance);
      if (typeof playerRef === 'function') playerRef(instance);
      else if (playerRef) (playerRef as { current: PlayerRef | null }).current = instance;
    },
    [playerRef],
  );
  useLayoutEffect(() => {
    const element = stage.current!;
    const update = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const fitted = fitPreview(size.width, size.height, inputProps.width, inputProps.height);
  const durationInFrames = Math.max(1, Math.ceil((inputProps.durationMs / 1000) * inputProps.fps));
  const seekBy = (deltaSeconds: number) => {
    if (!player.current) return;
    const next = Math.min(
      durationInFrames - 1,
      Math.max(0, player.current.getCurrentFrame() + Math.round(deltaSeconds * inputProps.fps)),
    );
    player.current.seekTo(next);
  };
  // 快捷键只在播放器获得焦点、指针悬停或事件发生在播放器内部时生效。
  useEffect(() => {
    const textEntry =
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="slider"]';
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      const target = event.target;
      const node = target instanceof Element ? target : null;
      if (node?.closest(textEntry)) return;
      // 事件来自另一个播放器时只由那个播放器处理，避免两个预览同时响应。
      if (node?.closest('[data-preview-stage]') && !stage.current?.contains(node)) return;
      const contains = (value: EventTarget | null) =>
        value instanceof Node && Boolean(stage.current?.contains(value));
      if (!contains(target) && !hovered.current && !contains(document.activeElement)) return;
      if (event.key === ' ') {
        // 按钮上的空格交给浏览器原生激活，避免与播放按钮重复触发。
        if (event.repeat || node?.closest('button, [role="button"]')) return;
        event.preventDefault();
        const current = player.current;
        if (!current) return;
        if (current.isPlaying()) current.pause();
        else current.play();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        seekBy(event.key === 'ArrowLeft' ? -SEEK_STEP_SECONDS : SEEK_STEP_SECONDS);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [durationInFrames, inputProps.fps]);
  const [translationOn, setTranslationOn] = useState(false);
  const [loadedLines, setLoadedLines] = useState<Caption[]>([]);
  const [translationText, setTranslationText] = useState('');
  const [translationError, setTranslationError] = useState('');
  const [translationLoading, setTranslationLoading] = useState(false);
  const inlineLines = Array.isArray(translationLines) ? translationLines : null;
  useEffect(() => {
    setTranslationOn(false);
  }, [translationUrl, reloadToken]);
  // 译文只以 SRT 文件形式保存，主窗口预览时读取一次，不进入 VideoProps 渲染契约。
  // 只看资源是否可用，不看任务状态：待渲染 / 等待渲染的任务同样能预览；重载时重新读取。
  useEffect(() => {
    setTranslationText('');
    setTranslationError('');
    if (inlineLines) {
      setLoadedLines(inlineLines);
      setTranslationLoading(false);
      return;
    }
    setLoadedLines([]);
    setTranslationLoading(Boolean(translationUrl));
    if (!translationUrl) return;
    let active = true;
    const controller = new AbortController();
    fetch(translationUrl, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('译文字幕文件不可用');
        return response.text();
      })
      .then((text) => {
        if (!active) return;
        setLoadedLines(parseCaptionFile(text, 'translation.srt', [], inputProps.durationMs));
        setTranslationLoading(false);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setTranslationError(error instanceof Error ? error.message : '译文字幕加载失败');
        setTranslationLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [translationUrl, inlineLines, inputProps.durationMs, reloadToken]);
  // 跟随播放器帧号显示当前时间段的译文，间隙与视频结束后不显示。
  useEffect(() => {
    if (!playerInstance || !translationOn || !loadedLines.length) {
      setTranslationText('');
      return;
    }
    const sync = ({ detail }: { detail: { frame: number } }) => {
      const nowMs = (detail.frame / inputProps.fps) * 1000;
      setTranslationText(captionAtTime(loadedLines, nowMs)?.text ?? '');
    };
    playerInstance.addEventListener('frameupdate', sync);
    playerInstance.addEventListener('seeked', sync);
    sync({ detail: { frame: playerInstance.getCurrentFrame() } });
    return () => {
      playerInstance.removeEventListener('frameupdate', sync);
      playerInstance.removeEventListener('seeked', sync);
    };
  }, [playerInstance, translationOn, loadedLines, inputProps.fps]);
  const renderCustomControls = () => (
    <div
      className="acv-seek-controls"
      style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 12 }}
    >
      <button
        type="button"
        style={seekButtonStyle}
        aria-label={`后退 ${SEEK_STEP_SECONDS} 秒`}
        title={`后退 ${SEEK_STEP_SECONDS} 秒`}
        onClick={(event) => {
          event.stopPropagation();
          seekBy(-SEEK_STEP_SECONDS);
        }}
      >
        <SeekIcon back />
      </button>
      <button
        type="button"
        style={seekButtonStyle}
        aria-label={`前进 ${SEEK_STEP_SECONDS} 秒`}
        title={`前进 ${SEEK_STEP_SECONDS} 秒`}
        onClick={(event) => {
          event.stopPropagation();
          seekBy(SEEK_STEP_SECONDS);
        }}
      >
        <SeekIcon back={false} />
      </button>
    </div>
  );
  return (
    <div
      ref={stage}
      className="player-wrap"
      data-preview-stage
      style={stageStyle}
      tabIndex={0}
      aria-label={`视频预览：空格播放或暂停，左右方向键后退或前进 ${SEEK_STEP_SECONDS} 秒`}
      onPointerEnter={() => {
        hovered.current = true;
      }}
      onPointerLeave={() => {
        hovered.current = false;
      }}
    >
      {(translationUrl || inlineLines) && (
        <div className="translation-preview-toggle">
          <label className="checkbox">
            <input
              type="checkbox"
              aria-label="翻译字幕预览"
              checked={translationOn}
              disabled={translationLoading || !loadedLines.length}
              title={translationLoading ? '译文字幕加载中…' : translationError || undefined}
              onChange={(event) => setTranslationOn(event.target.checked)}
            />
            翻译字幕预览
          </label>
          {translationLoading ? (
            <span className="translation-preview-status">译文字幕加载中…</span>
          ) : (
            translationError && (
              <span className="translation-preview-error">{translationError}</span>
            )
          )}
        </div>
      )}
      <button
        type="button"
        className="preview-reload"
        aria-label="重载预览"
        title="重新加载视频与素材：素材丢失、预览报错或重新配置素材后使用"
        onClick={(event) => {
          event.stopPropagation();
          setReloadToken((token) => token + 1);
        }}
      >
        <ReloadIcon />
        重载预览
      </button>
      {size.width > 0 && (
        <div
          className="translation-preview-frame"
          style={{ width: fitted.width, height: fitted.height, flexShrink: 0 }}
        >
          <Player
            ref={attachPlayer}
            key={`${inputProps.audioSrc}:${reloadToken}`}
            className="acv-player"
            component={Video}
            inputProps={reloadProps}
            durationInFrames={durationInFrames}
            fps={inputProps.fps}
            compositionWidth={inputProps.width}
            compositionHeight={inputProps.height}
            controls
            renderCustomControls={renderCustomControls}
            style={{ width: '100%', height: '100%' }}
            errorFallback={({ error }) => (
              <div className="player-error">
                预览加载失败：{error.message}
                <br />
                重新配置素材后，可点击右上角「重载预览」重新加载。
              </div>
            )}
          />
          {translationOn && translationText && (
            <div className="translation-preview-line" data-translation-preview>
              {translationText}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/** 校对弹窗右侧预览：显示播放位置，并可复制为时间轴可直接使用的秒数。 */
export const CaptionPreview = ({
  inputProps,
  translationLines,
  playerRef,
}: {
  inputProps: VideoProps;
  /** 传入后预览叠加层可直接勾选显示当前译文字幕（草稿或已保存译文）。 */
  translationLines?: Caption[] | null;
  /** 把播放器实例交给弹窗，用于快速定位、填入时间戳与滚动跟随。 */
  playerRef?: Ref<PlayerRef>;
}) => {
  const stageArea = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [player, setPlayer] = useState<PlayerRef | null>(null);
  const [frame, setFrame] = useState(0);
  const [feedback, setFeedback] = useState('');
  const attachPlayer = useCallback(
    (instance: PlayerRef | null) => {
      setPlayer(instance);
      if (typeof playerRef === 'function') playerRef(instance);
      else if (playerRef) (playerRef as { current: PlayerRef | null }).current = instance;
    },
    [playerRef],
  );
  useLayoutEffect(() => {
    const element = stageArea.current!;
    const update = () => setArea({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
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
  // 按右栏可用空间等比放大视频盒子，横屏 / 竖屏都能占满预览高度。
  const fitted = fitPreview(area.width, area.height, inputProps.width, inputProps.height, 0);
  return (
    <div className="caption-preview">
      <div className="caption-preview-stage" ref={stageArea}>
        <VideoPreview
          inputProps={inputProps}
          playerRef={attachPlayer}
          translationLines={translationLines}
          stageStyle={area.width > 0 ? { width: fitted.width, height: fitted.height } : undefined}
        />
      </div>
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
