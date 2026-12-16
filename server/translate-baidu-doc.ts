import { createHmac } from 'node:crypto';
import {
  baiduLanguage,
  documentFormats,
  documentTextFormat,
  type DocumentFormat,
  type TranslationLanguage,
} from '../src/translation-languages';
import { BaiduError, checkLimits, clean, sleep } from './translate-baidu-core';

/** 文档翻译 API: https://api.fanyi.baidu.com/doc/22 —— 与文本翻译端点共用凭据，但入参与额度独立。 */
export const BAIDU_DOC_BASE = 'https://fanyi-api.baidu.com/transapi/doctrans';
export const BAIDU_DOC_FORMATS = documentFormats;
export type BaiduDocFormat = DocumentFormat;
export const BAIDU_DOC_TEXT_FORMAT = documentTextFormat;
/** input.content 的 base64 上限 50M；查询记录 3 小时有效，这里保守设 10 分钟墙钟上限。 */
export const BAIDU_DOC_MAX_CONTENT_BYTES = 50 * 1024 * 1024;
export const BAIDU_DOC_MAX_WAIT_MS = 10 * 60 * 1000;
export const BAIDU_DOC_TIMEOUT = 30000;
/** 默认输出格式（官方「支持格式」映射表），用于给下载的译文文件取名。 */
const DEFAULT_OUTPUT: Record<BaiduDocFormat, BaiduDocFormat> = {
  doc: 'docx',
  docx: 'docx',
  xls: 'xlsx',
  xlsx: 'xlsx',
  ppt: 'pptx',
  pptx: 'pptx',
  xml: 'xml',
  html: 'html',
  htm: 'html',
  txt: 'txt',
  pdf: 'docx',
};
export function baiduDocOutputFormat(format: BaiduDocFormat) {
  return DEFAULT_OUTPUT[format];
}
export function baiduDocFormatOf(filename: string): BaiduDocFormat | null {
  const ext = /\.([a-z0-9]+)$/i.exec(filename.trim())?.[1]?.toLowerCase();
  return BAIDU_DOC_FORMATS.find((format) => format === ext) ?? null;
}
export function isBaiduDocTextFile(filename: string) {
  return baiduDocFormatOf(filename) === BAIDU_DOC_TEXT_FORMAT;
}

export type BaiduDocModelType = 'llm' | 'nmt';
export type BaiduDocConfig = {
  appid: string;
  apiKey: string;
  secret: string;
  modelType: BaiduDocModelType;
  pollIntervalMs: number;
  reference: string;
};
export const BAIDU_DOC_MISSING =
  '未配置 ACV_BAIDU_TRANSLATE_APPID，或 ACV_BAIDU_TRANSLATE_API_KEY / ACV_BAIDU_TRANSLATE_SECRET（二选一），请在 .env.local 中设置后重启服务';

/** 凭据与文本翻译后端共用同一个百度账号；独立的只是文档翻译特有的入参（modelType / 轮询间隔 / reference）。 */
export function baiduDocConfig(): BaiduDocConfig {
  const interval = Number(process.env.ACV_BAIDU_DOC_POLL_INTERVAL);
  return {
    appid: process.env.ACV_BAIDU_TRANSLATE_APPID?.trim() || '',
    apiKey: process.env.ACV_BAIDU_TRANSLATE_API_KEY?.trim() || '',
    secret: process.env.ACV_BAIDU_TRANSLATE_SECRET?.trim() || '',
    modelType: process.env.ACV_BAIDU_DOC_MODEL_TYPE?.trim() === 'nmt' ? 'nmt' : 'llm',
    pollIntervalMs:
      Number.isFinite(interval) && interval >= 200 ? Math.min(60000, Math.floor(interval)) : 1000,
    reference: process.env.ACV_BAIDU_DOC_REFERENCE?.trim() || '',
  };
}
export function baiduDocMissing(config: BaiduDocConfig) {
  if (!config.appid || (!config.apiKey && !config.secret)) return BAIDU_DOC_MISSING;
  if (config.reference.length >= 1000) return 'ACV_BAIDU_DOC_REFERENCE 超过 1000 字符上限';
  return '';
}

const ERROR_HINTS: Record<string, string> = {
  '10001': '必填参数为空或固定参数有误',
  '10004': '访问频率受限：查询接口每秒最多 5 次，请调大 ACV_BAIDU_DOC_POLL_INTERVAL',
  '10005': '签名失败，请检查 ACV_BAIDU_TRANSLATE_API_KEY / ACV_BAIDU_TRANSLATE_SECRET',
  '10006': '用户未授权，请先在控制台开通文档翻译服务',
  '20002': '账户余额不足，请前往百度翻译控制台充值',
  '20100': '报价查询信息已经过期，请重新提交',
  '20101': '查询翻译记录过期，请重新提交翻译任务',
  '20102': '文档类型不正确，仅支持 doc/docx/xls/xlsx/ppt/pptx/xml/html/htm/txt/pdf',
  '20103': '文档大小不符合要求（上限 50M）',
  '20104': '创建任务失败，请重试',
  '70205': '文档翻译失败，请重试',
  '70207': '文档内未检测到字符',
  '70208': '下载文件失败，请稍后重试',
  '70209': '文档解析超时，请拆分文档后重试',
  '70211': '文档解析失败',
  '70212': '译文文档生成失败，请稍后重试',
};
export type BaiduDocReply = { code?: number; msg?: string; data?: Record<string, unknown> };
/** 文档翻译用 code/msg/data，而不是文本翻译的 error_code/trans_result。 */
export function baiduDocError(reply: BaiduDocReply): BaiduError {
  const code = String(reply.code ?? '未知');
  return new BaiduError(
    `百度文档翻译返回 ${code}（${ERROR_HINTS[code] ?? (reply.msg || '请检查开发者信息与服务状态')}）`,
  );
}

/** Bearer API Key 优先；无 API Key 时用 HMAC-SHA256(appid + timestamp + 原始 body 串, secret)。 */
export function baiduDocHeaders(
  config: BaiduDocConfig,
  rawBody: string,
  timestamp: number = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-type': 'application/json',
    'X-Appid': config.appid,
  };
  if (config.apiKey) {
    headers.Authorization = 'Bearer ' + config.apiKey;
  } else {
    headers['X-Timestamp'] = String(timestamp);
    headers['X-Sign'] = createHmac('sha256', config.secret)
      .update(config.appid + String(timestamp) + rawBody, 'utf8')
      .digest('base64');
  }
  return headers;
}

export type BaiduDocInput = {
  /** 文档内容的 base64 编码，上限 50M。 */
  content: string;
  format: BaiduDocFormat;
  filename: string;
};
export function baiduDocPayload(
  input: BaiduDocInput,
  target: TranslationLanguage,
  config: BaiduDocConfig,
) {
  const payload: Record<string, unknown> = {
    from: 'auto',
    to: baiduLanguage(target),
    input: {
      content: input.content,
      format: input.format,
      filename: input.filename,
      ...(config.modelType ? { modelType: config.modelType } : {}),
      ...(config.reference ? { reference: config.reference } : {}),
    },
    output: { format: baiduDocOutputFormat(input.format), mode: 1 },
  };
  return payload;
}
export function baiduDocQuotePayload(input: BaiduDocInput, target: TranslationLanguage) {
  return { from: 'auto', to: baiduLanguage(target), input };
}

async function postDoc(
  path: string,
  payload: unknown,
  config: BaiduDocConfig,
): Promise<BaiduDocReply> {
  const raw = JSON.stringify(payload);
  const response = await fetch(BAIDU_DOC_BASE + path, {
    method: 'POST',
    headers: baiduDocHeaders(config, raw),
    body: raw,
    signal: AbortSignal.timeout(BAIDU_DOC_TIMEOUT),
  });
  if (!response.ok) throw new BaiduError(`百度文档翻译 API 返回 ${response.status}`);
  const reply = (await response.json().catch(() => null)) as BaiduDocReply | null;
  if (!reply || reply.code !== 0) throw baiduDocError(reply ?? {});
  return reply;
}

export async function submitDocTranslation(
  input: BaiduDocInput,
  target: TranslationLanguage,
  config: BaiduDocConfig,
): Promise<string> {
  const reply = await postDoc('/createjob/trans', baiduDocPayload(input, target, config), config);
  const requestId = reply.data?.requestId;
  if (requestId === undefined || requestId === null) throw new BaiduError('百度文档翻译未返回任务 ID');
  return String(requestId);
}

/** 查询接口免费但每秒限 5 次；小文件 1s、大文件 10s 是官方建议，由 ACV_BAIDU_DOC_POLL_INTERVAL 控制。 */
export async function pollDocTranslation(
  requestId: string,
  config: BaiduDocConfig,
  onStage?: (status: number) => void,
): Promise<string> {
  const deadline = Date.now() + BAIDU_DOC_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(config.pollIntervalMs);
    const reply = await postDoc('/query/trans', { requestId }, config);
    const data = reply.data ?? {};
    const status = Number(data.status);
    onStage?.(status);
    if (status === 1) {
      if (typeof data.fileSrcUrl !== 'string' || !data.fileSrcUrl)
        throw new BaiduError('百度文档翻译成功但未返回译文下载地址');
      return data.fileSrcUrl;
    }
    if (status === 2) throw new BaiduError('百度文档翻译失败：' + String(data.reason ?? '未知原因'));
    if (status !== 0) throw new BaiduError('百度文档翻译返回未知状态：' + String(data.status));
  }
  throw new BaiduError('百度文档翻译超时：任务仍未完成，请稍后在控制台查看任务记录');
}

export async function downloadDocTranslation(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(BAIDU_DOC_TIMEOUT) });
  if (!response.ok) throw new BaiduError(`译文文件下载失败（${response.status}）`);
  return Buffer.from(await response.arrayBuffer());
}

/** 完整异步链路：提交 → 轮询 → 下载，返回译文文件的原始字节。 */
export async function runDocTranslation(
  input: BaiduDocInput,
  target: TranslationLanguage,
  config: BaiduDocConfig,
  onStage?: (status: number) => void,
): Promise<Buffer> {
  const problem = baiduDocMissing(config);
  if (problem) throw new BaiduError(problem);
  const requestId = await submitDocTranslation(input, target, config);
  const url = await pollDocTranslation(requestId, config, onStage);
  return downloadDocTranslation(url);
}

export function docInputOf(filename: string, buffer: Buffer): BaiduDocInput {
  const format = baiduDocFormatOf(filename);
  if (!format) throw new BaiduError('不支持的文档格式：' + filename);
  if (buffer.byteLength > BAIDU_DOC_MAX_CONTENT_BYTES)
    throw new BaiduError('文档超过 50M 上限，无法提交百度文档翻译');
  return { content: buffer.toString('base64'), format, filename };
}

/** 快捷翻译的非纯文本文件：译文不做任何解析，直接交给调用方落盘下载。 */
export async function translateDocument(
  filename: string,
  buffer: Buffer,
  target: TranslationLanguage,
  config: BaiduDocConfig = baiduDocConfig(),
) {
  const input = docInputOf(filename, buffer);
  const translated = await runDocTranslation(input, target, config);
  return { buffer: translated, format: baiduDocOutputFormat(input.format), filename };
}

/** 逐行对齐：TXT 每行对应一段字幕，官方不承诺行数不变，这里严格校验并交给 applyTranslations 兜底。 */
export async function translateWithBaiduDoc(
  texts: string[],
  target: TranslationLanguage,
  onProgress?: (ratio: number) => void,
): Promise<string[]> {
  const config = baiduDocConfig();
  if (!texts.length) return [];
  checkLimits(texts, baiduDocMissing(config));
  const txt = texts.map(clean).join('\n') + '\n';
  const buffer = await runDocTranslation(
    { content: Buffer.from(txt, 'utf8').toString('base64'), format: 'txt', filename: 'captions.txt' },
    target,
    config,
  );
  const rows = buffer
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((row) => row.trim() !== '');
  if (rows.length !== texts.length)
    throw new BaiduError(
      `百度文档翻译返回 ${rows.length} 行译文，与 ${texts.length} 段字幕不一致，已取消另存`,
    );
  const translated = rows.map(clean);
  const empty = translated.findIndex((text) => !text);
  if (empty >= 0) throw new BaiduError(`百度文档翻译第 ${empty + 1} 行译文为空，已取消另存`);
  onProgress?.(1);
  return translated;
}

/** 报价接口不产生翻译任务，用极小 TXT 检查凭据、服务开通与余额。 */
export async function probeBaiduDoc(): Promise<{ available: boolean; reason: string }> {
  const config = baiduDocConfig();
  const problem = baiduDocMissing(config);
  if (problem) return { available: false, reason: problem };
  const quota =
    config.modelType === 'nmt' ? '企业认证每月 50 万免费字符' : '一次性 50 万免费字符';
  try {
    const reply = await postDoc(
      '/createjob/quote',
      baiduDocQuotePayload(
        { content: Buffer.from('Hello\n', 'utf8').toString('base64'), format: 'txt', filename: 'probe.txt' },
        'zh',
      ),
      config,
    );
    if (!reply.data?.fileId) return { available: false, reason: '百度文档翻译报价接口未返回文件 ID' };
    return {
      available: true,
      reason: `已配置 ACV_BAIDU_TRANSLATE_APPID 与 ${config.apiKey ? 'ACV_BAIDU_TRANSLATE_API_KEY' : 'ACV_BAIDU_TRANSLATE_SECRET'}（文档翻译 ${config.modelType}，${quota}，轮询间隔 ${config.pollIntervalMs}ms）`,
    };
  } catch (e) {
    return {
      available: false,
      reason: e instanceof Error ? e.message : '无法连接百度文档翻译端点，请检查网络',
    };
  }
}
