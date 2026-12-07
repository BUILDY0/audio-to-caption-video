import {
  CAPTION_SLIDE_MS,
  getCaptionAnchor,
  getCaptionRole,
  getCaptionTransition,
} from '../src/caption-utils';
import {
  getCaptionFlow,
  getFlowColumnTop,
  getFlowTop,
  getVisibleBlocks,
} from '../src/caption-flow';
import { CAPTION_ANCHOR_RATIO, getCaptionGeometry } from '../src/layout';
import { videoPropsSchema, demoProps } from '../src/schema';

const lines = Array.from({ length: 8 }, (_, i) => ({
  text: String(i),
  startMs: i * 1000,
  endMs: (i + 1) * 1000,
}));

describe('字幕流锚点与换行几何', () => {
  it('当前行锚定在文字稿区 40%，首句前由即将播放行占位', () => {
    const geometry = getCaptionGeometry(1376.5, 1);
    expect(geometry.anchorY).toBeCloseTo(1376.5 * CAPTION_ANCHOR_RATIO);
    expect(getCaptionAnchor(lines, 0)).toEqual({ current: 0, anchor: 0 });
    expect(getCaptionAnchor([{ text: 'A', startMs: 100, endMs: 400 }], 0)).toEqual({
      current: -1,
      anchor: 0,
    });
    expect(getCaptionAnchor(lines, 3500)).toEqual({ current: 3, anchor: 3 });
    expect(getCaptionAnchor(lines, 9000)).toEqual({ current: -1, anchor: 8 });
  });
  it('角色只由锚点槽决定，与行数配置无关', () => {
    const { current, anchor } = getCaptionAnchor(lines, 3500);
    expect(lines.map((_, i) => getCaptionRole(i, current, anchor))).toEqual([
      'history',
      'history',
      'history',
      'current',
      'upcoming',
      'upcoming',
      'upcoming',
      'upcoming',
    ]);
    const end = getCaptionAnchor(lines, 9000);
    expect(
      lines.map((_, i) => getCaptionRole(i, end.current, end.anchor)).every((r) => r === 'history'),
    ).toBe(true);
  });
  it('旧预设的上下文行数字段被自动忽略', () => {
    const props = videoPropsSchema.parse({ ...demoProps, historyLines: 3, upcomingLines: 1 });
    expect(props).not.toHaveProperty('historyLines');
    expect(props).not.toHaveProperty('upcomingLines');
  });
  it('字号固定、行高与段落间距随画布缩放', () => {
    const wide = getCaptionGeometry(536.5, 1);
    const small = getCaptionGeometry(268.25, 0.5);
    expect(wide.fontSize).toBe(small.fontSize * 2);
    expect(wide.blockGap).toBeCloseTo(small.blockGap * 2);
    expect(wide.lineHeight).toBe(small.lineHeight);
    expect(wide.anchorY / 536.5).toBe(CAPTION_ANCHOR_RATIO);
  });
});

describe('换行段落流布局', () => {
  // 首句长文本占两行，其余各占一行
  const heights = [120, 60, 60, 60],
    gap = 30,
    flow = getCaptionFlow(heights, gap);
  it('按实测高度堆叠段落，不按固定行高', () => {
    expect(flow.map((b) => b.top)).toEqual([0, 150, 240, 330]);
    expect(getFlowTop(flow, 4, gap)).toBe(420);
    expect(getFlowTop(flow, 0, gap)).toBe(0);
  });
  it('稳定时锚点块顶部落在 40%，切换按该块实际高度上滚', () => {
    const anchorY = 400;
    expect(getFlowColumnTop(flow, 2, 1, anchorY, gap)).toBe(160);
    expect(getFlowColumnTop(flow, 2, 0, anchorY, gap)).toBe(160 + heights[1] + gap);
    expect(getFlowColumnTop(flow, 1, 0, anchorY, gap)).toBe(250 + heights[0] + gap);
    expect(getFlowColumnTop(flow, 0, 0, anchorY, gap)).toBe(400);
  });
  it('只渲染视口内的段落，含过渡中的缓冲', () => {
    const columnTop = getFlowColumnTop(flow, 2, 1, 400, gap);
    expect(getVisibleBlocks(flow, columnTop, 350)).toEqual({ start: 0, end: 2 });
    expect(getVisibleBlocks(flow, columnTop, 350, 100)).toEqual({ start: 0, end: 3 });
    expect(getVisibleBlocks(flow, -1000, 500)).toEqual({ start: 0, end: 0 });
  });
});

describe('行切换滑动进度', () => {
  const short = [
    { text: 'A', startMs: 100, endMs: 900 },
    { text: 'B', startMs: 1000, endMs: 1800 },
    { text: 'C', startMs: 2000, endMs: 2800 },
  ];
  it('切换瞬间仍在旧位置，滑动时长后归位', () => {
    expect(getCaptionTransition(short, 0)).toEqual({
      fromIndex: -1,
      toIndex: -1,
      progress: 1,
    });
    expect(getCaptionTransition(short, 100)).toEqual({
      fromIndex: -1,
      toIndex: 0,
      progress: 0,
    });
    expect(getCaptionTransition(short, 1000)).toEqual({
      fromIndex: 0,
      toIndex: 1,
      progress: 0,
    });
    expect(getCaptionTransition(short, 1000 + CAPTION_SLIDE_MS / 2).progress).toBeCloseTo(0.5);
    expect(getCaptionTransition(short, 1000 + CAPTION_SLIDE_MS).progress).toBe(1);
  });
  it('间隙期保持静止，末行结束后锚点空位也滑动', () => {
    expect(getCaptionTransition(short, 950).progress).toBe(1);
    expect(getCaptionTransition(short, 2800)).toEqual({
      fromIndex: 2,
      toIndex: -1,
      progress: 0,
    });
    expect(getCaptionTransition(short, 2800 + CAPTION_SLIDE_MS).progress).toBe(1);
  });
  it('短句缩短滑动，不与下一次切换重叠', () => {
    const faster = [
      { text: 'A', startMs: 0, endMs: 200 },
      { text: 'B', startMs: 250, endMs: 500 },
      { text: 'C', startMs: 550, endMs: 800 },
    ];
    expect(getCaptionTransition(faster, 249).progress).toBeGreaterThan(0.95);
    expect(getCaptionTransition(faster, 250).progress).toBe(0);
    expect(getCaptionTransition(faster, 549).progress).toBeGreaterThan(0.99);
  });
});
