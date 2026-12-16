import { baiduLanguage, type TranslationLanguage } from '../src/translation-languages';
import { baiduSign } from './translate-baidu';
import {
  alignBaidu,
  BaiduError,
  checkLimits,
  clean,
  probeWith,
  requestState,
  requestWith,
  salt,
  translateChunks,
  type BaiduReply,
} from './translate-baidu-core';

/** 大模型文本翻译 API: https://fanyi-api.baidu.com/doc/21 */
export const BAIDU_LLM_ENDPOINT = 'https://fanyi-api.baidu.com/ait/api/aiTextTranslate';
/** doc/31: the LLM text translation interface is capped at 10 QPS for every edition. */
export const BAIDU_LLM_MAX_QPS = 10;
const MISSING_CONFIG =
  '未配置 ACV_BAIDU_TRANSLATE_APPID，或 ACV_BAIDU_TRANSLATE_API_KEY / ACV_BAIDU_TRANSLATE_SECRET（二选一），请在 .env.local 中设置后重启服务';
export const BAIDU_LLM_ERROR_HINTS: Record<string, string> = {
  '54001': '签名错误或 token 错误，请检查 ACV_BAIDU_TRANSLATE_API_KEY / ACV_BAIDU_TRANSLATE_SECRET',
  '58004': '模型参数错误，大模型文本翻译只支持 llm 或 nmt',
  '59002': '翻译指令过长，ACV_BAIDU_TRANSLATE_REFERENCE 上限 500 字符',
  '59003': '请求文本过长，q 上限 6000 字符',
  '59004': 'QPS 超限：大模型文本翻译接口上限 10，请降低 ACV_BAIDU_TRANSLATE_QPS',
  '59005': 'tag_handling 参数非法',
  '59006': '标签解析失败',
  '59007': 'ignore_tags 长度超限',
};

export type BaiduLlmModel = 'llm' | 'nmt';
export type BaiduLlmConfig = {
  appid: string;
  apiKey: string;
  secret: string;
  model: BaiduLlmModel;
  reference: string;
  qps: number;
};

/** The model is chosen by the selected backend, never by an env var. `nmt` keeps the monthly 100万免费字符; `llm` spends the one-off 100万测试额度. */
export function baiduLlmConfig(model: BaiduLlmModel = 'nmt'): BaiduLlmConfig {
  const qps = Number(process.env.ACV_BAIDU_TRANSLATE_QPS);
  return {
    appid: process.env.ACV_BAIDU_TRANSLATE_APPID?.trim() || '',
    apiKey: process.env.ACV_BAIDU_TRANSLATE_API_KEY?.trim() || '',
    secret: process.env.ACV_BAIDU_TRANSLATE_SECRET?.trim() || '',
    model,
    reference: process.env.ACV_BAIDU_TRANSLATE_REFERENCE?.trim() || '',
    qps: Number.isFinite(qps) && qps > 0 ? Math.floor(qps) : 1,
  };
}

/** Bearer API Key skips sign; the same endpoint also accepts the classic sign auth. */
export function baiduLlmHeaders(config: BaiduLlmConfig): Record<string, string> {
  return config.apiKey
    ? {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + config.apiKey,
      }
    : { 'Content-Type': 'application/x-www-form-urlencoded' };
}

export function baiduLlmPayload(
  chunk: string[],
  target: TranslationLanguage,
  config: BaiduLlmConfig,
  salt: string,
) {
  const q = chunk.join('\n');
  const payload: Record<string, string> = {
    appid: config.appid,
    q,
    from: 'auto',
    to: baiduLanguage(target),
    model_type: config.model,
  };
  if (config.reference) payload.reference = config.reference;
  if (!config.apiKey) {
    payload.salt = salt;
    payload.sign = baiduSign(config.appid, q, salt, config.secret);
  }
  return payload;
}

export function baiduLlmBody(
  chunk: string[],
  target: TranslationLanguage,
  config: BaiduLlmConfig,
  salt: string,
): URLSearchParams | string {
  const payload = baiduLlmPayload(chunk, target, config, salt);
  return config.apiKey ? JSON.stringify(payload) : new URLSearchParams(payload);
}

/**
 * The llm model sometimes splits one cue at punctuation (e.g. "And then..." →
 * "And then." + ".."), so trans_result has more rows than the batch. A split row may
 * carry the cue's original space as a prefix ("Yeah." + " Cool food. It's like." +
 * ".."), so src/dst must keep their whitespace for '' joining to rebuild the cue.
 * Merge adjacent rows only when their src joins back to the original cue; never
 * reorder or drop a cue.
 */
export function alignBaiduLlm(data: unknown, chunk: string[]): string[] | null {
  const exact = alignBaidu(data, chunk, BAIDU_LLM_ERROR_HINTS);
  if (exact) return exact;
  const rows = ((data ?? {}) as BaiduReply).trans_result;
  if (!Array.isArray(rows) || rows.length <= chunk.length) return null;
  const srcOf = (row: (typeof rows)[number]) => (typeof row?.src === 'string' ? row.src : '');
  const dstOf = (row: (typeof rows)[number]) => (typeof row?.dst === 'string' ? row.dst : '');
  const norm = (text: string) => text.replace(/\s+/g, ' ').trim();
  const out: string[] = [];
  let cursor = 0;
  for (const cue of chunk) {
    const target = norm(cue);
    let matched = false;
    for (const joiner of ['', ' ']) {
      let accSrc = '',
        accDst = '';
      let i = cursor;
      while (i < rows.length && accSrc.length <= target.length + 8) {
        accSrc += (accSrc ? joiner : '') + srcOf(rows[i]);
        accDst += (accDst ? joiner : '') + dstOf(rows[i]);
        i++;
        if (norm(accSrc) === target) {
          matched = true;
          break;
        }
      }
      if (matched) {
        const text = clean(accDst);
        if (!text) return null;
        out.push(text);
        cursor = i;
        break;
      }
    }
    if (!matched) return null;
  }
  return cursor === rows.length && out.length === chunk.length ? out : null;
}

function options(config: BaiduLlmConfig, target: TranslationLanguage) {
  return {
    endpoint: BAIDU_LLM_ENDPOINT,
    headers: baiduLlmHeaders(config),
    bodyFor: (chunk: string[]) => baiduLlmBody(chunk, target, config, salt()),
  };
}

function missing(config: BaiduLlmConfig) {
  if (!config.appid || (!config.apiKey && !config.secret)) return MISSING_CONFIG;
  if (config.reference.length > 500)
    return 'ACV_BAIDU_TRANSLATE_REFERENCE 超过 500 字符上限';
  return '';
}

export async function translateWithBaiduLlm(
  texts: string[],
  target: TranslationLanguage,
  onProgress?: (ratio: number) => void,
  model: BaiduLlmModel = 'nmt',
): Promise<string[]> {
  const config = baiduLlmConfig(model);
  if (!texts.length) return [];
  const problem = missing(config);
  if (problem) throw new BaiduError(problem);
  checkLimits(texts, '');
  const { endpoint, headers, bodyFor } = options(config, target);
  return translateChunks(
    texts,
    requestWith(endpoint, headers, bodyFor, BAIDU_LLM_ERROR_HINTS, alignBaiduLlm),
    requestState(config.qps, BAIDU_LLM_MAX_QPS),
    onProgress,
  );
}

export async function probeBaiduLlm(
  model: BaiduLlmModel = 'nmt',
): Promise<{ available: boolean; reason: string }> {
  const config = baiduLlmConfig(model);
  const { endpoint, headers, bodyFor } = options(config, 'zh');
  const quota =
    config.model === 'nmt' ? '个人认证 100 万字符/月' : '100 万字符一次性测试额度';
  return probeWith(
    endpoint,
    headers,
    bodyFor,
    BAIDU_LLM_ERROR_HINTS,
    missing(config),
    `已配置 ACV_BAIDU_TRANSLATE_APPID 与 ${config.apiKey ? 'ACV_BAIDU_TRANSLATE_API_KEY' : 'ACV_BAIDU_TRANSLATE_SECRET'}（大模型文本翻译 ${config.model}，${quota}，QPS=10）`,
    alignBaiduLlm,
  );
}
