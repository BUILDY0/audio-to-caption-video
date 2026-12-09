import { useEffect, useMemo, useRef, useState } from 'react';
import type { Operation } from '../server/operations';
import { OperationProgress } from './OperationProgress';
import {
  captionMergeProductName,
  mergeTimestamp,
  planGroupMerges,
  resourcePool,
  type GroupVideo,
} from './group-merge';
type Props = {
  videos: GroupVideo[];
  /** 视频分组沿用 MP4 命名，字幕分组沿用 SRT 命名与文案。 */
  mode?: 'video' | 'caption';
  busy: boolean;
  operation?: Operation;
  error?: string;
  onSubmit: (groups: string[][]) => void;
  onClose: () => void;
};
export function GroupMergeDialog({
  videos,
  mode = 'video',
  busy,
  operation,
  error,
  onSubmit,
  onClose,
}: Props) {
  const caption = mode === 'caption',
    label = caption ? '字幕' : '视频';
  const [pattern, setPattern] = useState(''),
    [tokenText, setTokenText] = useState(''),
    [copyStatus, setCopyStatus] = useState(''),
    // 弹窗期间固定预览时间，避免队列 SSE 推送让表格里的产物名跳动。
    [time] = useState(mergeTimestamp);
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef(onClose);
  cancel.current = onClose;
  const locked = useRef(busy);
  locked.current = busy;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current!;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    element.querySelector<HTMLElement>('input,button')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !locked.current) {
        event.preventDefault();
        cancel.current();
      }
      if (event.key === 'Tab') {
        const focusable = Array.from(
          element.querySelectorAll<HTMLElement>(
            'button:not([disabled]),input:not([disabled]),select:not([disabled]),summary',
          ),
        );
        const first = focusable[0],
          last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, []);
  const plan = useMemo(
    () =>
      planGroupMerges(
        videos,
        pattern,
        tokenText,
        time,
        caption ? captionMergeProductName : undefined,
      ),
    [videos, pattern, tokenText, time, caption],
  );
  const pool = useMemo(
    () => resourcePool(videos, pattern, tokenText),
    [videos, pattern, tokenText],
  );
  const regexActive = Boolean(pattern.trim()) && !plan.error;
  const blocked = plan.oversized > 0;
  async function copyNames() {
    const text = pool.map((item) => item.video.name).join('\n');
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // 内置浏览器或后台标签页可能拒绝剪贴板权限，退回可选的选中复制。
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      try {
        ok = document.execCommand('copy');
      } catch {}
      area.remove();
    }
    setCopyStatus(ok ? 'copied' : 'failed');
    window.setTimeout(() => setCopyStatus(''), 2000);
  }
  return (
    <div
      className="modal-overlay translate-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={dialog}
        className="translate-dialog group-merge-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="group-merge-title"
      >
        <header className="dialog-header">
          <h2 id="group-merge-title">{`分组合并选中${label}`}</h2>
          <p className="dialog-header-meta">{`已选中 ${videos.length} 个${label}`}</p>
        </header>
        <div className="translate-dialog-body">
          <div className="field-grid">
            <label className="field">
              分组依据正则
              <input
                aria-label="分组依据正则"
                value={pattern}
                disabled={busy}
                placeholder="例如 (\d+) 或 Lesson"
                onChange={(event) => setPattern(event.target.value)}
              />
            </label>
            <label className="field">
              排序 token
              <input
                aria-label="排序 token"
                value={tokenText}
                disabled={busy}
                placeholder="英文逗号分隔，留空为默认顺序"
                onChange={(event) => setTokenText(event.target.value)}
              />
            </label>
          </div>
          <p className="help">
            {`逐个${label}文件名跑正则：有捕获组时取索引 1 的串作分组 key，否则取索引 0；同 key 分在一组，` +
              `未匹配到的${label}舍弃。排序 token 按数组索引决定组内顺序，命中优先于未命中，` +
              '都没命中保持默认顺序；产物以组内排序第一的文件名生成，文件名中的时间以实际创建时为准。'}
          </p>
          <div className="group-merge-pool">
            <div className="group-merge-pool-head">
              <strong>当前资源池</strong>
              <span className="muted">
                {`已勾选 ${videos.length} 个${label} · 正则与 token 都作用于下列文件名`}
              </span>
              <button
                className="text-button"
                disabled={busy || !pool.length}
                onClick={() => void copyNames()}
              >
                {copyStatus === 'copied'
                  ? '已复制'
                  : copyStatus === 'failed'
                    ? '复制失败，请手动选中'
                    : '复制文件名'}
              </button>
            </div>
            <ol className="group-merge-pool-list" aria-label="当前选中资源池">
              {pool.map((item) => (
                <li key={item.video.id}>
                  <span className="merge-order">{item.index + 1}</span>
                  <span className="group-merge-pool-name" title={item.video.name}>
                    {item.video.name}
                  </span>
                  {regexActive && (
                    <span
                      className={
                        'group-merge-pool-key' + (item.key === undefined ? ' discarded' : '')
                      }
                      title="当前正则匹配到的分组 key"
                    >
                      {item.key ?? '未匹配 · 舍弃'}
                    </span>
                  )}
                  {item.token && (
                    <span className="group-merge-pool-token" title="命中的排序 token">
                      {item.token}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </div>
          {(plan.error || error || blocked) && (
            <div className="inline-error" role="alert">
              {plan.error ||
                error ||
                `有 ${plan.oversized} 个分组超过单次合并上限 10 个${label}，请调整正则或选中范围。`}
            </div>
          )}
          <div className="group-merge-table-wrap">
            <table className="group-merge-table">
              <thead>
                <tr>
                  <th>分组</th>
                  <th>合并产物文件名</th>
                  <th>{label}列表（按顺序展示）</th>
                </tr>
              </thead>
              <tbody>
                {plan.groups.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="muted">
                      填写分组依据正则后展示预览。
                    </td>
                  </tr>
                ) : (
                  plan.groups.map((group) => (
                    <tr key={group.key}>
                      <td className="group-merge-key" title={group.key}>
                        {group.key}
                      </td>
                      <td className="group-merge-name" title={group.name}>
                        {group.name}
                      </td>
                      <td>
                        <ol className="merge-selection group-merge-videos">
                          {group.videos.map((video, index) => (
                            <li key={video.id} title={video.name}>
                              <span className="merge-order">{index + 1}</span>
                              <span className="merge-item-name">{video.name}</span>
                            </li>
                          ))}
                        </ol>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        <OperationProgress busy={busy} operation={operation} fallback={`正在分组合并${label}…`} />
        <footer className="dialog-footer">
          <span className="dialog-footer-status">
            {`${plan.groups.length} 个可合并分组 · 舍弃 ${plan.discarded} 个未匹配${label}`}
            {plan.singles ? ` · 跳过 ${plan.singles} 个单${label}分组` : ''}
          </span>
          <div className="dialog-footer-actions">
            <button
              className="button primary"
              disabled={busy || !plan.groups.length || blocked}
              onClick={() => onSubmit(plan.groups.map((group) => group.videos.map((v) => v.id)))}
            >
              {busy ? '处理中…' : '确定'}
            </button>
            <button className="button" disabled={busy} onClick={onClose}>
              取消
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
