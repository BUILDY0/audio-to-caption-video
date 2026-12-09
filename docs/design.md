# 当前架构

## 单一契约

FormSettings → ASR Adapter → Caption[] → VideoProps → Remotion Audiogram。

src/schema.ts定义参数和默认值；前端、后端、预览和工作台共用。转录后保留模型原始segment文本和起止时间，不通过字符、词数或标点二次切句；GPU批处理若产生段起点早于前一段终点或超出音频时长，适配器仅收敛该边界。元数据根据durationMs、fps、width、height计算；selectComposition和renderMedia使用同一份inputProps。

## 分层

| 模块             | 职责                                                    |
| ---------------- | ------------------------------------------------------- |
| src/             | composition、字幕流换行与锚点定位、三段画面、字体等待和实际测量 |
| web/             | 新批次、Editor草稿、设置分组、校对、任务筛选与固定预览  |
| server/asr/      | CPU/GPU适配、可用性探测、回退、GPU转录串行锁            |
| server/models/   | 注册表、模型下载进度、完整性校验、ggml/CT2隔离          |
| server/batch.ts  | 状态机、暂停校对、持久化、取消和重渲染                  |
| server/render.ts | bundle复用、composition选择、编码参数归一化、MP4和静帧    |
| server/merge.ts  | 成片顺序合并（concat流拷贝）、参数一致性校验、合并记录持久化 |
| server/studio.ts | 本机工作台按需启动、当前props快照热更新                 |
| scripts/         | 维护中的启动、自检、公开样本烟测/E2E和提交检查          |

## 时间和画面

ASR输入可以从speechStartSec裁剪，适配器在模型时间上加回偏移；成片仍使用完整音轨。sourceCaptions保留原模型片段，校对可以改文字/时间，但恢复原片段必须明确确认。模型segment不保证完整语法一句。

默认1920×1080/30fps，支持横竖/方形及偶数自定义分辨率。标题图片＋标题、中部transcript、底部波形＋剩余时间；字幕为自动换行的连续段落流，当前行（首句前为即将播放行）固定在文字稿区顶部40%，切换按实际段落高度整列缓动上滚，上下边缘用遮罩渐隐，可见行数由可用高度决定。字体由public/fonts本地加载，加载完成后再测高和渲染；字号固定不参与缩放，也不改变模型分段。GUI「画面」按基础/头部设置/文字稿设置/底部设置四组组织；剩余时间数字可隐藏，颜色默认跟随字幕色（null），也可独立配置。

## 渲染参数

FormSettings中的渲染字段（codec、crf、x264Preset、audioCodec、audioBitrateKbps、jpegQuality、pixelFormat、renderConcurrency）只在服务端renderMedia生效，不进入VideoProps，实时预览、工作台和字幕时间轴不受影响；旧任务和旧预设由zod默认值补齐。输出固定为.mp4，因此不暴露会改变容器或帧范围的选项；H.265只接受aac且不支持x264Preset，由encodingOptionsFrom归一化互斥组合，避免Remotion在渲染中途报错。任务并发与渲染线程同属队列性能项，集中在「渲染」选项卡。字段取值、组合约束与推荐组合见 [渲染设置](RENDER-SETTINGS.md)。

## 队列和草稿

pending → normalizing → transcribing → awaiting-review → render-pending → rendering → translating（仅开启渲染后翻译） → done。保存编辑进入ready；错误/取消可重试。等待校对不占计算槽；translating 与渲染一样占用 `pump()` 的计算槽，受 `jobConcurrency`（1–2，队列硬上限 2）约束。重启把未完成计算（含 translating）标记中断，保留任务与字幕，不自动续跑。

新批次和单任务草稿独立；未保存切换前确认。保存与渲染分离，模型/语言/后端/起点改变需要重新转录；处理中禁止编辑。输出用唯一文件名，旧片不覆盖。工作台载入当前预览，内部修改不自动写回队列。

新批次的「转录后先校对」写入 `settings.review`；任务处于转录完成前（`pending` / `normalizing` / `transcribing`）时都可以操作任务行的「需校对」开关，通过 `/api/jobs/:id/review` 修改同一字段，转录执行写入 `props` 后才读取它决定是否停在 `awaiting-review`。前端 `canSetReview()` 与服务端 `setReview()` 使用同一状态白名单；转录完成后（含校对与渲染阶段）开关与接口都不可用，避免对已完成字幕产生副作用。

「设置」选项卡顺序为画面 → 转录 → 渲染 → 翻译（翻译属于渲染后动作，排在渲染之后）。`FormSettings` 另带 `translateAfterRender`（默认 false）、`translateLanguage`（默认 zh）、`translateBackend`（默认 deepl），旧任务/旧预设由 `formSchema` 的 zod 默认值补齐；翻译页用 `patch()` 配置后两者，选择同时写入弹窗/批量翻译的默认值与本机 `localStorage`。新批次 actions-bar 的「渲染后翻译」复选框选中后写入 `settings.translateAfterRender` 并随 `/api/batch` 提交到每个 Job。任务行「需翻译」通过 `POST /api/jobs/:id/translate-after-render`（`{enabled}`）调用 `BatchQueue.setTranslateAfterRender()`，状态白名单为 `pending` / `normalizing` / `transcribing` / `ready` / `awaiting-review` / `render-pending` / `rendering`（与 `web/ui-state.ts` 的 `canSetTranslation()` 一致），即**仅渲染完成前可见**；`translating` / `done` / `error` / `cancelled` 的接口调用一律拒绝。`execute()` 在 `renderVideo()` 返回后才读取最新的 `settings.translateAfterRender` 与语言/后端，因此渲染期间的临时修改立即生效。

任务行「删除」在 GUI 二次确认后调用 `/api/jobs/:id/delete`；`BatchQueue.remove()` 先 abort 进行中的计算，再从 `jobs` 移除并 `emitChange()` 落盘，`running` / `active` / `controllers` 交由 `pump()` 的 `finally` 清理。孤立 `execute` 只会 `update` 游离对象，不会再写回队列；产生的成片/SRT/上传音频由 `scripts/cleanup.mjs` 按剩余任务引用回收，不即时删盘。

任务行「翻译」调用 `/api/jobs/:id/translate`（body 带 `targetLanguage` 与 `backend`）；`server/translate.ts` 用 `Translator` 接口注册两个独立 provider：`server/translate-deepl.ts`（免费计划端点 `api-free.deepl.com`）与 `server/translate-local-llm.ts`（OpenAI 兼容本机端点，分批带前文与术语表、严格校验 1:1 JSON 数组（模型漏条目时自动二分拆批重译，仍不一致才报错取消另存）；对 Qwen3 默认在 user 消息加 `/no_think` 关闭思考模式（OpenAI 兼容端点会忽略 `think` 参数），可用 `ACV_LOCAL_LLM_NO_THINK=0` 关闭）。`GET /api/translate/backends` 独立探测两者可用性，GUI「设置 → 翻译」配置目标语言与后端（进入 `FormSettings`，后端选择另存 `localStorage` 作为弹窗默认值）；任务行「翻译」打开 `web/TranslateDialog.tsx` 居中小弹窗（复用 `.modal-overlay` / `.dialog-footer`，支持 Escape 关闭、焦点循环、body 滚动锁定），弹窗内可一并选目标语言与后端、查看各后端探测状态，提交后才调用翻译接口。`BatchQueue.translate()` 从注册表取 provider（可经 `queueServices.getTranslator` 注入），读取 `job.props.lines`，`applyTranslations()` 保持段数与时间轴 1:1、只替换 `text`，再用 `toSrt()` 另存 `out/<stem>.<语言>.<后端>.srt`，引用（含 `backend`）写入 `job.translation` 并随 `emitChange()` 落盘；一个任务只有一份关联译文，不区分本地与联网后端，新生成的覆盖旧关联（`load()` 会把旧版 `translations[]` 按 `createdAt` 迁移成最新一条），任务行下载入口显示 `SRT(<语言简写>)`。凭据由服务启动时 `process.loadEnvFile` 从 `.env.local` / `.env` 加载。手动翻译不修改 `props.lines`、不进入 `pump()` 队列、不触发渲染；同一任务用 `translating` 内存集合防重复点击。

与手动入口并列的**调度翻译**：`settings.translateAfterRender` 开启时，`execute()` 在写完成片引用、`renderMs` 后把状态置为 `translating`（`stage` 为目标语言的译文字幕、进度 99），调用 `runScheduledTranslation()` 复用 `writeTranslation()`（同一 `translating` 集合互斥、同一注册表 provider、`applyTranslations()` 1:1 校验、`job.translation` 落盘），完成后才置 `done` / 100。它运行在 `execute()` 内部，因此与转录/渲染共用 `pump()` 的 `running` / `active` 计算槽、`job.settings.jobConcurrency` 与硬上限 2；取消由 `AbortController` 的 `signal.throwIfAborted()` 在 provider 返回后落地，退出清理也会 cancel `translating` 任务。翻译失败只写 `notice`（成片已完成，不打回 `error`）。`POST /api/jobs/translate-batch` 的 `translateMany()` 与合并字幕的 `translate` 选项仍逐个顺序执行，不进队列。`scripts/cleanup.mjs` 只把 `job.translation.url` 与 `job.output` / `job.srt` 一起计入保护集合，脱离关联的译文 SRT 在退出清理时删除并单独计数。译文 SRT 段数与原字幕一致，可经校对弹窗「导入 SRT」人工复核。

任务栏「批量操作」（`.batch-bar`）由下拉切换四个场景，默认「任务调度」；行内 checkbox 随场景复用：合并视频只对有 `job.output` 的任务开放且维护有序 `mergeSelection`（≤10），合并字幕只对有 `job.props.lines` 的任务开放且维护有序 `captionSelection`（≤10，↑↓ 调整），翻译与调度使用 `batchSelection`（翻译场景禁用无字幕任务）。「任务调度」经 `POST /api/jobs/actions`（`{action: cancel|start|delete, ids?}`，省略 ids 即全部任务）调用 `BatchQueue.batchAction()`：cancel 只作用于进行中与待校对/待渲染，start 对 `awaiting-review` 走 `approve()`、其余可恢复状态走 `retry()`、进行中与已完成跳过，delete 走 `remove()`；逐任务收集错误，单个失败不中断整批。「翻译」经 `POST /api/jobs/translate-batch` 调用 `BatchQueue.translateMany()` 顺序翻译选中任务，`TranslateDialog` 传 `count` 进入批量模式。

## 合并字幕

「合并字幕」是字幕文件级操作，不进入 `pump()` 队列、不改 `job.props.lines`。偏移基准必须与合并成片一致：`MergeManager.create()` 逐段用 ffprobe 读 `format.duration` 并把原始值写入 `MergeRecord.sourceDurations`（ffmpeg concat demuxer 也按容器时长决定拼接偏移）；`server/caption-merge.ts` 的 `concatCaptions(ids, jobs, durations)` 按 ids 顺序遍历 `job.props.lines`，每段 `startMs` / `endMs` 右移前面所有成片实测时长的累计和（同时记录来源 `startMs` / `durationMs`），文本按序追加后用 `captionSchema` 与 `validateTimeline()` 校验总时长。**不用 `job.props.durationMs`（归一化音频时长）**，它比实际 MP4 短几十毫秒，多段合并会累积漂移。独立合并时 `CaptionMergeManager.measureDurations()` 要求 `job.output` 存在并逐个 ffprobe；由合并成片串联时直接传入该成片的 `sourceDurations`，保证完全同一套偏移。

`POST /api/merges` 与 `/api/merges/groups` 支持 `captions: {translate?}`：成片创建成功后调用 `captionMergeManager.create()` 并传 `mergeId` 与 `sourceDurations`，字幕失败不回滚视频（返回 `captionError` / `errors`）；`/api/caption-merges` 可带 `mergeId`，服务端校验记录存在且 `sources` 顺序与 ids 一致后复用其时长，供「合并成片」条目「生成合并字幕」使用。`CaptionMergeManager.create()` 写出 `out/<首段名>-captions-<时间>.srt`；`translate` 存在时复用注册表 provider 与 `applyTranslations()` 生成逐段 1:1 的译文，另存 `out/<首段名>-captions-<时间>.<语言>.<后端>.srt` 并写入 `record.translation`，译文失败只返回 `warning`、不影响合并字幕。`CAPTION_MERGE_NAME` 同时约束产名、记录加载与清理脚本的保护集合；`POST /api/caption-merges/:id/delete` 删除记录引用的两个文件。记录写入 `.data/caption-merges.json`，随 `/api/batch/status` SSE 的 `captionMerges` 字段推送，GUI 在「合并字幕」结果区提供主字幕 SRT、译文字幕 `SRT(<语言简写>)`、「对应成片」入口与来源列表。

校对弹窗每次打开从 `job.props.lines`（已保存字幕）初始化编辑区；「暂存并预览」才生成前端草稿并只用于弹窗内预览，「保存字幕」通过 `/edit` 把草稿写回 `job.props.lines`（还原原始分段最终也写入该字段），「完成编辑」在草稿未保存时要求确认。工作台预览与 Remotion 工作台始终读取已保存字幕。

## 成片合并

「合并视频」是文件级操作，不进入 `pump()` 队列、不调用 `renderVideo()`。GUI 维护按选中顺序的 `mergeSelection`，行内 checkbox 只对有 `job.output` 的任务开放，序号可 ↑↓ 调整；`POST /api/merges` 的 body 为 `{ids: string[]}`（2–10 个，顺序即播放顺序）。`MergeManager.create()` 把 `job.output` 经 `outputFilename()` 限制为 `/outputs/` 下单层 `.mp4`，用随包 ffprobe 校验各段的视频编码/宽高/帧率/像素格式与音频编码/采样率/声道数一致（`streamSignature()`），不一致时报错而不产出文件；随后把绝对路径写成 concat 列表，调用随包 ffmpeg `-f concat -safe 0 -c copy -n -movflags +faststart`，输出 `out/<第一段视频名>-merge-<时间>.mp4`（视频名经 `safeOutputName()` 清洗，时间为 `YYYYMMDD-HHmmss`），配合 `-n` 保证旧片不覆盖。

「分组合并选中视频」打开 `web/GroupMergeDialog.tsx`；弹窗顶部「当前资源池」用 `resourcePool()` 按选中顺序列出文件名（可一键复制），并实时显示当前正则的分组 key、舍弃项与命中 token，正则无效或空时只列文件名；`web/group-merge.ts` 的 `planGroupMerges()` 逐个视频文件名跑正则（有捕获组取 `match[1]`，否则取 `match[0]`，未匹配舍弃），按 key 分组后用 `sortByTokens()` 稳定排序（英文逗号分隔 token，都命中按 token 索引、命中优先于未命中、都没命中位置不变），产物名前缀由 `outputStem()` 对齐服务端 `safeOutputName()`，表格展示「分组 | 合并产物文件名 | 视频列表（按顺序展示）」，单视频分组跳过、超过 10 个视频的分组禁止确定。确定后 `POST /api/merges/groups`（`{groups: string[][]}`）逐组调用 `MergeManager.create()`，单组失败不影响其余分组，结果进「合并成片」并可展开视频列表（复用 `.merge-selection` 交互）。

「合并字幕」场景的「分组合并选中字幕」复用同一个 `GroupMergeDialog`（`mode="caption"`）与 `resourcePool()` / `planGroupMerges()`：资源池展示 `srtFileName(job)`，`planGroupMerges()` 第 5 参传 `captionMergeProductName()` 以对齐服务端 SRT 命名，文案与列表名随 mode 切换。确定后 `POST /api/caption-merges/groups`（`{groups, translate?}`）调用 `CaptionMergeManager.createGroups()` 逐组创建，单组失败或译文 `warning` 计入 `errors` 而不中断其余分组；结果进「合并字幕」结果区。

记录写入 `.data/merges.json` 并随 `/api/batch/status` SSE 的 `merges` 字段推送；`GET /api/merges` 提供列表，`POST /api/merges/:id/delete` 只删除记录引用的合并成片。`scripts/cleanup.mjs` 把合并记录的 `output` 一并计入 `out/` 保护集合，`--all` 才会删除。合并产物不算 Job，因此不受重启中断标记、任务精简和状态机影响。

## 本地边界与迁移

开发GUI5173、API/生产GUI3001、工作台3002。API和受管理工作台只监听127.0.0.1，API校验Host/Origin，不接受任意磁盘路径。

运行数据.data、输出out、用户模型缓存和助手/个人目录均不提交。ROOT从模块路径计算，无原机器绝对路径。依赖版本与公共npm源锁定，字体和OFL许可随仓库。

预设仍在浏览器localStorage，但保存时由 `server/presets.ts` 把图片复制到 `.data/presets/<UUID>/` 并经 `/presets/` 静态路由提供；任务/工作台的图片校验同时接受本机上传和预设副本。每次保存用新文件夹，按浏览器回传的 `replace`（被覆盖预设的旧地址）清理副本，并保留 `keep`（其他预设地址）；未知浏览器的预设副本不受影响。`scripts/cleanup.mjs` 先精简 jobs.json（失败/取消、超过一天的待校对、超出最新 100 条），再按剩余任务引用清理上传与成片，保留 demo.wav 且不触碰 `.data/presets/`。

Windows CPU下载whisper.cpp1.7.6官方二进制，兼容Release/build/bin目录；显式tokensPerItem:0关闭包默认逐词拆分。CPU不需要Python/CUDA/系统ffmpeg，GPU可选。Linux源码安装需git/make/cmake/C++，GPU/长音频性能需目标环境另验。
