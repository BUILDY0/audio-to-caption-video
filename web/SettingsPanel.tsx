import { Fragment, useState, type RefObject } from 'react';
import { TranslateUsage } from './TranslateDialog';
import type { FormSettings } from '../src/schema';
import {
  translationBackends,
  translationLanguages,
  type TranslationBackend,
  type TranslationBackendStatus,
  type TranslationLanguage,
} from '../src/translation-languages';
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
  onTranslationBackend: (backend: TranslationBackend) => void;
  onTranslationLanguage: (language: TranslationLanguage) => void;
  translationBackends: TranslationBackendStatus[];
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
  onTranslationBackend,
  onTranslationLanguage,
  translationBackends: backendStatus,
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
            ['asr', '转录'],
            ['render', '渲染'],
            ['translation', '翻译'],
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
            <section className="settings-group">
              <h3 className="settings-group-title">基础</h3>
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
                <label className="color-field">
                  <input
                    aria-label="背景色"
                    type="color"
                    value={s.backgroundColor}
                    onChange={(e) => patch({ backgroundColor: e.target.value })}
                  />
                  <span>
                    背景色
                    <small>{s.backgroundColor.toUpperCase()}</small>
                  </span>
                </label>
              </div>
            </section>
            <section className="settings-group">
              <h3 className="settings-group-title">头部设置</h3>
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
              <div className="color-grid">
                <label className="color-field">
                  <input
                    aria-label="标题色"
                    type="color"
                    value={s.titleColor}
                    onChange={(e) => patch({ titleColor: e.target.value })}
                  />
                  <span>
                    标题色
                    <small>{s.titleColor.toUpperCase()}</small>
                  </span>
                </label>
              </div>
            </section>
            <section className="settings-group">
              <h3 className="settings-group-title">文字稿设置</h3>
              <div className="color-grid">
                {(
                  [
                    ['highlightColor', '字幕当前行'],
                    ['captionColor', '字幕上下文'],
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
                当前行固定在文字稿区上方 40%，长句自动换行、上下滚动并渐隐；保留模型分段与时间戳，不自动拆句。
              </p>
              <details className="advanced">
                <summary>字体说明</summary>
                <p className="help">
                  标题 / 字幕：Source Sans 3；中文：Noto Sans SC；时间数字：IBM Plex
                  Mono。字体已本地打包。
                </p>
              </details>
            </section>
            <section className="settings-group">
              <h3 className="settings-group-title">底部设置</h3>
              <div className="settings-subtitle">波形</div>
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
              <div className="settings-subtitle">倒计时数字</div>
              <label className="checkbox">
                <input
                  type="checkbox"
                  aria-label="显示倒计时数字"
                  checked={s.showRemainingTime}
                  onChange={(e) => patch({ showRemainingTime: e.target.checked })}
                />
                显示剩余时间
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  aria-label="倒计时数字颜色跟随字幕色"
                  checked={s.remainingTimeColor === null}
                  onChange={(e) =>
                    patch({ remainingTimeColor: e.target.checked ? null : s.captionColor })
                  }
                />
                颜色跟随字幕色
              </label>
              {s.remainingTimeColor !== null && (
                <label className="color-field">
                  <input
                    aria-label="倒计时数字颜色"
                    type="color"
                    value={s.remainingTimeColor}
                    onChange={(e) => patch({ remainingTimeColor: e.target.value })}
                  />
                  <span>
                    倒计时数字颜色
                    <small>{s.remainingTimeColor.toUpperCase()}</small>
                  </span>
                </label>
              )}
              <p className="help">
                数字使用 IBM Plex Mono 等宽数字，字号随画布尺寸自动计算；关闭后波形占满底部区域。
              </p>
            </section>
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
              <summary>环境检测</summary>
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
        {tab === 'translation' && (
          <>
            <section className="settings-group">
              <h3 className="settings-group-title">目标语言与后端</h3>
              <div className="field-grid">
                <label className="field">
                  目标语言
                  <select
                    aria-label="翻译目标语言"
                    value={s.translateLanguage}
                    onChange={(e) => onTranslationLanguage(e.target.value as TranslationLanguage)}
                  >
                    {translationLanguages.map((item) => (
                      <option key={item.code} value={item.code}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  后端
                  <select
                    aria-label="翻译后端"
                    value={s.translateBackend}
                    onChange={(e) => onTranslationBackend(e.target.value as TranslationBackend)}
                  >
                    {translationBackends.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.short}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="help">
                目标语言与后端随批次写入任务设置；选中左栏「渲染后翻译」或任务行「需翻译」后，译文会作为该任务调度的最后一步生成，受任务并发限制。这里的选择也是任务行「翻译」弹窗与批量翻译的默认值，后端选择另存于本机浏览器。
              </p>
              {translationBackends.map((item) => {
                const status = backendStatus.find((entry) => entry.id === item.id);
                return (
                  <Fragment key={item.id}>
                    <p className="help break-word">
                      <b>{item.label}</b>：
                      {status ? (status.available ? '可用' : '不可用') : '检测中…'}
                      {status?.reason ? ' · ' + status.reason : ''}
                      <br />
                      {item.hint}
                    </p>
                    {item.id === 'deepl' && <TranslateUsage usage={status?.usage} />}
                  </Fragment>
                );
              })}
              <p className="help break-word">
                不想创建任务，只想翻译一段文本或一个文档？用页面右下角固定的「快捷翻译」悬浮按钮。百度各后端的额度、已用字符量与余额需在控制台登录后查看（Cookie
                登录态，本项目不代查、不保存登录凭据）。
                <a
                  className="text-button"
                  href="https://fanyi-api.baidu.com/manage/overview"
                  target="_blank"
                  rel="noreferrer"
                >
                  打开百度翻译控制台总览 ↗
                </a>
              </p>
              <details className="advanced">
                <summary>本地 LLM 配置</summary>
                <p className="help break-word">
                  默认端点 http://127.0.0.1:11434/v1/chat/completions（Ollama 兼容），默认模型
                  qwen3:4b-instruct-2507-q4_K_M。可用 ACV_LOCAL_LLM_URL / ACV_LOCAL_LLM_MODEL /
                  ACV_LOCAL_LLM_API_KEY
                  覆盖；ACV_TRANSLATE_GLOSSARY 提供术语对照文本。写入 .env.local 后需重启服务。
                </p>
                <button className="button small" onClick={onRefresh}>
                  刷新后端检测
                </button>
              </details>
              <details className="advanced">
                <summary>谷歌翻译配置</summary>
                <p className="help break-word">
                  未配置时走非公开免费端点 translate.googleapis.com/translate_a/single，无需
                  key，但可能被限流（常见 429）。在 .env.local 写入
                  ACV_GOOGLE_TRANSLATE_API_KEY 并重启服务后改走官方 Cloud Translation v2，需要
                  Google Cloud 项目并启用结算；按送入字符计费，每月前 50 万字符以 $10
                  赠金覆盖，超出约 $20 / 百万字符，源语言自动检测不额外收费。
                </p>
              </details>
              <details className="advanced">
                <summary>百度翻译配置</summary>
                <p className="help break-word">
                  通用翻译 API https://fanyi-api.baidu.com/api/trans/vip/translate 需 APPID
                  与密钥：在 .env.local 写入 ACV_BAIDU_TRANSLATE_APPID 与
                  ACV_BAIDU_TRANSLATE_SECRET 后重启服务，服务端按 appid+q+salt+密钥 生成 MD5
                  签名、源语言自动检测。标准版 QPS=1，认证为高级版/尊享版后可设
                  ACV_BAIDU_TRANSLATE_QPS 为 10 / 100；单次 q 不超过 6000 bytes，标准版仅开放
                  28 种常见语种（土耳其语、印尼语、乌克兰语等需尊享版，葡萄牙语只有 pt）。通用文本翻译高级版每月 100 万免费字符、超出 49 元/百万字符，字幕文本会发送给百度。
                </p>
                <p className="help break-word">
                  大模型文本翻译 https://fanyi-api.baidu.com/ait/api/aiTextTranslate 用
                  ACV_BAIDU_TRANSLATE_API_KEY 作 Bearer 鉴权（未配置时回退 sign），仍需要 APPID。
                  「百度大模型翻译（NMT）」与「百度大模型翻译（LLM）」是两个独立后端入口，模型由所选后端决定，不再用
                  .env 选 modelType：nmt 为个人认证 100 万字符/月，llm 为 100 万字符一次性测试额度；
                  ACV_BAIDU_TRANSLATE_REFERENCE 可写风格指令（≤500 字符）。该接口 QPS 上限 10；用 API Key 时不需要密钥（appid+q+salt+密钥 的 sign 步骤只属于 sign 鉴权），但 ACV_BAIDU_TRANSLATE_APPID 仍是必填。
                </p>
                <p className="help break-word">
                  领域文本翻译 https://fanyi-api.baidu.com/api/trans/vip/fieldtranslate 的签名多一段
                  domain（appid+q+salt+domain+密钥）；ACV_BAIDU_TRANSLATE_DOMAIN 默认 news，可选 it、finance、machinery、senimed、novel、academic、aerospace、wiki、news、law、contract，只支持中文 / 英语目标语种，每月 50 万免费字符、超出 69 元/百万字符、QPS=5。三个端点的额度与计费互不相通，字幕文本都会发送给百度。
                </p>
                <p className="help break-word">
                  文档翻译 https://api.fanyi.baidu.com/doc/22 复用上面同一套 APPID / API Key
                  （无 API Key 时用 ACV_BAIDU_TRANSLATE_SECRET 走 HMAC-SHA256 sign），但入参独立：ACV_BAIDU_DOC_MODEL_TYPE 默认 llm
                  （一次性 50 万免费字符；nmt 为企业认证每月 50 万），ACV_BAIDU_DOC_POLL_INTERVAL
                  默认 1000 毫秒（查询接口每秒限 5 次），ACV_BAIDU_DOC_REFERENCE 可写限制指令（&lt;1000
                  字符）。异步提交后轮询并下载译文文件，TXT 逐行对齐、其它文档不解析。
                </p>
                <p className="help break-word">
                  额度、已用字符量与余额的查询入口在本页后端状态列表下方；控制台用 Cookie 登录态，本项目不代查、不保存登录凭据。
                </p>
              </details>
            </section>
          </>
        )}
        {tab === 'render' && (
          <>
            <div className="field-grid">
              <label className="field">
                视频编码
                <select
                  aria-label="视频编码"
                  value={s.codec}
                  onChange={(e) =>
                    patch({
                      codec: e.target.value as FormSettings['codec'],
                      ...(e.target.value === 'h265' ? { audioCodec: 'aac' as const } : {}),
                    })
                  }
                >
                  <option value="h264">H.264 · 兼容性最好</option>
                  <option value="h265">H.265 · 体积更小</option>
                </select>
              </label>
              <label className="field">
                音频编码
                <select
                  aria-label="音频编码"
                  value={s.codec === 'h265' ? 'aac' : s.audioCodec}
                  disabled={s.codec === 'h265'}
                  onChange={(e) =>
                    patch({ audioCodec: e.target.value as FormSettings['audioCodec'] })
                  }
                >
                  <option value="aac">AAC</option>
                  <option value="mp3">MP3</option>
                </select>
              </label>
            </div>
            <label className="range-field">
              <span>
                画质 CRF
                <output>{s.crf}</output>
              </span>
              <input
                aria-label="画质 CRF"
                type="range"
                min={15}
                max={35}
                step={1}
                value={s.crf}
                onChange={(e) => patch({ crf: Number(e.target.value) })}
              />
            </label>
            <p className="help">
              数值越小画质越好、体积越大；18 为默认，常用 18–28。H.265 建议从 23 起，且编码更慢。
            </p>
            <div className="field-grid">
              <label className="field">
                编码预设
                <select
                  aria-label="编码预设"
                  value={s.x264Preset}
                  disabled={s.codec !== 'h264'}
                  onChange={(e) =>
                    patch({ x264Preset: e.target.value as FormSettings['x264Preset'] })
                  }
                >
                  {(
                    [
                      ['ultrafast', '最快'],
                      ['superfast', '超快'],
                      ['veryfast', '很快'],
                      ['faster', '快 · 默认'],
                      ['fast', '较快'],
                      ['medium', '均衡'],
                      ['slow', '慢 · 更小'],
                      ['slower', '更慢'],
                      ['veryslow', '最慢'],
                      ['placebo', '极慢 · 收益极小'],
                    ] as const
                  ).map(([value, label]) => (
                    <option key={value} value={value}>
                      {value} · {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                音频码率
                <select
                  aria-label="音频码率"
                  value={s.audioBitrateKbps ?? ''}
                  onChange={(e) =>
                    patch({ audioBitrateKbps: e.target.value ? Number(e.target.value) : null })
                  }
                >
                  <option value="">自动</option>
                  {[96, 128, 192, 256, 320].map((n) => (
                    <option key={n} value={n}>
                      {n} kbps
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="range-field">
              <span>
                抓帧质量
                <output>{s.jpegQuality}</output>
              </span>
              <input
                aria-label="抓帧质量"
                type="range"
                min={50}
                max={100}
                step={5}
                value={s.jpegQuality}
                onChange={(e) => patch({ jpegQuality: Number(e.target.value) })}
              />
            </label>
            <p className="help">
              浏览器逐帧截图的 JPEG 质量：越高字幕边缘越锐利，渲染也越慢；编码预设仅对 H.264 生效。
            </p>
            <div className="field-grid">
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
            </div>
            <p className="help">
              线程数按机器核心数调整（默认 min(8, 核心数 / 2)）；任务并发控制同时处理的音频数量。
            </p>
            <details className="advanced">
              <summary>高级编码设置</summary>
              <label className="field">
                像素格式
                <select
                  aria-label="像素格式"
                  value={s.pixelFormat}
                  onChange={(e) =>
                    patch({ pixelFormat: e.target.value as FormSettings['pixelFormat'] })
                  }
                >
                  <option value="yuv420p">yuv420p · 兼容性最好</option>
                  <option value="yuv422p">yuv422p · 色度更细</option>
                  <option value="yuv444p">yuv444p · 文字更锐利</option>
                  <option value="yuv420p10le">yuv420p10le · 10-bit</option>
                  <option value="yuv422p10le">yuv422p10le · 10-bit 422</option>
                  <option value="yuv444p10le">yuv444p10le · 10-bit 444</option>
                </select>
              </label>
              <p className="help">
                非默认像素格式（尤其 10-bit / 4:4:4）在部分播放器或设备上无法播放；出片前先小样验证。
              </p>
            </details>
            <p className="help">
              以上参数只作用于服务端 Remotion 出片，不改变实时预览；调整后需要重新渲染任务才生效。
            </p>
          </>
        )}
      </fieldset>
    </>
  );
}
