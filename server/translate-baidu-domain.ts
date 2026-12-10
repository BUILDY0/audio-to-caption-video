import { createHash } from 'node:crypto';
import { baiduLanguage, type TranslationLanguage } from '../src/translation-languages';
import {
  BaiduError,
  checkLimits,
  probeWith,
  requestState,
  requestWith,
  salt,
  translateChunks,
} from './translate-baidu-core';

/** 领域文本翻译 API: https://fanyi-api.baidu.com/doc/24 */
export const BAIDU_DOMAIN_ENDPOINT = 'https://fanyi-api.baidu.com/api/trans/vip/fieldtranslate';
/** doc/34: 领域翻译 QPS=5，每月前 50 万字符免费，超出 69 元/百万字符。 */
export const BAIDU_DOMAIN_MAX_QPS = 5;
export const BAIDU_DOMAINS = [
  'it',
  'finance',
  'machinery',
  'senimed',
  'novel',
  'academic',
  'aerospace',
  'wiki',
  'news',
  'law',
  'contract',
] as const;
export type BaiduDomain = (typeof BAIDU_DOMAINS)[number];
const DEFAULT_DOMAIN: BaiduDomain = 'news';
const MISSING_CONFIG =
  '未配置 ACV_BAIDU_TRANSLATE_APPID / ACV_BAIDU_TRANSLATE_SECRET（领域文本翻译需 sign 鉴权），请在 .env.local 中设置后重启服务';

export type BaiduDomainConfig = { appid: string; secret: string; domain: BaiduDomain | string; qps: number };
export function baiduDomainConfig(): BaiduDomainConfig {
  const qps = Number(process.env.ACV_BAIDU_TRANSLATE_QPS);
  return {
    appid: process.env.ACV_BAIDU_TRANSLATE_APPID?.trim() || '',
    secret: process.env.ACV_BAIDU_TRANSLATE_SECRET?.trim() || '',
    domain: process.env.ACV_BAIDU_TRANSLATE_DOMAIN?.trim() || DEFAULT_DOMAIN,
    qps: Number.isFinite(qps) && qps > 0 ? Math.floor(qps) : 1,
  };
}

/** MD5(appid+q+salt+domain+密钥) — one extra `domain` segment compared to the general API. */
export function baiduDomainSign(
  appid: string,
  q: string,
  salt: string,
  domain: string,
  secret: string,
) {
  return createHash('md5').update(appid + q + salt + domain + secret, 'utf8').digest('hex');
}

export function baiduDomainBody(
  chunk: string[],
  target: TranslationLanguage,
  config: BaiduDomainConfig,
  salt: string,
) {
  const q = chunk.join('\n');
  const domain = config.domain;
  return new URLSearchParams({
    q,
    from: 'auto',
    to: baiduLanguage(target),
    appid: config.appid,
    salt,
    domain,
    sign: baiduDomainSign(config.appid, q, salt, domain, config.secret),
  });
}

function options(config: BaiduDomainConfig, target: TranslationLanguage) {
  return {
    endpoint: BAIDU_DOMAIN_ENDPOINT,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    bodyFor: (chunk: string[]) => baiduDomainBody(chunk, target, config, salt()),
  };
}

function missing(config: BaiduDomainConfig) {
  if (!config.appid || !config.secret) return MISSING_CONFIG;
  if (!BAIDU_DOMAINS.includes(config.domain as BaiduDomain))
    return `ACV_BAIDU_TRANSLATE_DOMAIN 只支持：${BAIDU_DOMAINS.join('、')}`;
  return '';
}

/** doc/24 lists only auto/zh/en; the project's other 13 targets would silently degrade. */
function targetError(target: TranslationLanguage) {
  return target === 'zh' || target === 'en'
    ? ''
    : '领域文本翻译只支持中文 / 英语目标语种（doc/24 仅列 auto / zh / en）';
}

export async function translateWithBaiduDomain(
  texts: string[],
  target: TranslationLanguage,
  onProgress?: (ratio: number) => void,
): Promise<string[]> {
  const config = baiduDomainConfig();
  if (!texts.length) return [];
  const problem = missing(config) || targetError(target);
  if (problem) throw new BaiduError(problem);
  checkLimits(texts, '');
  const { endpoint, headers, bodyFor } = options(config, target);
  return translateChunks(
    texts,
    requestWith(endpoint, headers, bodyFor),
    requestState(config.qps, BAIDU_DOMAIN_MAX_QPS),
    onProgress,
  );
}

export async function probeBaiduDomain(): Promise<{ available: boolean; reason: string }> {
  const config = baiduDomainConfig();
  const { endpoint, headers, bodyFor } = options(config, 'zh');
  return probeWith(
    endpoint,
    headers,
    bodyFor,
    {},
    missing(config),
    `已配置 ACV_BAIDU_TRANSLATE_APPID / ACV_BAIDU_TRANSLATE_SECRET（领域文本翻译 ${config.domain}，每月 50 万免费字符、超出 69 元/百万字符，QPS=5）`,
  );
}
