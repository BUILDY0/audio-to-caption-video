import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTranslator, probeTranslators, translators } from '../server/translate';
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
    expect(translationBackends.map((backend) => backend.id)).toEqual(['deepl', 'local-llm']);
    expect(Object.keys(translators).sort()).toEqual(translationBackends.map((b) => b.id).sort());
    for (const backend of translationBackends)
      expect(getTranslator(backend.id).id).toBe(backend.id);
  });

  it('validates backend ids and rejects unknown ones', () => {
    expect(isTranslationBackend('deepl')).toBe(true);
    expect(isTranslationBackend('local-llm')).toBe(true);
    expect(isTranslationBackend('deepl-pro')).toBe(false);
    expect(() => getTranslator('unknown' as never)).toThrow('未知的翻译后端');
  });

  it('probes both backends independently', async () => {
    const statuses = await probeTranslators();
    expect(statuses.map((status) => status.id)).toEqual(['deepl', 'local-llm']);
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

  it('splits the batch and keeps the exact 1:1 order when a cue is dropped', async () => {
    process.env.ACV_LOCAL_LLM_URL = 'http://127.0.0.1:1/v1/chat/completions';
    process.env.ACV_LOCAL_LLM_MODEL = 'test-model';
    const calls = stub(1);
    const texts = Array.from({ length: 25 }, (_, index) => 'L' + index);
    expect(await translateWithLocalLlm(texts, 'zh')).toEqual(texts.map((text) => '译:' + text));
    expect(calls()).toBeGreaterThan(3);
  });

  it('reports a clear error when split retries still cannot align', async () => {
    process.env.ACV_LOCAL_LLM_URL = 'http://127.0.0.1:1/v1/chat/completions';
    process.env.ACV_LOCAL_LLM_MODEL = 'test-model';
    stub('always');
    await expect(translateWithLocalLlm(['A', 'B'], 'zh')).rejects.toThrow('拆批重译后仍不一致');
  });
});
