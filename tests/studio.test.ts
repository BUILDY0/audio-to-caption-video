import { normalizeStudioProps } from '../server/studio';
import { demoProps } from '../src/schema';
describe('工作台当前props校验', () => {
  it('当前本机预览路径改为工作台可用的绝对地址', () => {
    const props = normalizeStudioProps({ ...demoProps, width: 720, height: 1280, title: 'test' });
    expect(props.audioSrc).toBe('http://127.0.0.1:3001/media/demo.wav');
    expect(props.width).toBe(720);
    expect(props.title).toBe('test');
  });
  it('不允许传任意磁盘路径或远端音频图片', () => {
    for (const audioSrc of [
      'C:/secret.wav',
      'https://example.com/test.wav',
      '/media/../secret.wav',
    ])
      expect(() => normalizeStudioProps({ ...demoProps, audioSrc })).toThrow();
    expect(() =>
      normalizeStudioProps({ ...demoProps, titleImage: 'https://example.com/image.png' }),
    ).toThrow();
  });
  it('拒绝无效字幕时间', () =>
    expect(() =>
      normalizeStudioProps({ ...demoProps, lines: [{ text: 'x', startMs: 0, endMs: 90000 }] }),
    ).toThrow());
});
