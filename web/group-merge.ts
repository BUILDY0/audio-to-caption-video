/** 分组合并的纯计算：正则分组、排序 token、产物命名，便于 GUI 与测试共用。 */
export type GroupVideo = {
  id: string;
  /** 视频文件名：正则分组、排序 token 与表格展示的输入。 */
  name: string;
  /** 产物名前缀，来自任务源文件名的安全形式，与服务端命名规则一致。 */
  stem: string;
};
export type MergeGroup = {
  key: string;
  name: string;
  videos: GroupVideo[];
};
export type GroupPlan = {
  groups: MergeGroup[];
  discarded: number;
  singles: number;
  oversized: number;
  error: string;
};
/** 当前资源池的一行：文件名 + 当前正则/token 的实时匹配结果，方便边对照边写正则。 */
export type PoolItem = {
  video: GroupVideo;
  index: number;
  /** 当前正则匹配到的分组 key；undefined 表示该视频会被舍弃。 */
  key?: string;
  /** 命中的排序 token（按数组索引最先命中）。 */
  token?: string;
};
/** 多个 token 用英文逗号分隔；留空表示默认顺序。 */
export function parseTokens(text: string) {
  return text
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean);
}
/** 文件名命中的第一个 token（按数组索引）；未命中返回 -1。 */
export function tokenIndex(name: string, tokens: string[]) {
  return tokens.findIndex((token) => name.includes(token));
}
/** 都命中以 token 索引小的优先；命中优先于未命中；两两未命中位置不变。 */
export function sortByTokens<T>(items: T[], tokens: string[], nameOf: (item: T) => string): T[] {
  const ranks = new Map(items.map((item) => [item, tokenIndex(nameOf(item), tokens)]));
  return [...items].sort((a, b) => {
    const left = ranks.get(a)!,
      right = ranks.get(b)!;
    if (left < 0 && right < 0) return 0;
    if (left < 0) return 1;
    if (right < 0) return -1;
    return left - right;
  });
}
/** 正则捕获模式取索引 1 的串，否则取索引 0；无匹配或空串视为舍弃。 */
export function groupKey(name: string, regex: RegExp) {
  const match = regex.exec(name);
  if (!match) return undefined;
  const key = match[1] ?? match[0];
  return key || undefined;
}
/** 与 server/assets.ts safeOutputName 一致，但不依赖 Node path。 */
export function outputStem(name: string) {
  const base = name.split(/[/\\]/).pop() ?? name;
  return (
    base
      .replace(/\.[^.]*$/, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/[. ]+$/, '')
      .slice(0, 100) || 'audio'
  );
}
/** 与 server/merge.ts timestamp 一致：YYYYMMDD-HHmmss。 */
export function mergeTimestamp(date = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(date.getFullYear()) +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}
export function mergeProductName(stem: string, time: string) {
  return `${stem}-merge-${time}.mp4`;
}
/** 与 server/caption-merge.ts 的命名一致，用于分组合并字幕的产物预览。 */
export function captionMergeProductName(stem: string, time: string) {
  return `${stem}-captions-${time}.srt`;
}
/** 弹窗里的「当前资源池」逐行展示数据；正则无效时只展示文件名，由 plan.error 报错误。 */
export function resourcePool(videos: GroupVideo[], pattern: string, tokenText: string): PoolItem[] {
  let regex: RegExp | undefined;
  if (pattern.trim()) {
    try {
      regex = new RegExp(pattern);
    } catch {}
  }
  const tokens = parseTokens(tokenText);
  return videos.map((video, index) => {
    const rank = tokenIndex(video.name, tokens);
    return {
      video,
      index,
      ...(regex ? { key: groupKey(video.name, regex) } : {}),
      ...(rank >= 0 ? { token: tokens[rank] } : {}),
    };
  });
}
export function planGroupMerges(
  videos: GroupVideo[],
  pattern: string,
  tokenText: string,
  time = mergeTimestamp(),
  productName: (stem: string, time: string) => string = mergeProductName,
): GroupPlan {
  const empty: GroupPlan = { groups: [], discarded: 0, singles: 0, oversized: 0, error: '' };
  if (!pattern.trim()) return { ...empty, error: '请填写分组依据正则。' };
  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch (e) {
    return { ...empty, error: '分组正则无效：' + (e instanceof Error ? e.message : String(e)) };
  }
  const tokens = parseTokens(tokenText);
  const byKey = new Map<string, GroupVideo[]>();
  let discarded = 0;
  for (const video of videos) {
    const key = groupKey(video.name, regex);
    if (key === undefined) {
      discarded++;
      continue;
    }
    byKey.set(key, [...(byKey.get(key) ?? []), video]);
  }
  const groups: MergeGroup[] = [];
  let singles = 0,
    oversized = 0;
  for (const [key, list] of byKey) {
    // 单个视频无法合并，与服务端 2–10 个的限制保持一致。
    if (list.length < 2) {
      singles++;
      continue;
    }
    if (list.length > 10) oversized++;
    const sorted = sortByTokens(list, tokens, (video) => video.name);
    groups.push({ key, name: productName(sorted[0].stem, time), videos: sorted });
  }
  return { groups, discarded, singles, oversized, error: '' };
}
