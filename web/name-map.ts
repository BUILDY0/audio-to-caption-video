// public/name-map.json: { "filename(不带扩展名)": "独立标题" }
// 导入音频时按文件名（不含扩展名）完全匹配，自动填写待提交列表的「独立标题」。
export type NameMap = Record<string, string>;
const NAME_MAP_URL = '/name-map.json';
const MAX_TITLE_LENGTH = 200;
export function parseNameMap(value: unknown): NameMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const map: NameMap = Object.create(null);
  for (const [key, name] of Object.entries(value)) {
    if (key && typeof name === 'string' && name.length <= MAX_TITLE_LENGTH) map[key] = name;
  }
  return map;
}
export function stemName(fileName: string) {
  return fileName.replace(/\.[^.]+$/, '');
}
export function mappedTitle(map: NameMap, fileName: string): string {
  const stem = stemName(fileName);
  return Object.prototype.hasOwnProperty.call(map, stem) ? map[stem] : '';
}
let pending: Promise<NameMap> | null = null;
export function loadNameMap(): Promise<NameMap> {
  pending ??= fetch(NAME_MAP_URL)
    .then((response) => {
      if (!response.ok) throw new Error('名称映射读取失败');
      return response.json();
    })
    .then(parseNameMap)
    .catch(() => {
      // 映射文件缺失或改坏不阻塞上传，下次上传再试。
      pending = null;
      return {};
    });
  return pending;
}
