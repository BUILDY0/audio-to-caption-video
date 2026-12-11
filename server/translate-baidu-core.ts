import { randomUUID } from 'node:crypto';

/** Shared by the three Baidu text-translation backends: /vip/translate, /ait/aiTextTranslate, /vip/fieldtranslate. */
export const BATCH_SIZE = 25;
/** The APIs ask for q <= 6000 bytes; leave headroom for UTF-8 captions. */
export const BATCH_BYTES = 5000;
export const MAX_SEGMENTS = 800;
export const MAX_CHARS = 100000;
export const RETRIES = 6;
export const TIMEOUT = 30000;
/** Wall-clock cap shared by retries, splitting and QPS throttling. */
export const TOTAL_TIMEOUT = 180000;
export const DEADLINE =
  '百度翻译超时：请检查网络、ACV_BAIDU_TRANSLATE_QPS 及目标语种是否在标准版常见语种内';
export const MISALIGNED = '译文段数或原文对齐失败';

/** Same single-line rule as cleanTranslatedText() in translate.ts, without a circular import. */
export const clean = (text: string) =>
  text.replace(/\s*[\r\n]+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const salt = () => randomUUID().replace(/-/g, '');

export type RequestState = { interval: number; lastAt: number; deadline: number };
export type TranslatorRequest = (chunk: string[], state: RequestState) => Promise<string[] | null>;
export type AlignFn = (data: unknown, chunk: string[]) => string[] | null;
export type BaiduReply = {
  error_code?: unknown;
  error_msg?: unknown;
  trans_result?: { src?: unknown; dst?: unknown }[];
};

/** Permanent errors must fail fast instead of burning the retry budget and QPS quota. */
export class BaiduError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}
export const RETRYABLE_CODES = new Set(['52001', '52002', '54003', '54005', '59004']);
export const ERROR_HINTS: Record<string, string> = {
  '52001': '请求超时，请缩短单次请求文本或稍后重试',
  '52002': '系统错误，请稍后重试',
  '52003': '未授权用户，请检查 ACV_BAIDU_TRANSLATE_APPID 或是否已开通对应服务',
  '54000': '必填参数为空',
  '54001': '签名错误，请检查 ACV_BAIDU_TRANSLATE_SECRET',
  '54003': '访问频率受限：标准版 QPS=1，认证后可设 ACV_BAIDU_TRANSLATE_QPS 提速',
  '54004': '账户余额不足，请前往管理控制台充值',
  '54005': '长 query 请求频繁，请 3 秒后再试',
  '58000': '客户端 IP 非法，请检查开发者信息中填写的服务器 IP',
  '58001': '译文语言方向不支持：标准版仅开放 28 种常见语种，土耳其语/印尼语/乌克兰语等需尊享版',
  '58002': '服务当前已关闭，请前往管理控制台开启',
  '58003': '此 IP 已被封禁（同 IP 当日使用多个 APPID）',
  '90107': '认证未通过或未生效，请前往管理控制台查看认证进度',
  '20003': '请求内容存在安全风险',
};
export function baiduError(payload: BaiduReply, extraHints: Record<string, string> = {}) {
  const code = String(payload.error_code ?? '未知');
  const hint =
    extraHints[code] ??
    ERROR_HINTS[code] ??
    (typeof payload.error_msg === 'string' ? payload.error_msg : '请检查开发者信息与服务状态');
  return new BaiduError(`百度翻译返回 ${code}（${hint}）`, RETRYABLE_CODES.has(code));
}

/** Requires 1:1 rows whose src matches the original; mismatches trigger batch splitting. */
export function alignBaidu(
  data: unknown,
  chunk: string[],
  extraHints: Record<string, string> = {},
): string[] | null {
  const payload = (data ?? {}) as BaiduReply;
  if (payload.error_code != null && String(payload.error_code) !== '52000')
    throw baiduError(payload, extraHints);
  const rows = payload.trans_result;
  if (!Array.isArray(rows) || rows.length !== chunk.length) return null;
  const translated = rows.map((row) => (typeof row?.dst === 'string' ? clean(row.dst) : ''));
  const originals = rows.map((row) => (typeof row?.src === 'string' ? row.src : ''));
  if (originals.every((src, i) => src.trim() === chunk[i].trim()) && translated.every(Boolean))
    return translated;
  return null;
}

/** QPS=1 for the standard edition; serial batches are throttled accordingly. */
export async function waitForSlot(state: RequestState) {
  const wait = Math.max(0, state.lastAt + state.interval - Date.now());
  if (wait) {
    if (Date.now() + wait >= state.deadline) throw new BaiduError(DEADLINE);
    await sleep(wait);
  }
  state.lastAt = Date.now();
}

export async function fetchBaidu(
  endpoint: string,
  body: URLSearchParams | string,
  headers: Record<string, string>,
  timeout: number,
): Promise<unknown> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok)
    throw new BaiduError(
      `百度翻译 API 返回 ${response.status}：请检查网络与服务状态`,
      response.status === 429 || response.status >= 500,
    );
  return await response.json().catch(() => null);
}

/** One batch is at most 25 cues / 5000 UTF-8 bytes of q. */
export function makeBatches(texts: string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let bytes = 0;
  for (const text of texts) {
    const size = Buffer.byteLength(text + '\n', 'utf8');
    if (current.length && (current.length >= BATCH_SIZE || bytes + size > BATCH_BYTES)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(text);
    bytes += size;
  }
  if (current.length) batches.push(current);
  return batches;
}

export function checkLimits(texts: string[], missing: string) {
  if (missing) throw new BaiduError(missing);
  if (texts.length > MAX_SEGMENTS) throw new BaiduError(`单次最多翻译 ${MAX_SEGMENTS} 段字幕`);
  if (texts.reduce((sum, text) => sum + text.length, 0) > MAX_CHARS)
    throw new BaiduError(`单次翻译文本过长（上限 ${MAX_CHARS} 字符）`);
}

export function requestState(qps: number, maxQps: number): RequestState {
  const capped = Math.min(maxQps, Math.max(1, qps));
  return {
    interval: Math.ceil(1000 / capped) + 100,
    lastAt: 0,
    deadline: Date.now() + TOTAL_TIMEOUT,
  };
}

/** Adapter from an endpoint/body pair to the common request callback (throttle + timeout + alignment). */
export function requestWith(
  endpoint: string,
  headers: Record<string, string>,
  bodyFor: (chunk: string[]) => URLSearchParams | string,
  extraHints: Record<string, string> = {},
  align: AlignFn = (data, chunk) => alignBaidu(data, chunk, extraHints),
): TranslatorRequest {
  return async (chunk, state) => {
    await waitForSlot(state);
    const remaining = state.deadline - Date.now();
    if (remaining <= 0) throw new BaiduError(DEADLINE);
    const data = await fetchBaidu(endpoint, bodyFor(chunk), headers, Math.min(TIMEOUT, remaining));
    return align(data, chunk);
  };
}

/** Retry transient API errors with backoff; halve the batch when cues cannot be aligned. */
export async function translateChunk(
  chunk: string[],
  request: TranslatorRequest,
  state: RequestState,
  attempt = 0,
): Promise<string[]> {
  if (Date.now() >= state.deadline) throw new BaiduError(DEADLINE);
  let failure = MISALIGNED;
  try {
    const list = await request(chunk, state);
    if (list) return list;
  } catch (e) {
    if (e instanceof BaiduError && !e.retryable) throw e;
    failure = e instanceof Error ? e.message : String(e);
  }
  if (chunk.length > 1 && (failure === MISALIGNED || attempt >= 1)) {
    const half = Math.ceil(chunk.length / 2);
    const first = await translateChunk(chunk.slice(0, half), request, state);
    const second = await translateChunk(chunk.slice(half), request, state);
    return [...first, ...second];
  }
  if (attempt < RETRIES) {
    const wait = 500 * 2 ** attempt + Math.random() * 400;
    if (Date.now() + wait >= state.deadline) throw new BaiduError(DEADLINE);
    await sleep(wait);
    return translateChunk(chunk, request, state, attempt + 1);
  }
  throw new BaiduError(`百度翻译失败（${chunk.length} 段）：${failure}`);
}

export async function translateChunks(
  texts: string[],
  request: TranslatorRequest,
  state: RequestState,
  onProgress?: (ratio: number) => void,
): Promise<string[]> {
  const results: string[] = [];
  let done = 0;
  for (const batch of makeBatches(texts)) {
    results.push(...(await translateChunk(batch, request, state)));
    done += batch.length;
    onProgress?.(Math.min(1, done / texts.length));
  }
  return results;
}

/** One tiny request verifies the credentials, QPS tier and reply shape; cold-start races get one short retry. */
export async function probeWith(
  endpoint: string,
  headers: Record<string, string>,
  bodyFor: (chunk: string[]) => URLSearchParams | string,
  extraHints: Record<string, string>,
  missing: string,
  reason: string,
  align: AlignFn = (data, chunk) => alignBaidu(data, chunk, extraHints),
): Promise<{ available: boolean; reason: string }> {
  if (missing) return { available: false, reason: missing };
  const probe = ['Hello'];
  const failure = (e: unknown) => ({
    available: false,
    reason:
      e instanceof BaiduError
        ? e.message
        : '无法连接百度翻译端点，请检查网络' + (e instanceof Error ? '：' + e.message : ''),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const data = await fetchBaidu(endpoint, bodyFor(probe), headers, attempt === 0 ? 5000 : 3000);
      if (!align(data, probe))
        return { available: false, reason: '百度翻译返回非预期响应，请检查开发者信息与服务状态' };
      return { available: true, reason };
    } catch (e) {
      // Permanent API errors fail fast; network/timeout errors get one short retry.
      if (attempt === 1 || (e instanceof BaiduError && !e.retryable)) return failure(e);
      await sleep(300);
    }
  }
  return { available: false, reason: '百度翻译探测失败' };
}
