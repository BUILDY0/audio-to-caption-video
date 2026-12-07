import { demoProps, formSchema, videoPropsSchema } from '../src/schema';
import { getVideoMetadata, getVideoLayout } from '../src/layout';
import { getCaptionAnchor, getCaptionRole } from '../src/caption-utils';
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
  const roles = (items: typeof lines, now: number) => {
    const { current, anchor } = getCaptionAnchor(items, now);
    return items.map((line, index) => [line.text, getCaptionRole(index, current, anchor)]);
  };
  it('第一行之前由首句占据锚点，全部为即将播放', () => {
    expect(getCaptionAnchor(lines, 0).anchor).toBe(0);
    expect(roles(lines, 0).every(([, role]) => role === 'upcoming')).toBe(true);
  });
  it('中间为历史+当前+未播放，且不裁剪角色', () =>
    expect(roles(lines, 800)).toEqual([
      ['A', 'history'],
      ['B', 'current'],
      ['C', 'upcoming'],
    ]));
  it('间隙期当前行延续显示，锚点不跳动', () => {
    const during = roles(lines, 350);
    for (const now of [400, 500, 599]) expect(roles(lines, now)).toEqual(during);
    expect(getCaptionAnchor(lines, 500)).toEqual({ current: 0, anchor: 0 });
    expect(roles(lines, 600)[1][1]).toBe('current');
  });
  it('长间隙保持上一段，末行结束后仍全部转为历史', () => {
    const gapped = [
      { text: 'A', startMs: 0, endMs: 1000 },
      { text: 'B', startMs: 4360, endMs: 5000 },
    ];
    expect(roles(gapped, 3000)[0][1]).toBe('current');
    expect(roles(gapped, 4360)[1][1]).toBe('current');
    expect(roles(gapped, 5200).every(([, role]) => role === 'history')).toBe(true);
  });
  it('最后一行和播放结束不虚构下一行', () => {
    expect(roles(lines, 1300).filter(([, role]) => role === 'upcoming')).toHaveLength(0);
    expect(getCaptionAnchor(lines, 1700)).toEqual({ current: -1, anchor: 3 });
    expect(roles(lines, 1700).every(([, role]) => role === 'history')).toBe(true);
  });
});
describe('倒计时数字配置', () => {
  it('默认显示且颜色跟随字幕色，旧 props 由默认值补齐', () => {
    expect(demoProps.remainingTimeColor).toBeNull();
    expect(demoProps.showRemainingTime).toBe(true);
    expect(formSchema.parse({}).remainingTimeColor).toBeNull();
    expect(formSchema.parse({}).showRemainingTime).toBe(true);
  });
  it('可独立配色或隐藏，非法颜色被拒绝', () => {
    const props = videoPropsSchema.parse({
      ...demoProps,
      remainingTimeColor: '#ff0000',
      showRemainingTime: false,
    });
    expect(props.remainingTimeColor).toBe('#ff0000');
    expect(props.showRemainingTime).toBe(false);
    expect(() =>
      videoPropsSchema.parse({ ...demoProps, remainingTimeColor: 'not-a-color' }),
    ).toThrow();
  });
});
