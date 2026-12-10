import { cleanChildEnv } from '../server/paths';

describe('启动子进程的 HTTPS 证书校验', () => {
  it('清理终端注入的 TLS 豁免且不改原环境', () => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' };
    delete env.NODE_USE_ENV_PROXY;
    const clean = cleanChildEnv(env);
    expect(clean.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
    expect(clean).not.toBe(env);
    expect(env.NODE_TLS_REJECT_UNAUTHORIZED).toBe('0');
  });

  it('代理启动保留豁免，正常环境不做改动', () => {
    const proxy = { NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_USE_ENV_PROXY: '1' };
    expect(cleanChildEnv(proxy).NODE_TLS_REJECT_UNAUTHORIZED).toBe('0');
    const normal = { ACV_TEST: '1' };
    expect(cleanChildEnv(normal)).toEqual(normal);
  });
});
