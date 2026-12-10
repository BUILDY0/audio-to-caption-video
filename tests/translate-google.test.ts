import {
  GOOGLE_FREE_ENDPOINT,
  GOOGLE_OFFICIAL_ENDPOINT,
  googleConfig,
  probeGoogle,
  translateWithGoogle,
} from '../server/translate-google';
import {
  googleLanguage,
  isTranslationBackend,
  translationBackends,
} from '../src/translation-languages';

const reply = (payload: unknown, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => payload,
});
/** Free endpoint shape: [[translatedText, original], ...] wrapped in the dt=t array. */
const freeSegments = (pairs: [string, string][]) => [pairs];
const queryOf = (url: string) => decodeURIComponent(url.split('&q=')[1] ?? '');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.ACV_GOOGLE_TRANSLATE_API_KEY;
});

describe('google backend metadata', () => {
  it('is a declared backend with Google-specific target codes', () => {
    expect(translationBackends.map((backend) => backend.id)).toContain('google');
    expect(isTranslationBackend('google')).toBe(true);
    expect(googleLanguage('zh')).toBe('zh-CN');
    expect(googleLanguage('pt')).toBe('pt-BR');
    expect(googleLanguage('ja')).toBe('ja');
    expect(googleConfig().apiKey).toBe('');
  });
});

describe('google free endpoint', () => {
  it('sends auto source, Google target and newline-joined cues', async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      reply(freeSegments([['你好', 'Hello'], ['世界', 'World']])),
    );
    vi.stubGlobal('fetch', fetchMock);
    const progress: number[] = [];
    expect(await translateWithGoogle(['Hello', 'World'], 'zh', (ratio) => progress.push(ratio))).toEqual([
      '你好',
      '世界',
    ]);
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain(GOOGLE_FREE_ENDPOINT);
    expect(url).toContain('client=dict-chrome-ex');
    expect(url).toContain('sl=auto');
    expect(url).toContain('tl=zh-CN');
    expect(queryOf(url)).toBe('Hello\nWorld');
    expect(progress).toEqual([1]);
  });

  it('splits the batch until Google stops merging cues', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const chunk = queryOf(url).split('\n');
      return chunk.length > 1
        ? reply(freeSegments([['合并译文', queryOf(url)]]))
        : reply(freeSegments([[`译:${chunk[0]}`, chunk[0]]]));
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await translateWithGoogle(['A', 'B', 'C'], 'en')).toEqual(['译:A', '译:B', '译:C']);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(3);
  });

  it('retries a rate-limited batch with backoff', async () => {
    const fetchMock = vi.fn(async () => reply(null, false, 429));
    fetchMock
      .mockImplementationOnce(async () => reply(null, false, 429))
      .mockImplementationOnce(async () => reply(freeSegments([['你好', 'Hello']])));
    vi.stubGlobal('fetch', fetchMock);
    expect(await translateWithGoogle(['Hello'], 'zh')).toEqual(['你好']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  }, 10000);

  it('reports progress monotonically over 25-cue batches', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const chunk = queryOf(url).split('\n');
      return reply(freeSegments(chunk.map((text) => [`译:${text}`, text] as [string, string])));
    });
    vi.stubGlobal('fetch', fetchMock);
    const texts = Array.from({ length: 60 }, (_, index) => 'L' + index);
    const progress: number[] = [];
    expect(await translateWithGoogle(texts, 'zh', (ratio) => progress.push(ratio))).toEqual(
      texts.map((text) => '译:' + text),
    );
    expect(fetchMock).toHaveBeenCalledTimes(3); // 25 / 25 / 10
    expect(progress).toEqual([25 / 60, 50 / 60, 1]);
  });
});

describe('google official v2 branch', () => {
  it('uses the key, sends repeated q parameters and parses translatedText', async () => {
    process.env.ACV_GOOGLE_TRANSLATE_API_KEY = 'test-key';
    const fetchMock = vi.fn(async (_url: string, _init?: { body?: URLSearchParams }) =>
      reply({
        data: {
          translations: [{ translatedText: ' 你好 ' }, { translatedText: '世界' }],
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(await translateWithGoogle(['Hello', 'World'], 'zh')).toEqual(['你好', '世界']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain(GOOGLE_OFFICIAL_ENDPOINT);
    expect(url).toContain('key=test-key');
    expect(init?.body?.getAll('q')).toEqual(['Hello', 'World']);
    expect(init?.body?.get('target')).toBe('zh-CN');
  });

  it('maps the chosen language to the official target code', async () => {
    process.env.ACV_GOOGLE_TRANSLATE_API_KEY = 'test-key';
    const fetchMock = vi.fn(async (_url: string, _init?: { body?: URLSearchParams }) =>
      reply({ data: { translations: [{ translatedText: '译文' }] } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(await translateWithGoogle(['A'], 'pt')).toEqual(['译文']);
    expect(fetchMock.mock.calls[0][1]?.body?.get('target')).toBe('pt-BR');
  });
});

describe('google request limits and probe', () => {
  it('rejects oversized requests before any network call', async () => {
    const fetchMock = vi.fn(async () => reply(freeSegments([])));
    vi.stubGlobal('fetch', fetchMock);
    await expect(translateWithGoogle(Array(801).fill('A'), 'zh')).rejects.toThrow('800 段');
    await expect(translateWithGoogle(['x'.repeat(100001)], 'zh')).rejects.toThrow('100000');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails within one overall deadline instead of retrying every split batch', async () => {
    const now = Date.now();
    let calls = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (calls++ === 0 ? now : now + 60001));
    const fetchMock = vi.fn(async () => reply(freeSegments([['你好', 'Hello']])));
    vi.stubGlobal('fetch', fetchMock);
    await expect(translateWithGoogle(['Hello'], 'zh')).rejects.toThrow('谷歌翻译超时');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('marks the free endpoint unavailable on 429 with an actionable reason', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(null, false, 429)));
    const status = await probeGoogle();
    expect(status.available).toBe(false);
    expect(status.reason).toContain('429');
    expect(status.reason).toContain('ACV_GOOGLE_TRANSLATE_API_KEY');
  });

  it('probes the official branch when a key is configured', async () => {
    process.env.ACV_GOOGLE_TRANSLATE_API_KEY = 'test-key';
    const fetchMock = vi.fn(async (_url: string) =>
      reply({ data: { translations: [{ translatedText: '你好' }] } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const status = await probeGoogle();
    expect(status.available).toBe(true);
    expect(status.reason).toContain('官方');
    expect(fetchMock.mock.calls[0][0]).toContain('key=test-key');
  });
});
