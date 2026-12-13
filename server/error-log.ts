import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { DATA } from './paths';

/** 只写本地 .data/logs/：该目录已被 .gitignore 忽略，日志不会进入仓库。 */
const LOG_DIR = path.join(DATA, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'errors.log');
const ROTATED_FILE = path.join(LOG_DIR, 'errors.1.log');
const MAX_BYTES = 1024 * 1024;

/** 在线翻译后端的报错文本可能带上密钥，落盘前统一打码。 */
function redact(text: string) {
  return text.replace(
    /((?:api[_-]?key|appkey|secret|token|password|authorization|access[_-]?key|sign)\s*[=:]\s*)([^\s&"',;]+)/gi,
    '$1***',
  );
}

function errorText(error: unknown) {
  if (error instanceof Error) return error.stack || `${error.name}: ${error.message}`;
  return String(error);
}

/** 同步追加，保证进程即将退出时也能落盘；日志自身出错时静默，不掩盖原始错误。 */
export function logError(scope: string, error: unknown, context?: Record<string, unknown>) {
  try {
    const lines = [`[${new Date().toISOString()}] [${scope}]`, redact(errorText(error))];
    if (context) lines.push('context: ' + redact(JSON.stringify(context)));
    const entry = lines.join('\n') + '\n';
    mkdirSync(LOG_DIR, { recursive: true });
    try {
      if (statSync(LOG_FILE).size > MAX_BYTES) {
        rmSync(ROTATED_FILE, { force: true });
        renameSync(LOG_FILE, ROTATED_FILE);
      }
    } catch {} // 日志文件还不存在时无需轮转
    appendFileSync(LOG_FILE, entry, 'utf8');
  } catch {}
}

/** 未捕获异常 / 未处理的 Promise 拒绝：仅落盘，随后仍按 Node 默认行为退出。 */
export function installCrashLogger() {
  process.on('uncaughtException', (error) => {
    logError('uncaughtException', error);
    throw error;
  });
}
