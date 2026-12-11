import { openBrowser } from '@remotion/renderer';
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import assert from 'node:assert/strict';
import { OUT, API_ORIGIN } from '../server/paths';
import { speechFixture } from './smoke-utils';
import type { Job } from '../server/batch';
const origin = API_ORIGIN,
  name = 'simple-gui-' + randomUUID().slice(0, 8) + '.wav';
const browser = await openBrowser('chrome', { logLevel: 'error' }),
  errors: string[] = [],
  findings: string[] = [];
try {
  const page = await browser.newPage({
    context: () => null,
    logLevel: 'error',
    indent: false,
    pageIndex: 0,
    onBrowserLog: (log) => {
      if (log.type === 'error') console.error(log.text);
    },
    onLog: () => {},
  });
  page.on('error', (e) => errors.push(e.message));
  const client = page._client();
  client.on('Page.javascriptDialogOpening', () => {
    void (client as unknown as { send(method: string, params: object): Promise<unknown> }).send(
      'Page.handleJavaScriptDialog',
      { accept: false },
    );
  });
  await page.setViewport({ width: 1440, height: 1100, deviceScaleFactor: 1 });
  await page.goto({ url: origin + '/?v=simplified', timeout: 30000 });
  async function until(check: () => Promise<boolean>, label: string, timeout = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await check()) return;
      if (errors.length) throw new Error(errors.join('; '));
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(label + '超时');
  }
  const click = async (text: string) =>
    page.evaluate((text) => {
      const b = Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === text,
      );
      if (!b)
        throw new Error(
          '找不到按钮 ' +
            text +
            '；现有：' +
            Array.from(document.querySelectorAll('button'))
              .map((button) => button.textContent?.trim())
              .filter(Boolean)
              .join(' | '),
        );
      b.click();
    }, text);
  const setValue = async (selector: string, value: string) =>
    page.evaluate(
      (selector, value) => {
        const e = document.querySelector(selector) as
          HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
        if (!e) throw new Error('找不到字段 ' + selector);
        const proto =
          e instanceof HTMLSelectElement
            ? HTMLSelectElement.prototype
            : e instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(e, value);
        e.dispatchEvent(
          new Event(e instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
        );
      },
      selector,
      value,
    );
  const getJob = async (id: string) =>
    fetch(origin + '/api/batch')
      .then((r) => r.json())
      .then((r: { jobs: Job[] }) => r.jobs.find((j) => j.id === id)!);
  const openRow = async (id: string, button: string) =>
    page.evaluate(
      (id, text) => {
        const row = document.querySelector('[data-job-id="' + id + '"]')!;
        Array.from(row.querySelectorAll('button'))
          .find((b) => b.textContent?.trim() === text)!
          .click();
      },
      id,
      button,
    );
  async function chooseFile(filename: string) {
    const encoded = (await readFile(await speechFixture())).toString('base64');
    await page.evaluate(
      (raw, name) => {
        const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
        const d = new DataTransfer();
        d.items.add(new File([bytes], name, { type: 'audio/wav' }));
        const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;
        input.files = d.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
      encoded,
      filename,
    );
    await until(
      () =>
        page.evaluate(
          (name) => document.querySelector('.pending-list')?.textContent?.includes(name) ?? false,
          filename,
        ),
      '上传',
    );
  }
  async function screenshot(name: string) {
    const shot = await client.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
    });
    await writeFile(path.join(OUT, 'validation', name), Buffer.from(shot.value.data, 'base64'));
  }
  await until(
    () =>
      page.evaluate(
        () =>
          document.body.innerText.includes('服务已连接') &&
          Boolean(document.querySelector('[data-video-title]')),
      ),
    'GUI加载',
  );
  assert(
    await page.evaluate(
      () =>
        !document.querySelector('.intro') &&
        !document.querySelector('.steps') &&
        !document.body.innerText.includes('让声音有画面'),
    ),
  );
  await screenshot('gui-simplified.png');
  findings.push('宣传文案/装饰图标/步骤条已移除，默认进入实用工作界面');
  await click('转录');
  await until(
    () =>
      page.evaluate(() =>
        Boolean(
          document.querySelector('select[aria-label="Whisper 模型"] option[value="tiny.en"]'),
        ),
      ),
    '模型',
  );
  await setValue('select[aria-label="Whisper 模型"]', 'tiny.en');
  await setValue('select[aria-label="音频语言"]', 'fr');
  await until(
    () => page.evaluate(() => document.body.textContent?.includes('只支持英语') ?? false),
    '语言校验',
  );
  assert(
    await page.evaluate(
      () => document.querySelector<HTMLButtonElement>('.actions-bar .primary')!.disabled,
    ),
  );
  await setValue('select[aria-label="音频语言"]', 'en');
  await setValue('select[aria-label="转录后端"]', 'auto');
  assert(
    await page.evaluate(
      () =>
        document.querySelector<HTMLSelectElement>('select[aria-label="Whisper 模型"]')!.value ===
        'tiny.en',
    ),
  );
  await setValue('select[aria-label="转录后端"]', 'cpu');
  await click('画面');
  await setValue('input[aria-label="标题"]', '新批次标题 A');
  await setValue('select[aria-label="分辨率"]', '1280x720');
  await setValue('select[aria-label="帧率"]', '24');
  await setValue('select[aria-label="分辨率"]', 'custom');
  await setValue('input[aria-label="画布宽度"]', '721');
  await until(
    () => page.evaluate(() => Boolean(document.querySelector('.actions-bar .inline-error'))),
    '分辨率校验',
  );
  assert(
    await page.evaluate(
      () => document.querySelector<HTMLButtonElement>('.actions-bar .primary')!.disabled,
    ),
  );
  await setValue('select[aria-label="分辨率"]', '1280x720');
  findings.push('模型语言和画布前置校验正常，切换后端保留对应模型');
  await page.evaluate(() => {
    (document.querySelector('.preset-section') as HTMLDetailsElement).open = true;
  });
  await setValue('input[aria-label="预设名称"]', 'gui-test');
  await click('保存');
  await until(
    () =>
      page.evaluate(() =>
        Boolean(document.querySelector('select[aria-label="载入预设"] option[value="gui-test"]')),
      ),
    '保存预设',
  );
  await setValue('input[aria-label="标题"]', 'temporary');
  await setValue('select[aria-label="载入预设"]', 'gui-test');
  await until(
    () =>
      page.evaluate(
        () =>
          document.querySelector<HTMLInputElement>('input[aria-label="标题"]')!.value ===
          '新批次标题 A',
      ),
    '载入预设',
  );
  await chooseFile(name);
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.actions-bar .primary')!.click();
  });
  let id = '';
  await until(async () => {
    const { jobs } = (await fetch(origin + '/api/batch').then((r) => r.json())) as { jobs: Job[] };
    const job = jobs.find((j) => j.name === name);
    if (job?.status === 'error') throw new Error(job.error);
    if (job) id = job.id;
    return job?.status === 'awaiting-review';
  }, '真实CPU转录');
  const source = await getJob(id);
  assert.deepEqual(source.props!.lines, source.sourceCaptions);
  const pendingName = 'pending-' + name;
  await chooseFile(pendingName);
  await openRow(id, '校对');
  await until(
    () => page.evaluate(() => Boolean(document.querySelector('.caption-dialog'))),
    '队列校对',
  );
  // 校对弹窗全屏左右分栏、操作集中在左栏表格顶部、右侧预览与 0.1 步长、行操作
  const layout = await page.evaluate(() => ({
    split: Boolean(document.querySelector('.caption-dialog .dialog-body .caption-preview-pane')),
    stages: document.querySelectorAll('.caption-dialog [data-preview-stage]').length,
    leftTools: Boolean(
      document.querySelector('.caption-editor-pane .caption-pane-head button.primary'),
    ),
    noTopToolbar: !document.querySelector('.caption-toolbar'),
    step: document.querySelector<HTMLInputElement>('input[aria-label="第1行结束时间"]')!.step,
    rowActions: Array.from(document.querySelectorAll('.caption-row-actions .text-button')).map(
      (b) => b.textContent,
    ),
    copy: Array.from(document.querySelectorAll('button')).some(
      (b) => b.textContent === '复制当前时间',
    ),
    seek: ['后退 2 秒', '前进 2 秒'].every((label) =>
      Boolean(
        document.querySelector(`.caption-dialog [data-preview-stage] [aria-label="${label}"] svg`),
      ),
    ),
    reload: Boolean(
      document.querySelector('.caption-dialog [data-preview-stage] [aria-label="重载预览"]'),
    ),
    seekAfterPlay: (() => {
      const stage = '.caption-dialog [data-preview-stage] ';
      const play = document.querySelector(stage + '[aria-label="Play video"]');
      const back = document.querySelector(stage + '[aria-label="后退 2 秒"]');
      const mute = document.querySelector(stage + '[aria-label="Mute sound"]');
      return Boolean(
        play &&
        back &&
        mute &&
        play.getBoundingClientRect().left < back.getBoundingClientRect().left &&
        back.getBoundingClientRect().left < mute.getBoundingClientRect().left,
      );
    })(),
  }));
  assert(layout.split && layout.stages === 1, '弹窗内有独立视频预览区');
  assert(layout.leftTools && layout.noTopToolbar, '时间轴操作集中在左栏表格顶部');
  assert.equal(layout.step, '0.1');
  assert(layout.rowActions.includes('上增加一行') && layout.rowActions.includes('下增加一行'));
  assert(layout.copy, '支持复制当前时间');
  assert(layout.seek && layout.seekAfterPlay, '退/进 2 秒图标位于播放键右侧');
  assert(layout.reload, '预览区提供重载按钮');
  await until(
    () =>
      page.evaluate(
        () =>
          !Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
            (b) => b.textContent === '复制当前时间',
          )!.disabled,
      ),
    '弹窗预览播放器就绪',
  );
  await click('复制当前时间');
  await until(
    () => page.evaluate(() => Boolean(document.querySelector('.caption-preview-feedback'))),
    '复制当前时间反馈',
  );
  // 重载按钮必须真正重挂载播放器（等价于切换任务再切回），而不是只更新 inputProps。
  await page.evaluate(() => {
    document
      .querySelector('.caption-dialog [data-preview-stage] .acv-player')!
      .setAttribute('data-e2e-old', '1');
    document
      .querySelector<HTMLButtonElement>(
        '.caption-dialog [data-preview-stage] [aria-label="重载预览"]',
      )!
      .click();
  });
  await until(
    () =>
      page.evaluate(() => {
        const player = document.querySelector('.caption-dialog [data-preview-stage] .acv-player');
        return Boolean(player && !player.hasAttribute('data-e2e-old'));
      }),
    '重载预览重新挂载播放器',
  );
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.caption-dialog [aria-label="前进 2 秒"]')!.click();
  });
  await until(
    () =>
      page.evaluate(
        () =>
          document.querySelector('.caption-preview-time')?.getAttribute('data-preview-time') ===
          '2.0',
      ),
    '进 2 秒定位',
  );
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.caption-dialog [aria-label="后退 2 秒"]')!.click();
  });
  await until(
    () =>
      page.evaluate(
        () =>
          document.querySelector('.caption-preview-time')?.getAttribute('data-preview-time') ===
          '0.0',
      ),
    '退 2 秒定位',
  );
  // 播放器快捷键：左右方向键 ±2 秒、空格播放/暂停，输入框内按键不误触
  const press = async (key: string, selector?: string) =>
    page.evaluate(
      (key, selector) => {
        const target = selector
          ? document.querySelector<HTMLElement>(selector)!
          : document.querySelector<HTMLElement>('.caption-dialog [data-preview-stage]')!;
        target.focus();
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      },
      key,
      selector ?? null,
    );
  await press('ArrowRight');
  await until(
    () =>
      page.evaluate(
        () =>
          document.querySelector('.caption-preview-time')?.getAttribute('data-preview-time') ===
          '2.0',
      ),
    '右方向键前进 2 秒',
  );
  await press('ArrowLeft');
  await until(
    () =>
      page.evaluate(
        () =>
          document.querySelector('.caption-preview-time')?.getAttribute('data-preview-time') ===
          '0.0',
      ),
    '左方向键后退 2 秒',
  );
  await press('ArrowRight', 'textarea.caption-edit');
  assert(
    await page.evaluate(
      () =>
        document.querySelector('.caption-preview-time')?.getAttribute('data-preview-time') ===
        '0.0',
    ),
    '字幕输入框内方向键不误触',
  );
  await press(' ');
  await until(
    () =>
      page.evaluate(() =>
        Boolean(document.querySelector('.caption-dialog [aria-label="Pause video"]')),
      ),
    '空格播放',
  );
  await press(' ');
  await until(
    () =>
      page.evaluate(() =>
        Boolean(document.querySelector('.caption-dialog [aria-label="Play video"]')),
      ),
    '空格暂停',
  );
  await click('完成编辑');
  await until(
    () => page.evaluate(() => !document.querySelector('.caption-dialog')),
    '完成编辑关闭',
  );
  await click('画面');
  await setValue('input[aria-label="标题"]', '任务标题 B');
  await until(
    () => page.evaluate(() => document.querySelector('.mode-state')?.textContent === '未保存'),
    '草稿标识',
  );
  await page.evaluate(() => {
    Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent?.startsWith('返回新批次'))!
      .click();
  });
  assert(
    await page.evaluate(
      () => document.querySelector('.mode-header h2')?.textContent === '编辑任务',
    ),
  );
  findings.push('批次和任务草稿独立，未保存修改切换有确认，取消切换保留草稿');
  await page.evaluate(() => {
    Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent?.startsWith('校对字幕 ·'))!
      .click();
  });
  const text = source.props!.lines[0].text;
  await setValue('textarea.caption-edit', 'temporary correction');
  await setValue('input[aria-label="第1行结束时间"]', '0');
  await until(
    () => page.evaluate(() => Boolean(document.querySelector('.caption-dialog .inline-error'))),
    '字幕时间校验',
  );
  assert(
    await page.evaluate(
      () =>
        Array.from(document.querySelectorAll<HTMLButtonElement>('.dialog-footer button')).find(
          (b) => b.textContent === '保存并渲染',
        )!.disabled,
    ),
  );
  await click('完成编辑');
  await until(
    () => page.evaluate(() => !document.querySelector('.caption-dialog')),
    '无草稿直接退出',
  );
  await page.evaluate(() => {
    Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent?.startsWith('校对字幕 ·'))!
      .click();
  });
  assert(
    await page.evaluate(
      (text) => document.querySelector<HTMLTextAreaElement>('.caption-edit')!.value === text,
      text,
    ),
    '每次打开读取已保存字幕',
  );
  assert(
    await page.evaluate(
      () =>
        document.querySelector('.caption-dialog .preview-kind')?.textContent === '任务已保存字幕',
    ),
    '未暂存不产生草稿',
  );
  await setValue('textarea.caption-edit', text + ' · 简化GUI校对');
  await click('暂存并预览');
  await until(
    () =>
      page.evaluate(
        () => document.querySelector('.caption-dialog .preview-kind')?.textContent === '草稿版本',
      ),
    '暂存后预览应用草稿',
  );
  assert(
    await page.evaluate(() => Boolean(document.querySelector('.caption-dialog'))),
    '暂存不关闭弹窗',
  );
  assert(
    await page.evaluate(
      () =>
        document.querySelector('.preview-panel .preview-kind')?.textContent === '任务已保存字幕',
    ),
    '工作台预览仍为已保存字幕',
  );
  await page.evaluate(() => {
    const actual = window.fetch;
    let once = true;
    window.fetch = async (input, init) => {
      if (once && typeof input === 'string' && input.endsWith('/edit')) {
        once = false;
        return new Response(JSON.stringify({ error: '模拟保存失败，请重试' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return actual(input, init);
    };
  });
  await click('保存字幕');
  await until(
    () =>
      page.evaluate(
        () =>
          document.querySelector('.caption-dialog')?.textContent?.includes('模拟保存失败') ?? false,
      ),
    '保存失败反馈',
  );
  assert(
    await page.evaluate(
      () =>
        !Array.from(document.querySelectorAll<HTMLButtonElement>('.dialog-footer button')).find(
          (b) => b.textContent === '保存字幕',
        )!.disabled,
    ),
  );
  await click('保存字幕');
  await until(async () => {
    const job = await getJob(id);
    return job.props!.lines[0].text.includes('简化GUI校对');
  }, '重试保存');
  await until(
    () =>
      page.evaluate(() => document.querySelector('.draft-badge')?.textContent === '读取已保存字幕'),
    '草稿保存后状态复位',
  );
  assert(
    await page.evaluate(() => Boolean(document.querySelector('.caption-dialog'))),
    '保存不关闭弹窗',
  );
  const saved = await getJob(id);
  assert.equal(saved.title, '任务标题 B');
  assert.equal(saved.status, 'ready');
  await click('完成编辑');
  await until(
    () => page.evaluate(() => !document.querySelector('.caption-dialog')),
    '保存后完成编辑',
  );
  findings.push(
    '全屏分栏校对、时间复制与行操作、暂存草稿预览、保存失败不丢草稿、保存不关闭弹窗均正常',
  );
  // 「保存并渲染」提交成功后应退出校对；拦截 /edit 避免断言真的启动渲染。
  await page.evaluate((job) => {
    const actual = window.fetch;
    let once = true;
    window.fetch = async (input, init) => {
      if (once && typeof input === 'string' && input.endsWith('/edit')) {
        once = false;
        return new Response(JSON.stringify(job), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return actual(input, init);
    };
  }, await getJob(id));
  await page.evaluate(() => {
    Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent?.startsWith('校对字幕 ·'))!
      .click();
  });
  await until(
    () => page.evaluate(() => Boolean(document.querySelector('.caption-dialog'))),
    '重新打开校对',
  );
  await click('保存并渲染');
  await until(
    () => page.evaluate(() => !document.querySelector('.caption-dialog')),
    '保存并渲染关闭校对弹窗',
  );
  findings.push('「保存并渲染」提交成功后关闭字幕校对弹窗');
  await click('画面');
  assert(
    await page.evaluate(
      () =>
        !document.querySelector('select[aria-label="已播放行数"]') &&
        !document.querySelector('select[aria-label="未播放行数"]'),
    ),
  );
  await click('转录');
  await setValue('select[aria-label="音频语言"]', 'auto');
  await until(
    () => page.evaluate(() => document.body.textContent?.includes('转录参数已改变') ?? false),
    'ASR变更',
  );
  assert(
    await page.evaluate(
      () => document.querySelector<HTMLButtonElement>('.action-row .primary')!.disabled,
    ),
  );
  await setValue('select[aria-label="音频语言"]', 'en');
  await click('画面');
  const sizes = [];
  for (const value of ['720x1280', '1280x720']) {
    await setValue('select[aria-label="分辨率"]', value);
    await new Promise((r) => setTimeout(r, 100));
    sizes.push(
      await page.evaluate(() => {
        const r = document.querySelector('[data-preview-stage]')!.getBoundingClientRect();
        return { width: r.width, height: r.height };
      }),
    );
  }
  assert.deepEqual(sizes[0], sizes[1]);
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.action-row .primary')!.click();
  });
  await until(
    async () => {
      const job = await getJob(id);
      if (job.status === 'error') throw new Error(job.error);
      return job.status === 'done';
    },
    '真实渲染',
    120000,
  );
  const finished = await getJob(id);
  assert.deepEqual(finished.props!.lines, saved.props!.lines);
  assert(!('historyLines' in finished.props!));
  assert(!('upcomingLines' in finished.props!));
  assert.equal(finished.props!.width, 1280);
  assert(
    await page.evaluate(
      () => document.querySelector('.mode-header h2')?.textContent === '编辑任务',
    ),
  );
  await page.evaluate(() => {
    Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent?.startsWith('返回新批次'))!
      .click();
  });
  assert(
    await page.evaluate(
      () =>
        document.querySelector<HTMLInputElement>('input[aria-label="标题"]')!.value ===
        '新批次标题 A',
    ),
  );
  assert(
    await page.evaluate(
      (name) => document.querySelector('.pending-list')?.textContent?.includes(name) ?? false,
      pendingName,
    ),
  );
  findings.push(
    '单任务渲染保留当前编辑模式/模型时间/校对，手动返回保留原批次设置和待提交音频；横竖预览区不跳变',
  );
  await click('已完成');
  await setValue('input[aria-label="搜索任务"]', name);
  assert(await page.evaluate(() => document.querySelectorAll('.job').length === 1));
  await click('处理中');
  assert(await page.evaluate(() => document.querySelectorAll('.job').length === 0));
  await click('已完成');
  await openRow(id, name);
  const oldOutput = finished.output!;
  await setValue('input[aria-label="标题"]', '重渲染标题 C');
  await click('保存并渲染');
  await until(
    async () => {
      const job = await getJob(id);
      if (job.status === 'error') throw new Error(job.error);
      return job.status === 'done';
    },
    '重新渲染',
    120000,
  );
  const final = await getJob(id);
  assert.notEqual(final.output, oldOutput);
  assert.equal((await fetch(origin + oldOutput)).status, 200);
  findings.push('筛选/搜索和已完成任务重渲染正常，旧成片保持可下载');
  await setValue('input[aria-label="搜索任务"]', '');
  await click('全部');
  await screenshot('gui-simplified-tested.png');
  await page.setViewport({ width: 430, height: 920, deviceScaleFactor: 1 });
  await new Promise((r) => setTimeout(r, 200));
  const mobile = await page.evaluate(() => ({
    width: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    stageWidth: document.querySelector('[data-preview-stage]')!.getBoundingClientRect().width,
  }));
  assert(mobile.scrollWidth <= mobile.width);
  await screenshot('gui-simplified-mobile.png');
  findings.push('窄屏无页面横向溢出，预览仍完整显示');
  assert.deepEqual(errors, []);
  await writeFile(
    path.join(OUT, 'validation', 'gui-simplified-report.json'),
    JSON.stringify(
      { findings, errors, id, video: final.output, oldOutput, mobile, sizes },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify(
      { findings, errors, id, video: final.output, oldOutput, mobile, sizes },
      null,
      2,
    ),
  );
} finally {
  await browser.close({ silent: true });
}
