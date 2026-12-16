import { createHash } from 'node:crypto';
import { CAPTION_MERGE_NAME } from '../server/caption-merge';
import {
  BAIDU_DOMAIN_ENDPOINT,
  BAIDU_DOMAIN_MAX_QPS,
  BAIDU_DOMAINS,
  baiduDomainBody,
  baiduDomainConfig,
  baiduDomainSign,
  probeBaiduDomain,
  translateWithBaiduDomain,
} from '../server/translate-baidu-domain';
import {
  BAIDU_LLM_ENDPOINT,
  BAIDU_LLM_ERROR_HINTS,
  BAIDU_LLM_MAX_QPS,
  alignBaiduLlm,
  baiduLlmBody,
  baiduLlmConfig,
  baiduLlmHeaders,
  baiduLlmPayload,
  probeBaiduLlm,
  translateWithBaiduLlm,
} from '../server/translate-baidu-llm';
import { alignBaidu } from '../server/translate-baidu-core';
import { isTranslationBackend, translationBackends } from '../src/translation-languages';

const APPID = '2026121000000001';
const SECRET = 'test-secret';
const reply = (payload: unknown) => ({ ok: true, status: 200, json: async () => payload });
const rows = (chunk: string[]) => ({
  trans_result: chunk.map((src) => ({ src, dst: '译:' + src })),
});
const qOf = (body: URLSearchParams | string) =>
  typeof body === 'string' ? (JSON.parse(body) as { q: string }).q : body.get('q')!;
/** Echoes the newline-separated q back as perfectly aligned trans_result rows. */
const echo = (_url: unknown, init: { body: URLSearchParams | string }) =>
  reply(rows(qOf(init.body).split('\n')));

beforeEach(() => {
  process.env.ACV_BAIDU_TRANSLATE_APPID = APPID;
  process.env.ACV_BAIDU_TRANSLATE_SECRET = SECRET;
  process.env.ACV_BAIDU_TRANSLATE_API_KEY = 'test-api-key';
  process.env.ACV_BAIDU_TRANSLATE_QPS = '100';
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const name of [
    'ACV_BAIDU_TRANSLATE_APPID',
    'ACV_BAIDU_TRANSLATE_SECRET',
    'ACV_BAIDU_TRANSLATE_API_KEY',
    'ACV_BAIDU_TRANSLATE_QPS',
    'ACV_BAIDU_TRANSLATE_MODEL',
    'ACV_BAIDU_TRANSLATE_REFERENCE',
    'ACV_BAIDU_TRANSLATE_DOMAIN',
  ])
    delete process.env[name];
});

describe('baidu text translation backends', () => {
  it('declares independent llm/nmt/doc backends and accepts their SRT names', () => {
    expect(translationBackends.map((backend) => backend.id)).toEqual([
      'deepl',
      'local-llm',
      'google',
      'baidu',
      'baidu-llm',
      'baidu-llm-nmt',
      'baidu-domain',
      'baidu-doc',
    ]);
    expect(isTranslationBackend('baidu-llm')).toBe(true);
    expect(isTranslationBackend('baidu-llm-nmt')).toBe(true);
    expect(isTranslationBackend('baidu-domain')).toBe(true);
    expect(isTranslationBackend('baidu-doc')).toBe(true);
    expect(CAPTION_MERGE_NAME.test('a-captions-20261209-120000.zh.baidu-llm.srt')).toBe(true);
    expect(CAPTION_MERGE_NAME.test('a-captions-20261209-120000.zh.baidu-llm-nmt.srt')).toBe(true);
    expect(CAPTION_MERGE_NAME.test('a-captions-20261209-120000.zh.baidu-domain.srt')).toBe(true);
    expect(CAPTION_MERGE_NAME.test('a-captions-20261209-120000.zh.baidu-doc.srt')).toBe(true);
    expect(BAIDU_LLM_MAX_QPS).toBe(10);
    expect(BAIDU_DOMAIN_MAX_QPS).toBe(5);
  });
});

describe('大模型文本翻译 (API Key)', () => {
  it('defaults to nmt and signs only when the API Key is absent', () => {
    const config = baiduLlmConfig();
    expect(config).toEqual({
      appid: APPID,
      apiKey: 'test-api-key',
      secret: SECRET,
      model: 'nmt',
      reference: '',
      qps: 100,
    });
    expect(baiduLlmHeaders(config)).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-api-key',
    });
    const payload = baiduLlmPayload(['Hello', 'World'], 'ja', config, '123');
    expect(payload).toEqual({
      appid: APPID,
      q: 'Hello\nWorld',
      from: 'auto',
      to: 'jp',
      model_type: 'nmt',
    });
    expect(baiduLlmBody(['Hello', 'World'], 'ja', config, '123')).toBe(JSON.stringify(payload));

    delete process.env.ACV_BAIDU_TRANSLATE_API_KEY;
    const signConfig = baiduLlmConfig();
    expect(baiduLlmHeaders(signConfig)).toEqual({
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    const signed = baiduLlmPayload(['Hello'], 'zh', signConfig, '123');
    expect(signed.salt).toBe('123');
    expect(signed.sign).toBe(
      createHash('md5').update(APPID + 'Hello' + '123' + SECRET, 'utf8').digest('hex'),
    );
    expect(baiduLlmBody(['Hello'], 'zh', signConfig, '123')).toBeInstanceOf(URLSearchParams);
  });

  it('posts a JSON Bearer request and parses trans_result in order', async () => {
    const fetchMock = vi.fn(echo);
    vi.stubGlobal('fetch', fetchMock);
    const progress: number[] = [];
    expect(await translateWithBaiduLlm(['Hello', 'World'], 'zh', (r) => progress.push(r))).toEqual([
      '译:Hello',
      '译:World',
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      { body: string; headers: Record<string, string> },
    ];
    expect(url).toBe(BAIDU_LLM_ENDPOINT);
    expect(init.headers.Authorization).toBe('Bearer test-api-key');
    const body = JSON.parse(init.body);
    expect(body.q).toBe('Hello\nWorld');
    expect(body.model_type).toBe('nmt');
    expect(body.to).toBe('zh');
    expect(body.from).toBe('auto');
    expect(body.sign).toBeUndefined();
    expect(progress).toEqual([1]);
  });

  it('takes the model from the backend argument, never from an env var', async () => {
    process.env.ACV_BAIDU_TRANSLATE_MODEL = 'llm';
    process.env.ACV_BAIDU_TRANSLATE_REFERENCE = '采用意译';
    const fetchMock = vi.fn(echo);
    vi.stubGlobal('fetch', fetchMock);
    expect(await translateWithBaiduLlm(['Hello'], 'zh', undefined, 'nmt')).toEqual(['译:Hello']);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject({
      model_type: 'nmt',
      reference: '采用意译',
    });
    expect(await translateWithBaiduLlm(['Hello'], 'zh', undefined, 'llm')).toEqual(['译:Hello']);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toMatchObject({
      model_type: 'llm',
    });
    process.env.ACV_BAIDU_TRANSLATE_REFERENCE = 'x'.repeat(501);
    await expect(translateWithBaiduLlm(['Hello'], 'zh', undefined, 'llm')).rejects.toThrow(
      '500 字符',
    );
  });

  it('merges rows the llm model split at punctuation without reordering cues', () => {
    const chunk = ['Oh, I had no idea.', 'And then...', 'The third one is Indiana Jones.'];
    const data = {
      trans_result: [
        { src: 'Oh, I had no idea.', dst: '哦，我完全不知道。' },
        { src: 'And then.', dst: '然后。' },
        { src: '..', dst: '..' },
        { src: 'The third one is Indiana Jones.', dst: '第三部是《印第安纳琼斯》。' },
      ],
    };
    expect(alignBaiduLlm(data, chunk)).toEqual([
      '哦，我完全不知道。',
      '然后。..',
      '第三部是《印第安纳琼斯》。',
    ]);
    expect(
      alignBaiduLlm(
        { trans_result: [...data.trans_result, { src: 'extra', dst: '多余' }] },
        chunk,
      ),
    ).toBeNull();
    expect(
      alignBaiduLlm(
        {
          trans_result: [
            { src: 'other', dst: '别的' },
            { src: '..', dst: '..' },
            { src: chunk[2], dst: '第三部' },
          ],
        },
        chunk,
      ),
    ).toBeNull();
  });

  it('merges split rows whose middle row keeps the original leading space', () => {
    const chunk = ["Yeah. Cool food. It's like..."];
    const data = {
      trans_result: [
        { src: 'Yeah.', dst: '是啊。' },
        { src: " Cool food. It's like.", dst: ' 很酷的食物。就像。' },
        { src: '..', dst: '..' },
      ],
    };
    expect(alignBaiduLlm(data, chunk)).toEqual(['是啊。 很酷的食物。就像。..']);
  });

  it('keeps a full batch when one cue splits into rows with leading spaces', async () => {
    const texts = Array.from({ length: 25 }, (_, i) => 'Line ' + i + '.');
    texts[3] = "Yeah. Cool food. It's like...";
    const fetchMock = vi.fn((_url: unknown, init: { body: URLSearchParams | string }) => {
      const result = [];
      for (const text of qOf(init.body).split('\n')) {
        if (text === texts[3])
          result.push(
            { src: 'Yeah.', dst: '是啊。' },
            { src: " Cool food. It's like.", dst: ' 很酷的食物。就像。' },
            { src: '..', dst: '..' },
          );
        else result.push({ src: text, dst: '译:' + text });
      }
      return reply({ trans_result: result });
    });
    vi.stubGlobal('fetch', fetchMock);
    const translated = await translateWithBaiduLlm(texts, 'zh');
    expect(translated).toHaveLength(25);
    expect(translated[3]).toBe('是啊。 很酷的食物。就像。..');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a full batch when llm returns one extra split row', async () => {
    const texts = Array.from({ length: 25 }, (_, i) => 'Line ' + i + '.');
    const fetchMock = vi.fn((_url: unknown, init: { body: URLSearchParams | string }) => {
      const chunk = qOf(init.body).split('\n');
      const result = [];
      for (const text of chunk) {
        if (text === 'Line 3.')
          result.push({ src: 'Line 3', dst: '译3' }, { src: '.', dst: '。' });
        else result.push({ src: text, dst: '译:' + text });
      }
      return reply({ trans_result: result });
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await translateWithBaiduLlm(texts, 'zh')).toHaveLength(25);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('explains LLM-only error codes', () => {
    expect(() => alignBaidu({ error_code: '59004' }, ['A'], BAIDU_LLM_ERROR_HINTS)).toThrow(
      'QPS 超限',
    );
    expect(() => alignBaidu({ error_code: '58004' }, ['A'], BAIDU_LLM_ERROR_HINTS)).toThrow(
      '大模型文本翻译只支持 llm 或 nmt',
    );
    expect(() => alignBaidu({ error_code: '54001' }, ['A'], BAIDU_LLM_ERROR_HINTS)).toThrow(
      'token 错误',
    );
  });

  it('probes with a tiny Bearer request and stays offline without credentials', async () => {
    const fetchMock = vi.fn(echo);
    vi.stubGlobal('fetch', fetchMock);
    const status = await probeBaiduLlm();
    expect(status.available).toBe(true);
    expect(status.reason).toContain('nmt');
    expect(status.reason).toContain('100 万');
    expect((await probeBaiduLlm('llm')).reason).toContain('llm');
    expect((fetchMock.mock.calls[0][0] as string)).toBe(BAIDU_LLM_ENDPOINT);
    expect(qOf(fetchMock.mock.calls[0][1].body)).toBe('Hello');
    vi.stubGlobal('fetch', vi.fn(async () => reply({ error_code: '54001' })));
    expect((await probeBaiduLlm()).reason).toContain('token 错误');
    delete process.env.ACV_BAIDU_TRANSLATE_APPID;
    delete process.env.ACV_BAIDU_TRANSLATE_API_KEY;
    const offline = vi.fn(echo);
    vi.stubGlobal('fetch', offline);
    expect((await probeBaiduLlm()).reason).toContain('ACV_BAIDU_TRANSLATE_APPID');
    expect(offline).not.toHaveBeenCalled();
  });
});

describe('领域文本翻译 (domain sign)', () => {
  it('signs appid+q+salt+domain+密钥 and maps the target code', () => {
    const config = baiduDomainConfig();
    expect(config.domain).toBe('news');
    expect(BAIDU_DOMAINS).toHaveLength(11);
    expect(BAIDU_DOMAINS).toContain('senimed');
    const body = baiduDomainBody(['Hello', 'World'], 'en', config, '123');
    expect(body.get('q')).toBe('Hello\nWorld');
    expect(body.get('from')).toBe('auto');
    expect(body.get('to')).toBe('en');
    expect(body.get('domain')).toBe('news');
    expect(body.get('sign')).toBe(baiduDomainSign(APPID, 'Hello\nWorld', '123', 'news', SECRET));
    expect(body.get('sign')).toBe(
      createHash('md5').update(APPID + 'Hello\nWorld' + '123' + 'news' + SECRET, 'utf8').digest('hex'),
    );
  });

  it('posts form-encoded cues and parses trans_result in order', async () => {
    const fetchMock = vi.fn(echo);
    vi.stubGlobal('fetch', fetchMock);
    const progress: number[] = [];
    expect(await translateWithBaiduDomain(['Hello'], 'zh', (r) => progress.push(r))).toEqual([
      '译:Hello',
    ]);
    expect((fetchMock.mock.calls[0][0] as string)).toBe(BAIDU_DOMAIN_ENDPOINT);
    expect((fetchMock.mock.calls[0][1].body as URLSearchParams).get('domain')).toBe('news');
    expect(progress).toEqual([1]);
  });

  it('rejects unsupported target languages and domain names', async () => {
    const fetchMock = vi.fn(echo);
    vi.stubGlobal('fetch', fetchMock);
    await expect(translateWithBaiduDomain(['Hello'], 'ja')).rejects.toThrow('中文 / 英语');
    process.env.ACV_BAIDU_TRANSLATE_DOMAIN = 'medicine';
    await expect(translateWithBaiduDomain(['Hello'], 'zh')).rejects.toThrow(
      'ACV_BAIDU_TRANSLATE_DOMAIN',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('probes with a tiny domain request and stays offline without credentials', async () => {
    const fetchMock = vi.fn(echo);
    vi.stubGlobal('fetch', fetchMock);
    const status = await probeBaiduDomain();
    expect(status.available).toBe(true);
    expect(status.reason).toContain('news');
    expect(status.reason).toContain('50 万');
    expect(qOf(fetchMock.mock.calls[0][1].body)).toBe('Hello');
    delete process.env.ACV_BAIDU_TRANSLATE_APPID;
    delete process.env.ACV_BAIDU_TRANSLATE_SECRET;
    const offline = vi.fn(echo);
    vi.stubGlobal('fetch', offline);
    expect((await probeBaiduDomain()).reason).toContain('ACV_BAIDU_TRANSLATE_APPID');
    expect(offline).not.toHaveBeenCalled();
  });
});
