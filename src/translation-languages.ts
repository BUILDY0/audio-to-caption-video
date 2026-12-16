/** Translation targets shared by the API route and the GUI. `code` is also used in SRT file names. */
export const translationLanguages = [
  { code: 'zh', label: '简体中文', deepl: 'ZH', google: 'zh-CN', baidu: 'zh' },
  { code: 'en', label: '英语', deepl: 'EN-US', google: 'en', baidu: 'en' },
  { code: 'ja', label: '日语', deepl: 'JA', google: 'ja', baidu: 'jp' },
  { code: 'ko', label: '韩语', deepl: 'KO', google: 'ko', baidu: 'kor' },
  { code: 'es', label: '西班牙语', deepl: 'ES', google: 'es', baidu: 'spa' },
  { code: 'fr', label: '法语', deepl: 'FR', google: 'fr', baidu: 'fra' },
  { code: 'de', label: '德语', deepl: 'DE', google: 'de', baidu: 'de' },
  { code: 'it', label: '意大利语', deepl: 'IT', google: 'it', baidu: 'it' },
  // Baidu's common language list has only `pt`; the pt-BR variant needs the enterprise edition.
  { code: 'pt', label: '葡萄牙语（巴西）', deepl: 'PT-BR', google: 'pt-BR', baidu: 'pt' },
  { code: 'ru', label: '俄语', deepl: 'RU', google: 'ru', baidu: 'ru' },
  { code: 'nl', label: '荷兰语', deepl: 'NL', google: 'nl', baidu: 'nl' },
  { code: 'pl', label: '波兰语', deepl: 'PL', google: 'pl', baidu: 'pl' },
  { code: 'tr', label: '土耳其语', deepl: 'TR', google: 'tr', baidu: 'tr' },
  { code: 'id', label: '印尼语', deepl: 'ID', google: 'id', baidu: 'id' },
  { code: 'uk', label: '乌克兰语', deepl: 'UK', google: 'uk', baidu: 'ukr' },
] as const;
export type TranslationLanguage = (typeof translationLanguages)[number]['code'];
/** Tuple form for zod enums in formSchema; keeps one source of truth for codes. */
export const translationLanguageCodes = translationLanguages.map((language) => language.code) as [
  TranslationLanguage,
  ...TranslationLanguage[],
];
/** Translation backends are pluggable and independent; the GUI picks one in settings. */
export const translationBackends = [
  {
    id: 'deepl',
    label: 'DeepL 在线翻译',
    short: 'DeepL',
    hint: '质量稳定、速度快；需 ACV_DEEPL_API_KEY，字幕文本会发送给第三方。',
    privacy: '使用 DeepL 在线翻译，字幕文本会发送给第三方；',
  },
  {
    id: 'local-llm',
    label: '本地 LLM（离线）',
    short: '本地 LLM',
    hint: 'OpenAI 兼容的本机端点，可带上下文与术语表；文本不出网，速度取决于本机模型。',
    privacy: '使用本机 LLM，字幕文本不出网；',
  },
  {
    id: 'google',
    label: '谷歌翻译',
    short: '谷歌',
    hint: '未配置 key 时用非公开免费端点（可能限流）；配置 ACV_GOOGLE_TRANSLATE_API_KEY 后走官方 Cloud Translation v2（每月前 50 万字符免费）。字幕文本会发送给 Google。',
    privacy:
      '使用谷歌翻译，字幕文本会发送给 Google；未配置 API key 时用非公开免费端点，可能限流；',
  },
  {
    id: 'baidu',
    label: '百度翻译',
    short: '百度',
    hint: '通用翻译 API 需 ACV_BAIDU_TRANSLATE_APPID / ACV_BAIDU_TRANSLATE_SECRET；标准版 QPS=1，可设 ACV_BAIDU_TRANSLATE_QPS 匹配高级版；单次请求 6000 bytes，标准版仅开放 28 种常见语种。字幕文本会发送给百度。',
    privacy: '使用百度通用翻译 API，字幕文本会发送给百度；',
  },
  {
    id: 'baidu-llm',
    label: '百度大模型翻译（LLM）',
    short: '百度大模型LLM',
    hint: '大模型文本翻译 API 固定 llm 模型，需 ACV_BAIDU_TRANSLATE_APPID 与 ACV_BAIDU_TRANSLATE_API_KEY（也兼容 sign，此时才需密钥）；100 万字符一次性测试额度；ACV_BAIDU_TRANSLATE_REFERENCE 可定制风格。QPS 上限 10，字幕文本会发送给百度。',
    privacy: '使用百度大模型文本翻译（LLM），字幕文本会发送给百度；',
  },
  {
    id: 'baidu-llm-nmt',
    label: '百度大模型翻译（NMT）',
    short: '百度大模型NMT',
    hint: '大模型文本翻译 API 固定 nmt 模型，凭据与 LLM 入口相同；个人认证 100 万字符/月；ACV_BAIDU_TRANSLATE_REFERENCE 可定制风格。QPS 上限 10，字幕文本会发送给百度。',
    privacy: '使用百度大模型文本翻译（NMT），字幕文本会发送给百度；',
  },
  {
    id: 'baidu-domain',
    label: '百度领域翻译',
    short: '百度领域',
    hint: '领域文本翻译 API 需 APPID / 密钥与 ACV_BAIDU_TRANSLATE_DOMAIN（11 个领域，默认 news）；只支持中文 / 英语目标语种，每月 50 万免费字符、超出 69 元/百万字符、QPS=5。字幕文本会发送给百度。',
    privacy: '使用百度领域文本翻译，字幕文本会发送给百度；',
  },
  {
    id: 'baidu-doc',
    label: '百度文档翻译',
    short: '百度文档',
    hint: '文档翻译 API 复用 ACV_BAIDU_TRANSLATE_APPID / ACV_BAIDU_TRANSLATE_API_KEY（或 ACV_BAIDU_TRANSLATE_SECRET 走 sign），但入参独立：ACV_BAIDU_DOC_MODEL_TYPE 默认 llm、ACV_BAIDU_DOC_POLL_INTERVAL 默认 1000 毫秒；异步提交后轮询下载译文文件并按行对齐，字幕文本会发送给百度。',
    privacy: '使用百度文档翻译，字幕文本会发送给百度；',
  },
] as const;
export type TranslationBackend = (typeof translationBackends)[number]['id'];
export const translationBackendIds = translationBackends.map((backend) => backend.id) as [
  TranslationBackend,
  ...TranslationBackend[],
];
/** Near-real-time character usage of the current DeepL billing period. */
export type TranslationUsage = {
  used: number;
  /** null when no Cost Control limit is set (DeepL returns 1000000000000). */
  limit: number | null;
};
export type TranslationBackendStatus = {
  id: TranslationBackend;
  label: string;
  available: boolean;
  reason: string;
  usage?: TranslationUsage;
};
export function isTranslationBackend(value: string): value is TranslationBackend {
  return translationBackends.some((backend) => backend.id === value);
}
export function isTranslationLanguage(value: string): value is TranslationLanguage {
  return translationLanguages.some((language) => language.code === value);
}
/** Online backends use their own target language codes rather than the short file-name codes. */
export function deeplLanguage(code: TranslationLanguage) {
  return translationLanguages.find((language) => language.code === code)!.deepl;
}
export function googleLanguage(code: TranslationLanguage) {
  return translationLanguages.find((language) => language.code === code)!.google;
}
export function baiduLanguage(code: TranslationLanguage) {
  return translationLanguages.find((language) => language.code === code)!.baidu;
}
/** 百度文档翻译支持的格式：快捷翻译上传入口与服务端白名单共用同一份清单。 */
export const documentFormats = [
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'xml',
  'html',
  'htm',
  'txt',
  'pdf',
] as const;
export type DocumentFormat = (typeof documentFormats)[number];
export const documentTextFormat: DocumentFormat = 'txt';
/** Used by operation labels so adding a backend never prints another backend's name. */
export function translationBackendShort(id: string) {
  return translationBackends.find((backend) => backend.id === id)?.short ?? id;
}
export function translationLanguageLabel(code: string) {
  return translationLanguages.find((language) => language.code === code)?.label ?? code;
}
