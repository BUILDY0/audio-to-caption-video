import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;
const children = [
  spawn(node, ['--import', 'tsx', path.join(root, 'server/index.ts')], {
    cwd: root,
    stdio: 'inherit',
  }),
  spawn(node, [path.join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1'], {
    cwd: root,
    stdio: 'inherit',
  }),
];
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
};
for (const child of children) {
  child.on('error', (e) => {
    console.error(e);
    stop();
    process.exitCode = 1;
  });
  child.on('exit', (code) => {
    if (!stopping) {
      stop();
      process.exitCode = code ?? 1;
    }
  });
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
console.log('\n音频字幕视频 · 开发GUI http://localhost:5173 / API http://localhost:3001\n');
