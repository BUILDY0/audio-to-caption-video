import { createHmac } from 'node:crypto';
import {
  BAIDU_DOC_BASE,
  BAIDU_DOC_FORMATS,
  baiduDocConfig,
  baiduDocError,
  baiduDocFormatOf,
  baiduDocHeaders,
  baiduDocOutputFormat,
  baiduDocPayload,
  docInputOf,
  isBaiduDocTextFile,
  pollDocTranslation,
  probeBaiduDoc,
  submitDocTranslation,
  translateDocument,
  translateWithBaiduDoc,
} from '../server/translate-baidu-doc';

const APPID = '2026121000000001';
const SECRET = 'test-doc-secret';
const jsonReply = (payload: unknown) => ({ ok: true, status: 200, json: async () => payload });
const fileReply = (text: string) => ({
  ok: true,
  status: 200,
  arrayBuffer: async () => new TextEncoder().encode(text).buffer,
});
const mockDocApi = (translated: string) =>
  vi.fn(async (url: string, _init?: { body?: string }) => {
    if (url.includes('/createjob/trans')) return jsonReply({ code: 0, data: { requestId: '42' } });
    if (url.includes('/query/trans'))
      return jsonReply({ code: 0, data: { status: 1, fileSrcUrl: 'https://example.test/out.txt' } });
    if (url.includes('/createjob/quote')) return jsonReply({ code: 0, data: { fileId: 'file-id' } });
    return fileReply(translated);
  });

beforeEach(() => {
  process.env.ACV_BAIDU_TRANSLATE_APPID = APPID;
  process.env.ACV_BAIDU_TRANSLATE_API_KEY = 'test-doc-key';
  process.env.ACV_BAIDU_DOC_POLL_INTERVAL = '200';
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const name of [
    'ACV_BAIDU_TRANSLATE_APPID',
    'ACV_BAIDU_TRANSLATE_API_KEY',
    'ACV_BAIDU_TRANSLATE_SECRET',
    'ACV_BAIDU_DOC_MODEL_TYPE',
    'ACV_BAIDU_DOC_POLL_INTERVAL',
    'ACV_BAIDU_DOC_REFERENCE',
  ])
    delete process.env[name];
});

describe('文档翻译独立入参', () => {
  it('shares the account credentials but keeps its own model/poll/reference', () => {
    process.env.ACV_BAIDU_TRANSLATE_MODEL = 'nmt';
    const config = baiduDocConfig();
    expect(config).toEqual({
      appid: APPID,
      apiKey: 'test-doc-key',
      secret: '',
      modelType: 'llm',
      pollIntervalMs: 200,
      reference: '',
    });
    expect(process.env.ACV_BAIDU_DOC_APPID).toBeUndefined();
    expect(process.env.ACV_BAIDU_DOC_API_KEY).toBeUndefined();
    delete process.env.ACV_BAIDU_TRANSLATE_MODEL;
  });

  it('defaults to llm and honours the independent model/poll/reference settings', () => {
    process.env.ACV_BAIDU_DOC_MODEL_TYPE = 'nmt';
    process.env.ACV_BAIDU_DOC_POLL_INTERVAL = '10000';
    process.env.ACV_BAIDU_DOC_REFERENCE = '采用意译';
    expect(baiduDocConfig()).toMatchObject({
      modelType: 'nmt',
      pollIntervalMs: 10000,
      reference: '采用意译',
    });
    process.env.ACV_BAIDU_DOC_POLL_INTERVAL = '1';
    expect(baiduDocConfig().pollIntervalMs).toBe(1000);
  });

  it('uses Bearer auth, or HMAC-SHA256 sign when the API Key is absent', () => {
    const config = baiduDocConfig();
    expect(baiduDocHeaders(config, '{"a":1}')).toEqual({
      'Content-type': 'application/json',
      'X-Appid': APPID,
      Authorization: 'Bearer test-doc-key',
    });
    delete process.env.ACV_BAIDU_TRANSLATE_API_KEY;
    process.env.ACV_BAIDU_TRANSLATE_SECRET = SECRET;
    const signed = baiduDocConfig();
    expect(baiduDocHeaders(signed, '{"a":1}', 1700000000)).toEqual({
      'Content-type': 'application/json',
      'X-Appid': APPID,
      'X-Timestamp': '1700000000',
      'X-Sign': createHmac('sha256', SECRET)
        .update(APPID + '1700000000' + '{"a":1}', 'utf8')
        .digest('base64'),
    });
  });

  it('builds the document payload with its own modelType and single-language output', () => {
    const input = { content: 'SGVsbG8=', format: 'txt' as const, filename: 'captions.txt' };
    const payload = baiduDocPayload(input, 'ja', baiduDocConfig()) as Record<string, unknown>;
    expect(payload).toMatchObject({
      from: 'auto',
      to: 'jp',
      input: { ...input, modelType: 'llm' },
      output: { format: 'txt', mode: 1 },
    });
    expect(JSON.stringify(payload)).not.toContain('model_type');
  });

  it('recognises exactly the officially supported document formats', () => {
    expect(BAIDU_DOC_FORMATS).toHaveLength(11);
    expect(baiduDocFormatOf('a.TXT')).toBe('txt');
    expect(baiduDocFormatOf('a.docx')).toBe('docx');
    expect(baiduDocFormatOf('a.srt')).toBeNull();
    expect(isBaiduDocTextFile('a.txt')).toBe(true);
    expect(isBaiduDocTextFile('a.pdf')).toBe(false);
    expect(baiduDocOutputFormat('pdf')).toBe('docx');
    expect(baiduDocOutputFormat('ppt')).toBe('pptx');
    expect(() => docInputOf('a.srt', Buffer.from('x'))).toThrow('不支持的文档格式');
    expect(docInputOf('a.txt', Buffer.from('Hello')).content).toBe('SGVsbG8=');
  });

  it('explains balance and format errors', () => {
    expect(baiduDocError({ code: 20002, msg: 'Please recharge' }).message).toContain('余额不足');
    expect(baiduDocError({ code: 20102 }).message).toContain('文档类型不正确');
  });
});

describe('文档翻译异步链路', () => {
  it('submits, polls and downloads without reusing the text translation endpoint', async () => {
    const fetchMock = mockDocApi('ok');
    vi.stubGlobal('fetch', fetchMock);
    const config = baiduDocConfig();
    const id = await submitDocTranslation(
      { content: 'SGVsbG8=', format: 'txt', filename: 'a.txt' },
      'zh',
      config,
    );
    expect(id).toBe('42');
    const url = await pollDocTranslation(id, config);
    expect(url).toBe('https://example.test/out.txt');
    expect(fetchMock.mock.calls.map(([u]) => u)).toEqual([
      BAIDU_DOC_BASE + '/createjob/trans',
      BAIDU_DOC_BASE + '/query/trans',
    ]);
  });

  it('keeps one translated line per caption and rejects misaligned output', async () => {
    const fetchMock = mockDocApi('\uFEFF你好\r\n早上好\n');
    vi.stubGlobal('fetch', fetchMock);
    expect(await translateWithBaiduDoc(['Hello', 'Good morning'], 'zh')).toEqual([
      '你好',
      '早上好',
    ]);
    const submit = fetchMock.mock.calls[0][1]!;
    expect(JSON.parse(submit.body!).input.content).toBe(
      Buffer.from('Hello\nGood morning\n', 'utf8').toString('base64'),
    );
    vi.stubGlobal('fetch', mockDocApi('只有一行'));
    await expect(translateWithBaiduDoc(['Hello', 'Good morning'], 'zh')).rejects.toThrow(
      '不一致，已取消另存',
    );
    // 译文里多出的空行会被忽略，行数不齐仍然拒绝另存。
    vi.stubGlobal('fetch', mockDocApi('\n空白\n'));
    await expect(translateWithBaiduDoc(['Hello', 'Good morning'], 'zh')).rejects.toThrow('不一致');
  });

  it('reports translation failures returned by the query endpoint', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonReply({ code: 0, data: { status: 2, reason: '解析失败' } })),
    );
    await expect(pollDocTranslation('42', baiduDocConfig())).rejects.toThrow('解析失败');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonReply({ code: 20101, msg: 'expired' })),
    );
    await expect(pollDocTranslation('42', baiduDocConfig())).rejects.toThrow('20101');
  });

  it('returns non-text documents untouched for local download', async () => {
    vi.stubGlobal('fetch', mockDocApi('PDF-BYTES'));
    const result = await translateDocument('lesson.pdf', Buffer.from('input-bytes'), 'zh');
    expect(result.format).toBe('docx');
    expect(result.buffer.toString('utf8')).toBe('PDF-BYTES');
    expect(result.filename).toBe('lesson.pdf');
  });

  it('probes through the free quote endpoint and stays offline without credentials', async () => {
    const fetchMock = mockDocApi('');
    vi.stubGlobal('fetch', fetchMock);
    const status = await probeBaiduDoc();
    expect(status.available).toBe(true);
    expect(status.reason).toContain('ACV_BAIDU_TRANSLATE_API_KEY');
    expect(status.reason).toContain('llm');
    expect(fetchMock.mock.calls[0][0]).toBe(BAIDU_DOC_BASE + '/createjob/quote');
    delete process.env.ACV_BAIDU_TRANSLATE_APPID;
    const offline = mockDocApi('');
    vi.stubGlobal('fetch', offline);
    expect((await probeBaiduDoc()).reason).toContain('ACV_BAIDU_TRANSLATE_APPID');
    expect(offline).not.toHaveBeenCalled();
  });
});
