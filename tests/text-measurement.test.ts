import { textUnits } from '../src/text-measurement';
import { formSchema } from '../src/schema';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/paths';
describe('仅保留显示宽度测量，无估算分段', () => {
  it('英文/CJK显示宽度测量保持文字完整', () => {
    expect(textUnits('Hello')).toBe(5);
    expect(textUnits('你好')).toBe(4);
    expect(textUnits('A 你')).toBe(4);
  });
  it('旧预设自动忽略废弃行长与上下文行数，保留其他设置', () => {
    const form = formSchema.parse({
      captionMaxUnits: 36,
      title: 'keep',
      historyLines: 3,
      upcomingLines: 1,
    });
    expect(form).not.toHaveProperty('captionMaxUnits');
    expect(form).not.toHaveProperty('historyLines');
    expect(form).not.toHaveProperty('upcomingLines');
    expect(form.title).toBe('keep');
  });
  it('前后端不再提供估算切分函数及接口，恢复原模型分段仍可用', () => {
    const app = readFileSync(path.join(ROOT, 'web/App.tsx'), 'utf8');
    const server = readFileSync(path.join(ROOT, 'server/index.ts'), 'utf8');
    expect(app).not.toContain('reflowDraft');
    expect(app).not.toContain('估算时间重新分句');
    expect(server).not.toContain('/api/jobs/:id/reflow');
    expect(server).toContain('/api/jobs/:id/original-segments');
    expect(existsSync(path.join(ROOT, 'src/caption-segmentation.ts'))).toBe(false);
  });
});
