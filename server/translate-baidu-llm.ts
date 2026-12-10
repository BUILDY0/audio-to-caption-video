import { baiduLanguage, type TranslationLanguage } from '../src/translation-languages';
import { baiduSign } from './translate-baidu';
import {
  BaiduError,
  checkLimits,
  probeWith,
  requestState,
  requestWith,
  salt,
  translateChunks,
} from './translate-baidu-core';

/** 大模型文本翻译 API: https://fanyi-api.baidu.com/doc/21 */
export const BAIDU_LLM_ENDPOINT = 'https://fanyi-api.baidu.com/ait/api/aiTextTranslate';
/** doc/31: the LLM text translation interface is capped at 10 QPS for every edition. */
export const BAIDU_LLM_MAX_QPS = 10;
const MISSING_CONFIG =
  '未配置 ACV_BAIDU_TRANSLATE_APPID，或 ACV_BAIDU_TRANSLATE_API_KEY / ACV_BAIDU_TRANSLATE_SECRET（二选一），请在 .env.local 中设置后重启服务';
export const BAIDU_LLM_ERROR_HINTS: Record<string, string> = {
  '54001': '签名错误或 token 错误，请检查 ACV_BAIDU_TRANSLATE_API_KEY / ACV_BAIDU_TRANSLATE_SECRET',
  '58004': '模型参数错误，ACV_BAIDU_TRANSLATE_MODEL 只能是 llm 或 nmt',
  '59002': '翻译指令过长，ACV_BAIDU_TRANSLATE_REFERENCE 上限 500 字符',
  '59003': '请求文本过长，q 上限 6000 字符',
  '59004': 'QPS 超限：大模型文本翻译接口上限 10，请降低 ACV_BAIDU_TRANSLATE_QPS',
  '59005': 'tag_handling 参数非法',
  '59006': '标签解析失败',
  '59007': 'ignore_tags 长度超限',
};

export type BaiduLlmConfig = {
  appid: string;
  apiKey: string;
  secret: string;
  model: 'llm' | 'nmt';
  reference: string;
  qps: number;
};

/** `nmt` keeps the monthly 100万免费字符; `llm` spends the one-off 100万测试额度. */
export function baiduLlmConfig(): BaiduLlmConfig {
  const qps = Number(process.env.ACV_BAIDU_TRANSLATE_QPS);
  return {
    appid: process.env.ACV_BAIDU_TRANSLATE_APPID?.trim() || '',
    apiKey: process.env.ACV_BAIDU_TRANSLATE_API_KEY?.trim() || '',
    secret: process.env.ACV_BAIDU_TRANSLATE_SECRET?.trim() || '',
    model: process.env.ACV_BAIDU_TRANSLATE_MODEL?.trim() === 'llm' ? 'llm' : 'nmt',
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
): Promise<string[]> {
  const config = baiduLlmConfig();
  if (!texts.length) return [];
  const problem = missing(config);
  if (problem) throw new BaiduError(problem);
  checkLimits(texts, '');
  const { endpoint, headers, bodyFor } = options(config, target);
  return translateChunks(
    texts,
    requestWith(endpoint, headers, bodyFor, BAIDU_LLM_ERROR_HINTS),
    requestState(config.qps, BAIDU_LLM_MAX_QPS),
    onProgress,
  );
}

export async function probeBaiduLlm(): Promise<{ available: boolean; reason: string }> {
  const config = baiduLlmConfig();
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
  );
}
