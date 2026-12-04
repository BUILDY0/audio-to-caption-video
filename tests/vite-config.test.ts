import config from '../vite.config';
describe('开发服务代理边界', () => {
  it('真实 API 路由匹配代理，但前端 api.ts 模块不匹配', () => {
    const keys = Object.keys(config.server?.proxy ?? {});
    const matches = (path: string) =>
      keys.some((key) => (key.startsWith('^') ? new RegExp(key).test(path) : path.startsWith(key)));
    expect(matches('/api/health')).toBe(true);
    expect(matches('/api/models/list')).toBe(true);
    expect(matches('/api.ts')).toBe(false);
    expect(matches('/api.ts?t=123')).toBe(false);
  });
});
