import {
  translationLanguageLabel,
  type TranslationLanguage,
} from '../src/translation-languages';
// OpenAI-compatible local endpoint: Ollama, llama.cpp server, LM Studio, etc.
const DEFAULT_URL = 'http://127.0.0.1:11434/v1/chat/completions';
const DEFAULT_MODEL = 'qwen3:4b-instruct-2507-q4_K_M';
const BATCH_SIZE = 12;
const CONTEXT_LINES = 3;
// A 12-cue batch halves to 6 → 3 → 2 → 1, so retries must reach a single cue.
const MAX_SPLIT_DEPTH = Math.ceil(Math.log2(BATCH_SIZE)) + 1;
const SINGLE_CUE_ATTEMPTS = 3;
const MAX_SEGMENTS = 800;
const MAX_CHARS = 100000;

/** Only thinking-enabled Qwen3 tags benefit from the /no_think soft switch. */
export function shouldNoThink(model: string) {
  return (
    /qwen3/i.test(model) &&
    !/instruct/i.test(model) &&
    process.env.ACV_LOCAL_LLM_NO_THINK !== '0'
  );
}

export function localLlmConfig() {
  return {
    url: (process.env.ACV_LOCAL_LLM_URL?.trim() || DEFAULT_URL).replace(/\/+$/, ''),
    model: process.env.ACV_LOCAL_LLM_MODEL?.trim() || DEFAULT_MODEL,
    apiKey: process.env.ACV_LOCAL_LLM_API_KEY?.trim() || '',
    glossary: process.env.ACV_TRANSLATE_GLOSSARY?.trim() || '',
  };
}

type Message = { role: 'system' | 'user'; content: string };
type PromptOptions = {
  glossary?: string;
  context?: { source: string; translated: string }[];
  noThink?: boolean;
};
type RequestConfig = { url: string; model: string; apiKey: string };

/** The prompt carries neighbouring cues and an optional glossary so translation keeps context. */
export function buildLocalLlmMessages(
  chunk: string[],
  target: TranslationLanguage,
  options: PromptOptions = {},
): Message[] {
  const system = [
    `你是专业字幕翻译。把输入的字幕原文数组逐条翻译成${translationLanguageLabel(target)}。`,
    '要求：返回与输入等长、顺序一致的 JSON 字符串数组，如 ["译文1","译文2"]；',
    '不合并、不拆分、不增删条目；短句和重复句也要逐条对应；每条保持单行，适合字幕显示；',
    '语气自然口语化，保留数字、专有名词和原有含义，不要解释、不要加注释。',
    options.glossary ? '术语对照（优先遵守）：' + options.glossary : '',
  ]
    .filter(Boolean)
    .join('\n');
  const context = options.context?.length
    ? '前文（仅供理解语境，不要翻译）：\n' +
      options.context.map((c) => `${c.source} → ${c.translated}`).join('\n') +
      '\n\n'
    : '';
  return [
    { role: 'system', content: system },
    {
      role: 'user',
      // Qwen3's thinking mode is disabled by /no_think at the start of the user message;
      // the OpenAI-compatible /v1/chat/completions endpoint ignores the `think` parameter.
      content:
        (options.noThink ? '/no_think\n' : '') +
        context +
        `只输出 JSON 数组，不要代码块。待译字幕共 ${chunk.length} 条，译文也必须是 ${chunk.length} 条：\n` +
        JSON.stringify(chunk),
    },
  ];
}

/** Accepts bare arrays, fenced JSON and {"translations":[...]} wrappers. */
function parseTranslationArray(content: string): string[] {
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const candidate = /\{[\s\S]*\}/.exec(cleaned)?.[0] ?? /\[[\s\S]*\]/.exec(cleaned)?.[0];
    if (!candidate) throw new Error('本地 LLM 未返回可解析的 JSON 译文，已取消另存');
    try {
      parsed = JSON.parse(candidate);
    } catch {
      throw new Error('本地 LLM 未返回可解析的 JSON 译文，已取消另存');
    }
  }
  const list = Array.isArray(parsed)
    ? parsed
    : (parsed as { translations?: unknown } | null)?.translations;
  if (!Array.isArray(list) || list.some((item) => typeof item !== 'string'))
    throw new Error('本地 LLM 返回格式不是译文字符串数组，已取消另存');
  return list;
}

/** Kept for callers that want the strict 1:1 check; the provider retries before reaching this. */
export function parseLocalLlmTranslations(content: string, expected: number): string[] {
  const list = parseTranslationArray(content);
  if (list.length !== expected)
    throw new Error(`本地 LLM 返回 ${list.length} 段译文，应为 ${expected} 段，已取消另存`);
  return list;
}

async function requestTranslations(
  chunk: string[],
  target: TranslationLanguage,
  options: PromptOptions,
  config: RequestConfig,
): Promise<string[]> {
  const messages = buildLocalLlmMessages(chunk, target, options);
  let response: Response;
  try {
    response = await fetch(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {}),
      },
      body: JSON.stringify({ model: config.model, messages, temperature: 0.2, stream: false }),
      signal: AbortSignal.timeout(300000),
    });
  } catch (e) {
    throw new Error(
      '无法连接本地 LLM 端点 ' +
        config.url +
        '：请启动 Ollama / llama.cpp 服务，或用 ACV_LOCAL_LLM_URL 指定地址。' +
        (e instanceof Error ? ' ' + e.message : ''),
    );
  }
  if (!response.ok)
    throw new Error(
      `本地 LLM 请求失败（${response.status}）：` + (await response.text()).slice(0, 200),
    );
  const data = (await response.json().catch(() => null)) as
    | { choices?: { message?: { content?: string } }[]; error?: { message?: string } }
    | null;
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string')
    throw new Error(
      '本地 LLM 未返回译文，请用 ACV_LOCAL_LLM_MODEL 指定已拉取的模型' +
        (data?.error?.message ? '：' + data.error.message : ''),
    );
  return parseTranslationArray(content);
}

/** Whitespace-only translations would be rejected later by applyTranslations. */
const aligns = (list: string[], chunk: string[]) =>
  list.length === chunk.length && list.every((text) => text.trim().length > 0);

/** Small models merge or drop cues; retry, then split down to a single cue to keep the timeline. */
async function translateChunk(
  chunk: string[],
  target: TranslationLanguage,
  options: PromptOptions,
  config: RequestConfig,
  depth = 0,
): Promise<string[]> {
  const attempts = chunk.length === 1 ? SINGLE_CUE_ATTEMPTS : 1;
  let list: string[] = [];
  for (let attempt = 0; attempt < attempts; attempt++) {
    list = await requestTranslations(chunk, target, options, config);
    if (aligns(list, chunk)) return list;
  }
  if (chunk.length > 1 && depth < MAX_SPLIT_DEPTH) {
    const half = Math.ceil(chunk.length / 2);
    const firstChunk = chunk.slice(0, half);
    const first = await translateChunk(firstChunk, target, options, config, depth + 1);
    const context = [
      ...(options.context ?? []),
      ...firstChunk.map((source, i) => ({ source, translated: first[i] ?? '' })),
    ].slice(-CONTEXT_LINES);
    const second = await translateChunk(
      chunk.slice(half),
      target,
      { ...options, context },
      config,
      depth + 1,
    );
    return [...first, ...second];
  }
  throw new Error(
    `本地 LLM 返回 ${list.length} 段译文，应为 ${chunk.length} 段；拆批重译后仍不一致，已取消另存。可重试或改用 DeepL 后端。`,
  );
}

export async function translateWithLocalLlm(
  texts: string[],
  target: TranslationLanguage,
  onProgress?: (ratio: number) => void,
): Promise<string[]> {
  const { url, model, apiKey, glossary } = localLlmConfig();
  if (!texts.length) return [];
  if (texts.length > MAX_SEGMENTS) throw new Error(`单次最多翻译 ${MAX_SEGMENTS} 段字幕`);
  if (texts.reduce((sum, text) => sum + text.length, 0) > MAX_CHARS)
    throw new Error(`单次翻译文本过长（上限 ${MAX_CHARS} 字符）`);
  const config: RequestConfig = { url, model, apiKey };
  const noThink = shouldNoThink(model);
  const results: string[] = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const chunk = texts.slice(start, start + BATCH_SIZE);
    const contextStart = Math.max(0, start - CONTEXT_LINES);
    const context = texts
      .slice(contextStart, start)
      .map((source, i) => ({ source, translated: results[contextStart + i] ?? '' }));
    results.push(...(await translateChunk(chunk, target, { glossary, context, noThink }, config)));
    onProgress?.(Math.min(1, (start + chunk.length) / texts.length));
  }
  return results;
}

export async function probeLocalLlm() {
  const { url, model } = localLlmConfig();
  const modelsUrl = url.replace(/\/chat\/completions\/?$/, '/models');
  try {
    const response = await fetch(modelsUrl, { signal: AbortSignal.timeout(2500) });
    if (!response.ok) return { available: false, reason: `端点返回 ${response.status}（${modelsUrl}）` };
    const data = (await response.json().catch(() => null)) as { data?: { id?: string }[] } | null;
    const ids = (data?.data ?? []).map((entry) => entry?.id).filter(Boolean) as string[];
    if (!ids.length)
      return { available: false, reason: `端点在线但没有可用模型，请先拉取 ${model}` };
    return {
      available: true,
      reason: `已连接 ${url}；模型 ${model}${ids.includes(model) ? '（已安装）' : '（请确认已拉取该模型）'}`,
    };
  } catch (e) {
    return {
      available: false,
      reason: '未检测到本地 LLM 服务，请启动 Ollama / llama.cpp 或设置 ACV_LOCAL_LLM_URL' +
        (e instanceof Error ? '：' + e.message : ''),
    };
  }
}
