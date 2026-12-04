import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const root = path.resolve(import.meta.dirname, '..');
const destination = path.join(root, 'public/fonts');
await mkdir(destination, { recursive: true });
const sources = [
  {
    family: 'Source Sans 3',
    directory: 'sourcesans3',
    file: 'SourceSans3[wght].ttf',
    output: 'source-sans-3-variable.ttf',
  },
  {
    family: 'Noto Sans SC',
    directory: 'notosanssc',
    file: 'NotoSansSC[wght].ttf',
    output: 'noto-sans-sc-variable.ttf',
  },
  {
    family: 'IBM Plex Mono',
    directory: 'ibmplexmono',
    file: 'IBMPlexMono-Medium.ttf',
    output: 'ibm-plex-mono-medium.ttf',
  },
];
const entries = await Promise.all(
  sources.map(async (source) => {
    const url =
      'https://raw.githubusercontent.com/google/fonts/main/ofl/' +
      source.directory +
      '/' +
      encodeURIComponent(source.file);
    const response = await fetch(url);
    if (!response.ok) throw new Error(source.family + ' download HTTP ' + response.status);
    const data = new Uint8Array(await response.arrayBuffer());
    const sfnt = Array.from(data.slice(0, 4)).join(',');
    if (sfnt !== '0,1,0,0' && new TextDecoder().decode(data.slice(0, 4)) !== 'OTTO')
      throw new Error('Not a font: ' + source.family);
    await writeFile(path.join(destination, source.output), data);
    const licenseUrl =
      'https://raw.githubusercontent.com/google/fonts/main/ofl/' + source.directory + '/OFL.txt';
    const licenseResponse = await fetch(licenseUrl);
    if (!licenseResponse.ok) throw new Error('Missing license');
    const license = await licenseResponse.text();
    if (!license.includes('SIL OPEN FONT LICENSE')) throw new Error('Unexpected license');
    await writeFile(path.join(destination, source.directory + '-OFL.txt'), license);
    const entry = {
      family: source.family,
      file: source.output,
      bytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
      source: url,
      license: source.directory + '-OFL.txt',
    };
    console.log(JSON.stringify(entry));
    return entry;
  }),
);
await writeFile(
  path.join(destination, 'manifest.json'),
  JSON.stringify({ fonts: entries }, null, 2),
);
