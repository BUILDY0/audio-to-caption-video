# 渲染设置

「渲染」选项卡控制服务端 Remotion 出片的**编码质量、编码速度与队列性能**。字段契约的唯一来源是 `src/schema.ts`（`renderSettingsSchema` 的 7 个编码字段 + `formSchema` 的 2 个并发字段），组合归一化在 `server/render.ts` 的 `encodingOptionsFrom()`，队列消费点在 `server/batch.ts`，最终参数类型是 `@remotion/renderer` 的 `RenderMediaOptions`。整体架构见 [当前架构](design.md)，转录后端与性能说明见 [模型与性能](MODELS.md)。

## 1. 生效范围与时机

- **只作用于 `renderMedia()`**：这些字段不进入 `videoPropsSchema`，因此实时预览（`@remotion/player`）、Remotion 工作台（3002）、字幕分段与时间戳、SRT、画面配色和分辨率/帧率都不受影响。分辨率与帧率属于 `VideoProps`，在「画面」选项卡配置，见 [2.3](#23-影响出片但不在此选项卡的字段)。
- **随任务快照生效**：提交批次时 `FormSettings` 写入 `job.settings`；渲染时从 `job.settings` 读取，不读取当前界面的共享设置。正在处理中的任务面板会禁用（`busy` / 任务运行中）。
- **已有任务如何改**：在任务列表点「编辑」→ 调整渲染项 → 「保存修改」→ 重新渲染。输出使用新的唯一文件名，旧成片不覆盖、仍可下载。
- **预设与旧数据兼容**：预设保存在浏览器 `localStorage` 的 `acv-presets`，载入时经 `formSchema.parse()` 校验；旧任务 `settings` 在服务重启加载时同样由 `formSchema.parse()` 补齐默认值，无需手工迁移。
- **输出固定为 MP4**：服务端写到 `out/<stem>.mp4`，任务行显示名与下载名都使用该产物文件名（未渲染时显示预定的 `stem.mp4`），另存为时也作为建议文件名，容器不随编码改变。

数据流：

```text
「渲染」选项卡 → FormSettings（formSchema.merge(renderSettingsSchema)）
  → job.settings（submit / edit 保存快照）
  → encodingOptionsFrom(job.settings)（归一化互斥组合）
  → renderMedia({ ...encoding, concurrency: job.settings.renderConcurrency })
  → out/<stem>.mp4
```

## 2. 字段与 TS 类型对照（完整版）

### 2.1 三层类型关系

```text
videoPropsSchema ─→ VideoProps ───────────────→ selectComposition / renderMedia 的 inputProps
renderSettingsSchema ─→ RenderSettings（7 个编码字段，不进 VideoProps）
formSchema = videoPropsSchema.omit({ audioSrc, durationMs, lines })
              .extend({ backend, modelId, language, speechStartSec,
                        review, jobConcurrency, renderConcurrency })
              .merge(renderSettingsSchema) ─→ FormSettings
encodingOptionsFrom(RenderSettings) ─→ EncodingOptions（ReturnType 推导）
EncodingOptions（7 项）+ 服务端注入项 ─→ 满足 RenderMediaOptions 的调用参数
```

`FormSettings` 是前后端共用的单一契约；`RenderSettings` 只是其中 7 个编码字段的结构子集，因此 `formSchema.parse()` 的结果可直接传给 `encodingOptionsFrom()`。`EncodingOptions` 由返回值推导，不手写类型，故字段与归一化逻辑始终同步。

### 2.2 渲染选项卡字段全量对照

枚举型字段与 Remotion 官方选项全量对齐（除容器/中间帧限制明确排除的值）；数值型与并发字段的「界面取值」是「TS 契约」的**子集**，表单只暴露常用档位，API / 预设 / 旧任务里出现契约内的其它合法值同样会被接受。

| 字段 | 归属 | TS 类型 | zod 契约 | 默认值 | 界面控件与取值 | 传入 Remotion | 差异与归一化 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `codec` | `renderSettingsSchema` | `'h264' \| 'h265'` | `z.enum` 两值 | `'h264'` | select：H.264 / H.265 | `codec` | 一致；`RenderMediaOptions` 允许更多 codec，见第 6 节 |
| `crf` | 同上 | `number` | `int().min(1).max(51)` | `18` | range：`15–35`，步长 1 | `crf` | 界面是常用子集；契约 `1–51`，H.264 不允许 `0` |
| `x264Preset` | 同上 | 10 值字符串联合 | `z.enum` 10 值（`x264PresetOptions` 全量） | `'faster'` | select：`ultrafast` / `superfast` / `veryfast` / `faster` / `fast` / `medium` / `slow` / `slower` / `veryslow` / `placebo`（附中文标签） | `x264Preset` | 与 Remotion 官方枚举完全一致；`h265` 时 `null`，界面禁用 |
| `audioCodec` | 同上 | `'aac' \| 'mp3'` | `z.enum` 两值 | `'aac'` | select：AAC / MP3 | `audioCodec` | `validAudioCodecs` 4 项中排除 `pcm-16` / `opus`（容器限制，见第 6 节）；`h265` 时强制 `'aac'`，界面禁用 |
| `audioBitrateKbps` | 同上 | `number \| null` | `int().min(32).max(512).nullable()` | `null`（自动） | select：自动 + 96 / 128 / 192 / 256 / 320 kbps | `audioBitrate`：`"<n>k"` 或 `null` | **界面只有 5 档**；契约允许 `32–512` 任意整数或 `null`，`null` 时走 Remotion/ffmpeg 默认 |
| `jpegQuality` | 同上 | `number` | `int().min(0).max(100)` | `80` | range：`50–100`，步长 5 | `jpegQuality` | **界面是常用子集**；契约 `0–100` |
| `pixelFormat` | 同上 | 6 值字符串联合 | `z.enum` 6 值 | `'yuv420p'` | 「高级编码设置」内 select 6 项 | `pixelFormat` | `validPixelFormats` 8 项中排除 `yuva420p`（仅 vp8/vp9）与 `yuva444p10le`（需 PNG 中间帧），其余 6 项全开放 |
| `renderConcurrency` | `formSchema.extend` | `number` | `int().min(1).max(8)` | `defaultRenderConcurrency(browserCores)`，即 `round(min(8, max(1, cores/2)))`，`cores = navigator.hardwareConcurrency \|\| 4` | select：`1–8` | `concurrency` | 一致；未在 `renderVideo()` 传 `concurrency` 时才用服务端 `availableParallelism()` 兜底 |
| `jobConcurrency` | `formSchema.extend` | `number` | `int().min(1).max(2)` | `1` | select：`1–2` | 不进入 `renderMedia()`，由 `BatchQueue.pump()` 使用 | 一致；队列硬上限 2，约束的是阶段级计算槽（转录 / 渲染），已开工任务的渲染阶段优先准入，GPU 转录仍由 `gpuGate` 串行；等待 GPU 令牌与在线翻译不占槽 |

### 2.3 影响出片但不在此选项卡的字段

`formSchema` 还继承了 `videoPropsSchema` 的字段，它们同样会进入 `inputProps` 并影响 composition；本表界定边界，避免把「渲染参数」与「画面参数」混淆。

| 字段 | 所属类型 | 契约 / 默认值 | 对出片的影响 | 配置位置 |
| --- | --- | --- | --- | --- |
| `width` / `height` | `VideoProps`、`FormSettings` | 偶数 `320–3840`；默认 `1920` / `1080` | composition 尺寸、每帧像素量 | 「画面」→ 分辨率 |
| `fps` | 同上 | `int 15–60`；默认 `30` | composition 帧率与总帧数 | 「画面」→ 帧率 |
| `title`、各类颜色（含字幕配色）、图片、`waveform`、`mode` | 同上 | 见 `videoPropsSchema` | 画面内容（作为 `inputProps`） | 「画面」四组（基础 / 头部设置 / 文字稿设置 / 底部设置） |
| `remainingTimeColor`、`showRemainingTime` | 同上 | `zColor().nullable()` 默认 `null`（跟随 `captionColor`）；`boolean` 默认 `true` | 底部倒计时数字配色与显隐 | 「画面」→ 底部设置 → 倒计时数字 |
| `durationMs`、`lines`、`audioSrc` | 仅 `VideoProps` | 服务端生成，不在 `FormSettings` | 决定时长、总帧数、音轨与字幕 | 来自音频与转录，不可在表单配置 |
| `backend`、`modelId`、`language`、`speechStartSec` | `formSchema.extend` | 见 `src/schema.ts` | 只影响转录；改变后需重新转录，不能直接渲染旧字幕 | 「转录」 |
| `review` | `formSchema.extend` | `boolean`，默认 `true` | 转录后是否暂停等待人工校对 | 操作栏「转录后先校对」；任务转录完成前（排队中 / 处理音频 / 转录中）的「需校对」开关 |

### 2.4 `renderMedia()` 实际调用参数全表

`server/render.ts` 的 `renderVideo()` 传入的全部参数；除「表单」来源外，其余均为服务端固定或队列注入（`selectComposition` 同样使用 `timeoutInMilliseconds: 120000` 与 `puppeteerInstance`）。

| 参数 | 值 / 表达式 | 来源 |
| --- | --- | --- |
| `serveUrl` | `getBundle()`（复用 bundle） | 服务端 |
| `composition` | `selectComposition({ serveUrl, id: 'Audiogram', inputProps })` | 服务端 |
| `inputProps` | `videoPropsSchema.parse(rawProps)` | `VideoProps` |
| `codec` | `encoding.codec` | 表单 |
| `audioCodec` | `encoding.audioCodec`（H.265 归一化） | 表单 |
| `audioBitrate` | `encoding.audioBitrate`（`"<n>k"` 或 `null`） | 表单 |
| `x264Preset` | `encoding.x264Preset`（H.265 为 `null`） | 表单 |
| `crf` | `encoding.crf` | 表单 |
| `jpegQuality` | `encoding.jpegQuality` | 表单 |
| `pixelFormat` | `encoding.pixelFormat` | 表单 |
| `concurrency` | `options.concurrency ?? defaultRenderConcurrency(availableParallelism())`；队列总传 `job.settings.renderConcurrency` | 表单（队列注入） |
| `outputLocation` | `out/<stem>.mp4` | 队列 |
| `cancelSignal` | `makeCancelSignal()`，与 `AbortSignal` 联动 | 服务端（取消任务） |
| `timeoutInMilliseconds` | `120000` | 固定 |
| `onProgress` | 更新 `job.progress`（`Math.round(42 + p * 57)`） | 服务端 |
| `overwrite` | `false`（输出用唯一文件名） | 固定 |
| `puppeteerInstance` | `openBrowser('chrome', { logLevel: 'error' })` | 服务端 |

其余 `RenderMediaOptions` 字段一律不传，走 Remotion 默认值；其中常见项不开放的原因见第 6 节。

### 2.5 面板分组与使用提示

值域以 [2.2](#22-渲染选项卡字段全量对照) 为准，界面按 4 组组织：

| 分组 | 控件 | 提示 |
| --- | --- | --- |
| 编码与画质 | 视频编码、音频编码、画质 CRF | 数值越小画质越好、体积越大；常用 `18–28`，H.265 建议从 `23` 起（界面不会自动改） |
| 编码预设 / 音频码率 | 编码预设、音频码率 | 预设越快编码 CPU 越低、文件越大；码率「自动」即不传 `audioBitrate` |
| 抓帧质量 / 性能 | 抓帧质量、渲染线程、任务并发 | 抓帧质量作用于浏览器逐帧截图的 JPEG 中间帧，越高字幕边缘越锐利、渲染越慢；线程与并发不要同时拉满 |
| 高级编码设置（折叠） | 像素格式（6 项） | `yuv444p` / 10-bit 保留更多色度、文字更锐利，但播放器/硬件兼容性差，出片前先小样验证 |

切换到 H.265 时，界面同时把 `audioCodec` 置为 `aac`，并禁用音频编码与编码预设；任务运行中整个设置面板 `disabled`。

## 3. 组合约束与自动归一化

`encodingOptionsFrom()` 保证传给 Remotion 的组合一定合法，避免渲染中途才报错：

| 条件 | 归一化结果 | 原因 |
| --- | --- | --- |
| `codec = h265` | `audioCodec = 'aac'`、`x264Preset = null` | Remotion 对非 H.264 编码传 x264 预设会抛错；`h265` 只支持 `aac` / `pcm-16`，而 `pcm-16` 只能输出 `.mkv` |
| 切换到 H.265 | 界面同时把 `audioCodec` 置为 `aac`，并禁用音频编码、编码预设 | 避免保存下不合法组合 |
| `audioBitrateKbps = null` | `audioBitrate = null` | 由编码器决定码率 |
| 输出文件名固定 `.mp4` | 不暴露改容器的编码 | `validateOutputFilename` 按 codec + audioCodec 校验扩展名 |
| `crf` 与 `videoBitrate` | 只提供 `crf` | Remotion 中两者互斥，同时设置会抛错 |
| 任务正在渲染 | 设置仍为提交时的快照 | 不会改动进行中的 `renderMedia` 调用 |

边界值：H.264 的 CRF 不允许 `0`（Remotion 明确禁止，产出的视频无法在 iOS/macOS 播放），H.265 的合法范围是 `0–51`；本项目统一取交集 `1–51`，界面进一步收敛到常用区间 `15–35`。Remotion 默认 CRF 为 H.264 `18`、H.265 `23`，本项目默认值统一为 `18`，切到 H.265 时建议手动调整。

## 4. 推荐组合

| 场景 | 建议配置 | 预期 |
| --- | --- | --- |
| 默认出片 | H.264 / CRF 18 / faster / AAC 自动 / 抓帧 80 / yuv420p / 并发 1 | 兼容性最好，速度与体积均衡 |
| 批量草稿、快速验证 | H.264 / CRF 26 / veryfast / AAC 128k / 抓帧 60 / yuv420p / 任务并发 2、渲染线程 2–4 | 明显更快、更小；并发与线程不要同时拉满，避免抢核 |
| GPU 批量出片 | 转录后端 GPU + 任务并发 2 + 新批次取消勾选「转录后先校对」；渲染线程按 `任务并发 × 渲染线程 ≤ 可用核数` 取（32 核可保持 8，8–16 核才考虑 2–4） | 让 GPU 转录与 CPU 渲染错峰重叠。`concurrency` 是 Remotion 并行抓帧的 Chromium 页面数，上限 8；判据是实测两个并行渲染各自的 `renderMs` 是否明显长于单跑，不明显就别降渲染线程，明显变长再逐级下调 |
| 社交平台小体积 | H.265 / CRF 28 / AAC 128k / 抓帧 80 / yuv420p | 体积最小，但编码变慢且需确认目标平台支持 HEVC |
| 高质量归档 | H.264 / CRF 16 / slow / AAC 256k / 抓帧 95 / yuv420p | 画质优先，渲染耗时和体积都更大 |
| 字幕边缘锐利 | H.264 / CRF 18 / faster / 抓帧 95 / yuv444p | 彩色文字更清晰；先用短音频验证播放器兼容性 |

## 5. 验证与排错

查看成片实际生效的编码、像素格式与码率。仓库使用 Remotion 随包 ffmpeg，不依赖系统安装，路径由 `server/audio.ts` 的 `ffmpegPath()` 给出：

```bash
./node_modules/.bin/tsx -e "import {ffmpegPath} from './server/audio'; console.log(ffmpegPath())"
"<上一步输出的路径>" -hide_banner -i out/<stem>.mp4
```

`-i` 只读取流信息，命令会以非零码退出并打印 `At least one output file must be specified`，属正常现象；关注 `Stream #` 行即可。

`tests/render-settings.test.ts` 覆盖默认值、旧数据补齐、H.265 组合归一化、码率映射、字段不进入 `VideoProps` 与越界拒绝；`npm run check` 会一并运行。

本地样片实测（640×360 / 30fps / 1.2 秒同一段音频，仅示意参数方向与相对体积，不代表长音频的压缩比例）：

| 组合 | 成片体积 | 实际流 |
| --- | --- | --- |
| 默认 h264/aac、CRF 18、faster、抓帧 80 | 80 KB | h264 yuvj420p 180 kb/s + aac 317 kb/s |
| h265、CRF 23、yuv444p、AAC 128k | 49 KB | hevc yuv444p 155 kb/s + aac 125 kb/s |
| h264、CRF 28、veryfast、抓帧 60、MP3 96k | 29 KB | h264 yuvj420p 78 kb/s + mp3 96 kb/s |

新增枚举档位另做了 640×360 / 1.2 秒出片验证：`ultrafast + yuv420p10le`、`placebo + yuv422p`、`h265 + yuv444p10le` 三组均成功；直接传 `yuva444p10le` 会报 `Pixel format ... the image format is not PNG`，印证该格式需要 PNG 中间帧，故不开放。

| 症状 | 处理 |
| --- | --- |
| 体积偏大 | 提高 CRF（18 → 23/28）、改用 slow 预设、或限制音频码率 |
| 渲染过慢 | 降低分辨率/帧率（「画面」）、用 veryfast、调低抓帧质量、减少渲染线程争用；CRF 对耗时影响小于分辨率 |
| 字幕边缘发糊 | 提高抓帧质量到 90–95；必要时配合 CRF 16–18，谨慎尝试 yuv444p |
| 音质差 | 音频码率设为 192/256 kbps，或保持「自动」 |
| H.265 成片无法播放 | 换回 H.264；HEVC 在浏览器、旧设备与部分剪辑软件中支持有限 |
| yuv444p 黑屏/不兼容 | 换回 yuv420p |
| 改了参数但成片没变 | 参数随任务快照保存；需在任务编辑里「保存修改」后重新渲染，且旧成片不会被覆盖 |
| 设置项变灰 | 正在上传、保存、渲染或任务处理中，操作结束后恢复 |

## 6. 与 Remotion 官方选项的完整对照

[2.4](#24-rendermedia-实际调用参数全表) 已列出实际传给 `renderMedia()` 的全部参数。下表把 `@remotion/renderer` 的官方枚举常量与本项目的开放情况逐一对齐，避免"选项少了几档"这类遗漏。

| 官方常量 | 全量档位 | 本项目开放 | 结论 |
| --- | --- | --- | --- |
| `x264PresetOptions` | 10（`ultrafast` … `placebo`） | **10** | 完全对齐 |
| `validPixelFormats` | 8 | **6** | 排除 `yuva420p`（`validPixelFormatsForCodec` 仅 vp8/vp9）与 `yuva444p10le`（需 PNG 中间帧），其余全开放 |
| `validCodecs` | 12 | **2**（`h264` / `h265`） | 其余需要 WebM/MOV/GIF 等容器或纯音频输出，与固定 `.mp4` 不符 |
| `validAudioCodecs` | 4 | **2**（`aac` / `mp3`） | `pcm-16` 只能进 MKV/MOV，`opus` 不支持 H.264 MP4 |
| `validColorSpaces` | 4（`default` / `bt601` / `bt709` / `bt2020-ncl`） | 0 | `colorSpace` 未开放，走默认 |
| `hardwareAccelerationOptions` | 3（`disable` / `if-possible` / `required`） | 0 | 与 `crf` 路线冲突（`required` 时传 `crf` 会抛错） |
| `validVideoImageFormats` | 3（`png` / `jpeg` / `none`） | 0 | `imageFormat` 未开放，抓帧固定走默认 JPEG，故带 alpha 的像素格式不可用 |
| `proResProfileOptions` | 6 | 0 | 仅 `prores` 编码使用 |
| `validOpenGlRenderers` | 6 | 0 | `chromiumOptions.gl` 未开放，由浏览器启动配置决定 |
| `validChromeModeOptions` | 2（`headless-shell` / `chrome-for-testing`） | 0 | 由 `openBrowser('chrome')` 决定 |
| `logLevels` | 5 | 0 | 浏览器侧固定 `error` |

### 6.1 未使用的 `RenderMediaOptions` 选项及原因

| 参数 | 不提供的原因 |
| --- | --- |
| `scale` | 会改变实际输出尺寸，与「画面」里的分辨率语义重叠，容易造成预览与成片不一致 |
| `frameRange` / `everyNthFrame` | 截断或跳帧会破坏与完整音轨、模型时间戳的对齐 |
| `videoBitrate` | 与 `crf` 互斥 |
| `encodingMaxRate` / `encodingBufferSize` | 需要配合 `videoBitrate`，与 `crf` 路线冲突 |
| `muted` / `enforceAudioTrack` / `sampleRate` | 本工具必须有音轨，采样率随归一化音轨固定 |
| `imageFormat` / `preferLossless` | 默认 JPEG 中间帧；改 PNG 会让渲染明显变慢，且不产出透明视频 |
| `colorSpace` / `gopSize` | 色彩空间标记与关键帧间隔，默认由编码器决定；改动易引发播放器兼容问题 |
| `hardwareAcceleration` | 与 `crf` 互斥，且跨平台可用性不确定 |
| `disallowParallelEncoding` / `offthreadVideoThreads` / `mediaCacheSizeInBytes` / `offthreadVideoCacheSizeInBytes` | 内部线程、缓存与编码并行开关，仅用于排障或内存调优 |
| `chromiumOptions` / `browserExecutable` / `chromeMode` / `envVariables` / `ffmpegOverride` | 浏览器启动、环境变量与自定义 ffmpeg，属于服务端固定配置 |
| `metadata` / `repro` / `separateAudioTo` / `onArtifact` / `numberOfGifLoops` / `proResProfile` | 元数据、可复现性调试、分离音轨、GIF/ProRes 专用，超出表单范围 |
| `logLevel` / `timeoutInMilliseconds` | 诊断与固定配置；超时固定 120000ms，不随表单变化 |

## 7. 相关文件

| 文件 | 职责 |
| --- | --- |
| `src/schema.ts` | `renderSettingsSchema`、`formSchema`、默认值与并发默认值函数 |
| `web/SettingsPanel.tsx` | 「渲染」选项卡界面、联动禁用与帮助文案 |
| `web/ui-state.ts` | `SettingsTab` 类型 |
| `server/render.ts` | `encodingOptionsFrom()` 归一化，`renderVideo()` 调用 `renderMedia()` |
| `server/batch.ts` | 从 `job.settings` 传 `encoding` 与 `concurrency`，队列并发控制 |
| `tests/render-settings.test.ts` | 渲染设置契约回归测试 |
