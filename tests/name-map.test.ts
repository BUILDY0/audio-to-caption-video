import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/paths';
import { loadNameMap, mappedTitle, parseNameMap, stemName } from '../web/name-map';

const raw = JSON.parse(readFileSync(path.join(ROOT, 'public/name-map.json'), 'utf8'));
const map = parseNameMap(raw);

describe('文件名 → 独立标题映射', () => {
  it('键为不带扩展名的 filename，值为名称', () => {
    expect(Object.keys(map)).toHaveLength(1197);
    for (const [key, value] of Object.entries(map)) {
      expect(key).not.toMatch(/\.[^.]+$/);
      expect(typeof value).toBe('string');
      expect(value.length).toBeGreaterThan(0);
      expect(value.length).toBeLessThanOrEqual(200);
    }
  });
  it('完全匹配 filename 才自动填写', () => {
    expect(mappedTitle(map, 'englishpod_0001pb.mp3')).toBe('EP001 | Elementary - Difficult Customer');
    expect(mappedTitle(map, 'englishpod_0001pb.wav')).toBe('EP001 | Elementary - Difficult Customer');
    expect(mappedTitle(map, 'englishpod_0001PB.mp3')).toBe('');
    expect(mappedTitle(map, 'x_englishpod_0001pb.mp3')).toBe('');
    expect(mappedTitle(map, 'englishpod_0001pb')).toBe('EP001 | Elementary - Difficult Customer');
    expect(mappedTitle(map, 'toString')).toBe('');
    expect(stemName('a.b.c.mp3')).toBe('a.b.c');
  });
  it('初版覆盖 EP / DC / TJI 三类命名规则', () => {
    expect(map['englishpod_0001dg']).toBe('EP001 | Elementary - Difficult Customer');
    expect(map['englishpod_0365pb']).toBe('EP365 | Daily Life - Household Chores');
    expect(map['englishpod_0103pb']).toBe("EP103 | Elementary - Baby, I'm Sorry");
    expect(map['englishpod_DC0001pr']).toBe('DC001 | Harry Potter And The Half Blood Prince');
    expect(map['englishpod_DC0007pr']).toBe('DC007 | Lord Of The Rings');
    expect(map['englishpod_TJI0001pr']).toBe('TJI001 | Welcome to EnglishPod');
    expect(map['englishpod_TJI0010pr']).toBe('TJI010 | Jeking in the studio!');
    expect(map['englishpod_TJI0051pr']).toBe('TJI051 | Talking With Scarlet & Halloween Special!');
  });
  it('结尾的罗马数字统一改为阿拉伯数字', () => {
    expect(Object.values(map).some((value) => /(?:\s|^)[IVX]+$/.test(value))).toBe(false);
    expect(map['englishpod_0011pb']).toBe('EP011 | Upper-Intermediate - New Guy In Town 1');
    expect(map['englishpod_0090pb']).toBe("EP090 | Upper-Intermediate - I'm Sorry I Love You 8");
    expect(map['englishpod_0128pb']).toBe("EP128 | Upper-Intermediate - I'm Sorry I Love You 10");
    expect(map['englishpod_0129pb']).toBe('EP129 | Advanced - Presidential Speech 2');
    expect(map['englishpod_TJI0025pr']).toBe('TJI025 | Boys Vs Girls 2');
  });
  it('解析时过滤非法值', () => {
    expect(parseNameMap(null)).toEqual({});
    expect(parseNameMap([])).toEqual({});
    expect(parseNameMap({ a: 'ok', b: 1, c: null, d: 'x'.repeat(201) })).toEqual({ a: 'ok' });
    const special = parseNameMap(JSON.parse('{"__proto__":"polluted"}'));
    expect(mappedTitle(special, '__proto__.mp3')).toBe('polluted');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
  it('上传音频时把命中结果写入待提交列表的独立标题', () => {
    const app = readFileSync(path.join(ROOT, 'web/App.tsx'), 'utf8');
    expect(app).toContain('await loadNameMap()');
    expect(app).toContain('title: mappedTitle(nameMap, asset.name)');
  });
  it('从 /name-map.json 载入并缓存，失败不阻塞上传', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => raw }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const loaded = await loadNameMap();
      expect(mappedTitle(loaded, 'englishpod_TJI0001pr.mp3')).toBe('TJI001 | Welcome to EnglishPod');
      await loadNameMap();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith('/name-map.json');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
