import { getCaptionWindow } from '../src/caption-utils';
import { formSchema } from '../src/schema';
import { getCaptionGeometry } from '../src/layout';
describe('高亮行固定中轴与上下文计数', () => {
  const lines = Array.from({ length: 8 }, (_, i) => ({
    text: String(i),
    startMs: i * 1000,
    endMs: (i + 1) * 1000,
  }));
  it('默认上下各2行，当前offset始终0', () => {
    expect(formSchema.parse({}).historyLines).toBe(2);
    expect(formSchema.parse({}).upcomingLines).toBe(2);
    const result = getCaptionWindow(lines, 3500);
    expect(result.map((l) => l.offset)).toEqual([-2, -1, 0, 1, 2]);
    expect(result.find((l) => l.role === 'current')?.line.text).toBe('3');
  });
  it('首句/中间/末句均保留中心空位布局，不因缺行改变锚点', () => {
    for (const time of [500, 3500, 7500])
      expect(getCaptionWindow(lines, time).find((l) => l.role === 'current')?.offset).toBe(0);
  });
  it('不对称已播未播数量仍不移动高亮位置', () => {
    const result = getCaptionWindow(lines, 3500, 3, 1);
    expect(result.filter((l) => l.role === 'history')).toHaveLength(3);
    expect(result.filter((l) => l.role === 'upcoming')).toHaveLength(1);
    expect(result.find((l) => l.role === 'current')?.offset).toBe(0);
  });
  it('零上下文只显示当前，多行压缩也不会越界', () => {
    expect(getCaptionWindow(lines, 3500, 0, 0).map((l) => l.role)).toEqual(['current']);
    const geometry = getCaptionGeometry(536.5, 1, 6, 3);
    expect(geometry.rowHeight / 2 + 6 * geometry.step).toBeLessThanOrEqual(536.5 / 2 + 0.01);
  });
});
