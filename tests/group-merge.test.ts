import { safeOutputName } from '../server/assets';
import {
  captionMergeProductName,
  groupKey,
  mergeProductName,
  outputStem,
  parseTokens,
  planGroupMerges,
  resourcePool,
  sortByTokens,
  tokenIndex,
  type GroupVideo,
} from '../web/group-merge';
const videos: GroupVideo[] = [
  { id: '1', name: 'Lesson1-intro.mp4', stem: 'L1-intro' },
  { id: '2', name: 'Lesson1-recap.mp4', stem: 'L1-recap' },
  { id: '3', name: 'Lesson2-intro.mp4', stem: 'L2-intro' },
  { id: '4', name: 'Lesson2-recap.mp4', stem: 'L2-recap' },
  { id: '5', name: 'random.mp4', stem: 'random' },
];
const time = '20261209-120000';
describe('分组依据正则', () => {
  it('有捕获组取索引 1，否则取索引 0，未匹配或空串舍弃', () => {
    expect(groupKey('Lesson12-intro.mp4', /Lesson(\d+)/)).toBe('12');
    expect(groupKey('Lesson12-intro.mp4', /Lesson\d+/)).toBe('Lesson12');
    expect(groupKey('Lesson12-intro.mp4', /Lesson(\d+)?/)).toBe('12');
    expect(groupKey('random.mp4', /Lesson(\d+)/)).toBeUndefined();
    expect(groupKey('random.mp4', /(nothing)?/)).toBeUndefined();
  });
  it('无效正则不抛异常，返回可展示的错误', () => {
    expect(planGroupMerges(videos, '', '', time).error).toContain('请填写');
    expect(planGroupMerges(videos, '(', '', time).error).toContain('分组正则无效');
  });
});
describe('排序 token', () => {
  it('英文逗号分隔并去掉空白', () => {
    expect(parseTokens('recap, intro ,,')).toEqual(['recap', 'intro']);
    expect(parseTokens('  ')).toEqual([]);
  });
  it('命中索引小的优先，命中优先于未命中，都没命中位置不变', () => {
    expect(tokenIndex('Lesson1-recap.mp4', ['intro', 'recap'])).toBe(1);
    expect(tokenIndex('random.mp4', ['intro', 'recap'])).toBe(-1);
    const items = ['Lesson1-intro.mp4', 'Lesson1-recap.mp4', 'random.mp4', 'Lesson2-intro.mp4'];
    expect(sortByTokens(items, ['recap', 'intro'], (name) => name)).toEqual([
      'Lesson1-recap.mp4',
      'Lesson1-intro.mp4',
      'Lesson2-intro.mp4',
      'random.mp4',
    ]);
    expect(sortByTokens(items, [], (name) => name)).toEqual(items);
    expect(sortByTokens(items, ['zzz'], (name) => name)).toEqual(items);
  });
});
describe('当前资源池展示', () => {
  it('按勾选顺序列出文件名，并实时标注分组 key 与命中 token', () => {
    const pool = resourcePool(videos, 'Lesson(\\d+)', 'recap, intro');
    expect(pool.map((item) => [item.index + 1, item.video.name])).toEqual(
      videos.map((video, index) => [index + 1, video.name]),
    );
    expect(pool.map((item) => item.key)).toEqual(['1', '1', '2', '2', undefined]);
    expect(pool.map((item) => item.token)).toEqual([
      'intro',
      'recap',
      'intro',
      'recap',
      undefined,
    ]);
    expect(resourcePool(videos, '', '')[0].key).toBeUndefined();
    expect(resourcePool(videos, '(', 'recap')[0].key).toBeUndefined();
  });
});
describe('分组合并计划', () => {
  it('按 key 分组、组内按 token 排序、以排序第一的文件名命名产物', () => {
    const plan = planGroupMerges(videos, 'Lesson(\\d+)', 'recap, intro', time);
    expect(plan.error).toBe('');
    expect(plan.discarded).toBe(1);
    expect(plan.groups.map((group) => group.key)).toEqual(['1', '2']);
    expect(plan.groups.map((group) => group.videos.map((video) => video.id))).toEqual([
      ['2', '1'],
      ['4', '3'],
    ]);
    expect(plan.groups.map((group) => group.name)).toEqual([
      'L1-recap-merge-' + time + '.mp4',
      'L2-recap-merge-' + time + '.mp4',
    ]);
  });
  it('留空排序 token 保持默认顺序，跳过单视频分组', () => {
    const plan = planGroupMerges(videos.slice(0, 4), 'Lesson\\d+', '', time);
    expect(plan.groups).toHaveLength(2);
    expect(plan.groups[0].videos.map((video) => video.id)).toEqual(['1', '2']);
    expect(plan.groups[0].name).toBe('L1-intro-merge-' + time + '.mp4');
    expect(plan.singles).toBe(0);
    expect(planGroupMerges(videos, 'Lesson(\\d+)', '', time).singles).toBe(0);
    const single = planGroupMerges(
      [...videos.slice(0, 2), { id: 'a', name: 'Lesson9.mp4', stem: 'L9' }],
      'Lesson(\\d+)',
      '',
      time,
    );
    expect(single.singles).toBe(1);
    expect(single.groups).toHaveLength(1);
  });
  it('分组内数量不设上限，超过十个也照样成组', () => {
    const many = Array.from({ length: 25 }, (_, index) => ({
      id: String(index),
      name: `Lesson1-part${index}.mp4`,
      stem: `L1-part${index}`,
    }));
    const plan = planGroupMerges(many, 'Lesson(\\d+)', '', time);
    expect(plan.error).toBe('');
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].videos).toHaveLength(25);
  });
  it('字幕分组沿用同一套分组与排序，只替换产物名规则', () => {
    const plan = planGroupMerges(videos, 'Lesson(\\d+)', 'recap, intro', time, captionMergeProductName);
    expect(plan.groups.map((group) => group.videos.map((video) => video.id))).toEqual([
      ['2', '1'],
      ['4', '3'],
    ]);
    expect(plan.groups.map((group) => group.name)).toEqual([
      'L1-recap-captions-' + time + '.srt',
      'L2-recap-captions-' + time + '.srt',
    ]);
    expect(captionMergeProductName('L1', time)).toBe('L1-captions-' + time + '.srt');
  });
  it('产物名前缀与服务端 safeOutputName 一致', () => {
    for (const name of ['a.ogg', '中文 视频.mp4', 'a.b.c.wav', 'bad:name?.mp3', ' .mp4'])
      expect(outputStem(name)).toBe(safeOutputName(name));
    expect(mergeProductName(outputStem('a.ogg'), time)).toBe('a-merge-' + time + '.mp4');
  });
});
