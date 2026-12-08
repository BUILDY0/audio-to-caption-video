import { fitPreview } from '../web/preview-layout';
import { remainingTimeLabel, remainingTimeTypography } from '../src/playback-time';
import { getVideoLayout } from '../src/layout';
describe('固定预览contain排版', () => {
  it('横竖视频均在固定容器内保持比例', () => {
    for (const [width, height] of [
      [1920, 1080],
      [720, 1280],
      [1080, 1080],
    ]) {
      const fit = fitPreview(918, 520, width, height);
      expect(fit.width).toBeLessThanOrEqual(886);
      expect(fit.height).toBeLessThanOrEqual(488);
      expect(fit.width / fit.height).toBeCloseTo(width / height);
    }
  });
  it('波形高度以100px为基准随分辨率比例缩放', () => {
    expect(getVideoLayout(1920, 1080).waveformHeight).toBe(100);
    expect(getVideoLayout(1280, 720).waveformHeight).toBeCloseTo(100 * (720 / 1080));
  });
});
describe('剩余播放时间', () => {
  it('首帧/中间/末帧正确，且不显示负值', () => {
    expect(remainingTimeLabel(9000, 0, 30)).toBe('00:09');
    expect(remainingTimeLabel(9000, 90, 30)).toBe('00:06');
    expect(remainingTimeLabel(9000, 269, 30)).toBe('00:00');
    expect(remainingTimeLabel(9000, 999, 30)).toBe('00:00');
  });
  it('不同帧率和长音频带小时格式', () => {
    expect(remainingTimeLabel(4000, 24, 24)).toBe('00:03');
    expect(remainingTimeLabel(4000, 95, 24)).toBe('00:00');
    expect(remainingTimeLabel(3661000, 0, 30)).toBe('01:01:01');
  });
});
describe('剩余时间数字自适应字号', () => {
  it('字号按进度条高度52%缩放，1080p 为52px', () => {
    const bar = getVideoLayout(1920, 1080).waveformHeight;
    const smallBar = getVideoLayout(1280, 720).waveformHeight;
    expect(remainingTimeTypography(bar, 1776, 5).fontSize).toBeCloseTo(52);
    expect(remainingTimeTypography(smallBar, 624, 5).fontSize).toBeCloseTo(34.67);
  });
  it('长时间格式按预留宽度收敛，不挤占波形或换行', () => {
    const value = remainingTimeTypography(getVideoLayout(1920, 1080).waveformHeight, 300, 8);
    expect(value.width).toBeLessThanOrEqual(120.01);
    expect(value.fontSize).toBeGreaterThan(0);
  });
});
