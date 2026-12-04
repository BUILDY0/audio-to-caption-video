import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { readFile, writeFile, stat } from 'node:fs/promises';
import type { MultipartFile } from '@fastify/multipart';
import { DATA, UPLOADS, API_ORIGIN } from './paths';
export type Asset = {
  id: string;
  name: string;
  filename: string;
  kind: 'audio' | 'image';
  url: string;
  bytes: number;
};
export const assets = new Map<string, Asset>();
export async function loadAssets() {
  try {
    const list = JSON.parse(await readFile(path.join(DATA, 'assets.json'), 'utf8')) as Asset[];
    for (const a of list) assets.set(a.id, a);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}
export async function saveUpload(part: MultipartFile) {
  const ext = path.extname(part.filename).toLowerCase();
  const image = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
  if (
    !image &&
    !['.mp3', '.wav', '.m4a', '.mp4', '.aac', '.flac', '.ogg', '.opus', '.webm'].includes(ext)
  )
    throw new Error('不支持该文件类型');
  const id = randomUUID(),
    filename = id + ext;
  const destination = path.join(UPLOADS, filename);
  await pipeline(part.file, createWriteStream(destination, { flags: 'wx' }));
  if (part.file.truncated) throw new Error('文件超过 2GB 限制');
  const bytes = (await stat(destination)).size;
  if (image && bytes > 20 * 1024 * 1024) throw new Error('背景图片不能超过 20MB');
  const asset: Asset = {
    id,
    name: part.filename,
    filename,
    kind: image ? 'image' : 'audio',
    url: API_ORIGIN + '/media/' + filename,
    bytes,
  };
  assets.set(id, asset);
  await writeFile(path.join(DATA, 'assets.json'), JSON.stringify([...assets.values()], null, 2));
  return asset;
}
export function getAsset(id: string, kind?: Asset['kind']) {
  const asset = assets.get(id);
  if (!asset || (kind && asset.kind !== kind)) throw new Error('找不到上传文件，请重新上传');
  return asset;
}
export function safeOutputName(name: string) {
  return (
    path
      .parse(path.basename(name))
      .name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/[. ]+$/, '')
      .slice(0, 100) || 'audio'
  );
}
