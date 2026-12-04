import { useState, type RefObject } from 'react';
import type { FormSettings } from '../src/schema';
import {
  backendModel,
  bytes,
  localUrl,
  type Backend,
  type Model,
  type SettingsTab,
} from './ui-state';
type Props = {
  settings: FormSettings;
  patch: (value: Partial<FormSettings>) => void;
  tab: SettingsTab;
  setTab: (tab: SettingsTab) => void;
  models: Model[];
  backend?: Backend;
  busy: boolean;
  onModel: (action: 'download' | 'cancel', id: string) => void;
  onRefresh: () => void;
  titleInput: RefObject<HTMLInputElement | null>;
  backgroundInput: RefObject<HTMLInputElement | null>;
};
const presetSizes = ['1920x1080', '1280x720', '1080x1920', '720x1280', '1080x1080'];
export function SettingsPanel({
  settings: s,
  patch,
  tab,
  setTab,
  models,
  backend,
  busy,
  onModel,
  onRefresh,
  titleInput,
  backgroundInput,
}: Props) {
  const [custom, setCustom] = useState(false);
  const size = s.width + 'x' + s.height;
  const model = models.find((m) => m.id === s.modelId);
  const compatible = models.filter(
    (m) => s.backend === 'auto' || m.engine === (s.backend === 'cpu' ? 'cpu' : 'gpu'),
  );
  const downloading =
    model?.download && ['downloading', 'verifying'].includes(model.download.status);
  const downloadPercent = model?.download?.totalBytes
    ? Math.min(100, Math.round((model.download.downloadedBytes / model.download.totalBytes) * 100))
    : 0;
  return (
    <>
      <div className="settings-tabs" role="tablist" aria-label="设置分类">
        {(
          [
            ['video', '画面'],
            ['captions', '字幕'],
            ['asr', '转录'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'selected' : ''}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <fieldset className="settings-body" role="tabpanel" disabled={busy}>
        {tab === 'video' && (
          <>
            <label className="field">
              标题
              <input
                aria-label="标题"
                placeholder="留空时使用音频文件名"
                value={s.title}
                maxLength={200}
                onChange={(e) => patch({ title: e.target.value })}
              />
            </label>
            <div className="field-grid">
              <label className="field">
                分辨率
                <select
                  aria-label="分辨率"
                  value={custom || !presetSizes.includes(size) ? 'custom' : size}
                  onChange={(e) => {
                    setCustom(e.target.value === 'custom');
                    if (e.target.value !== 'custom') {
                      const [width, height] = e.target.value.split('x').map(Number);
                      patch({ width, height });
                    }
                  }}
                >
                  <option value="1920x1080">1920 × 1080</option>
                  <option value="1280x720">1280 × 720</option>
                  <option value="1080x1920">1080 × 1920 · 竖屏</option>
                  <option value="720x1280">720 × 1280 · 竖屏</option>
                  <option value="1080x1080">1080 × 1080 · 方形</option>
                  <option value="custom">自定义</option>
                </select>
              </label>
              <label className="field">
                帧率
                <select
                  aria-label="帧率"
                  value={s.fps}
                  onChange={(e) => patch({ fps: Number(e.target.value) })}
                >
                  {[15, 24, 25, 30, 50, 60].map((n) => (
                    <option key={n} value={n}>
                      {n} fps
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {(custom || !presetSizes.includes(size)) && (
              <div className="field-grid">
                <label className="field">
                  宽度 / px
                  <input
                    aria-label="画布宽度"
                    type="number"
                    min={320}
                    max={3840}
                    step={2}
                    value={s.width}
                    onChange={(e) => patch({ width: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  高度 / px
                  <input
                    aria-label="画布高度"
                    type="number"
                    min={320}
                    max={3840}
                    step={2}
                    value={s.height}
                    onChange={(e) => patch({ height: Number(e.target.value) })}
                  />
                </label>
                <p className="help span-two">宽高为 320–3840 的偶数。</p>
              </div>
            )}
            <div className="asset-field">
              <div>
                <span>标题图片</span>
                <small>{s.titleImage ? '已设置 · 保持比例、圆角' : '可选'}</small>
              </div>
              {s.titleImage && <img src={localUrl(s.titleImage)} alt="当前标题图片" />}
              <button
                disabled={busy}
                className="button small"
                onClick={() => titleInput.current?.click()}
              >
                {s.titleImage ? '更换' : '上传'}
              </button>
              {s.titleImage && (
                <button
                  disabled={busy}
                  className="text-button"
                  aria-label="移除标题图片"
                  onClick={() => patch({ titleImage: null })}
                >
                  移除
                </button>
              )}
            </div>
            <div className="asset-field">
              <div>
                <span>背景图片</span>
                <small>{s.bgImage ? '满画布铺设' : '可选 · 默认纯色'}</small>
              </div>
              {s.bgImage && <img src={localUrl(s.bgImage)} alt="当前背景图片" />}
              <button
                disabled={busy}
                className="button small"
                onClick={() => backgroundInput.current?.click()}
              >
                {s.bgImage ? '更换' : '上传'}
              </button>
              {s.bgImage && (
                <button
                  disabled={busy}
                  className="text-button"
                  aria-label="取消使用背景图片"
                  onClick={() => patch({ bgImage: null })}
                >
                  移除
                </button>
              )}
            </div>
            <div className="color-grid">
              {(
                [
                  ['backgroundColor', '背景色'],
                  ['titleColor', '标题色'],
                ] as const
              ).map(([key, label]) => (
                <label className="color-field" key={key}>
                  <input
                    aria-label={label}
                    type="color"
                    value={s[key]}
                    onChange={(e) => patch({ [key]: e.target.value })}
                  />
                  <span>
                    {label}
                    <small>{s[key].toUpperCase()}</small>
                  </span>
                </label>
              ))}
            </div>
            <details className="advanced">
              <summary>波形设置</summary>
              <label className="field">
                样式
                <select
                  aria-label="波形样式"
                  value={s.waveformType}
                  onChange={(e) =>
                    patch({ waveformType: e.target.value as FormSettings['waveformType'] })
                  }
                >
                  <option value="voicenote">Voice Note · 播放进度</option>
                  <option value="reactive">Reactive · 实时频谱</option>
                </select>
              </label>
              <div className="color-grid">
                {(
                  [
                    ['playedColor', '已播放颜色'],
                    ['unplayedColor', '未播放颜色'],
                  ] as const
                ).map(([key, label]) => (
                  <label className="color-field" key={key}>
                    <input
                      aria-label={label}
                      type="color"
                      value={s.waveform[key]}
                      onChange={(e) =>
                        patch({ waveform: { ...s.waveform, [key]: e.target.value } })
                      }
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              {(
                [
                  ['numberOfBars', '柱子数量', 12, 96, 1],
                  ['barGap', '柱间距', 0, 8, 0.5],
                  ['amplitude', '幅度', 0.25, 2, 0.05],
                ] as const
              ).map(([key, label, min, max, step]) => (
                <label className="range-field" key={key}>
                  <span>
                    {label}
                    <output>{s.waveform[key]}</output>
                  </span>
                  <input
                    aria-label={label}
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={s.waveform[key]}
                    onChange={(e) =>
                      patch({ waveform: { ...s.waveform, [key]: Number(e.target.value) } })
                    }
                  />
                </label>
              ))}
            </details>
          </>
        )}
        {tab === 'captions' && (
          <>
            <div className="field-grid">
              <label className="field">
                已播放行数
                <select
                  aria-label="已播放行数"
                  value={s.historyLines}
                  onChange={(e) => patch({ historyLines: Number(e.target.value) })}
                >
                  {Array.from({ length: 7 }, (_, n) => (
                    <option key={n} value={n}>
                      {n} 行
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                未播放行数
                <select
                  aria-label="未播放行数"
                  value={s.upcomingLines}
                  onChange={(e) => patch({ upcomingLines: Number(e.target.value) })}
                >
                  {Array.from({ length: 7 }, (_, n) => (
                    <option key={n} value={n}>
                      {n} 行
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="color-grid">
              {(
                [
                  ['highlightColor', '当前行'],
                  ['captionColor', '上下文'],
                ] as const
              ).map(([key, label]) => (
                <label className="color-field" key={key}>
                  <input
                    type="color"
                    aria-label={label + '颜色'}
                    value={s[key]}
                    onChange={(e) => patch({ [key]: e.target.value })}
                  />
                  <span>
                    {label}
                    <small>{s[key].toUpperCase()}</small>
                  </span>
                </label>
              ))}
            </div>
            <p className="help">
              高亮行固定居中。默认上下各 2 行；保留模型分段与时间戳，不自动拆句。
            </p>
            <details className="advanced">
              <summary>字体说明</summary>
              <p className="help">
                标题 / 字幕：Source Sans 3；中文：Noto Sans SC；时间数字：IBM Plex
                Mono。字体已本地打包。
              </p>
            </details>
          </>
        )}
        {tab === 'asr' && (
          <>
            <label className="field">
              后端
              <select
                aria-label="转录后端"
                value={s.backend}
                onChange={(e) => {
                  const backend = e.target.value as FormSettings['backend'];
                  patch({ backend, modelId: backendModel(s, backend, models) });
                }}
              >
                <option value="cpu">CPU · whisper.cpp</option>
                <option value="auto">自动 · GPU 优先，CPU 回退</option>
                <option value="gpu">GPU · faster-whisper</option>
              </select>
            </label>
            <label className="field">
              模型
              <select
                aria-label="Whisper 模型"
                value={s.modelId}
                onChange={(e) => patch({ modelId: e.target.value })}
              >
                <optgroup label="已安装">
                  {compatible
                    .filter((m) => m.installed)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                </optgroup>
                <optgroup label="可下载">
                  {compatible
                    .filter((m) => !m.installed)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id} · {bytes(m.bytes)}
                      </option>
                    ))}
                </optgroup>
              </select>
            </label>
            <div className="model-state">
              <div>
                <span>{model?.installed ? '模型已安装' : '模型未安装'}</span>
                <span className="muted">{bytes(model?.bytes ?? null)}</span>
                {!model?.installed && !downloading && (
                  <button
                    className="button small"
                    disabled={busy || !model}
                    onClick={() => onModel('download', s.modelId)}
                  >
                    下载模型
                  </button>
                )}
              </div>
              {downloading && (
                <>
                  <progress value={downloadPercent} max={100} />
                  <div>
                    <span>
                      {model?.download?.status === 'verifying'
                        ? '校验中…'
                        : bytes(model?.download?.downloadedBytes ?? 0) +
                          ' / ' +
                          bytes(model?.download?.totalBytes ?? null)}
                    </span>
                    <button className="text-button" onClick={() => onModel('cancel', s.modelId)}>
                      取消下载
                    </button>
                  </div>
                </>
              )}
              {model?.download?.error && <p className="error-text">{model.download.error}</p>}
            </div>
            <div className="field-grid">
              <label className="field">
                音频语言
                <select
                  aria-label="音频语言"
                  value={s.language}
                  onChange={(e) => patch({ language: e.target.value })}
                >
                  {[
                    ['en', '英语'],
                    ['auto', '自动检测'],
                    ['zh', '中文'],
                    ['es', '西班牙语'],
                    ['it', '意大利语'],
                    ['fr', '法语'],
                    ['ja', '日语'],
                    ['ko', '韩语'],
                  ].map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                语音起点 / 秒
                <input
                  aria-label="语音起点"
                  type="number"
                  min={0}
                  step={0.1}
                  value={s.speechStartSec}
                  onChange={(e) => patch({ speechStartSec: Number(e.target.value) })}
                />
              </label>
            </div>
            <p className="help">
              英文可用 .en 模型，其他语言请选择多语言模型。起点仅影响转录，不裁掉成片音轨。
            </p>
            <details className="advanced">
              <summary>运行设置与环境检测</summary>
              <div className="field-grid">
                <label className="field">
                  任务并发
                  <select
                    aria-label="任务并发"
                    value={s.jobConcurrency}
                    onChange={(e) => patch({ jobConcurrency: Number(e.target.value) })}
                  >
                    {[1, 2].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  渲染线程
                  <select
                    aria-label="渲染线程"
                    value={s.renderConcurrency}
                    onChange={(e) => patch({ renderConcurrency: Number(e.target.value) })}
                  >
                    {Array.from({ length: 8 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="help">
                CPU 引擎：{backend?.cpuEngineInstalled ? '已安装' : '首次转录时安装'}；GPU：
                {backend?.gpu ? '可用' : '不可用'}。
              </p>
              <p className="help break-word">{backend?.reason ?? '检测中…'}</p>
              <button className="button small" onClick={onRefresh}>
                刷新环境检测
              </button>
            </details>
          </>
        )}
      </fieldset>
    </>
  );
}
