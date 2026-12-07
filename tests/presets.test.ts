import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../server/paths';
import {
  isKnownImageUrl,
  loadPresetAssets,
  parsePresetImageUrl,
  presetImageUrl,
  presetImages,
  savePresetAssets,
} from '../server/presets';
import { defaultForm } from '../src/schema';
const id = (n: string) =>
  [n.repeat(8), n.repeat(4), n.repeat(4), n.repeat(4), n.repeat(12)].join('-');
const image = id('a') + '.png';
const stale = id('b') + '.png';
const kept = id('c') + '.png';
const cacheRoot = path.join(ROOT, '.cache');
let sandbox = '', source: string, root: string;
beforeEach(async () => {
  // .cache is gitignored, so a clean CI checkout has no parent dir for mkdtemp.
  await mkdir(cacheRoot, { recursive: true });
  sandbox = await mkdtemp(path.join(cacheRoot, 'presets-test-'));
  source = path.join(sandbox, 'source');
  root = path.join(sandbox, 'presets');
  await Promise.all([mkdir(source), mkdir(root)]);
  await writeFile(path.join(source, image), 'image bytes');
  presetImages.clear();
});
afterEach(async () => {
  presetImages.clear();
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
  sandbox = '';
});
describe('预设图片副本', () => {
  it('仅接受本机预设目录下的 UUID 文件名', () => {
    expect(parsePresetImageUrl(presetImageUrl(id('a'), image))).toEqual({
      folder: id('a'),
      filename: image,
    });
    for (const url of [
      'https://example.com/presets/' + id('a') + '/' + image,
      'http://127.0.0.1:3001/presets/../' + image,
      'http://127.0.0.1:3001/presets/' + id('a') + '/secret.wav',
      'http://127.0.0.1:3001/media/' + image,
    ])
      expect(parsePresetImageUrl(url)).toBeNull();
  });
  it('保存时复制到新文件夹、重写地址并只清理被覆盖预设的旧副本', async () => {
    const existing = presetImageUrl(id('a'), image);
    presetImages.set(existing, path.join(source, image));
    const staleFolder = path.join(root, id('b')),
      keptFolder = path.join(root, id('c')),
      otherFolder = path.join(root, id('d'));
    await Promise.all([mkdir(staleFolder), mkdir(keptFolder), mkdir(otherFolder)]);
    await Promise.all([
      writeFile(path.join(staleFolder, stale), 'orphan'),
      writeFile(path.join(keptFolder, kept), 'still used'),
      writeFile(path.join(otherFolder, image), 'other browser'),
    ]);
    const keptUrl = presetImageUrl(id('c'), kept),
      otherUrl = presetImageUrl(id('d'), image);
    const saved = await savePresetAssets(
      { ...defaultForm, titleImage: existing, bgImage: existing },
      [keptUrl],
      [presetImageUrl(id('b'), stale)],
      root,
    );
    const parsed = parsePresetImageUrl(saved.titleImage!);
    expect(parsed).not.toBeNull();
    expect(parsed!.folder).not.toBe(id('a'));
    expect(saved.bgImage).toBe(saved.titleImage);
    expect(isKnownImageUrl(saved.titleImage!)).toBe(true);
    expect(await readFile(path.join(root, parsed!.folder, image), 'utf8')).toBe('image bytes');
    expect(await readdir(staleFolder).catch(() => [])).toEqual([]);
    expect(await readdir(keptFolder)).toEqual([kept]);
    expect(await readdir(otherFolder)).toEqual([image]);
    await loadPresetAssets(root);
    expect([...presetImages.keys()].sort()).toEqual([saved.titleImage, keptUrl, otherUrl].sort());
    expect(isKnownImageUrl(existing)).toBe(false);
  });
  it('未上传/不存在的图片地址被拒绝且不留下新文件夹', async () => {
    await expect(
      savePresetAssets({ ...defaultForm, bgImage: 'https://example.com/cover.png' }, [], [], root),
    ).rejects.toThrow('背景图片');
    presetImages.set(presetImageUrl(id('d'), stale), path.join(source, stale));
    await expect(
      savePresetAssets(
        { ...defaultForm, titleImage: presetImageUrl(id('d'), stale) },
        [],
        [],
        root,
      ),
    ).rejects.toThrow('预设图片文件已丢失');
    expect(await readdir(root)).toEqual([]);
  });
});
