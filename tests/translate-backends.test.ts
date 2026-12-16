import { getTranslator, probeTranslators, translators } from '../server/translate';
import { DEEPL_USAGE_ENDPOINT, probeDeepLUsage } from '../server/translate-deepl';
import {
  buildLocalLlmMessages,
  localLlmConfig,
  parseLocalLlmTranslations,
  shouldNoThink,
  translateWithLocalLlm,
} from '../server/translate-local-llm';
import { isTranslationBackend, translationBackends } from '../src/translation-languages';

describe('translator registry', () => {
  it('registers every declared backend with a matching id', () => {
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
    expect(Object.keys(translators).sort()).toEqual(translationBackends.map((b) => b.id).sort());
    for (const backend of translationBackends)
      expect(getTranslator(backend.id).id).toBe(backend.id);
  });

  it('validates backend ids and rejects unknown ones', () => {
    expect(isTranslationBackend('deepl')).toBe(true);
    expect(isTranslationBackend('local-llm')).toBe(true);
    expect(isTranslationBackend('google')).toBe(true);
    expect(isTranslationBackend('baidu')).toBe(true);
    expect(isTranslationBackend('baidu-llm')).toBe(true);
    expect(isTranslationBackend('baidu-llm-nmt')).toBe(true);
    expect(isTranslationBackend('baidu-domain')).toBe(true);
    expect(isTranslationBackend('baidu-doc')).toBe(true);
    expect(isTranslationBackend('deepl-pro')).toBe(false);
    expect(() => getTranslator('unknown' as never)).toThrow('未知的翻译后端');
  });

  it('probes all backends independently', async () => {
    // Keep the online probes (and the local LLM probe) off the real network.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 429 })));
    const statuses = await probeTranslators();
    vi.unstubAllGlobals();
    expect(statuses.map((status) => status.id)).toEqual([
      'deepl',
      'local-llm',
      'google',
      'baidu',
      'baidu-llm',
      'baidu-llm-nmt',
      'baidu-domain',
      'baidu-doc',
    ]);
    for (const status of statuses) {
      expect(typeof status.available).toBe('boolean');
      expect(typeof status.reason).toBe('string');
    }
  });
});

describe('local LLM prompts and payloads', () => {
  it('puts target language, glossary and neighbouring cues in the prompt', () => {
    const messages = buildLocalLlmMessages(['A', 'B'], 'zh', {
      glossary: 'Whisper=Whisper',
      context: [{ source: 'Prev', translated: '前文' }],
    });
    expect(messages[0].content).toContain('简体中文');
    expect(messages[0].content).toContain('Whisper=Whisper');
    expect(messages[1].content).toContain('Prev → 前文');
    expect(messages[1].content).toContain('["A","B"]');
    expect(messages[1].content).toContain('只输出 JSON 数组');
    expect(messages[1].content.startsWith('/no_think')).toBe(false);
    expect(
      buildLocalLlmMessages(['A'], 'zh', { noThink: true })[1].content.startsWith('/no_think\n'),
    ).toBe(true);
  });

  it('parses bare arrays, fenced JSON and object wrappers', () => {
    expect(parseLocalLlmTranslations('["一","二"]', 2)).toEqual(['一', '二']);
    expect(parseLocalLlmTranslations('```json\n["一","二"]\n```', 2)).toEqual(['一', '二']);
    expect(parseLocalLlmTranslations('说明 {"translations":["一","二"]} 结束', 2)).toEqual([
      '一',
      '二',
    ]);
    expect(parseLocalLlmTranslations('{"translations":["一","二"]}', 2)).toEqual(['一', '二']);
  });

  it('rejects mismatched counts and malformed payloads before saving', () => {
    expect(() => parseLocalLlmTranslations('["一"]', 2)).toThrow('应为 2 段');
    expect(() => parseLocalLlmTranslations('不是 JSON', 2)).toThrow('可解析的 JSON');
    expect(() => parseLocalLlmTranslations('{"translations":[1,2]}', 2)).toThrow('字符串数组');
  });

  it('limits the no-think switch to thinking-enabled Qwen3 tags', () => {
    expect(shouldNoThink('qwen3:4b')).toBe(true);
    expect(shouldNoThink('qwen3:8b')).toBe(true);
    expect(shouldNoThink('qwen3:4b-instruct-2507-q4_K_M')).toBe(false);
    expect(shouldNoThink('llama3.2:3b')).toBe(false);
  });

  it('defaults to a local OpenAI-compatible endpoint', () => {
    const config = localLlmConfig();
    expect(config.url).toContain('127.0.0.1:11434');
    expect(config.model).toBe('qwen3:4b-instruct-2507-q4_K_M');
  });
});

describe('DeepL usage probe', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.ACV_DEEPL_API_KEY;
  });
  const reply = (payload: unknown, ok = true) => ({
    ok,
    status: ok ? 200 : 403,
    json: async () => payload,
  });

  it('reads the current billing period and treats the no-limit sentinel as null', async () => {
    process.env.ACV_DEEPL_API_KEY = 'test:fx';
    const fetchMock = vi.fn(async () => reply({ character_count: 180118, character_limit: 1250000 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await probeDeepLUsage()).toEqual({ used: 180118, limit: 1250000 });
    expect(fetchMock).toHaveBeenCalledWith(
      DEEPL_USAGE_ENDPOINT,
      expect.objectContaining({ headers: { Authorization: 'DeepL-Auth-Key test:fx' } }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ character_count: 1, character_limit: 1000000000000 })),
    );
    expect(await probeDeepLUsage()).toEqual({ used: 1, limit: null });
  });

  it('stays silent when the key is missing or usage is unavailable', async () => {
    expect(await probeDeepLUsage()).toBeNull();
    process.env.ACV_DEEPL_API_KEY = 'test:fx';
    vi.stubGlobal('fetch', vi.fn(async () => reply({}, false)));
    expect(await probeDeepLUsage()).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => reply({ character_count: 'bad' })));
    expect(await probeDeepLUsage()).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await probeDeepLUsage()).toBeNull();
  });

  it('exposes usage in the backend probe without changing the other backend', async () => {
    process.env.ACV_DEEPL_API_KEY = 'test:fx';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === DEEPL_USAGE_ENDPOINT
          ? reply({ character_count: 180118, character_limit: 1250000 })
          : reply({ data: [{ id: 'qwen3:4b-instruct-2507-q4_K_M' }] }),
      ),
    );
    const statuses = await probeTranslators();
    expect(statuses[0].usage).toEqual({ used: 180118, limit: 1250000 });
    expect(statuses[0].available).toBe(true);
    expect(statuses[1].usage).toBeUndefined();
    expect(statuses[1].available).toBe(true);
    expect(statuses[2].usage).toBeUndefined();
    expect(statuses[2].available).toBe(false);
    expect(statuses[3].usage).toBeUndefined();
    expect(statuses[3].reason).toContain('ACV_BAIDU_TRANSLATE_APPID');
    expect(statuses[4].usage).toBeUndefined();
    expect(statuses[5].usage).toBeUndefined();
  });
});

describe('local LLM dropped-cue retries', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.ACV_LOCAL_LLM_URL;
    delete process.env.ACV_LOCAL_LLM_MODEL;
  });
  const stub = (dropOnCall: number | 'always') => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body: string }) => {
        const body = JSON.parse(init.body);
        const content = body.messages[1].content as string;
        const chunk = JSON.parse(content.match(/\[[\s\S]*\]\s*$/)![0]) as string[];
        calls++;
        const list = chunk.map((text) => '译:' + text);
        if (dropOnCall === 'always' || calls === dropOnCall) list.pop();
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: JSON.stringify(list) } }] }),
          text: async () => '',
        };
      }),
    );
    return () => calls;
  };
  const stubReply = (reply: (chunk: string[], call: number) => unknown) => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body: string }) => {
        const body = JSON.parse(init.body);
        const content = body.messages[1].content as string;
        const chunk = JSON.parse(content.match(/\[[\s\S]*\]\s*$/)![0]) as string[];
        calls++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify(reply(chunk, calls)) } }],
          }),
          text: async () => '',
        };
      }),
    );
    return () => calls;
  };

  it('splits the batch and keeps the exact 1:1 order when a cue is dropped', async () => {
    process.env.ACV_LOCAL_LLM_URL = 'http://127.0.0.1:1/v1/chat/completions';
    process.env.ACV_LOCAL_LLM_MODEL = 'test-model';
    const calls = stub(1);
    const texts = Array.from({ length: 25 }, (_, index) => 'L' + index);
    expect(await translateWithLocalLlm(texts, 'zh')).toEqual(texts.map((text) => '译:' + text));
    expect(calls()).toBeGreaterThan(3);
  });

  it('splits down to a single cue when the model keeps merging neighbouring lines', async () => {
    process.env.ACV_LOCAL_LLM_URL = 'http://127.0.0.1:1/v1/chat/completions';
    process.env.ACV_LOCAL_LLM_MODEL = 'test-model';
    const calls = stubReply((chunk) =>
      chunk.length > 1 ? ['译:' + chunk.join(' ')] : chunk.map((text) => '译:' + text),
    );
    const texts = Array.from({ length: 12 }, (_, index) => 'L' + index);
    expect(await translateWithLocalLlm(texts, 'zh')).toEqual(texts.map((text) => '译:' + text));
    expect(calls()).toBeGreaterThan(12);
  });

  it('retries a single cue when the model returns an empty translation', async () => {
    process.env.ACV_LOCAL_LLM_URL = 'http://127.0.0.1:1/v1/chat/completions';
    process.env.ACV_LOCAL_LLM_MODEL = 'test-model';
    const calls = stubReply((chunk, call) =>
      call === 1 ? ['  '] : chunk.map((text) => '译:' + text),
    );
    expect(await translateWithLocalLlm(['A'], 'zh')).toEqual(['译:A']);
    expect(calls()).toBe(2);
  });

  it('reports a clear error when split retries still cannot align', async () => {
    process.env.ACV_LOCAL_LLM_URL = 'http://127.0.0.1:1/v1/chat/completions';
    process.env.ACV_LOCAL_LLM_MODEL = 'test-model';
    stub('always');
    await expect(translateWithLocalLlm(['A', 'B'], 'zh')).rejects.toThrow('拆批重译后仍不一致');
  });
});
