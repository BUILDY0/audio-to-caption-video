import { demoProps, formSchema, videoPropsSchema } from '../src/schema';
import { getVideoMetadata, getVideoLayout } from '../src/layout';
import { getCaptionWindow } from '../src/caption-utils';
describe('可配置画布与三段布局', () => {
  it('默认1920×1080/30，动态帧数与fps一致', () => {
    expect(getVideoMetadata(demoProps)).toEqual({
      width: 1920,
      height: 1080,
      fps: 30,
      durationInFrames: 270,
    });
    expect(getVideoMetadata({ ...demoProps, width: 720, height: 1280, fps: 24 })).toEqual({
      width: 720,
      height: 1280,
      fps: 24,
      durationInFrames: 216,
    });
  });
  it('拒绝奇数/过大画布和非法fps', () => {
    for (const value of [{ width: 1921 }, { height: 5000 }, { fps: 0 }, { fps: 120 }])
      expect(formSchema.safeParse(value).success).toBe(false);
  });
  it('横竖与方形的三段布局都有正空间，默认标题行200px', () => {
    expect(getVideoLayout(1920, 1080).headerHeight).toBe(200);
    for (const [w, h] of [
      [1920, 1080],
      [1280, 720],
      [1080, 1920],
      [720, 1280],
      [1080, 1080],
      [320, 320],
    ]) {
      const layout = getVideoLayout(w, h);
      expect(layout.contentWidth).toBeGreaterThan(0);
      expect(layout.transcriptHeight).toBeGreaterThan(0);
      expect(
        layout.headerHeight +
          layout.waveformHeight +
          layout.transcriptHeight +
          layout.padding * 2 +
          layout.gap * 2,
      ).toBeCloseTo(h);
    }
  });
  it('迁移旧预设：去除视觉开关，none波形恢复为开启', () => {
    const props = videoPropsSchema.parse({
      ...demoProps,
      showTitle: false,
      showCover: false,
      showWaveform: false,
      waveformType: 'none',
    });
    expect(props.waveformType).toBe('voicenote');
    expect(props).not.toHaveProperty('showTitle');
    expect(props).not.toHaveProperty('showCover');
    expect(props).not.toHaveProperty('showWaveform');
  });
});
describe('历史/当前/即将播放字幕', () => {
  const lines = [
    { text: 'A', startMs: 100, endMs: 400 },
    { text: 'B', startMs: 600, endMs: 1000 },
    { text: 'C', startMs: 1200, endMs: 1600 },
  ];
  it('第一行之前只预显一行', () =>
    expect(getCaptionWindow(lines, 0, 2, 1).map((x) => [x.line.text, x.role])).toEqual([
      ['A', 'upcoming'],
    ]));
  it('中间显示历史+当前+唯一下一行', () =>
    expect(getCaptionWindow(lines, 800).map((x) => [x.line.text, x.role])).toEqual([
      ['A', 'history'],
      ['B', 'current'],
      ['C', 'upcoming'],
    ]));
  it('间隙期当前行延续显示，窗口不跳动', () => {
    const during = getCaptionWindow(lines, 350);
    for (const now of [400, 500, 599]) expect(getCaptionWindow(lines, now)).toEqual(during);
    expect(getCaptionWindow(lines, 600).find((x) => x.role === 'current')?.line.text).toBe('B');
  });
  it('间隙期不预显未播放行也不会整屏空白', () =>
    expect(getCaptionWindow(lines, 500, 2, 0).map((x) => [x.line.text, x.role])).toEqual([
      ['A', 'current'],
    ]));
  it('长间隙保持上一段，末行结束后仍全部转为历史', () => {
    const gapped = [
      { text: 'A', startMs: 0, endMs: 1000 },
      { text: 'B', startMs: 4360, endMs: 5000 },
    ];
    expect(getCaptionWindow(gapped, 3000).find((x) => x.role === 'current')?.line.text).toBe('A');
    expect(getCaptionWindow(gapped, 4360).find((x) => x.role === 'current')?.line.text).toBe('B');
    expect(getCaptionWindow(gapped, 5200).every((x) => x.role === 'history')).toBe(true);
  });
  it('最后一行和播放结束不虚构下一行', () => {
    expect(getCaptionWindow(lines, 1300).filter((x) => x.role === 'upcoming')).toHaveLength(0);
    expect(getCaptionWindow(lines, 1700).every((x) => x.role === 'history')).toBe(true);
  });
  it('限制历史数量，不出现还未播放的后续多行', () =>
    expect(getCaptionWindow(lines, 1300, 1).map((x) => x.line.text)).toEqual(['B', 'C']));
});
