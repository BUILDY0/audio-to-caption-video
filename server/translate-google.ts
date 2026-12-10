import { googleLanguage, type TranslationLanguage } from '../src/translation-languages';

/** The free endpoint is the unofficial one used by .cache/translate-captions.mjs. */
export const GOOGLE_FREE_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
export const GOOGLE_OFFICIAL_ENDPOINT = 'https://translation.googleapis.com/language/translate/v2';
const FREE_CLIENT = 'dict-chrome-ex';
const BATCH_SIZE = 25;
const BATCH_CHARS = 1600;
const MAX_SEGMENTS = 800;
const MAX_CHARS = 100000;
const RETRIES = 6;
const TIMEOUT = 30000;
/** Wall-clock cap for one translate() call: retries and batch splitting must not hang the request. */
const TOTAL_TIMEOUT = 60000;
const DEADLINE = '谷歌翻译超时：请检查网络或配置 ACV_GOOGLE_TRANSLATE_API_KEY 改用官方 API';
const MISALIGNED = '译文段数或原文对齐失败';

/** Same single-line rule as cleanTranslatedText() in translate.ts, without a circular import. */
const clean = (text: string) =>
  text.replace(/\s*[\r\n]+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function googleConfig() {
  return { apiKey: process.env.ACV_GOOGLE_TRANSLATE_API_KEY?.trim() || '' };
}

function freeUrl(chunk: string[], target: TranslationLanguage) {
  return (
    GOOGLE_FREE_ENDPOINT +
    `?client=${FREE_CLIENT}&sl=auto&tl=${encodeURIComponent(googleLanguage(target))}&dt=t&q=` +
    encodeURIComponent(chunk.join('\n'))
  );
}

function officialUrl(apiKey: string) {
  return GOOGLE_OFFICIAL_ENDPOINT + '?key=' + encodeURIComponent(apiKey);
}

function officialBody(chunk: string[], target: TranslationLanguage) {
  const body = new URLSearchParams({ target: googleLanguage(target), format: 'text' });
  for (const text of chunk) body.append('q', text);
  return body;
}

function googleError(status: number, official: boolean) {
  const suffix = status === 429 ? '（限流/配额）' : '';
  return official
    ? `谷歌官方翻译 API 返回 ${status}${suffix}：请检查 ACV_GOOGLE_TRANSLATE_API_KEY、Cloud Translation API 是否已启用及结算状态`
    : `谷歌免费端点返回 ${status}${suffix}：可配置 ACV_GOOGLE_TRANSLATE_API_KEY 改用官方 API`;
}

/** Official v2 echoes one translatedText per q; no source text to align against. */
function alignOfficial(data: unknown, chunk: string[]): string[] | null {
  const translations = (
    data as { data?: { translations?: { translatedText?: string }[] } } | null
  )?.data?.translations;
  if (!Array.isArray(translations) || translations.length !== chunk.length) return null;
  const list = translations.map((entry) => clean(entry?.translatedText ?? ''));
  return list.every(Boolean) ? list : null;
}

/** The free endpoint returns [translation, original] pairs; the originals prove the 1:1 order. */
function alignFree(data: unknown, chunk: string[]): string[] | null {
  const segments = Array.isArray(data) && Array.isArray(data[0]) ? (data[0] as unknown[]) : [];
  const part = (segment: unknown, index: number) =>
    Array.isArray(segment) && typeof segment[index] === 'string' ? (segment[index] as string) : '';
  const translated = segments.map((segment) => clean(part(segment, 0)));
  const originals = segments.map((segment) => part(segment, 1));
  if (
    segments.length === chunk.length &&
    originals.every((original, i) => original.replace(/\n$/, '').trim() === chunk[i].trim()) &&
    translated.every(Boolean)
  )
    return translated;
  // A single cue may be split into pieces; join them instead of dropping the cue.
  if (chunk.length === 1) {
    const joined = clean(translated.join(' '));
    return joined ? [joined] : null;
  }
  return null;
}

/** Returns null when the reply cannot be aligned 1:1; throws on HTTP/transport errors. */
async function requestTranslations(
  chunk: string[],
  target: TranslationLanguage,
  apiKey: string,
  deadline: number,
): Promise<string[] | null> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error(DEADLINE);
  const signal = AbortSignal.timeout(Math.min(TIMEOUT, remaining));
  const official = Boolean(apiKey);
  const response = official
    ? await fetch(officialUrl(apiKey), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: officialBody(chunk, target),
        signal,
      })
    : await fetch(freeUrl(chunk, target), { signal });
  if (!response.ok) throw new Error(googleError(response.status, official));
  const data: unknown = await response.json().catch(() => null);
  return official ? alignOfficial(data, chunk) : alignFree(data, chunk);
}

/** Misalignment means Google merged/dropped cues: halve the batch until it is 1:1 again. */
async function translateChunk(
  chunk: string[],
  target: TranslationLanguage,
  apiKey: string,
  deadline: number,
  attempt = 0,
): Promise<string[]> {
  if (Date.now() >= deadline) throw new Error(DEADLINE);
  let failure = MISALIGNED;
  try {
    const list = await requestTranslations(chunk, target, apiKey, deadline);
    if (list) return list;
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
  }
  if (chunk.length > 1 && (failure === MISALIGNED || attempt >= 1)) {
    const half = Math.ceil(chunk.length / 2);
    const first = await translateChunk(chunk.slice(0, half), target, apiKey, deadline);
    const second = await translateChunk(chunk.slice(half), target, apiKey, deadline);
    return [...first, ...second];
  }
  if (attempt < RETRIES) {
    const wait = 500 * 2 ** attempt + Math.random() * 400;
    if (Date.now() + wait >= deadline) throw new Error(DEADLINE);
    await sleep(wait);
    return translateChunk(chunk, target, apiKey, deadline, attempt + 1);
  }
  throw new Error(`谷歌翻译失败（${chunk.length} 段）：${failure}`);
}

/** One batch is at most 25 cues / 1600 chars, matching the proven .cache script. */
function makeBatches(texts: string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const text of texts) {
    if (current.length && (current.length >= BATCH_SIZE || chars + text.length + 1 > BATCH_CHARS)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(text);
    chars += text.length + 1;
  }
  if (current.length) batches.push(current);
  return batches;
}

export async function translateWithGoogle(
  texts: string[],
  target: TranslationLanguage,
  onProgress?: (ratio: number) => void,
): Promise<string[]> {
  const { apiKey } = googleConfig();
  if (!texts.length) return [];
  if (texts.length > MAX_SEGMENTS) throw new Error(`单次最多翻译 ${MAX_SEGMENTS} 段字幕`);
  if (texts.reduce((sum, text) => sum + text.length, 0) > MAX_CHARS)
    throw new Error(`单次翻译文本过长（上限 ${MAX_CHARS} 字符）`);
  const results: string[] = [];
  const deadline = Date.now() + TOTAL_TIMEOUT;
  let done = 0;
  for (const batch of makeBatches(texts)) {
    results.push(...(await translateChunk(batch, target, apiKey, deadline)));
    done += batch.length;
    onProgress?.(Math.min(1, done / texts.length));
  }
  return results;
}

/** Probes the branch that would actually be used; failures never disable other backends. */
export async function probeGoogle(): Promise<{ available: boolean; reason: string }> {
  const { apiKey } = googleConfig();
  const official = Boolean(apiKey);
  try {
    const probe = ['Hello'];
    const response = official
      ? await fetch(officialUrl(apiKey), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: officialBody(probe, 'zh'),
          signal: AbortSignal.timeout(5000),
        })
      : await fetch(freeUrl(probe, 'zh'), { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return { available: false, reason: googleError(response.status, official) };
    const data: unknown = await response.json().catch(() => null);
    const aligned = official ? alignOfficial(data, probe) : alignFree(data, probe);
    if (!aligned)
      return {
        available: false,
        reason: '谷歌翻译端点返回非预期响应，可配置 ACV_GOOGLE_TRANSLATE_API_KEY 改用官方 API',
      };
    return {
      available: true,
      reason: official
        ? '已配置 ACV_GOOGLE_TRANSLATE_API_KEY（官方 Cloud Translation v2，每月前 50 万字符免费）'
        : '使用非公开免费端点（无需配置，可能限流）；配置 ACV_GOOGLE_TRANSLATE_API_KEY 可改用官方 API',
    };
  } catch (e) {
    return {
      available: false,
      reason:
        '无法连接谷歌翻译端点，请检查网络或配置 ACV_GOOGLE_TRANSLATE_API_KEY 改用官方 API' +
        (e instanceof Error ? '：' + e.message : ''),
    };
  }
}
