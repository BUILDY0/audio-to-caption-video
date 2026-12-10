/** Translation targets shared by the API route and the GUI. `code` is also used in SRT file names. */
export const translationLanguages = [
  { code: 'zh', label: '简体中文', deepl: 'ZH', google: 'zh-CN' },
  { code: 'en', label: '英语', deepl: 'EN-US', google: 'en' },
  { code: 'ja', label: '日语', deepl: 'JA', google: 'ja' },
  { code: 'ko', label: '韩语', deepl: 'KO', google: 'ko' },
  { code: 'es', label: '西班牙语', deepl: 'ES', google: 'es' },
  { code: 'fr', label: '法语', deepl: 'FR', google: 'fr' },
  { code: 'de', label: '德语', deepl: 'DE', google: 'de' },
  { code: 'it', label: '意大利语', deepl: 'IT', google: 'it' },
  { code: 'pt', label: '葡萄牙语（巴西）', deepl: 'PT-BR', google: 'pt-BR' },
  { code: 'ru', label: '俄语', deepl: 'RU', google: 'ru' },
  { code: 'nl', label: '荷兰语', deepl: 'NL', google: 'nl' },
  { code: 'pl', label: '波兰语', deepl: 'PL', google: 'pl' },
  { code: 'tr', label: '土耳其语', deepl: 'TR', google: 'tr' },
  { code: 'id', label: '印尼语', deepl: 'ID', google: 'id' },
  { code: 'uk', label: '乌克兰语', deepl: 'UK', google: 'uk' },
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
  },
  {
    id: 'local-llm',
    label: '本地 LLM（离线）',
    short: '本地 LLM',
    hint: 'OpenAI 兼容的本机端点，可带上下文与术语表；文本不出网，速度取决于本机模型。',
  },
  {
    id: 'google',
    label: '谷歌翻译',
    short: '谷歌',
    hint: '未配置 key 时用非公开免费端点（可能限流）；配置 ACV_GOOGLE_TRANSLATE_API_KEY 后走官方 Cloud Translation v2（每月前 50 万字符免费）。字幕文本会发送给 Google。',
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
/** DeepL and Google target language codes differ from the short codes used in file names. */
export function deeplLanguage(code: TranslationLanguage) {
  return translationLanguages.find((language) => language.code === code)!.deepl;
}
export function googleLanguage(code: TranslationLanguage) {
  return translationLanguages.find((language) => language.code === code)!.google;
}
/** Used by operation labels so adding a backend never prints another backend's name. */
export function translationBackendShort(id: string) {
  return translationBackends.find((backend) => backend.id === id)?.short ?? id;
}
export function translationLanguageLabel(code: string) {
  return translationLanguages.find((language) => language.code === code)?.label ?? code;
}
