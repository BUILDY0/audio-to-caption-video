import { preserveAsrCaptions } from '../src/asr-captions';
describe('原始ASR时间优先', () => {
  it('不改变多句文本和非整数片段时间，返回副本', () => {
    const source = [{ text: 'First sentence. Second sentence?', startMs: 123.5, endMs: 456.75 }];
    const result = preserveAsrCaptions(source, 1000);
    expect(result).toEqual(source);
    expect(result).not.toBe(source);
    expect(result[0]).not.toBe(source[0]);
  });
  it('不删除静音间隙，不把模型片段拼句', () => {
    const source = [
      { text: 'First half', startMs: 0, endMs: 300 },
      { text: 'second half.', startMs: 400, endMs: 800 },
    ];
    expect(preserveAsrCaptions(source, 1000)).toEqual(source);
  });
  it('发现错误时间只报错，不用估算修复', () =>
    expect(() => preserveAsrCaptions([{ text: 'x', startMs: 0, endMs: 2000 }], 1000)).toThrow());
});
