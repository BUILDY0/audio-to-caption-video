import { createHash } from 'node:crypto';
import {
  BAIDU_ENDPOINT,
  alignBaidu,
  baiduBody,
  baiduConfig,
  baiduSign,
  probeBaidu,
  translateWithBaidu,
} from '../server/translate-baidu';
import { CAPTION_MERGE_NAME } from '../server/caption-merge';
import {
  baiduLanguage,
  isTranslationBackend,
  translationBackends,
} from '../src/translation-languages';

const reply = (payload: unknown, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => payload,
});
const rows = (chunk: string[]) => ({
  trans_result: chunk.map((src) => ({ src, dst: '译:' + src })),
});
/** Echoes the newline-separated q back as perfectly aligned trans_result rows. */
const echoBody = (_url: unknown, init: { body: URLSearchParams }) =>
  reply(rows(init.body.get('q')!.split('\n')));

beforeEach(() => {
  process.env.ACV_BAIDU_TRANSLATE_APPID = '2026121000000001';
  process.env.ACV_BAIDU_TRANSLATE_SECRET = 'test-secret';
  process.env.ACV_BAIDU_TRANSLATE_QPS = '100';
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.ACV_BAIDU_TRANSLATE_APPID;
  delete process.env.ACV_BAIDU_TRANSLATE_SECRET;
  delete process.env.ACV_BAIDU_TRANSLATE_QPS;
});

describe('baidu backend metadata', () => {
  it('is a declared backend with Baidu-specific target codes', () => {
    expect(translationBackends.map((backend) => backend.id)).toContain('baidu');
    expect(isTranslationBackend('baidu')).toBe(true);
    expect(baiduLanguage('zh')).toBe('zh');
    expect(baiduLanguage('ja')).toBe('jp');
    expect(baiduLanguage('ko')).toBe('kor');
    expect(baiduLanguage('es')).toBe('spa');
    expect(baiduLanguage('fr')).toBe('fra');
    expect(baiduLanguage('pt')).toBe('pt');
    expect(baiduLanguage('uk')).toBe('ukr');
    expect(CAPTION_MERGE_NAME.test('a-captions-20261209-120000.zh.baidu.srt')).toBe(true);
  });

  it('defaults to QPS=1 and accepts a certified-account cap', () => {
    delete process.env.ACV_BAIDU_TRANSLATE_QPS;
    expect(baiduConfig()).toEqual({ appid: '2026121000000001', secret: 'test-secret', qps: 1 });
    process.env.ACV_BAIDU_TRANSLATE_QPS = '10';
    expect(baiduConfig().qps).toBe(10);
    process.env.ACV_BAIDU_TRANSLATE_QPS = '500';
    expect(baiduConfig().qps).toBe(100);
    process.env.ACV_BAIDU_TRANSLATE_QPS = 'oops';
    expect(baiduConfig().qps).toBe(1);
  });
});

describe('baidu signing and request payload', () => {
  it('signs the unencoded UTF-8 q as MD5(appid+q+salt+密钥)', () => {
    const config = { appid: 'app', secret: 'sec', qps: 1 };
    const body = baiduBody(['Hello', '世界'], 'ja', config, '1435660288');
    expect(body.get('q')).toBe('Hello\n世界');
    expect(body.get('from')).toBe('auto');
    expect(body.get('to')).toBe('jp');
    expect(body.get('appid')).toBe('app');
    expect(body.get('salt')).toBe('1435660288');
    expect(body.get('sign')).toBe(
      createHash('md5').update('appHello\n世界1435660288sec', 'utf8').digest('hex'),
    );
    expect(body.get('sign')).toMatch(/^[0-9a-f]{32}$/);
    expect(body.get('sign')).not.toBe(
      baiduSign('app', encodeURIComponent('Hello\n世界'), '1435660288', 'sec'),
    );
  });

  it('posts form-encoded cues and parses trans_result in order', async () => {
    const fetchMock = vi.fn(echoBody);
    vi.stubGlobal('fetch', fetchMock);
    const progress: number[] = [];
    expect(await translateWithBaidu(['Hello', 'World'], 'zh', (ratio) => progress.push(ratio))).toEqual([
      '译:Hello',
      '译:World',
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: URLSearchParams; headers: object }];
    expect(url).toBe(BAIDU_ENDPOINT);
    expect(init.headers).toEqual({ 'Content-Type': 'application/x-www-form-urlencoded' });
    expect(init.body.get('q')).toBe('Hello\nWorld');
    expect(init.body.get('to')).toBe('zh');
    expect(init.body.get('sign')).toBe(
      baiduSign('2026121000000001', 'Hello\nWorld', init.body.get('salt')!, 'test-secret'),
    );
    expect(progress).toEqual([1]);
  });
});

describe('baidu alignment and retry', () => {
  it('aligns only 1:1 rows with matching src and non-empty dst', () => {
    expect(alignBaidu({ error_code: '52000', trans_result: [{ src: ' A ', dst: ' 译 A ' }] }, ['A'])).toEqual([
      '译 A',
    ]);
    expect(alignBaidu(rows(['A', 'B']), ['A'])).toBeNull();
    expect(alignBaidu({ trans_result: [{ src: 'other', dst: '译' }] }, ['A'])).toBeNull();
    expect(alignBaidu({ trans_result: [{ src: 'A', dst: '  ' }] }, ['A'])).toBeNull();
    expect(() => alignBaidu({ error_code: '54001' }, ['A'])).toThrow('签名错误');
  });

  it('splits the batch until Baidu stops merging cues', async () => {
    const fetchMock = vi.fn((_url: unknown, init: { body: URLSearchParams }) => {
      const chunk = init.body.get('q')!.split('\n');
      return chunk.length > 1
        ? reply({ trans_result: [{ src: chunk.join('\n'), dst: '合并译文' }] })
        : reply(rows(chunk));
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await translateWithBaidu(['A', 'B', 'C'], 'en')).toEqual(['译:A', '译:B', '译:C']);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(3);
  });

  it('retries rate limits but fails fast on signature errors', async () => {
    const fetchMock = vi
      .fn(echoBody)
      .mockImplementationOnce(() => reply({ error_code: '54003', error_msg: 'Frequency control' }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await translateWithBaidu(['Hello'], 'zh')).toEqual(['译:Hello']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.stubGlobal('fetch', vi.fn(async () => reply({ error_code: '54001' })));
    await expect(translateWithBaidu(['Hello'], 'zh')).rejects.toThrow('ACV_BAIDU_TRANSLATE_SECRET');
  }, 10000);

  it('explains unsupported language directions and HTTP failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({ error_code: '58001' })));
    await expect(translateWithBaidu(['Hello'], 'tr')).rejects.toThrow('28 种常见语种');
    vi.stubGlobal('fetch', vi.fn(async () => reply(null, false, 403)));
    await expect(translateWithBaidu(['Hello'], 'zh')).rejects.toThrow('403');
  }, 10000);
});

describe('baidu batching, throttling and limits', () => {
  it('reports progress monotonically and keeps each q under 6000 bytes', async () => {
    const fetchMock = vi.fn(echoBody);
    vi.stubGlobal('fetch', fetchMock);
    const texts = Array.from({ length: 30 }, (_, i) => '字'.repeat(200) + i);
    const progress: number[] = [];
    expect(
      await translateWithBaidu(texts, 'zh', (ratio) => progress.push(ratio)),
    ).toEqual(texts.map((text) => '译:' + text));
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    for (const [, init] of fetchMock.mock.calls)
      expect(Buffer.byteLength((init as { body: URLSearchParams }).body.get('q')!, 'utf8')).toBeLessThanOrEqual(
        5000,
      );
    expect(progress.at(-1)).toBe(1);
    expect(progress.every((value, i) => i === 0 || value >= progress[i - 1])).toBe(true);
  }, 15000);

  it('spaces serial batches to respect the standard QPS=1', async () => {
    process.env.ACV_BAIDU_TRANSLATE_QPS = '1';
    vi.stubGlobal('fetch', vi.fn(echoBody));
    const texts = Array.from({ length: 26 }, (_, i) => 'L' + i);
    const start = Date.now();
    expect(await translateWithBaidu(texts, 'zh')).toEqual(texts.map((text) => '译:' + text));
    expect(Date.now() - start).toBeGreaterThanOrEqual(1000);
  }, 10000);

  it('rejects oversized requests and missing credentials before any network call', async () => {
    const fetchMock = vi.fn(echoBody);
    vi.stubGlobal('fetch', fetchMock);
    await expect(translateWithBaidu(Array(801).fill('A'), 'zh')).rejects.toThrow('800 段');
    await expect(translateWithBaidu(['x'.repeat(100001)], 'zh')).rejects.toThrow('100000');
    delete process.env.ACV_BAIDU_TRANSLATE_APPID;
    delete process.env.ACV_BAIDU_TRANSLATE_SECRET;
    await expect(translateWithBaidu(['Hello'], 'zh')).rejects.toThrow('ACV_BAIDU_TRANSLATE_APPID');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails within one overall deadline', async () => {
    const now = Date.now();
    let calls = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (calls++ === 0 ? now : now + 180001));
    vi.stubGlobal('fetch', vi.fn(echoBody));
    await expect(translateWithBaidu(['Hello'], 'zh')).rejects.toThrow('百度翻译超时');
  });
});

describe('baidu probe', () => {
  it('stays offline without credentials', async () => {
    delete process.env.ACV_BAIDU_TRANSLATE_APPID;
    delete process.env.ACV_BAIDU_TRANSLATE_SECRET;
    const fetchMock = vi.fn(echoBody);
    vi.stubGlobal('fetch', fetchMock);
    const status = await probeBaidu();
    expect(status.available).toBe(false);
    expect(status.reason).toContain('ACV_BAIDU_TRANSLATE_APPID');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries a cold-start timeout but fails fast on permanent API errors', async () => {
    const fetchMock = vi
      .fn(echoBody)
      .mockImplementationOnce(() => {
        throw new Error('The operation was aborted due to timeout');
      });
    vi.stubGlobal('fetch', fetchMock);
    expect((await probeBaidu()).available).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const permanent = vi.fn(async () => reply({ error_code: '54001' }));
    vi.stubGlobal('fetch', permanent);
    expect((await probeBaidu()).reason).toContain('签名错误');
    expect(permanent).toHaveBeenCalledTimes(1);
  }, 10000);

  it('probes with a tiny signed request and surfaces API error codes', async () => {
    const fetchMock = vi.fn(echoBody);
    vi.stubGlobal('fetch', fetchMock);
    const status = await probeBaidu();
    expect(status.available).toBe(true);
    expect(status.reason).toContain('QPS=100');
    expect((fetchMock.mock.calls[0][0] as string)).toBe(BAIDU_ENDPOINT);
    const init = fetchMock.mock.calls[0][1] as { body: URLSearchParams };
    expect(init.body.get('q')).toBe('Hello');
    expect(init.body.get('sign')).toBe(
      baiduSign('2026121000000001', 'Hello', init.body.get('salt')!, 'test-secret'),
    );
    vi.stubGlobal('fetch', vi.fn(async () => reply({ error_code: '54001' })));
    const bad = await probeBaidu();
    expect(bad.available).toBe(false);
    expect(bad.reason).toContain('签名错误');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect((await probeBaidu()).reason).toContain('无法连接百度翻译端点');
  });
});
