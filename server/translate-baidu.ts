import { createHash } from 'node:crypto';
import { baiduLanguage, type TranslationLanguage } from '../src/translation-languages';
import {
  alignBaidu,
  checkLimits,
  probeWith,
  requestState,
  requestWith,
  salt,
  translateChunks,
} from './translate-baidu-core';
export { alignBaidu } from './translate-baidu-core';

/** 通用文本翻译 API: https://fanyi-api.baidu.com/doc/23 */
export const BAIDU_ENDPOINT = 'https://fanyi-api.baidu.com/api/trans/vip/translate';
/** 尊享版上限；标准版 1、高级版 10。 */
const MAX_QPS = 100;
const MISSING_CONFIG =
  '未配置 ACV_BAIDU_TRANSLATE_APPID / ACV_BAIDU_TRANSLATE_SECRET，请在 .env.local 中设置后重启服务';

export type BaiduConfig = { appid: string; secret: string; qps: number };
export function baiduConfig(): BaiduConfig {
  const qps = Number(process.env.ACV_BAIDU_TRANSLATE_QPS);
  return {
    appid: process.env.ACV_BAIDU_TRANSLATE_APPID?.trim() || '',
    secret: process.env.ACV_BAIDU_TRANSLATE_SECRET?.trim() || '',
    qps: Number.isFinite(qps) && qps > 0 ? Math.min(100, Math.floor(qps)) : 1,
  };
}

/** MD5(appid + q + salt + 密钥); q must NOT be URL-encoded when signing. */
export function baiduSign(appid: string, q: string, salt: string, secret: string) {
  return createHash('md5').update(appid + q + salt + secret, 'utf8').digest('hex');
}

/** Newline-separated q yields one trans_result row per cue; URLSearchParams encodes it once. */
export function baiduBody(
  chunk: string[],
  target: TranslationLanguage,
  config: BaiduConfig,
  salt: string,
) {
  const q = chunk.join('\n');
  return new URLSearchParams({
    q,
    from: 'auto',
    to: baiduLanguage(target),
    appid: config.appid,
    salt,
    sign: baiduSign(config.appid, q, salt, config.secret),
  });
}

function options(config: BaiduConfig, target: TranslationLanguage) {
  return {
    endpoint: BAIDU_ENDPOINT,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    bodyFor: (chunk: string[]) => baiduBody(chunk, target, config, salt()),
  };
}

export async function translateWithBaidu(
  texts: string[],
  target: TranslationLanguage,
  onProgress?: (ratio: number) => void,
): Promise<string[]> {
  const config = baiduConfig();
  if (!texts.length) return [];
  checkLimits(texts, !config.appid || !config.secret ? MISSING_CONFIG : '');
  const { endpoint, headers, bodyFor } = options(config, target);
  return translateChunks(
    texts,
    requestWith(endpoint, headers, bodyFor),
    requestState(config.qps, MAX_QPS),
    onProgress,
  );
}

export async function probeBaidu(): Promise<{ available: boolean; reason: string }> {
  const config = baiduConfig();
  const { endpoint, headers, bodyFor } = options(config, 'zh');
  const qps = Math.min(MAX_QPS, Math.max(1, config.qps));
  return probeWith(
    endpoint,
    headers,
    bodyFor,
    {},
    !config.appid || !config.secret ? MISSING_CONFIG : '',
    `已配置 ACV_BAIDU_TRANSLATE_APPID / ACV_BAIDU_TRANSLATE_SECRET（通用文本翻译，QPS=${qps}，单次请求 ≤6000 bytes）`,
  );
}
