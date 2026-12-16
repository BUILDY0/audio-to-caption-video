import { applyTranslations, cleanTranslatedText } from '../server/translate';
import {
  deeplLanguage,
  isTranslationLanguage,
  translationLanguageLabel,
  translationLanguages,
} from '../src/translation-languages';
import { CAPTION_TEXT_MAX, type Caption } from '../src/schema';

const lines: Caption[] = [
  { text: 'Hello world', startMs: 0, endMs: 1500 },
  { text: 'Second line', startMs: 1500, endMs: 3200 },
];

describe('translated caption timeline', () => {
  it('keeps every segment boundary and replaces text only', () => {
    const result = applyTranslations(lines, ['你好，世界', '第二行'], 3200);
    expect(result.map((line) => line.text)).toEqual(['你好，世界', '第二行']);
    expect(result.map((line) => [line.startMs, line.endMs])).toEqual([
      [0, 1500],
      [1500, 3200],
    ]);
    expect(lines[0].text).toBe('Hello world');
  });

  it('flattens newlines and repeated whitespace into one cue', () => {
    expect(cleanTranslatedText('  第一行\n\n  第二行  ')).toBe('第一行 第二行');
    expect(applyTranslations(lines, ['  译\n文  ', '第二行'], 3200)[0].text).toBe('译 文');
  });

  it('rejects mismatched, empty and invalid-timeline translations, but allows long cues', () => {
    expect(() => applyTranslations(lines, ['只译了一段'], 3200)).toThrow('段数不一致');
    expect(() => applyTranslations(lines, ['译文', '  '], 3200)).toThrow('译文为空');
    const long = '很'.repeat(CAPTION_TEXT_MAX + 50);
    expect(applyTranslations(lines, [long, '第二行'], 3200)[0].text).toBe(long);
    expect(() => applyTranslations(lines, ['译文', '第二行'], 1000)).toThrow('字幕格式');
  });
});

describe('translation language table', () => {
  it('has unique short codes usable in file names', () => {
    const codes = translationLanguages.map((language) => language.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(code).toMatch(/^[a-z]+$/);
      expect(isTranslationLanguage(code)).toBe(true);
    }
    expect(isTranslationLanguage('../secrets')).toBe(false);
  });

  it('maps to DeepL codes and labels', () => {
    expect(deeplLanguage('zh')).toBe('ZH');
    expect(deeplLanguage('en')).toBe('EN-US');
    expect(translationLanguageLabel('zh')).toBe('简体中文');
    expect(translationLanguageLabel('unknown')).toBe('unknown');
  });
});
