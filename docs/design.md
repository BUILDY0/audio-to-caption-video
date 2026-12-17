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
| server/batch.ts  | 状态机、阶段级计算槽与 I/O 准入池、暂停校对、持久化、取消和重渲染 |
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

pending → normalizing → transcribing → awaiting-review → render-pending → rendering → translating（仅开启渲染后翻译） → done；关闭校对时转录写完 props（进度 40）立即置 `render-pending` /「字幕已就绪，等待渲染」，等渲染槽期间不再显示「转录中」。保存编辑进入ready；错误/取消可重试。等待校对不占计算槽；`pump()` 的计算槽按**阶段**（转录 / 渲染）而非整个 job 分配，受 `jobConcurrency`（1–2，硬上限 2）约束，等待 GPU 串行锁与 `translating`（I/O 准入池，容量 2）都不占槽。重启把未完成计算（含 translating）标记中断，保留任务与字幕，不自动续跑。

`BatchQueue.pump()` 只负责给 `pending` / `render-pending` 的 job 建 `active` + `AbortController` 并启动 `execute()`；真正的额度由 `runStage()` 的 `acquireSlot()` / `grantSlots()` 管理，排队者进 `slotWaiters`（组内 FIFO，`jobConcurrency` 不满足的跳过而不阻塞后续），取消时由 `enqueue()` 从队列摘除并归还已发放的额度。等待者带 `priority` 标记：已开工任务的后续阶段（渲染、`reacquireStageSlot()` 的 GPU 等锁恢复）先于新任务的转录发放，避免大批提交时所有转录等待者一次性入队、把渲染饿死在转录 40%（CPU-only 机器转录慢时最明显）；`grantSlots()` 先按入队顺序发 priority 组，再发普通组。GPU 转录把 `SerialGate.lock()` 的等待与执行拆开：先 `releaseStageSlot()`、`stage` 显示「等待 GPU 转录空闲」，拿到令牌才 `reacquireStageSlot()` 并置「离线语音转录（GPU 批处理）」，`finally` 一定 `unlock()`。渲染后翻译由 `runTranslationStage()` 走独立的 `ioWaiters` 池（容量 2），与计算槽互不影响。`active` / `controllers` 仍覆盖到 `execute()` 结束（含翻译），因此取消、编辑白名单、SSE 状态与 `load()` 的重启中断语义不变；大批任务排队不逐条 `update()`，避免 SSE 全量快照风暴。

新批次和单任务草稿独立；未保存切换前确认。保存与渲染分离，模型/语言/后端/起点改变需要重新转录；处理中禁止编辑。输出用唯一文件名，旧片不覆盖。工作台载入当前预览，内部修改不自动写回队列。转录失败（无字幕）任务保存修改后仍留在编辑区，主按钮为「重新转录此任务」，保存和重转录在左侧连贯完成；重新转录与保存共用 `/api/jobs/:id/edit`，会一并写入当前编辑区设置（有草稿时按钮显示「保存并重新转录」），只有提交重新转录后才退出编辑区。

新批次的「转录后先校对」写入 `settings.review`；任务处于转录完成前（`pending` / `normalizing` / `transcribing`）时都可以操作任务行的「需校对」开关，通过 `/api/jobs/:id/review` 修改同一字段，转录执行写入 `props` 后才读取它决定是否停在 `awaiting-review`。前端 `canSetReview()` 与服务端 `setReview()` 使用同一状态白名单；转录完成后（含校对与渲染阶段）开关与接口都不可用，避免对已完成字幕产生副作用。

「设置」选项卡顺序为画面 → 转录 → 渲染 → 翻译（翻译属于渲染后动作，排在渲染之后）。`FormSettings` 另带 `translateAfterRender`（默认 false）、`translateLanguage`（默认 zh）、`translateBackend`（默认 deepl），旧任务/旧预设由 `formSchema` 的 zod 默认值补齐；翻译页用 `patch()` 配置后两者，选择同时写入弹窗/批量翻译的默认值与本机 `localStorage`。新批次 actions-bar 的「渲染后翻译」复选框选中后写入 `settings.translateAfterRender` 并随 `/api/batch` 提交到每个 Job。任务行「需翻译」通过 `POST /api/jobs/:id/translate-after-render`（`{enabled}`）调用 `BatchQueue.setTranslateAfterRender()`，状态白名单为 `pending` / `normalizing` / `transcribing` / `ready` / `awaiting-review` / `render-pending` / `rendering`（与 `web/ui-state.ts` 的 `canSetTranslation()` 一致），即**仅渲染完成前可见**；`translating` / `done` / `error` / `cancelled` 的接口调用一律拒绝。`execute()` 在 `renderVideo()` 返回后才读取最新的 `settings.translateAfterRender` 与语言/后端，因此渲染期间的临时修改立即生效。

任务行「删除」在 GUI 二次确认后调用 `/api/jobs/:id/delete`；`BatchQueue.remove()` 先 abort 进行中的计算，再从 `jobs` 移除并 `emitChange()` 落盘，`active` / `controllers` 交由 `pump()` 的 `finally` 清理，计算槽额度由 `runStage()` 的 `finally` 归还。孤立 `execute` 只会 `update` 游离对象，不会再写回队列；产生的成片/SRT/上传音频由 `scripts/cleanup.mjs` 按剩余任务引用回收，不即时删盘。

任务行「翻译」调用 `/api/jobs/:id/translate`（body 带 `targetLanguage` 与 `backend`）；`server/translate.ts` 用 `Translator` 接口注册四个独立 provider：`server/translate-deepl.ts`（免费计划端点 `api-free.deepl.com`）、`server/translate-google.ts`（官方 v2 / 非公开免费端点双分支，见「谷歌翻译后端」）、`server/translate-baidu.ts`（通用翻译 API 的 MD5 签名与 QPS 节流，见「百度翻译后端」）与 `server/translate-local-llm.ts`（OpenAI 兼容本机端点，分批带前文与术语表、严格校验 1:1 JSON 数组（模型漏条目时自动二分拆批重译，仍不一致才报错取消另存）；对 Qwen3 默认在 user 消息加 `/no_think` 关闭思考模式（OpenAI 兼容端点会忽略 `think` 参数），可用 `ACV_LOCAL_LLM_NO_THINK=0` 关闭）。`GET /api/translate/backends` 独立探测四者可用性，GUI「设置 → 翻译」配置目标语言与后端（进入 `FormSettings`，后端选择另存 `localStorage` 作为弹窗默认值）；任务行「翻译」打开 `web/TranslateDialog.tsx` 居中小弹窗（复用 `.modal-overlay` / `.dialog-footer`，支持 Escape 关闭、焦点循环、body 滚动锁定），弹窗内可一并选目标语言与后端、查看各后端探测状态，提交后才调用翻译接口。`BatchQueue.translate()` 从注册表取 provider（可经 `queueServices.getTranslator` 注入），读取 `job.props.lines`，`applyTranslations()` 保持段数与时间轴 1:1、只替换 `text`，再用 `toSrt()` 另存 `out/<stem>.<语言>.<后端>.srt`，引用（含 `backend`）写入 `job.translation` 并随 `emitChange()` 落盘；一个任务只有一份关联译文，不区分本地与联网后端，新生成的覆盖旧关联（`load()` 会把旧版 `translations[]` 按 `createdAt` 迁移成最新一条），任务行下载入口显示 `SRT(<语言简写>)`。凭据由服务启动时 `process.loadEnvFile` 从 `.env.local` / `.env` 加载。手动翻译不修改 `props.lines`、不进入 `pump()` 队列、不触发渲染；同一任务用 `translating` 内存集合防重复点击。

与手动入口并列的**调度翻译**：`settings.translateAfterRender` 开启时，`execute()` 在写完成片引用、`renderMs` 后把状态置为 `translating`（`stage` 为目标语言的译文字幕、进度 99），调用 `runScheduledTranslation()` 复用 `writeTranslation()`（同一 `translating` 集合互斥、同一注册表 provider、`applyTranslations()` 1:1 校验、`job.translation` 落盘），完成后才置 `done` / 100。它仍运行在 `execute()` 内部（`active` / `controllers` 覆盖到翻译结束），但由 `runTranslationStage()` 走独立 I/O 准入池（容量 2），不占 `pump()` 的计算槽、不受 `jobConcurrency` 约束，因此在线翻译等待时下一个任务可以继续转录/渲染；取消由 `AbortController` 的 `signal.throwIfAborted()` 在 provider 返回后落地，退出清理也会 cancel `translating` 任务。翻译失败只写 `notice`（成片已完成，不打回 `error`）。`POST /api/jobs/translate-batch` 的 `translateMany()` 与合并字幕的 `translate` 选项仍逐个顺序执行，不进队列。`scripts/cleanup.mjs` 只把 `job.translation.url` 与 `job.output` / `job.srt` 一起计入保护集合，脱离关联的译文 SRT 在退出清理时删除并单独计数。译文 SRT 段数与原字幕一致，可经校对弹窗「导入 SRT」人工复核。

任务行标题右侧的详情小图标打开 `web/JobDetailDialog.tsx` 只读弹窗（复用 `.modal-overlay` / `.dialog-header` / `.dialog-footer`，支持 Escape、遮罩点击、焦点循环与 body 滚动锁定）。`web/ui-state.ts` 的 `jobDetailSections()` 从 `job` 对象按落盘 JSON 的对象路径广度优先派生分组（`job` → `settings` / `props` / `translation` / `transcriptionConfig` → `settings.waveform`…），每行的 `key` 是真实键、`label` 为「中文说明（真实 key）」（`jobKeyLabels` 与 `pathLabels` 处理同名键歧义），`value` 保持原始 JSON 值（`JSON.stringify` 标量、对象 / 数组给摘要与可展开的格式化 JSON），不做人类化转换；`detailHint()` 只在 hover 里补充可读信息：耗时键复用 `durationTooltip()` 的实时倍率 / RTF、`durationMs` 给音频时长、ISO 时间给本地时间、`status` 给状态名称、`translateLanguage` / `translateBackend` 给中文名、`output` / `srt` 给产物文件名。弹窗底部单独标注不属于 JSON 的计算值（总耗时、总处理能效），不提供编辑入口，修改配置仍走任务行「编辑」。

字段增多后任务行按类别分行而不叠面板：标题行（`.job-title-row`：checkbox / 名称 / ⓘ 详情，名称 `flex: 0 1 auto`，图标只隔 8px 紧跟名称）、概要行（`.job-details`）、`.job-info-row.job-facts`（基础：创建 / 音频 / 模型）、`.job-info-row.job-costs`（耗时：转录 / 渲染 / 翻译 / 总）、产物行（`.job-file`）。两行信息用 flex-wrap + `gap: 1px 10px` 紧凑内联（行首 `.job-info-label` 标类别），不用固定列网格，避免字段被拉开成稀疏表格；窄屏自然换行。`.job` 保持 `align-items: center`；宽屏（>1200px）三列为 `420px 120px minmax(0,1fr)`：信息列固定、状态列固定并 `text-align: left`（含「需翻译」开关），操作列吃掉剩余宽度、按钮组右对齐，因此列位置不随按钮数量漂移；≤1200px 覆盖为 `minmax(0,1fr) 70px` 两列，操作区跨整行左对齐。状态与操作区随整行垂直居中。操作区 `.job-actions` 拆为 `.job-action-group`（编辑 / 取消 / 重试 / 翻译 / 删除）与 `.job-download-group`（MP4 / SRT / SRT(语言)）两个 `role="group"`，入口全部复用 `.button.small`，下载组用浅蓝底 + 左侧竖线分隔、删除用 `.danger` 红描边区分语义；组内 `gap: 10px`、组间 `gap: 14px`，操作列由 `1fr` 承担剩余宽度，不再额外限宽。`formatDurationCompact()` 把时长压成 `29.6s` / `7:32`，`createdAtLabel(iso, true)` 省去年份，完整读法与实时倍率 / RTF 由各 span 的 `title`（`durationTooltip()`）承担，总耗时后紧跟 `.job-efficiency` 小徽标（无比值时不渲染）。

翻译耗时按 Job 记录：`BatchQueue.writeTranslation()` 从取 provider 到写出 SRT 计时，随 `job.translation` 一起 `update()` 落盘并随 SSE 推送，字段为 `job.translationMs`，手动 / 批量 / 渲染后调度翻译共用且只保留最近一次成功生成的值（翻译失败不覆盖旧译文与旧耗时，旧任务缺字段显示占位符）。任务行新增「翻译」耗时 span，`title` 用 `durationTooltip(job, job.translationMs, '翻译耗时')` 给出实时倍率与 RTF；`totalDurationMs()` 在转录 + 渲染之外累加 `translationMs`，总耗时说明仍排除排队与人工校对。

任务栏「批量操作」（`.batch-bar`）由下拉切换四个场景，默认「任务调度」；行内 checkbox 随场景复用：合并视频只对有 `job.output` 的任务开放且维护有序 `mergeSelection`（↑↓ 调整、数量不设上限），合并字幕只对有 `job.props.lines` 的任务开放且维护有序 `captionSelection`（↑↓ 调整、数量不设上限），翻译与调度各用一份独立列表（`translateSelection` / `scheduleSelection`，翻译场景禁用无字幕任务）。四个场景的选中列表互不影响：`sceneSelectionSetter()` 是场景 → setter 的唯一映射，行内 checkbox、结果条移除、清空选择与全选框都走它；`sceneSelection` 派生当前场景的列表供 `selectionCount` / 全选三态 / 行内 `checked` 读取，删除任务时只从四份列表里剔除失效 id。标题左侧的三态全选框只作用于 `visibleJobs`（筛选 + 搜索后的列表）中 `isJobSelectable(job, scene)` 为真的任务：`toggleSceneSelection()` 全选时按列表顺序追加、保留列表外的已选项，已全选时只移除这些 id，`indeterminate` 表示部分选中；`web/ui-state.ts` 同时提供 `isJobSelectable()` 供行内 checkbox 复用，保证两处可用性一致。「任务调度」经 `POST /api/jobs/actions`（`{action: cancel|start|delete, ids?}`，省略 ids 即全部任务）调用 `BatchQueue.batchAction()`：cancel 只作用于进行中与待校对/待渲染，start 对 `awaiting-review` 走 `approve()`、其余可恢复状态走 `retry()`（带 `reviewPending` 标记的取消任务由 `retry()` 恢复 `awaiting-review`，不跳过人工校对）、进行中与已完成跳过，delete 走 `remove()`；逐任务收集错误，单个失败不中断整批。「翻译」经 `POST /api/jobs/translate-batch` 调用 `BatchQueue.translateMany()` 顺序翻译选中任务，`TranslateDialog` 传 `count` 进入批量模式。

## 合并字幕

「合并字幕」是字幕文件级操作，不进入 `pump()` 队列、不改 `job.props.lines`。偏移基准必须与合并成片一致：`MergeManager.create()` 逐段用 ffprobe 读 `format.duration` 并把原始值写入 `MergeRecord.sourceDurations`（ffmpeg concat demuxer 也按容器时长决定拼接偏移）；`server/caption-merge.ts` 的 `concatCaptions(ids, jobs, durations)` 按 ids 顺序遍历 `job.props.lines`，每段 `startMs` / `endMs` 右移前面所有成片实测时长的累计和（同时记录来源 `startMs` / `durationMs`），文本按序追加后用 `captionSchema` 与 `validateTimeline()` 校验总时长。**不用 `job.props.durationMs`（归一化音频时长）**，它比实际 MP4 短几十毫秒，多段合并会累积漂移。独立合并时 `CaptionMergeManager.measureDurations()` 要求 `job.output` 存在并逐个 ffprobe；由合并成片串联时直接传入该成片的 `sourceDurations`，保证完全同一套偏移。

`POST /api/merges` 与 `/api/merges/groups` 支持 `captions: {translate?}`：成片创建成功后调用 `captionMergeManager.create()` 并传 `mergeId` 与 `sourceDurations`，字幕失败不回滚视频（返回 `captionError` / `errors`）；`/api/caption-merges` 可带 `mergeId`，服务端校验记录存在且 `sources` 顺序与 ids 一致后复用其时长，供「合并成片」条目「生成合并字幕」使用。`CaptionMergeManager.create()` 写出 `out/<首段名>-captions-<时间>.srt`；`translate` 存在时复用注册表 provider 与 `applyTranslations()` 生成逐段 1:1 的译文，另存 `out/<首段名>-captions-<时间>.<语言>.<后端>.srt` 并写入 `record.translation`，译文失败只返回 `warning`、不影响合并字幕。`CAPTION_MERGE_NAME` 同时约束产名、记录加载与清理脚本的保护集合；`POST /api/caption-merges/:id/delete` 删除记录引用的两个文件。记录写入 `.data/caption-merges.json`，随 `/api/batch/status` SSE 的 `captionMerges` 字段推送，GUI 在「合并字幕」结果区提供主字幕 SRT、译文字幕 `SRT(<语言简写>)`、「对应成片」入口与来源列表。

**事后翻译已合成字幕**：结果区「翻译」（已有译文时「重新翻译」）复用 `TranslateDialog`（`captionMerge` 模式只调整标题与说明），提交 `POST /api/caption-merges/:id/translate`（body 同 `translateOption`）→ `CaptionMergeManager.translateRecord()`。它不重新拼接 `job.props.lines`，而是读回 `record.name` 指向的 SRT，用 `src/caption-utils.ts` 的 `parseSrt()`（与 `web/caption-files.ts` 导入同一解析器，后者仅为兼容测试保留 `parseCaptionTime` / `parseTimeline` 的 re-export）解析，经 `captionSchema` + `validateTimeline()` 校验后交给同一注册表 provider，`applyTranslations()` 保持段数与合并时间轴 1:1，写出 `<首段名>-captions-<时间>.<语言>.<后端>.srt` 并更新 `record.translation` 与 SSE；因此校对过的合并字幕、来源任务已删除的合并字幕都能翻译。与任务译文一致：只保留最新关联译文、旧译文脱离引用后由清理脚本回收，翻译失败只回滚本次尚未关联的译文文件，不动原合并字幕与已有译文；`translating` 集合按记录防重复点击，不占用 `create()` 的合并锁。进度由 `operationProgress.track('caption-merge-translate', ...)` 上报，前端 `busy` 标签同名，弹窗复用 `OperationProgress`。

校对弹窗每次打开从 `job.props.lines`（已保存字幕）初始化编辑区；「暂存并预览」才生成前端草稿并只用于弹窗内预览，「保存字幕」通过 `/edit` 把草稿写回 `job.props.lines`（还原原始分段最终也写入该字段），「完成编辑」在草稿未保存时要求确认。工作台预览与 Remotion 工作台始终读取已保存字幕。

## 成片合并

「合并视频」是文件级操作，不进入 `pump()` 队列、不调用 `renderVideo()`。GUI 维护按选中顺序的 `mergeSelection`，行内 checkbox 只对有 `job.output` 的任务开放，序号可 ↑↓ 调整；`POST /api/merges` 的 body 为 `{ids: string[]}`（至少 2 个、数量不设上限，顺序即播放顺序）。`MergeManager.create()` 把 `job.output` 经 `outputFilename()` 限制为 `/outputs/` 下单层 `.mp4`，用随包 ffprobe 校验各段的视频编码/宽高/帧率/像素格式与音频编码/采样率/声道数一致（`streamSignature()`），不一致时报错而不产出文件；随后把绝对路径写成 concat 列表，调用随包 ffmpeg `-f concat -safe 0 -c copy -n -movflags +faststart`，输出 `out/<第一段视频名>-merge-<时间>.mp4`（视频名经 `safeOutputName()` 清洗，时间为 `YYYYMMDD-HHmmss`），配合 `-n` 保证旧片不覆盖。

「分组合并选中视频」打开 `web/GroupMergeDialog.tsx`；弹窗顶部「当前资源池」用 `resourcePool()` 按选中顺序列出文件名（可一键复制），并实时显示当前正则的分组 key、舍弃项与命中 token，正则无效或空时只列文件名；`web/group-merge.ts` 的 `planGroupMerges()` 逐个视频文件名跑正则（有捕获组取 `match[1]`，否则取 `match[0]`，未匹配舍弃），按 key 分组后用 `sortByTokens()` 稳定排序（英文逗号分隔 token，都命中按 token 索引、命中优先于未命中、都没命中位置不变），产物名前缀由 `outputStem()` 对齐服务端 `safeOutputName()`，表格展示「分组 | 合并产物文件名 | 视频列表（按顺序展示）」，单视频分组跳过，组内数量不设上限（`GroupPlan` 不再有 `oversized` 阻断）。确定后 `POST /api/merges/groups`（`{groups: string[][]}`）逐组调用 `MergeManager.create()`，单组失败不影响其余分组，结果进「合并成片」并可展开视频列表（复用 `.merge-selection` 交互）。

「合并字幕」场景的「分组合并选中字幕」复用同一个 `GroupMergeDialog`（`mode="caption"`）与 `resourcePool()` / `planGroupMerges()`：资源池展示 `srtFileName(job)`，`planGroupMerges()` 第 5 参传 `captionMergeProductName()` 以对齐服务端 SRT 命名，文案与列表名随 mode 切换。确定后 `POST /api/caption-merges/groups`（`{groups, translate?}`）调用 `CaptionMergeManager.createGroups()` 逐组创建，单组失败或译文 `warning` 计入 `errors` 而不中断其余分组；结果进「合并字幕」结果区。

记录写入 `.data/merges.json` 并随 `/api/batch/status` SSE 的 `merges` 字段推送；`GET /api/merges` 提供列表，`POST /api/merges/:id/delete` 只删除记录引用的合并成片。`scripts/cleanup.mjs` 把合并记录的 `output` 一并计入 `out/` 保护集合，`--all` 才会删除。合并产物不算 Job，因此不受重启中断标记、任务精简和状态机影响。

服务端与 GUI 的合并数量上限已全部解除：`server/index.ts` 的 `mergeIds` 只保留 `min(2)`、两个 `groups` 数组不再 `max(50)`，`MergeManager.create()` / `CaptionMergeManager.create()` 不再拒绝 10 个以上 ids，两个 manager 的 `load()` 也不再 `.slice(0, 100)`，前端 `toggleMerge()` / `toggleCaption()` 不再截断选择；仅「至少两个」的语义限制保留（`MergeManager`、`CaptionMergeManager`、`planGroupMerges()` 的 `singles` 与 zod 的 `min(2)` 一致）。结果区为控制高度仍只展示前 6 条并提示「另有 N 个」。

## 产物分类一键删除

一键删除入口挂在各自的 `.merge-results` 结果 bar 上，bar 与按钮只在该类产物存在时才渲染（`merges.length`、`captionMerges.length`、`translatedMerges.length` 各自条件渲染；第三类「翻译合成字幕」bar 列出译文 SRT 下载名），每条结果原有的单个「删除」按钮保持不变；按钮带各类数量、二次确认、`busy` 锁与 SSE 之后的即时状态刷新：`POST /api/merges/delete-all` → `MergeManager.removeAll()` 只删 `merges.json` 全部记录引用的 MP4；`POST /api/caption-merges/delete-all` → `CaptionMergeManager.removeAll()` 删全部主 SRT 与随记录关联的译文 SRT；`POST /api/caption-merges/delete-translations` → `CaptionMergeManager.removeTranslations()` 只删译文 SRT 并清 `record.translation`，保留合并字幕记录与主文件，可再事后翻译。三个方法都先校验 `MERGE_NAME` / `outputFilename()` / `CAPTION_MERGE_NAME` / `captionMergeFilename()`（译文还校验不能等于主字幕名）再删文件，最后一次性 `emitChange()` 推送 SSE 与落盘 `deleted` 计数；任务、原始成片和其它类别产物都不受影响。

## 非 job 级操作的进度反馈

合并成片 / 合并字幕 / 分组合并 / 手动翻译 / 批量翻译都是「一次 POST 等到返回」，不进 `pump()` 队列、不改 `Job.status`，原先只能由前端 `busy` 锁住弹窗与整排按钮，没有过程信息。现在由 `server/operations.ts` 的 `OperationProgress` 记录进行中的操作 `{id, kind, label, total, done, startedAt}`：`track()` 在请求开始时把操作加入内存数组并 `emit('change')`，`report(done, label)` 把值限制在 `0..total` 后推送，`finally` 里移除，因此失败也会清理、不落盘、服务重启不留残留。`/api/batch/status` 的连接首帧全量快照新增 `operations` 字段；进行中的进度变化改用独立的命名事件 `event: operations`，只推 `{operations}`（几十字节），因为 `jobs` 快照实测接近 1MB 而批次级上报很频繁，复用 `send()` 会让浏览器反复解析全量任务数据。两条路径都由同一个 `operationProgress.on('change')` 驱动（首帧直接读单例状态），不新增轮询或连接。

`kind` 与前端 `busy` 标签同名（`web/ui-state.ts` 的 `operationKindForBusy()` 做映射，`caption-for-merge` 与 `caption-merge` 复用同一端点类型），前端只取当前 busy 标签对应的操作，避免别处同类操作串到弹窗。`web/OperationProgress.tsx` 按 `done/total` 显示确定进度条与百分比、当前阶段文案，并用 `startedAt` 每秒刷新已用时；单步操作还没有细分进度、或进度为 0%（第一项仍在跑）时用 `.operation-progress-bar.pending` 的流动条纹加不确定进度条表示仍在活动，不伪造刻度。弹窗把它放在 body 与 footer 之间，批量操作栏在「合并视频 / 合并字幕 / 由成片反向生成字幕」期间就地显示同一组件；`role="status"` + `aria-live="polite"` 便于读屏播报。

`done` 允许小数：整数部分是**已处理项数**，小数部分是当前项内部的批次 / 阶段比例，失败项也算已处理，保证批量中途失败时仍走到 100%。`/api/merges/groups` 与 `CaptionMergeManager.createGroups()`、`BatchQueue.translateMany()` 在每项开始前报 `index` 与阶段、循环结束后报 `total`；项内由 `Translator.translate()` 的可选 `onProgress(ratio)`（DeepL 每 50 段、本地 LLM 每 12 段一批）映射到 `[index, index+1]` 区间，`MergeManager.create()` 的逐段 ffprobe 与 `CaptionMergeManager.create()` 的时长测量 / 拼接 / 写文件 / 译文生成也分别上报比例，因此单个慢任务期间进度条持续推进而不是停在 0。带 `captions` 的分组把一组拆成前 0.5（成片）与后 0.5（对应字幕），`/api/merges` 带 `captions` 时 `total=2` 按两步上报，避免区间重叠导致进度回退；`operationPercent()` 只在 `total=1 且 done=0` 时返回 `undefined`。`/api/jobs/actions` 是纯内存同步操作，瞬时完成，不接入进度上报。

## 本地边界与迁移

开发GUI5173、API/生产GUI3001、工作台3002。API和受管理工作台只监听127.0.0.1，API校验Host/Origin，不接受任意磁盘路径。

运行数据.data、输出out、用户模型缓存和助手/个人目录均不提交。ROOT从模块路径计算，无原机器绝对路径。依赖版本与公共npm源锁定，字体和OFL许可随仓库。

预设仍在浏览器localStorage，但保存时由 `server/presets.ts` 把图片复制到 `.data/presets/<UUID>/` 并经 `/presets/` 静态路由提供；任务/工作台的图片校验同时接受本机上传和预设副本。每次保存用新文件夹，按浏览器回传的 `replace`（被覆盖预设的旧地址）清理副本，并保留 `keep`（其他预设地址）；未知浏览器的预设副本不受影响。`scripts/cleanup.mjs` 先精简 jobs.json（仅素材或 WAV 丢失、已完成但成片丢失，不限制任务条数；失败/取消与待校对状态不再触发删除），再按剩余任务引用清理上传与成片，保留 demo.wav 且不触碰 `.data/presets/`。

Windows CPU下载whisper.cpp1.7.6官方二进制，兼容Release/build/bin目录；显式tokensPerItem:0关闭包默认逐词拆分。CPU不需要Python/CUDA/系统ffmpeg，GPU可选。Linux源码安装需git/make/cmake/C++，GPU/长音频性能需目标环境另验。

## 谷歌翻译后端

`.cache/translate-captions.mjs`（被 `.gitignore` 忽略的一次性脚本）用非公开端点 `translate.googleapis.com/translate_a/single?client=dict-chrome-ex` 把 `out/` 里的英文 SRT 原地覆盖成中文，并把「原文→译文」缓存在 `.cache/caption-translations.json`。目标是把这条链路正式接入服务端的 `Translator` 注册表，成为第三个可选后端，同时保留主线「只另存译文 SRT、不动原字幕与成片」的行为。实测（2026-12-10）：`dict-chrome-ex` 与 `gtx` 两种 client 都返回 429 且响应是 HTML；官方 `translation.googleapis.com/language/translate/v2` 可达但无 key 时 403，因此不能只照搬免费端点。

### 数据契约

| 项 | 约定 |
| --- | --- |
| 后端 id | 新增 `'google'`（label「谷歌翻译」、short「谷歌」），`translationBackends` 第三项；`TranslationBackend` 与 `translationBackendIds` 由该数组自动派生 |
| 语言码 | `translationLanguages` 每项新增 `google` 字段（zh→`zh-CN`、pt→`pt-BR`，其余与短码一致），新增 `googleLanguage()`；源语言一律自动检测（免费端点 `sl=auto`，官方 v2 省略 `source`），语言检测不额外计费 |
| 接口形态 | **已确认兼容两种**：配置 `ACV_GOOGLE_TRANSLATE_API_KEY` 时走官方 v2；未配置走免费端点并在 hint / 探测 reason 里标明「非官方端点、可能限流」 |
| `Translator` | 不变：`translate(texts[], target, onProgress) → Promise<string[]>`，返回等长、顺序一致的译文；清洗与时间轴校验统一由 `applyTranslations()` 负责 |
| 请求校验 | `translateOption.backend` 与 `translateBatchSchema.backend` 由硬编码 `z.enum(['deepl','local-llm'])` 改为 `z.enum(translationBackendIds)`；`src/schema.ts` 已经使用共享元组，无需改 |
| 产物 | 沿用 `<stem>.<语言>.<后端>.srt`，即 `.zh.google.srt`；`job.translation.backend` / 合并字幕记录的 `translation.backend` 写 `'google'`，文件名含后端避免覆盖其它后端的译文 |
| 探测 | `GET /api/translate/backends` 返回 3 项，顺序与 `translationBackends` 一致；谷歌探测独立执行且失败只影响自身状态，不得拖慢或禁用另两个后端 |
| 前端选择 | 两个下拉（设置页「翻译 → 后端」、弹窗「翻译后端」）都由 `translationBackends` 渲染，`localStorage` 的 `acv-translate-backend` 用 `isTranslationBackend()` 校验，均无需新增代码即可选到 `'google'` |

### 实现方案

新增 `server/translate-google.ts`，把 `.cache` 脚本已验证的策略移植为 `Translator`：≤25 段且 ≤1600 字符一批、用 `\n` 拼接成单个 `q`、`AbortSignal.timeout` 超时、按已有后端惯例限制单次 800 段 / 10 万字符；免费端点从 `data[0]` 取每段 `[0]` 译文与 `[1]` 原文，要求「段数一致 + 原文逐条 trim 匹配 + 译文非空」才算对齐，单条时降级为拼接译文，其余情况对半拆批递归重译；网络/限流错误用指数退避加抖动重试（最多 6 次），拆批与重试共享 60 秒总截止时间（单次请求超时取剩余时间），超时或仍失败则抛出可读错误由现有「取消另存」链路兜住，避免端点不可达时前端请求长时间挂起。官方 v2 分支用 `POST .../language/translate/v2?key=...`，`URLSearchParams` 重复追加 `q` 与 `target`，解析 `data.translations[].translatedText` 并做同样的等长校验。两种分支共享分批、清洗、`onProgress(ratio)`（每批上报，保证进度单调递增）与错误文案工厂；串行执行批次，不引入 `.cache` 脚本里的 3 路并发，以免进度回退。

`probeGoogle()`：有 key 时对官方 v2 发一次极小请求；无 key 时对免费端点发一次极小请求，5 秒超时，429/HTML/网络异常统一转成 `available: false` 与可读 reason（提示可配置 key 改用官方 API）。`probeTranslators()` 改为 `Promise.all` 三个探测并按下拉顺序组装状态；DeepL 的 `usage` 仍只挂在 `deepl` 项。

### 改动清单（apply 阶段）

1. 新增 `server/translate-google.ts`；`src/translation-languages.ts` 增语言 `google` 码、`googleLanguage()`、后端元数据与 hint。
2. `server/translate.ts` 注册 `'google'` 并扩展 `probeTranslators()`。
3. `server/index.ts` 三处 `z.enum(['deepl','local-llm'])`（42/58/344 行）改为共享元组；298/349 行的 `backend === 'deepl' ? ' DeepL ' : ' 本机 LLM '` 三元改为按后端 short 名映射的文案，避免谷歌被写成「本机 LLM」。
4. `scripts/cleanup.mjs` 两个正则与 `server/caption-merge.ts` 的文件名白名单正则加入 `google`，否则新译文会被当作无引用文件清理或不被合并字幕识别。
5. `web/TranslateDialog.tsx` 的「使用本机 LLM，字幕文本不出网」三元改为按后端元数据生成；`web/SettingsPanel.tsx` 的 advanced 区补谷歌配置说明（key、免费端点风险、字符计费）。
6. 测试：`tests/translate-backends.test.ts` 的硬编码后端列表断言；新增谷歌后端的对齐 / 拆批 / 退避 / 官方 v2 解析 / 探测失败用例；`tests/cleanup-translations.test.ts` 补 `.zh.google.srt` 文件名用例。
7. `docs/design.md` 本段与「队列和草稿」中「注册两个独立 provider」的表述更新；`README.md` 变更日志补条目。

### 计费与风险

官方 Cloud Translation - Basic（v2）按**送入 API 的字符数**计费，每月前 50 万字符以 $10 月度赠金覆盖（Basic 与 Advanced 共用、不滚存），超出部分 $20 / 百万字符；需 Google Cloud 项目、启用结算并创建 API key。项目现有 7434 条去重字幕共约 31 万字符、单次翻译上限 10 万字符，正常使用通常落在月度免费额度内。免费端点无需凭据也不计费，但属非公开接口、无 SLA，实测当前出口已 429，且中国内地网络可达性不稳定；两种分支都会把字幕文本发送给第三方，需在 hint 明确提示。官方 v2 的 `q` 单次上限为 128 条，25 条/批的策略天然满足。

## 百度翻译后端

谷歌与 DeepL 端点在部分网络环境下需要 `npm run start:proxy` 才能访问，百度翻译开放平台的 `fanyi-api.baidu.com` 可在中国内地直连，因此先把通用文本翻译接成第四个可插拔后端；随后把该平台另外两个文本翻译接口也接成独立后端 `baidu-llm` 与 `baidu-domain`，三个端点的额度、单价与 QPS 互不相通（见「产品定价」`doc/31`–`doc/34`）。官方文档（2026-12-10 核对）：`https://fanyi-api.baidu.com/api/trans/vip/translate`，GET / POST 均可，POST 需 `Content-Type: application/x-www-form-urlencoded`；字段 `q` / `from` / `to` / `appid` / `salt` / `sign`，`sign = MD5(appid+q+salt+密钥)`，其中 q 为**未 URL encode 的 UTF-8 原文**（先签名、再由 `URLSearchParams` 编码一次）；`q` 用换行符 `\n` 分隔多段文本，`trans_result[]` 按行返回 `src` / `dst`；单次 q ≤ 6000 bytes，`from=auto` 自动检测源语言；标准版 QPS=1，认证后的高级版 10、尊享版 100；错误以响应体 `error_code` 返回，签名/余额/语种方向等为永久错误，限流/超时/系统错误可重试。

### 数据契约

| 项 | 约定 |
| --- | --- |
| 后端 id | 新增 `'baidu'`（label「百度翻译」、short「百度」）为第四项，后续再加 `'baidu-llm'`（百度大模型翻译）与 `'baidu-domain'`（百度领域翻译）；`TranslationBackend` 与 `translationBackendIds` 自动派生，zod 与 `src/schema.ts` 无需改 |
| 语言码 | `translationLanguages` 每项新增 `baidu` 字段与 `baiduLanguage()`：`ja→jp`、`ko→kor`、`es→spa`、`fr→fra`、`uk→ukr`，葡语只有 `pt`；标准版仅开放 28 种常见语种，`tr` / `id` / `ukr` 等需企业尊享版，错误码 58001 给出对应指引 |
| 凭据 | `ACV_BAIDU_TRANSLATE_APPID` 三个端点都必填；`ACV_BAIDU_TRANSLATE_SECRET` 只用于 sign 鉴权（通用 / 领域端点，以及大模型端点未配 API Key 时的回退），`ACV_BAIDU_TRANSLATE_API_KEY` 是大模型端点推荐的 Bearer 鉴权、可跳过 `appid+q+salt+密钥` 的 sign 步骤；`ACV_BAIDU_TRANSLATE_QPS` 可选（默认 1，分别 clamp 到 100 / 10 / 5），仍由 `process.loadEnvFile` 从 `.env.local` / `.env` 加载 |
| `Translator` | 不变：`translate(texts[], target, onProgress) → Promise<string[]>`；清洗、1:1 段数与时间轴校验统一由 `applyTranslations()` 负责 |
| 产物 | 沿用 `<stem>.<语言>.<后端>.srt`，即 `.zh.baidu.srt`；`job.translation.backend` / 合并字幕记录的 `translation.backend` 写 `'baidu'` |
| 探测 | `GET /api/translate/backends` 返回 4 项，顺序与 `translationBackends` 一致；`probeBaidu()` 未配置凭据时不发请求，配置后发一次极小签名请求（5 秒超时），失败只影响自身状态 |
| 前端 | 三个下拉由 `translationBackends` 渲染；新增 `privacy` 字段统一生成弹窗的隐私文案，避免新后端被写成「本机 LLM、文本不出网」 |

### 实现方案

新增 `server/translate-baidu.ts`，签名用 `node:crypto` 的 `createHash('md5')`（项目此前没有签名范式），`salt` 取 `randomUUID()` 去连字符。`q` 按 25 段 / 5000 UTF-8 bytes 分批（为 6000 bytes 上限留余量），沿用其它在线后端的 800 段 / 10 万字符单次上限与 `AbortSignal.timeout`；串行批次之间按 `ACV_BAIDU_TRANSLATE_QPS` 计算间隔（默认 1.1 秒）做节流，避免标准版 54003。响应要求 `trans_result` 与批次等长、每条 `src` 与原文逐条 trim 匹配、`dst` 清洗后非空，否则视为对齐失败并对半拆批递归重译；指数退避加抖动最多 6 次，拆批 / 节流 / 重试共享 180 秒总截止（单次请求取剩余时间，30 秒封顶），`onProgress(ratio)` 每批上报且单调递增。`error_code` 映射成中文可操作文案（54001 提示密钥、54003 提示 QPS、58001 提示常见语种范围），签名/余额/未授权等永久错误立即抛出而不是耗尽重试预算。`probeTranslators()` 改为 `Record<TranslationBackend, …>` 按 id 精确分派六项探测，新增后端时 TypeScript 会强制补齐，原来的 `else` 兜底给 `local-llm` 的隐含假设随之消失。

三个文本翻译端点共享 `server/translate-baidu-core.ts` 的对齐、分批、QPS 节流、重试拆批与探测骨架，各自只负责端点、请求体与鉴权：`server/translate-baidu.ts`（sign）、`server/translate-baidu-llm.ts`（`ACV_BAIDU_TRANSLATE_API_KEY` 的 Bearer 鉴权优先，未配置时回退 sign；`model_type` 默认 `nmt` 以保留每月免费字符，`reference` 风格指令 ≤500 字符）、`server/translate-baidu-domain.ts`（sign 拼接多一段 `domain`，`ACV_BAIDU_TRANSLATE_DOMAIN` 默认 `news`、共 11 个领域）。大模型接口特有错误码（`58004` / `59002` / `59003` / `59004` / `59005`–`59007`）由额外 hints 表注入，`59004`（QPS 超限）计入可重试码；领域接口只列 auto / zh / en 三种语种，非 zh / en 目标直接拒绝以免静默降级成通用译文；`ACV_BAIDU_TRANSLATE_QPS` 对三个端点分别 clamp 到 100 / 10 / 5。实测 `model_type=llm` 会按标点把单条字幕拆行（`"And then..."` → `trans_result` 的 `"And then."` 与 `".."` 两行），25 段请求返回 26 行，`alignBaidu()` 的严格 1:1 校验会让整批拆批重译到单段仍失败；`server/translate-baidu-llm.ts` 的 `alignBaiduLlm()` 在 `core` 的 `requestWith()` / `probeWith()` 中替换默认对齐：只有当相邻行保留 `src` / `dst` 原始空白、按无空格或单空格拼接后逐条还原原文、`dst` 清洗后非空、行数恰好消费完时才合并成一段（拆分行常把原句空格带在行首，如 `"Yeah."` + `" Cool food. It's like."` + `".."`，逐行 trim 会让两种拼接都无法还原），否则返回 `null` 交给原有的二分拆批重试，绝不重排或丢弃字幕段。

调试（2026-12-10）发现冷启动时 6 项探测并行做 TLS/DNS 握手，百度三项首轮会跟着 5 秒超时一起误报不可用、第二轮即恢复：`probeWith()` 改为只对网络/超时类失败在 300ms 后短重试一次（第二次超时 3 秒），永久错误码仍立即返回。终端/IDE 注入的 `NODE_TLS_REJECT_UNAUTHORIZED=0`（仅进程级，User/Machine 均未设置）会关掉所有 HTTPS 证书校验。**实测：在 `buildApp()` 里运行时 `delete` 该变量会让 Node 的 TLS 状态不一致，反而使冷启动首轮探测 8.4 秒且百度三项全部超时；进程启动时就不带该变量则首轮 5.5 秒、三项全部可用**。因此 `server/paths.ts` 的 `cleanChildEnv()` 在 `scripts/start.ts` spawn 子进程时剔除它（返回 env 副本、不改父进程），`package.json` 的 `server` 脚本改为 `tsx scripts/start.ts --server-only` 以共用这个包装；`start:proxy` 的 `NODE_USE_ENV_PROXY=1` 因可能依赖 MITM 证书而保留豁免，`npm run doctor` 与直接启动 `server/index.ts` 时会给出提示。

### 改动清单

1. 新增 `server/translate-baidu.ts`；`src/translation-languages.ts` 增 `baidu` 语言码、`baiduLanguage()`、后端元数据与 `privacy` 文案。
2. `server/translate.ts` 注册 `'baidu'` 并把 `probeTranslators()` 改为四项并行、按 id 分派。
3. `scripts/cleanup.mjs` 两个正则与 `server/caption-merge.ts` 的 `CAPTION_MERGE_NAME` 白名单加入 `baidu`；`scripts/start-with-proxy.mjs` 把 `fanyi-api.baidu.com` 加入 `NO_PROXY` 保证代理启动时百度端点直连。
4. `web/TranslateDialog.tsx` 的后端三元文案改为 `selected?.privacy`；`web/SettingsPanel.tsx` 增「百度翻译配置」说明。
5. 测试：`tests/translate-backends.test.ts` 的四项列表与探测断言；新增 `tests/translate-baidu.test.ts` 覆盖签名、请求体、对齐拆批、错误码、QPS 节流、上限与探测；`tests/cleanup-translations.test.ts` 补 `.zh.baidu.srt` 用例。
6. `docs/design.md` 本段与「队列和草稿」中 provider 数量的表述更新；`README.md` 变更日志补条目。

### 额度与风险

按送入 API 的源语言字符计费，额度与免费字符以管理控制台为准；`q` 用换行分段不算额外请求，但 25 段 / 5000 bytes 的分批与默认 1.1 秒节流会让 800 段字幕需要约 35 秒以上，故总截止设为 180 秒。标准版 `QPS=1`，高级版 / 尊享版可通过 `ACV_BAIDU_TRANSLATE_QPS` 提速；`58003`（同 IP 当日使用多个 APPID）与 `58001`（非常见语种）属账号/版本限制，代码只给出可读指引，不尝试绕过。APPID 与密钥只存服务端环境变量，不进前端 bundle；所有字幕文本都会发送给百度，已在 `hint` / `privacy` 明确提示。三份权益互不相通：通用文本翻译 100 万字符/月（高级版）、大模型文本翻译的 `nmt` 100 万字符/月或 `llm` 100 万一次性测试额度（同为 49 元/百万字符）、领域文本翻译 50 万字符/月（超出 69 元/百万字符）。官方没有公开的额度/余额查询 API（`doc/43` 第 4 问只指向管理控制台【总览】/【我的服务】），文档翻译报价回调里的 `lastFreeCharCount` 也不是余额接口。控制台查额度要 Cookie 登录态，因此本项目不代查：设置页「百度翻译配置」只给 `https://fanyi-api.baidu.com/manage/overview` 外链（`target="_blank" rel="noreferrer"`），由用户自行登录查看，服务端不接触登录凭据；如需程序化监控可自行按源语言字符数记账。
