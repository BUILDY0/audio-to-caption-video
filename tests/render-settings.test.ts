import { defaultForm, demoProps, formSchema, videoPropsSchema } from '../src/schema';
import { encodingOptionsFrom } from '../server/render';

describe('渲染设置契约', () => {
  it('默认值保持原有出片行为', () => {
    expect(encodingOptionsFrom(defaultForm)).toEqual({
      codec: 'h264',
      audioCodec: 'aac',
      audioBitrate: null,
      x264Preset: 'faster',
      crf: 18,
      jpegQuality: 80,
      pixelFormat: 'yuv420p',
    });
  });
  it('翻译配置默认关闭渲染后翻译，旧任务与旧预设由 zod 补齐', () => {
    expect(defaultForm.translateAfterRender).toBe(false);
    expect(defaultForm.translateLanguage).toBe('zh');
    expect(defaultForm.translateBackend).toBe('deepl');
    const legacy = { ...defaultForm } as Record<string, unknown>;
    for (const key of ['translateAfterRender', 'translateLanguage', 'translateBackend'])
      delete legacy[key];
    const parsed = formSchema.parse(legacy);
    expect(parsed.translateAfterRender).toBe(false);
    expect(parsed.translateLanguage).toBe('zh');
    expect(parsed.translateBackend).toBe('deepl');
    expect(() => formSchema.parse({ ...defaultForm, translateLanguage: 'xx' })).toThrow();
    expect(() => formSchema.parse({ ...defaultForm, translateBackend: 'unknown' })).toThrow();
  });
  it('旧任务和旧预设缺少渲染字段时由 zod 补齐', () => {
    const legacy = { ...defaultForm } as Record<string, unknown>;
    for (const key of [
      'codec',
      'crf',
      'x264Preset',
      'audioCodec',
      'audioBitrateKbps',
      'jpegQuality',
      'pixelFormat',
    ])
      delete legacy[key];
    const parsed = formSchema.parse(legacy);
    expect(parsed.codec).toBe('h264');
    expect(parsed.crf).toBe(18);
    expect(parsed.x264Preset).toBe('faster');
    expect(parsed.audioCodec).toBe('aac');
    expect(parsed.audioBitrateKbps).toBeNull();
    expect(parsed.jpegQuality).toBe(80);
    expect(parsed.pixelFormat).toBe('yuv420p');
  });
  it('H.265 强制 AAC 并丢弃 x264 预设', () => {
    const settings = formSchema.parse({
      ...defaultForm,
      codec: 'h265',
      audioCodec: 'mp3',
      x264Preset: 'slow',
    });
    const options = encodingOptionsFrom(settings);
    expect(options.codec).toBe('h265');
    expect(options.audioCodec).toBe('aac');
    expect(options.x264Preset).toBeNull();
    expect(options.crf).toBe(settings.crf);
  });
  it('码率转换为 Remotion Bitrate 字符串，其余字段原样传递', () => {
    const options = encodingOptionsFrom(
      formSchema.parse({
        ...defaultForm,
        audioCodec: 'mp3',
        audioBitrateKbps: 192,
        crf: 23,
        x264Preset: 'slow',
        jpegQuality: 90,
        pixelFormat: 'yuv444p',
      }),
    );
    expect(options).toEqual({
      codec: 'h264',
      audioCodec: 'mp3',
      audioBitrate: '192k',
      x264Preset: 'slow',
      crf: 23,
      jpegQuality: 90,
      pixelFormat: 'yuv444p',
    });
  });
  it('渲染参数不进入 VideoProps，预览与工作台不受影响', () => {
    const props = videoPropsSchema.parse({ ...demoProps, ...defaultForm });
    for (const key of [
      'codec',
      'crf',
      'x264Preset',
      'audioCodec',
      'audioBitrateKbps',
      'jpegQuality',
      'pixelFormat',
      'renderConcurrency',
    ])
      expect(key in props).toBe(false);
    expect(props.width).toBe(defaultForm.width);
  });
  it('开放 Remotion 官方的全部预设与像素格式档位', () => {
    const presets = [
      'ultrafast',
      'superfast',
      'veryfast',
      'faster',
      'fast',
      'medium',
      'slow',
      'slower',
      'veryslow',
      'placebo',
    ];
    const formats = [
      'yuv420p',
      'yuv422p',
      'yuv444p',
      'yuv420p10le',
      'yuv422p10le',
      'yuv444p10le',
    ];
    for (const x264Preset of presets)
      expect(formSchema.parse({ ...defaultForm, x264Preset }).x264Preset).toBe(x264Preset);
    for (const pixelFormat of formats)
      expect(formSchema.parse({ ...defaultForm, pixelFormat }).pixelFormat).toBe(pixelFormat);
    expect(
      encodingOptionsFrom(formSchema.parse({ ...defaultForm, x264Preset: 'ultrafast' }))
        .x264Preset,
    ).toBe('ultrafast');
    expect(
      encodingOptionsFrom(formSchema.parse({ ...defaultForm, pixelFormat: 'yuv420p10le' }))
        .pixelFormat,
    ).toBe('yuv420p10le');
  });
  it('越界值在提交前被拒绝', () => {
    for (const patch of [
      { crf: 0 },
      { crf: 52 },
      { jpegQuality: 101 },
      { audioBitrateKbps: 16 },
      { pixelFormat: 'yuva420p' },
      { pixelFormat: 'yuva444p10le' },
      { codec: 'vp9' },
      { x264Preset: 'turbo' },
    ])
      expect(() => formSchema.parse({ ...defaultForm, ...patch })).toThrow();
  });
});
