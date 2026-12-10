import { access, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const root = path.resolve(import.meta.dirname, '..');
let failed = false;
const report = (level, text) => {
  console.log('[' + level + '] ' + text);
  if (level === 'ERROR') failed = true;
};
const [major, minor] = process.versions.node.split('.').map(Number);
if ((major === 22 && minor >= 13) || major === 24)
  report('OK', 'Node ' + process.versions.node + ' / ' + process.platform + ' ' + process.arch);
else report('ERROR', '请使用 Node 22.13+（推荐22.23.4）或24 LTS');
try {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    const installed = JSON.parse(
      await readFile(path.join(root, 'node_modules', name, 'package.json'), 'utf8'),
    );
    if (installed.version !== version) throw new Error(name + ' 版本不一致');
  }
  report('OK', '本地依赖版本与package.json匹配');
} catch (error) {
  report('ERROR', '依赖未安装或不一致：' + error.message + '；请运行npm ci');
}
try {
  const manifest = JSON.parse(
    await readFile(path.join(root, 'public/fonts/manifest.json'), 'utf8'),
  );
  for (const entry of manifest.fonts) {
    const data = await readFile(path.join(root, 'public/fonts', entry.file));
    if (
      data.length !== entry.bytes ||
      createHash('sha256').update(data).digest('hex') !== entry.sha256
    )
      throw new Error(entry.file + '校验失败');
  }
  report('OK', '本地字体与SHA256校验通过');
} catch (error) {
  report('ERROR', '字体不完整：' + error.message);
}
for (const port of [5173, 3001, 3002]) {
  const free = await new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
  report(free ? 'OK' : 'WARN', '端口 ' + port + (free ? '可用' : '已占用（若已启动本项目可忽略）'));
}
if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0')
  report(
    'WARN',
    'NODE_TLS_REJECT_UNAUTHORIZED=0 会关闭 HTTPS 证书校验；npm run dev / npm run server 启动子进程时会自动清理（start:proxy 代理启动除外）',
  );
const cache = path.join(root, '.cache', 'audio-caption-tool');
report('INFO', '模型缓存 ' + cache);
try {
  await access(
    path.join(
      cache,
      'whisper.cpp/build/bin',
      process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli',
    ),
  );
  report('OK', 'CPU引擎已缓存');
} catch {
  report('INFO', 'CPU引擎将首次转录时自动安装；不是启动GUI的前置依赖');
}
if (process.platform === 'linux')
  for (const tool of ['git', 'make', 'cmake', 'c++']) {
    const result = spawnSync(tool, ['--version'], { stdio: 'ignore' });
    report(result.status === 0 ? 'OK' : 'WARN', 'Linux CPU源码构建工具 ' + tool);
  }
if (process.argv.includes('--gpu')) {
  const venvPython = path.join(
    root,
    '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
  const python = process.env.ACV_PYTHON ?? (existsSync(venvPython) ? venvPython : 'python');
  report('INFO', 'GPU Python ' + python);
  const result = spawnSync(
    python,
    [path.join(root, 'server/asr/gpu_bridge.py'), 'probe'],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 },
  );
  if (result.error) report('WARN', '可选GPU探测：' + result.error.message);
  else report('INFO', '可选GPU探测：' + result.stdout.trim());
}
report('INFO', 'GUI开发端口5173；生产预览3001；工作台按需3002。CPU无需Python/CUDA/系统ffmpeg。');
process.exitCode = failed ? 1 : 0;
