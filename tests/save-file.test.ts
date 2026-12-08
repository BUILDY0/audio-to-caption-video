import {
  canSaveAs,
  fileNameFromUrl,
  saveAs,
  saveBlob,
  type SavePicker,
  type SaveScope,
} from '../web/save-file';

const picker = async () => ({} as never);
function handleWith(onWrite: (data: Blob | Uint8Array) => void, onAbort?: () => void) {
  return {
    createWritable: async () => ({
      write: async (data: Blob | Uint8Array) => {
        onWrite(data);
      },
      close: async () => {},
      abort: async () => {
        onAbort?.();
      },
    }),
  };
}

describe('另存为（File System Access API）', () => {
  it('只在安全上下文且浏览器提供 showSaveFilePicker 时启用', () => {
    expect(canSaveAs({ isSecureContext: true, showSaveFilePicker: picker })).toBe(true);
    expect(canSaveAs({ isSecureContext: false, showSaveFilePicker: picker })).toBe(false);
    expect(canSaveAs({ isSecureContext: true })).toBe(false);
    expect(canSaveAs(undefined)).toBe(false);
  });

  it('不支持时返回 unsupported，不调用任何对话框', async () => {
    let opened = false;
    const scope: SaveScope = {
      isSecureContext: false,
      showSaveFilePicker: async () => {
        opened = true;
        return {} as never;
      },
    };
    expect(await saveAs('/outputs/a.mp4', 'a.mp4', scope)).toBe('unsupported');
    expect(await saveBlob(new Blob(['x']), 'x.srt', scope)).toBe('unsupported');
    expect(opened).toBe(false);
  });

  it('按 suggestedName 打开对话框，并把服务端文件流式写入', async () => {
    const chunks: string[] = [];
    let suggested = '';
    let closed = false;
    const scope: SaveScope = {
      isSecureContext: true,
      showSaveFilePicker: (async (options: { suggestedName: string }) => {
        suggested = options.suggestedName;
        return {
          createWritable: async () => ({
            write: async (data: Blob | Uint8Array) => {
              if (data instanceof Uint8Array) chunks.push(Buffer.from(data).toString());
            },
            close: async () => {
              closed = true;
            },
          }),
        };
      }) as SavePicker,
      fetch: async () => new Response('hello world'),
    };
    expect(await saveAs('/outputs/a.mp4', 'a.mp4', scope)).toBe('saved');
    expect(suggested).toBe('a.mp4');
    expect(chunks.join('')).toBe('hello world');
    expect(closed).toBe(true);
  });

  it('用户取消返回 cancelled，不发起下载', async () => {
    let fetched = false;
    const scope: SaveScope = {
      isSecureContext: true,
      showSaveFilePicker: async () => {
        throw { name: 'AbortError' };
      },
      fetch: async () => {
        fetched = true;
        return new Response('');
      },
    };
    expect(await saveAs('/outputs/a.mp4', 'a.mp4', scope)).toBe('cancelled');
    expect(await saveBlob(new Blob(['x']), 'x.srt', scope)).toBe('cancelled');
    expect(fetched).toBe(false);
  });

  it('请求或写入失败返回 error，并中止已打开的文件', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const badResponse: SaveScope = {
      isSecureContext: true,
      showSaveFilePicker: async () => handleWith(() => {}),
      fetch: async () => new Response('', { status: 404 }),
    };
    expect(await saveAs('/outputs/a.mp4', 'a.mp4', badResponse)).toBe('error');
    let aborted = false;
    const badWrite: SaveScope = {
      isSecureContext: true,
      showSaveFilePicker: async () => ({
        createWritable: async () => ({
          write: async () => {
            throw new Error('disk full');
          },
          close: async () => {},
          abort: async () => {
            aborted = true;
          },
        }),
      }),
      fetch: async () => new Response('data'),
    };
    expect(await saveAs('/outputs/a.mp4', 'a.mp4', badWrite)).toBe('error');
    expect(aborted).toBe(true);
    quiet.mockRestore();
  });

  it('本地字幕 Blob 走同一个对话框', async () => {
    let written: Blob | Uint8Array | undefined;
    const scope: SaveScope = {
      isSecureContext: true,
      showSaveFilePicker: async () => handleWith((data) => (written = data)),
    };
    const blob = new Blob(['1\n00:00:00'], { type: 'application/x-subrip' });
    expect(await saveBlob(blob, 'demo.srt', scope)).toBe('saved');
    expect(written).toBe(blob);
  });

  it('从成片 URL 取解码后的文件名', () => {
    expect(fileNameFromUrl('/outputs/a-b12.mp4')).toBe('a-b12.mp4');
    expect(fileNameFromUrl('/outputs/%E4%B8%AD%E6%96%87.srt')).toBe('中文.srt');
    expect(fileNameFromUrl('')).toBe('');
  });
});
