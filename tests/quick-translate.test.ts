import { readFileSync } from 'node:fs';
import { ROOT } from '../server/paths';
import {
  MAX_QUICK_TEXT_CHARS,
  quickFileName,
  quickTextRows,
  rebuildQuickText,
  translateQuickText,
} from '../server/quick-translate';

const read = (file: string) => readFileSync(`${ROOT}/${file}`, 'utf8');
const echo = async (texts: string[]) => texts.map((text) => '译:' + text);

describe('快捷翻译逐行对齐', () => {
  it('keeps blank lines and translates only non-empty rows', () => {
    const { rows, indices, nonEmpty } = quickTextRows('\uFEFFHello\r\n\r\nWorld\n');
    expect(rows).toEqual(['Hello', '', 'World', '']);
    expect(indices).toEqual([0, 2]);
    expect(nonEmpty).toEqual(['Hello', 'World']);
    expect(rebuildQuickText(rows, indices, ['你好', '世界'])).toBe('你好\n\n世界\n');
    expect(() => rebuildQuickText(rows, indices, ['你好'])).toThrow('译文行数与原文不一致');
  });

  it('translates through the injected backend and rejects empty or oversized text', async () => {
    expect(await translateQuickText('Hello\n\nWorld', 'zh', 'baidu-llm', echo)).toBe(
      '译:Hello\n\n译:World',
    );
    await expect(translateQuickText('  \n ', 'zh', 'deepl', echo)).rejects.toThrow(
      '请输入要翻译的文本',
    );
    await expect(
      translateQuickText('x'.repeat(MAX_QUICK_TEXT_CHARS + 1), 'zh', 'deepl', echo),
    ).rejects.toThrow('文本过长');
  });

  it('builds file names only from enums, a timestamp and a random suffix', () => {
    const name = quickFileName('zh', 'baidu-doc', 'docx');
    expect(name).toMatch(/^quick-\d{14}-[a-f0-9]{8}\.zh\.baidu-doc\.docx$/);
    expect(name).not.toContain('/');
    expect(quickFileName('zh', 'deepl', 'txt')).not.toBe(name);
  });
});

describe('快捷翻译路由接线', () => {
  it('has text and file endpoints with a fixed baidu-doc branch for binary documents', () => {
    const server = read('server/index.ts');
    expect(server).toContain("app.post('/api/quick-translate/text'");
    expect(server).toContain("app.post('/api/quick-translate/file'");
    expect(server).toContain('translateQuickText');
    expect(server).toContain('translateDocument');
    expect(server).toContain("effectiveBackend = 'baidu-doc'");
    expect(server).toContain("'/outputs/' + encodeURIComponent(name)");
  });

  it('exposes a fixed floating entry instead of a hidden settings button', () => {
    const app = read('web/App.tsx');
    expect(app).toContain('quick-translate-fab');
    expect(app).toContain('!dialogOpen && (');
    expect(app).toContain('setQuickTranslateOpen(true)');
    expect(app).toContain("(notice ? ' with-notice' : '')");
    expect(read('web/styles.css')).toContain('.quick-translate-fab');
    expect(read('web/SettingsPanel.tsx')).not.toContain('onQuickTranslate');
  });
});
