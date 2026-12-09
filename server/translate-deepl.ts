import {
  deeplLanguage,
  type TranslationLanguage,
  type TranslationUsage,
} from '../src/translation-languages';
// Free-plan keys (ending in :fx) must use api-free.deepl.com; paid keys use api.deepl.com.
export const DEEPL_ENDPOINT = 'https://api-free.deepl.com/v2/translate';
export const DEEPL_USAGE_ENDPOINT = 'https://api-free.deepl.com/v2/usage';
const NO_COST_LIMIT = 1000000000000;
const BATCH_SIZE = 50; // DeepL accepts at most 50 text parameters per request.
const MAX_SEGMENTS = 800;
const MAX_CHARS = 100000;

function deeplError(status: number, message?: string) {
  const detail = message ? '：' + message : '';
  if (status === 403) return 'DeepL 拒绝请求（403）：请检查 API key 与免费计划端点是否匹配' + detail;
  if (status === 456) return 'DeepL 免费额度已用尽（456），请更换 key 或升级计划' + detail;
  if (status === 429) return 'DeepL 请求过于频繁（429），请稍后重试' + detail;
  return `DeepL 翻译失败（${status}）` + detail;
}

/** GET /v2/usage reports the current billing period; failures must never disable a backend probe. */
export async function probeDeepLUsage(): Promise<TranslationUsage | null> {
  const key = process.env.ACV_DEEPL_API_KEY?.trim();
  if (!key) return null;
  try {
    const response = await fetch(DEEPL_USAGE_ENDPOINT, {
      headers: { Authorization: 'DeepL-Auth-Key ' + key },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      character_count?: number;
      character_limit?: number;
    };
    if (typeof data.character_count !== 'number' || typeof data.character_limit !== 'number')
      return null;
    return {
      used: data.character_count,
      limit: data.character_limit >= NO_COST_LIMIT ? null : data.character_limit,
    };
  } catch {
    return null;
  }
}

/** Batch translation: DeepL returns one translation per `text` parameter, in the same order. */
export async function translateWithDeepL(
  texts: string[],
  target: TranslationLanguage,
  onProgress?: (ratio: number) => void,
): Promise<string[]> {
  const key = process.env.ACV_DEEPL_API_KEY?.trim();
  if (!key)
    throw new Error('未配置 ACV_DEEPL_API_KEY：请在项目根目录 .env.local 写入 DeepL API key 后重启服务');
  if (!texts.length) return [];
  if (texts.length > MAX_SEGMENTS) throw new Error(`单次最多翻译 ${MAX_SEGMENTS} 段字幕`);
  if (texts.reduce((sum, text) => sum + text.length, 0) > MAX_CHARS)
    throw new Error(`单次翻译文本过长（上限 ${MAX_CHARS} 字符）`);
  const results: string[] = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const chunk = texts.slice(start, start + BATCH_SIZE);
    const body = new URLSearchParams({ target_lang: deeplLanguage(target) });
    for (const text of chunk) body.append('text', text);
    const response = await fetch(DEEPL_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: 'DeepL-Auth-Key ' + key,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: AbortSignal.timeout(120000),
    });
    const data = (await response.json().catch(() => null)) as
      | { translations?: { text: string }[]; message?: string }
      | null;
    if (!response.ok) throw new Error(deeplError(response.status, data?.message));
    const part = data?.translations?.map((entry) => entry.text) ?? [];
    if (part.length !== chunk.length) throw new Error('DeepL 返回译文段数不匹配，已取消另存');
    results.push(...part);
    onProgress?.(Math.min(1, (start + chunk.length) / texts.length));
  }
  return results;
}
