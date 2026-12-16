import { CAPTION_TEXT_MAX, captionSchema, type Caption } from '../src/schema';
import { validateTimeline } from '../src/caption-utils';
import {
  translationBackends,
  type TranslationBackend,
  type TranslationBackendStatus,
  type TranslationLanguage,
} from '../src/translation-languages';
import { probeBaidu, translateWithBaidu } from './translate-baidu';
import { probeBaiduDoc, translateWithBaiduDoc } from './translate-baidu-doc';
import { probeBaiduDomain, translateWithBaiduDomain } from './translate-baidu-domain';
import { probeBaiduLlm, translateWithBaiduLlm } from './translate-baidu-llm';
import { probeDeepLUsage, translateWithDeepL } from './translate-deepl';
import { probeGoogle, translateWithGoogle } from './translate-google';
import { probeLocalLlm, translateWithLocalLlm } from './translate-local-llm';

/** Every backend returns one translated string per input caption, in the same order. */
export interface Translator {
  readonly id: TranslationBackend;
  /** onProgress 上报已完成批次占全部字幕段的比例（0..1）。 */
  translate(
    texts: string[],
    target: TranslationLanguage,
    onProgress?: (ratio: number) => void,
  ): Promise<string[]>;
}
export const translators: Record<TranslationBackend, Translator> = {
  deepl: { id: 'deepl', translate: translateWithDeepL },
  'local-llm': { id: 'local-llm', translate: translateWithLocalLlm },
  google: { id: 'google', translate: translateWithGoogle },
  baidu: { id: 'baidu', translate: translateWithBaidu },
  // 两个大模型入口由后端 ID 决定模型，不再从 .env 选择 modelType。
  'baidu-llm': {
    id: 'baidu-llm',
    translate: (texts, target, onProgress) => translateWithBaiduLlm(texts, target, onProgress, 'llm'),
  },
  'baidu-llm-nmt': {
    id: 'baidu-llm-nmt',
    translate: (texts, target, onProgress) => translateWithBaiduLlm(texts, target, onProgress, 'nmt'),
  },
  'baidu-domain': { id: 'baidu-domain', translate: translateWithBaiduDomain },
  'baidu-doc': { id: 'baidu-doc', translate: translateWithBaiduDoc },
};
export function getTranslator(id: TranslationBackend): Translator {
  const translator = translators[id];
  if (!translator) throw new Error('未知的翻译后端：' + id);
  return translator;
}
/** Backends are probed independently so one being offline never disables the others. */
export async function probeTranslators(): Promise<TranslationBackendStatus[]> {
  const [local, usage, google, baidu, baiduLlm, baiduLlmNmt, baiduDomain, baiduDoc] =
    await Promise.all([
      probeLocalLlm(),
      probeDeepLUsage(),
      probeGoogle(),
      probeBaidu(),
      probeBaiduLlm('llm'),
      probeBaiduLlm('nmt'),
      probeBaiduDomain(),
      probeBaiduDoc(),
    ]);
  const configured = Boolean(process.env.ACV_DEEPL_API_KEY?.trim());
  const probes: Record<TranslationBackend, Omit<TranslationBackendStatus, 'id' | 'label'>> = {
    deepl: {
      available: configured,
      reason: configured
        ? '已配置 ACV_DEEPL_API_KEY（免费端点 api-free.deepl.com）'
        : '未配置 ACV_DEEPL_API_KEY，请在 .env.local 中设置后重启服务',
      ...(usage ? { usage } : {}),
    },
    'local-llm': local,
    google,
    baidu,
    'baidu-llm': baiduLlm,
    'baidu-llm-nmt': baiduLlmNmt,
    'baidu-domain': baiduDomain,
    'baidu-doc': baiduDoc,
  };
  return translationBackends.map(({ id, label }) => ({ id, label, ...probes[id] }));
}

/** A translated segment must stay one SRT cue: no newlines, no extra whitespace. */
export function cleanTranslatedText(text: string) {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** Keeps every original timestamp and segment boundary; only text is replaced. */
export function applyTranslations(
  lines: Caption[],
  translatedTexts: string[],
  durationMs: number,
): Caption[] {
  if (translatedTexts.length !== lines.length)
    throw new Error('译文段数与字幕段数不一致，已取消另存');
  const texts = translatedTexts.map((text, index) => {
    const cleaned = cleanTranslatedText(text);
    if (!cleaned) throw new Error(`第 ${index + 1} 段译文为空，已取消另存`);
    return cleaned;
  });
  try {
    return validateTimeline(
      captionSchema.array().parse(lines.map((line, index) => ({ ...line, text: texts[index] }))),
      durationMs,
    );
  } catch (e) {
    throw new Error(
      `译文不符合字幕格式（单段最长 ${CAPTION_TEXT_MAX} 字）：` +
        (e instanceof Error ? e.message : String(e)),
    );
  }
}
