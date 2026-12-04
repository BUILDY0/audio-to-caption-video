import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const git = (args) => {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(r.stderr || 'Git check failed');
  return r.stdout;
};
const names = git(['ls-files', '--cached', '-z']).split('\u0000').filter(Boolean);
const forbidden =
  /^(?:\.cache|\.data|\.workbuddy|node_modules|dist|out|output|uploads|models|\.venv|venv|\.idea|\.vscode|\.claude|\.agents)\//;
const media = /\.(?:mp3|wav|m4a|mp4|srt|aac|flac|ogg|opus|webm|safetensors|pem|key)$/i;
const warnings = [],
  sizes = [];
for (const name of names) {
  if (
    forbidden.test(name) ||
    media.test(name) ||
    (/^\.env(?:\.|$)/.test(name) && name !== '.env.example')
  )
    warnings.push(name + ' : local/private file');
  let data;
  try {
    data = readFileSync(path.join(root, name));
  } catch {
    continue;
  }
  sizes.push({ path: name, bytes: data.length });
  if (data.length >= 100 * 1024 * 1024) warnings.push(name + ' : exceeds GitHub 100MiB limit');
  if (!/\.(?:ttf|woff2|png|jpg|jpeg|webp)$/.test(name)) {
    const text = data.toString('utf8');
    for (const [label, regex] of [
      ['personal machine path', /[A-Z]:[\\/](?:Users|project)[\\/]/i],
      ['private npm mirror', /mirrors\.tencent\.com/],
      ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
      ['GitHub credential', /\b(?:gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{30,})\b/],
    ])
      if (name !== 'scripts/check-repository.mjs' && regex.test(text))
        warnings.push(name + ' : ' + label);
  }
}
if (!names.length) warnings.push('No tracked files; stage the publication first.');
if (warnings.length) {
  console.error(warnings.join('\n'));
  process.exitCode = 1;
} else {
  console.log(
    'Repository check passed: ' +
      names.length +
      ' tracked files, ' +
      (sizes.reduce((n, f) => n + f.bytes, 0) / 1024 / 1024).toFixed(2) +
      ' MiB total.',
  );
  console.log('Largest files:', sizes.sort((a, b) => b.bytes - a.bytes).slice(0, 5));
}
