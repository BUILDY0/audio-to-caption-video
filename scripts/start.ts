import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runCleanupOnExit, runStartupCleanup } from '../server/process';
import { cleanChildEnv } from '../server/paths';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;
const serverOnly = process.argv.slice(2).includes('--server-only');
const childEnv = cleanChildEnv(process.env);
await runStartupCleanup();
const children = [
  spawn(node, ['--import', 'tsx', path.join(root, 'server/index.ts')], {
    cwd: root,
    stdio: 'inherit',
    env: { ...childEnv, ACV_START_WRAPPER: '1' },
  }),
  ...(serverOnly
    ? []
    : [
        spawn(node, [path.join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1'], {
          cwd: root,
          stdio: 'inherit',
          env: childEnv,
        }),
      ]),
];
const exits = children.map(
  (child) =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('close', () => resolve());
    }),
);
let stopping = false;
const stop = (detached = false) => {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  // cleanup.mjs --apply refuses to run while the API is still listening.
  void Promise.all(exits)
    .then(() => runCleanupOnExit({ detached }))
    .then(() => {
      // The console is gone; don't wait for Windows' forced SIGHUP termination.
      if (detached) process.exit(0);
    });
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
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
// Closing the console window / Ctrl+Break: the cleaner must outlive the console.
process.on('SIGHUP', () => stop(true));
process.on('SIGBREAK', () => stop(true));
console.log(
  '\n音频字幕视频 · ' +
    (serverOnly ? 'API http://localhost:3001' : '开发GUI http://localhost:5173 / API http://localhost:3001') +
    '\n',
);
if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' && !process.env.NODE_USE_ENV_PROXY)
  console.log('已恢复 HTTPS 证书校验（启动子进程时忽略终端注入的 NODE_TLS_REJECT_UNAUTHORIZED=0）');
