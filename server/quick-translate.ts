import { randomUUID } from 'node:crypto';
import type { TranslationBackend, TranslationLanguage } from '../src/translation-languages';

/** 快捷翻译不进任务队列、不改任何 job 状态，只返回文本或一份可下载的本地文件。 */
export const MAX_QUICK_TEXT_CHARS = 100000;
export type QuickTranslate = (
  texts: string[],
  target: TranslationLanguage,
  backend: TranslationBackend,
) => Promise<string[]>;

/** 保留空行与行数：只把非空行送去翻译，再按原位置回填，和 SRT 逐段对齐是同一套规则。 */
export function quickTextRows(text: string) {
  const rows = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const indices: number[] = [];
  const nonEmpty: string[] = [];
  rows.forEach((row, index) => {
    if (row.trim()) {
      indices.push(index);
      nonEmpty.push(row.trim());
    }
  });
  return { rows, indices, nonEmpty };
}
export function rebuildQuickText(rows: string[], indices: number[], translated: string[]) {
  if (translated.length !== indices.length)
    throw new Error('译文行数与原文不一致，已取消另存');
  const result = [...rows];
  indices.forEach((index, i) => {
    result[index] = translated[i];
  });
  return result.join('\n');
}
export async function translateQuickText(
  text: string,
  target: TranslationLanguage,
  backend: TranslationBackend,
  translate: QuickTranslate,
) {
  if (text.length > MAX_QUICK_TEXT_CHARS)
    throw new Error(`文本过长（上限 ${MAX_QUICK_TEXT_CHARS} 字符）`);
  const { rows, indices, nonEmpty } = quickTextRows(text);
  if (!nonEmpty.length) throw new Error('请输入要翻译的文本');
  return rebuildQuickText(rows, indices, await translate(nonEmpty, target, backend));
}

/** 产物名只由枚举值与随机串组成，不会包含用户文件名里的路径或特殊字符。 */
export function quickFileName(language: string, backend: string, format: string) {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `quick-${stamp}-${randomUUID().slice(0, 8)}.${language}.${backend}.${format}`;
}
