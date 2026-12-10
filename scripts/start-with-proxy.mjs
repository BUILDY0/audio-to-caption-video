import { spawn } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args[0] === '--help' || args[0] === '-h') {
  console.log('用法：npm run start:proxy -- [代理地址，默认 http://127.0.0.1:7890]');
  process.exit(0);
}
const proxy = args[0] || 'http://127.0.0.1:7890';
const [major] = process.versions.node.split('.').map(Number);
if (major < 24) {
  console.error('临时代理启动需要 Node 24+（NODE_USE_ENV_PROXY），当前 ' + process.version);
  process.exit(1);
}

// 只注入本次启动的进程树：系统代理、.env.local 与代码都不改动，退出即失效。
const noProxy = [
  ...new Set([
    ...(process.env.NO_PROXY ?? '').split(',').map((item) => item.trim()).filter(Boolean),
    '127.0.0.1',
    'localhost',
    '::1',
    'api-free.deepl.com',
    'fanyi-api.baidu.com',
  ]),
].join(',');
const env = {
  ...process.env,
  HTTP_PROXY: proxy,
  HTTPS_PROXY: proxy,
  NODE_USE_ENV_PROXY: '1',
  NO_PROXY: noProxy,
};
console.log(`临时代理 ${proxy}（仅本次启动的进程可见，退出即失效）`);
const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'scripts/start.ts')], {
  cwd: root,
  stdio: 'inherit',
  env,
});
child.on('error', (e) => {
  console.error(e);
  process.exitCode = 1;
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    try {
      child.kill(signal);
    } catch {}
  });
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
