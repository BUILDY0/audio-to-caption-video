import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { formSchema, type FormSettings } from '../src/schema';
import { API_ORIGIN, PRESETS, UPLOADS } from './paths';
import { assets } from './assets';
const UUID = '[a-f0-9-]{36}';
const folderPattern = new RegExp('^' + UUID + '$');
const filePattern = new RegExp('^' + UUID + '\\.(?:png|jpg|jpeg|webp)$');
export const PRESET_PREFIX = '/presets/';
const absolutePrefix = API_ORIGIN + PRESET_PREFIX;
export function presetImageUrl(folder: string, filename: string) {
  return absolutePrefix + folder + '/' + filename;
}
export function parsePresetImageUrl(url: string) {
  if (!url.startsWith(absolutePrefix)) return null;
  const parts = url.slice(absolutePrefix.length).split('/');
  if (parts.length !== 2 || !folderPattern.test(parts[0]) || !filePattern.test(parts[1]))
    return null;
  return { folder: parts[0], filename: parts[1] };
}
// Absolute URL -> absolute file path, rebuilt from the preset folder on startup.
export const presetImages = new Map<string, string>();
export async function loadPresetAssets(root = PRESETS) {
  presetImages.clear();
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !folderPattern.test(entry.name)) continue;
    const folder = path.join(root, entry.name);
    for (const file of await readdir(folder)) {
      if (filePattern.test(file))
        presetImages.set(presetImageUrl(entry.name, file), path.join(folder, file));
    }
  }
}
export function isKnownImageUrl(url: string) {
  return (
    Array.from(assets.values()).some((a) => a.kind === 'image' && a.url === url) ||
    presetImages.has(url)
  );
}
// Only folders fully covered by the overwritten preset's old URLs are removable;
// other browsers' localStorage presets are unknown to this request and stay intact.
async function prunePresetAssets(obsolete: Set<string>, keep: Set<string>, root = PRESETS) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !folderPattern.test(entry.name)) continue;
    const folder = path.join(root, entry.name);
    const files = await readdir(folder);
    const urls = files.map((file) => presetImageUrl(entry.name, file));
    if (urls.some((url) => keep.has(url))) continue;
    if (urls.length && !urls.every((url) => obsolete.has(url))) continue;
    await rm(folder, { recursive: true });
    for (const url of urls) presetImages.delete(url);
  }
}
// Every save gets a fresh folder; only the overwritten preset's old copies are pruned.
export async function savePresetAssets(
  raw: unknown,
  keepUrls: string[] = [],
  replaceUrls: string[] = [],
  root = PRESETS,
): Promise<FormSettings> {
  const settings = formSchema.parse(raw);
  const folder = randomUUID();
  const destination = path.join(root, folder);
  const copied = new Map<string, string>();
  const result = { ...settings };
  try {
    await mkdir(destination);
    for (const key of ['titleImage', 'bgImage'] as const) {
      const url = settings[key];
      if (!url) continue;
      const uploaded = Array.from(assets.values()).find(
        (a) => a.kind === 'image' && a.url === url,
      );
      const source = uploaded
        ? path.join(UPLOADS, uploaded.filename)
        : parsePresetImageUrl(url)
          ? presetImages.get(url)
          : undefined;
      if (!source || !filePattern.test(path.basename(source)))
        throw new Error((key === 'bgImage' ? '背景图片' : '标题图片') + '必须先通过本机上传');
      let target = copied.get(source);
      if (!target) {
        const filename = path.basename(source);
        try {
          await copyFile(source, path.join(destination, filename));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT')
            throw new Error('预设图片文件已丢失，请重新上传图片');
          throw e;
        }
        target = presetImageUrl(folder, filename);
        copied.set(source, target);
        presetImages.set(target, path.join(destination, filename));
      }
      result[key] = target;
    }
  } catch (e) {
    for (const url of copied.values()) presetImages.delete(url);
    await rm(destination, { recursive: true, force: true });
    throw e;
  }
  const obsolete = new Set(replaceUrls.filter((url) => parsePresetImageUrl(url)));
  await prunePresetAssets(obsolete, new Set([...keepUrls, ...copied.values()]), root);
  return result;
}
let chain = Promise.resolve();
export function queuePresetSave(raw: unknown, keepUrls: string[], replaceUrls: string[]) {
  const request = chain.then(() => savePresetAssets(raw, keepUrls, replaceUrls));
  chain = request.then(
    () => {},
    () => {},
  );
  return request;
}
