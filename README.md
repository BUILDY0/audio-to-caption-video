# Audio to Caption Video

本地音频 → 动效字幕视频工具。React + Vite GUI、Fastify API、Remotion 渲染；CPU 默认 whisper.cpp，GPU 可选 faster-whisper。默认输出 **1920×1080 / 30fps MP4 + SRT**，支持横竖屏、批量队列、字幕校对和独立任务编辑。

## 1. 另一台 Windows：快速开发

### 基础环境（只安装一次）

推荐 **Windows 10/11 x64 + Node.js 22.23.4 + Git for Windows**。Node 22.13+ 或 Node 24 LTS 也满足要求；npm 随 Node 安装，推荐 npm 10+。

- Git：git-scm.com 官方安装程序，或 winget install --id Git.Git -e。
- Node：nodejs.org 官方 Node 22.x x64 MSI；也可用 nvm-windows 安装/切换22.23.4。
- 安装后新开 PowerShell / Windows Terminal，确认 node --version、npm --version、git --version。

### 克隆、安装、启动

```powershell
git clone https://github.com/BUILDY0/audio-to-caption-video.git
cd audio-to-caption-video
npm ci
npm run doctor
npm run check
npm run dev
```

打开 \*\*<http://localhost:5173\*\*。npm> start 与 npm run dev 等价，同时启动 GUI 和 API；Ctrl+C 停止服务，服务退出后会自动清理未被任务引用的临时文件；下次启动时会先补做上一次硬关闭遗留的清理。修改 web/、src/ 文件热更新；修改 server/ 后重启 npm run dev。

> 初次GUI启动 **不需要模型、Python、CUDA、系统 ffmpeg 或 C++ 编译器**。模型未下载时界面提示下载，不影响开发预览。锁文件使用公共 npm 源，无内网依赖。

### 第一次真实出片

1. 左侧「转录」选 CPU + **tiny.en**（约78MB），点击下载；只用于快速英文验证。正式播客可改 small.en 或 large-v3-turbo。
2. 添加短英文音频，在「画面」设置标题、尺寸与字幕配色；点击「开始转录」。
3. 任务转录完成前（排队中 / 处理音频 / 转录中）都可在任务列表用「需校对」开关决定是否等待校对；关闭则转录完成后直接渲染。开启时，任务列表点击「校对」，在全屏界面左侧改文字/时间（步进 0.1 秒），右侧可预览并「复制当前时间」；点「暂存并预览」生成草稿、点「保存字幕」写入任务，最后「保存并渲染」出片。
4. 下载 MP4 / SRT；项目 out/ 中也有结果，不进入Git。

首次转录自动下载 **whisper.cpp 1.7.6 Windows CPU 二进制**；首次渲染自动下载 Remotion 的 Chrome Headless Shell。模型和引擎下载需要网络；缓存完成后可离线处理。字体已提交在 public/fonts，不访问在线字体服务。

## 2. 日常命令与端口

| 命令                       | 作用                                          |
| ------------------------ | ------------------------------------------- |
| npm ci                   | 按lockfile安装；换机器或拉取依赖变更后使用                   |
| npm run dev / npm start  | 开发GUI 5173 + API 3001                       |
| npm run doctor           | 检查Node、依赖、本地字体和端口，不删除文件                     |
| npm run check            | 类型检查 + 单元测试，无需模型或GPU                        |
| npm run build            | 类型检查 + GUI生产构建                              |
| npm run server           | API + 已构建GUI，访问 **<http://localhost:3001>** |
| npm run smoke            | 服务运行时执行：公开样本、CPU三任务、校对及视频解码                 |
| npm run test:e2e         | 3001生产GUI完整交互回归；会创建测试任务和输出                  |
| npm run check:repository | 提交前检查已跟踪/暂存文件，拦截个人数据、凭据和大文件                 |
| npm run clean            | 预览任务数据、上传素材和生成产物的清理；追加 `-- --apply` 才删除              |
| npm run clean:jobs       | 只处理 `.data/jobs.json`；追加 `-- --apply` 删除任务记录                    |
| npm run clean:uploads    | 只处理 `.data/uploads/`；追加 `-- --apply` 删除，`-- --all` 连任务引用一起删 |
| npm run clean:outputs    | 只处理 `out/`；追加 `-- --apply` 删除，`-- --all` 连任务引用一起删      |

**只想使用，不需要热更新：**

```powershell
npm ci
npm run build
npm run server
# 打开 http://localhost:3001
```

真实回归：先运行 npm run smoke 下载 tiny.en；再在 npm run build + npm run server 已启动时执行 npm run test:e2e。测试样本由脚本从官方公开源获取，不需要个人音频。

端口：**5173开发GUI、3001 API/生产GUI、3002按需工作台**。不要同时启动两份API；端口占用先看 npm run doctor。

## 3. GPU 是可选项

先跑通CPU，再按 [GPU说明](docs/SETUP-GPU.md) 安装 Python、NVIDIA 驱动、CUDA12 cuBLAS 与 cuDNN9。CPU / GPU 各模型的特点、速度档位与硬件、显存要求见 [模型与性能](docs/MODELS.md)。

- CPU不依赖Python或PyTorch；GPU检测用CTranslate2，不需要PyTorch。
- 项目内 `.venv` 会被自动使用，无需激活虚拟环境或设置环境变量；仅当改用项目外的 Python 时才用 `ACV_PYTHON` 指定路径。
- auto 优先GPU，失败回退到已下载的对应CPU模型；强制gpu失败明确报错。
- GPU只加速ASR，不加速浏览器画面。显存、倍率和识别质量需目标机器实测。

## 4. 字幕、字体与GUI

- 模型原始 segment 与起止时间原样传递，**不按词数/标点/字符比例二次分段**；GPU 批处理偶发的段间时间回退只收敛非法边界（不改文本、不切句）；segment不保证恰好是一完整语法句子。
- 当前行固定在文字稿区顶部 40%，长句按画布宽度自动换行、整列滚动，可见行数由画面高度决定；上下边缘渐隐，模型分段与时间不变。
- 顶部标题图＋标题、中部字幕、底部波形＋纯数字剩余时长；背景满画布，图片圆角，无水印。倒计时数字可在「画面 → 底部设置」隐藏或独立配色。
- 「画面」按基础（分辨率/帧率/背景）、头部设置、文字稿设置、底部设置（波形、倒计时数字）四组组织。
- 本地 Source Sans3 标题/字幕、Noto Sans SC中文回退、IBM Plex Mono数字，字体OFL许可证随包。
- 英文可用.en模型；中文、西班牙语、意大利语、法语应选多语言模型。
- 校对弹窗全屏分栏：左侧编辑（时间轴步进 0.1 秒、每行可上/下增加一行或删除）、播放器控件栏内置后退 / 前进 2 秒图标按钮（与播放、音量、全屏同级），预览下方另有「复制当前时间」；播放器获得焦点或指针悬停时可用空格播放/暂停、左右方向键 ±2 秒（输入框内不触发）；时间轴相关操作集中在左栏「字幕列表」顶部，含「暂存并预览」「还原原始分段」及导入导出 SRT / TXT，右侧预览按可用高度等比放大，横竖屏都便于调试。导出 SRT 携带时间轴和文字；TXT 只含纯文本（每段一行），导入后按行覆盖文字、保留时间轴，行数须与当前段数一致；导入只改编辑区。
- 编辑内容点「暂存并预览」才生成草稿，草稿只影响弹窗内预览；「保存字幕」用草稿覆盖任务已保存字幕（job 关联字幕），「完成编辑」退出时若有未保存草稿会确认。工作台预览始终读取已保存字幕。
- 校对弹窗顶部有「原始 / 翻译」tab，任务没有关联译文字幕时「翻译」tab 禁用；翻译字幕的暂存、还原、保存、导入导出只作用于当前 tab，落盘与草稿态沿用原始字幕的设计（`/api/jobs/:id/translation` 只写回 job 已关联的译文 SRT，**不改 `Job.status`**）。若任务编排了「渲染后翻译」但尚未执行，手动翻译或人工保存译文已产出关联译文时，编排的翻译子任务视为完成并跳过（`settings.translateAfterRender` 置为 false）。「保存并渲染」两边字幕都落盘，「完成编辑」检查两边未保存内容，切 tab 时若当前有修改可先暂存或丢弃。弹窗内视频复用主窗口那套「翻译字幕预览」勾选框，显示翻译草稿或已保存译文；预览相关选项「快速定位」（focus 时间输入框时定位到该时间并暂停，focus 字幕文本框时定位到所在行开始时间并暂停）与「滚动跟随」（播放时每秒把两边表单滚动并高亮到对应行，停止后失效）默认勾选，开始 / 结束时间输入框旁的时钟小图标可把当前视频时间戳填入对应输入框（点图标不会触发快速定位）。
- 校对工具：左栏工具条含「时间轴不重叠」（默认勾选，改结束时间顶开下一行开始、改开始时间收回上一行结束，并校验重叠）、「锁定时间轴」（默认不勾，两边行数不一致时不可用；开启后翻译 tab 仅能改文字，原始 tab 增删行/拆分同步翻译 tab 对应行，暂存时同步时间轴并暂存翻译草稿）、「每行字数限制」（默认勾选，默认 250 字，与 `CAPTION_TEXT_MAX` 同源；数值可自由调高/调低，开启时按设定值自动校验并提示超长行（文本框不截断粘贴内容，越界只给出错误提示）；关闭后允许校对时单行越界，字数上限只在转录阶段触发待校对）以及「同步时间轴」（行数一致时把当前 tab 时间轴覆盖另一边，文字不变）、「快速拆分时间」；行内「快速拆分」与删除同级，两者都弹窗输入每行限制字符数，只对文字超长且时间窗够分的行新增空行，等分原时间窗、首尾对齐且总时长不变，空行文字由用户拆分（表单校验会提示必填）。「暂存并预览」只生成预览草稿，不受表单校验与每行字数限制影响，可先看到画面再调时间轴；「保存字幕」「保存并渲染」才做校验。
- 新批次和任务草稿独立；保存/渲染分离，旧成片不覆盖；ASR参数改变需重新转录。转录失败的任务在编辑区改模型后「保存修改」仍留在编辑区，接着点同栏的「重新转录此任务」即可；不保存直接重新转录也会一并保存当前编辑区设置（按钮显示「保存并重新转录」）。任务行「删除」需二次确认，删除会中止进行中的处理并清除该任务的编辑/校对草稿；已生成的 MP4 / SRT 文件由下次清理按引用回收。
- 「独立标题」自动填写：`public/name-map.json` 定义 `{ "filename(不带扩展名)": "独立标题" }`；导入音频时按原文件名去掉扩展名**完全匹配**（区分大小写），命中即填入待提交列表的「独立标题（可选）」，可继续手动修改；未命中留空，提交时沿用批次标题或音频文件名。映射由 Vite 静态目录提供（构建时复制进 `dist/`），改 JSON 即可增删条目，文件缺失也不影响上传。初版 1197 条取自 `englishpod_all_files.xml` 中 `format` 含 MP3 的元素与 `englishpod.csv`：普通编号 → `EP<3位id> | <type> - <title>`，`TJI*` / `DC*` → `TJI|DC<3位track> | <标题按 - 取右、按 | 取左>`；HTML 实体转回 Unicode，去掉首尾空格。
- 「渲染」选项卡可调视频编码（H.264/H.265）、CRF画质、编码预设、音频编码与码率、抓帧质量、像素格式、渲染线程和任务并发；只影响服务端Remotion出片，不改变实时预览，调整后需重新渲染任务。完整字段、组合约束、推荐组合与排错见 [渲染设置](docs/RENDER-SETTINGS.md)。
- 任务行标题右侧的详情小图标打开只读「任务详情 · JSON」弹窗：按落盘 JSON 的对象路径（`job` / `settings` / `props` / `translation` / `transcriptionConfig` / `settings.waveform`…）分组展示**真实键值**，键显示为「中文说明（真实 key）」，值不做人类化转换（字符串带引号、布尔值与毫秒原样），对象 / 数组可点开看格式化 JSON；耗时、状态、时间等字段悬停补充实时倍率 / RTF、状态名称与本地时间。弹窗底部另标出不属于 JSON 的计算值（总耗时、总处理能效），支持 Escape / 点遮罩关闭、焦点循环与背景滚动锁定。
- 任务行按类别分行：标题行（名称 + 紧跟其后的 ⓘ 详情图标）、概要行（独立标题 / 分辨率帧率）、「基础」行（创建 / 音频 / 模型）、「耗时」行（转录 / 渲染 / 翻译 / 总）、产物行（视频文件）；基础与耗时字段用 10px 小间隔内联排布，不叠面板或表头。状态与操作区保持整行垂直居中；时长用 `29.6s` / `7:32` 紧凑写法，完整读法、实时倍率与 RTF 留在 hover，总耗时后附能效小徽标（未记录时不显示）。
- 任务行右侧入口统一为圆角矩形小按钮，不再混用纯文字链接：「操作」组（编辑 / 校对、取消、重试、翻译、删除）与「下载」组（MP4、SRT、SRT(语言)）之间用细竖线分隔，下载按钮为浅蓝底蓝字、删除为红色描边；组内 10px、组间 14px 间距降低误点。宽屏（>1200px）三列固定为「信息 420px / 状态 120px（左对齐）/ 操作自适应 1fr」，按钮组占满剩余列宽并右对齐；≤1200px 时操作区独占一行、左对齐。
- 任务行新增「翻译」耗时：服务端在生成译文字幕时按任务记录 `job.translationMs`（手动、批量与渲染后调度翻译共用，只保留最近一次成功生成的值），随 SSE 推送；「总耗时」= 转录 + 渲染 + 翻译，不含排队和人工校对。旧任务未记录耗时时显示占位符。
- 任务栏「批量操作」（batch bar）下拉切换四个场景，默认「任务调度」：「任务调度」支持取消所有任务、开始所有任务、取消选中任务、开始选中任务、删除选中任务；「翻译」批量翻译选中任务的字幕；「合并视频」沿用选中顺序合并与分组合并，可同时生成对应合并字幕；「合并字幕」按成片实测时长偏移时间轴，也可从已有「合并成片」反向生成。四个场景各维护一份**独立**的选中列表（任务调度 / 翻译 / 合并视频 / 合并字幕），切换场景、勾选、清空选择与全选都不会影响其它场景；删除任务时只从四份列表里剔除被删的 id。标题左侧新增三态全选框：点击勾选**当前筛选 / 搜索后列表**里本场景的全部可选任务（合并视频只勾有 `job.output` 的，翻译与合并字幕只勾有字幕的），再点一次只取消这些项；列表外的已选项保留，有序选择按列表顺序追加，半选状态用 `indeterminate` 表示。每类合成产物有自己的结果 bar，只有该类产物存在时才出现，并在 bar 上带一个「一键删除」（见下）。待校对任务（含「需校对」/「转录后先校对」与超长行强制待校对）被批量取消后，批量开始或单任务「重试」会回到待校对并保留超长提示，须人工确认后才渲染；未取消的待校对任务被批量开始时仍按原设计直接确认渲染。
- 合并、翻译、分组合并等**非 job 级**操作期间，弹窗与批量操作栏给出进度反馈：服务端通过 `/api/batch/status` 的独立轻量 SSE 事件 `operations`（几十字节，不重复推送约 1MB 的任务快照；连接首帧的全量快照也带 `operations`）上报 `done/total`、当前阶段与起始时间，`done` 按已处理项计数并叠加项内细分（可为小数）——翻译后端每完成一批字幕、合并每完成一段 ffprobe 或译文字幕都会推进，所以第一项还在跑时进度条也会动；前端显示进度条、百分比、当前阶段和每秒刷新的已用时，弹窗禁用期间也能知道进行到哪一步。单项失败同样计入已处理项，不中断整批；确实没有细分阶段的等待用带流动条纹的不确定进度条，不伪造百分比。进度只存内存，请求结束即清除。
- 任务行「翻译」把已生成字幕逐段保持时间轴译成目标语言，另存为 `out/<stem>.<语言>.<后端>.srt` 并在任务行以 `SRT(<语言简写>)` 入口下载；**不改原字幕、画面字幕和成片**。一个任务只关联一份译文字幕（不区分本地与联网后端），以新生成的为准；脱离关联的译文 SRT 在退出程序时由清理脚本按引用回收。「设置 → 翻译」（位于「渲染」之后）配置目标语言与后端，也可在任务行点「翻译」弹出的弹窗里临时切换（保存在本机浏览器）：DeepL 在线翻译需 `ACV_DEEPL_API_KEY`（免费端点 `api-free.deepl.com`），字幕文本会发送给第三方；本地 LLM 走 OpenAI 兼容端点（默认 `http://127.0.0.1:11434/v1/chat/completions`、模型 `qwen3:4b-instruct-2507-q4_K_M`），可用 `ACV_LOCAL_LLM_URL` / `ACV_LOCAL_LLM_MODEL` / `ACV_LOCAL_LLM_API_KEY` / `ACV_TRANSLATE_GLOSSARY` 配置（Qwen3 默认自动加 `/no_think` 关闭思考模式以提速，可用 `ACV_LOCAL_LLM_NO_THINK=0` 关闭该行为），带前后文与术语表、文本不出网；谷歌翻译后端无需配置即用非公开免费端点 `translate.googleapis.com/translate_a/single`（可能限流），配置 `ACV_GOOGLE_TRANSLATE_API_KEY` 后改走官方 Cloud Translation v2（按送入字符计费，每月前 50 万字符免费，超出约 $20 / 百万字符），两种分支都会把字幕文本发送给 Google，译文文件名带 `google` 后缀；百度翻译后端走通用翻译 API `fanyi-api.baidu.com/api/trans/vip/translate`（中国内地可直连），需在 `.env.local` 写入 `ACV_BAIDU_TRANSLATE_APPID` / `ACV_BAIDU_TRANSLATE_SECRET`，服务端按 `appid+q+salt+密钥` 生成 MD5 签名、源语言自动检测，标准版 QPS=1，认证为高级版/尊享版后可用 `ACV_BAIDU_TRANSLATE_QPS` 设为 10 / 100；单次 `q` 不超过 6000 bytes，按 25 段 / 5000 bytes 分批并节流，标准版仅开放 28 种常见语种（土耳其语、印尼语、乌克兰语等需尊享版），字幕文本会发送给百度，译文文件名带 `baidu` 后缀；百度四个文本翻译入口都已接入为独立后端：大模型文本翻译（`ait/api/aiTextTranslate`，用 `ACV_BAIDU_TRANSLATE_API_KEY` 作 Bearer 鉴权、未配置时回退 sign，仍需要 APPID，`ACV_BAIDU_TRANSLATE_REFERENCE` 可写风格指令，QPS 上限 10）拆成「百度大模型翻译（NMT）」（`baidu-llm-nmt`，个人认证 100 万字符/月）与「百度大模型翻译（LLM）」（`baidu-llm`，100 万字符一次性测试额度）两个入口，模型由所选后端决定、不再用 .env 选 modelType；领域文本翻译（`api/trans/vip/fieldtranslate`，签名多一段 domain，`ACV_BAIDU_TRANSLATE_DOMAIN` 默认 news、11 个领域，只支持中文/英语目标语种，每月 50 万免费字符、超出 69 元/百万字符、QPS=5）；另有「百度文档翻译」（`baidu-doc`，`api.fanyi.baidu.com/doc/22`）复用同一套百度账号凭据、仅用独立的 `ACV_BAIDU_DOC_MODEL_TYPE` / `ACV_BAIDU_DOC_POLL_INTERVAL` / `ACV_BAIDU_DOC_REFERENCE` 入参，异步提交后轮询下载译文文件并按行对齐；各端点额度与计费互不相通，译文文件名带对应后端后缀（`baidu-llm` / `baidu-llm-nmt` / `baidu-domain` / `baidu-doc`）；额度、已用字符量与余额可在「设置 → 翻译 → 百度翻译配置」点控制台总览链接（`https://fanyi-api.baidu.com/manage/overview`）自行登录查看（控制台需 Cookie 登录态，服务端不代查）。后端下拉由 `src/translation-languages.ts` 的元数据驱动，设置页与翻译弹窗同步可选。凭据写在项目根目录 `.env.local` 或 `.env`，服务启动时由 Node 22 内置 `process.loadEnvFile` 读取，均被 `.gitignore` 排除；译文可用校对弹窗「导入 SRT」人工复核。
- 页面右下角固定的「快捷翻译」悬浮按钮（弹窗打开时隐藏、有通知条时自动上移）不创建任务、不改任何 job 状态：可选「输入文本」（多行文本逐行翻译、保留空行与行数，结果只在弹窗展示）或「上传文件」（格式与百度文档翻译一致：doc/docx/xls/xlsx/ppt/pptx/xml/html/htm/txt/pdf）。TXT 纯文本文件按行对齐、与 SRT 翻译规则一致，可选任意翻译后端并输出纯文本译文文件；非纯文本文件固定使用 `baidu-doc`，回执文件不做任何解析（本项目没有 docx/pdf 解析器），仅提供本地下载。两类请求分别是 `POST /api/quick-translate/text`（JSON）与 `POST /api/quick-translate/file`（multipart），产物落在 `out/` 供本地下载、不关联任务，退出程序时由清理脚本按引用回收。
- 工作台预览新增「翻译字幕预览」勾选框：**只看资源、不看任务状态**。当前任务有关联译文 SRT、预览所需的音频与时长已就绪，且该 SRT 能读取并解析（时间轴有序、不重叠、不超出音频时长）时即可勾选，勾选后画面底部按播放时间轴显示当前译文，取消勾选即隐藏；待渲染 / 等待渲染等未完成状态同样可预览。加载中显示「译文字幕加载中…」，读取或解析失败才显示具体原因并禁用勾选。译文只在 GUI 叠加显示，不进入 `VideoProps`、不改变画面字幕与成片。
- 「渲染后翻译」是新批次左栏 actions-bar 的复选框，选中后写入任务设置 `settings.translateAfterRender`；目标语言与后端由「设置 → 翻译」随批次提交。开启后译文生成是 **job 调度的最后一步**（`rendering → translating → done`），走独立 I/O 准入池（容量 2），不占 `pump()` 的计算槽、不受任务并发约束，因此在线翻译等待期间其它任务仍可继续转录/渲染；生成过程中取消任务会在该步结束后落到取消态。任务渲染完成前（排队、转录、待校对、待渲染、渲染中）任务行会出现「需翻译」开关，通过 `/api/jobs/:id/translate-after-render` 临时修改这一渲染后动作，`execute()` 在渲染结束后才读取最新值；翻译开始后与已完成/失败/取消的任务都不再显示。自动翻译失败只写处理提示，不把已生成的成片打回失败态；任务行「翻译」按钮、批量翻译、合并后翻译仍是**独立任务**，不进 `pump()` 队列、不改 `Job.status`。
- 「合并视频」在任务栏选中至少 2 个**已生成成片**（数量不设上限），按选中先后编号（可用 ↑↓ 调整顺序）后一键合并；「分组合并选中视频」打开弹窗，顶部「当前资源池」按选中顺序列出全部视频文件名（可一键复制），并实时标注当前正则匹配到的分组 key、未匹配舍弃项与命中的排序 token，方便对照命名规律写正则；填写「分组依据正则」与「排序 token」：逐个视频文件名跑正则，有捕获组取索引 1、否则取索引 0 的串作分组 key，同 key 一组，未匹配的舍弃；token 用英文逗号分隔，都命中时按 token 数组索引排序、命中优先于未命中、都没命中保持默认顺序，产物以组内排序第一的文件名生成。表格预览「分组 | 合并产物文件名 | 视频列表（按顺序展示）」，确定后按组创建合并任务，结果在「合并成片」中下载并可展开视频列表：服务端用 Remotion 随包 ffmpeg 的 concat demuxer 做 `-c copy` 无损拼接，不重编码、不重新渲染，生成新的 `out/<第一段视频名>-merge-<时间>.mp4` 并在「合并成片」中下载，原视频不变。合并前用 ffprobe 校验各段编码/分辨率/帧率/音频布局一致，不一致会明确报错而不是产出花屏文件；记录存于 `.data/merges.json`，合并成片可在界面删除，也受清理脚本按引用保护。
- 「合并字幕」沿用合并视频的选中交互（至少 2 个、数量不设上限、↑↓ 调整顺序），文本按序号追加、每个任务的时间轴右移前面所有**成片实测时长**（ffprobe `format.duration`，与 ffmpeg concat demuxer 偏移一致，而非音频时长）的累计和，用 `validateTimeline()` 校验后另存 `out/<首段名>-captions-<时间>.srt`，不改任务原字幕；因此要求所选任务已有成片，合并字幕可直接服务同样顺序合成的合并视频。两种串联方式：在「合并视频」选中「同时合并字幕」（先成片、再按该成片 `sourceDurations` 生成字幕，可在结果区用「对应成片」跳转），或在「合并成片」条目点「生成合并字幕」由服务端校验 `mergeId` 与段顺序后复用成片实测时长；分组合并同样支持。**先合成视频，再合成字幕**，字幕不会随段数累积漂移。「分组合并选中字幕」复用分组合并视频的弹窗与「当前资源池」（此处列出字幕文件名）：同样用正则分组、token 排序、表格预览「分组 | 合并产物文件名 | 字幕列表（按顺序展示）」，产物名按 `<首段名>-captions-<时间>.srt` 预览，确定后经 `POST /api/caption-merges/groups` 按组逐条创建，单组失败不影响其余分组；分组也支持「合并后翻译字幕」。结果在「合并字幕」中下载并可展开字幕列表。选中「合并后翻译字幕」后可选目标语言与后端，再生成一份逐段保持合并时间轴的译文字幕（`out/<首段名>-captions-<时间>.<语言>.<后端>.srt`，入口为 `SRT(<语言简写>)`）；译文失败不影响合并字幕本身，只在提示里说明。记录存于 `.data/caption-merges.json`，随 SSE 推送，可在界面删除，两个文件都受清理脚本按引用保护。**已生成的合并字幕还能事后翻译**：结果区点「翻译」（已有译文时为「重新翻译」）打开同一个翻译弹窗，选语言与后端后由 `POST /api/caption-merges/:id/translate` 读回这份 SRT 文件本身，逐段保持合并时间轴另存同规则的译文并更新记录，来源任务被改动或删除也不影响；因此「先合成视频 → 再合成字幕 → 再翻译合成字幕」不必重新合并。译文失败不改原合并字幕与已有译文，每条记录只保留最新关联译文，旧译文退出程序后按引用清理。
- 合并视频 / 合并字幕的**批量数量限制已解除**：前端选中、服务端 `mergeIds`（只保留 `min(2)`）、分组数、`MergeManager.create()` / `CaptionMergeManager.create()` 与记录加载（不再截断 100 条）都不再设上限，分组合并弹窗也不再因组内有 10 个以上视频而阻止确定；结果区仍只展示前 6 条并提示「另有 N 个」。
- 「一键删除」按**产物类别**挂在各自的结果 bar 上，bar 与按钮只在该类产物存在时出现（合成 20 个视频后「合并成片」bar 出现带数量的一键删除，没有译文时不会出现「翻译合成字幕」bar）：「一键删除合成视频」（`POST /api/merges/delete-all` → `MergeManager.removeAll()`，只删 `merges.json` 记录引用的 MP4）、「一键删除合成字幕」（`POST /api/caption-merges/delete-all` → `CaptionMergeManager.removeAll()`，删全部主 SRT 及随记录关联的译文 SRT）、「一键删除翻译合成字幕」（`POST /api/caption-merges/delete-translations` → `CaptionMergeManager.removeTranslations()`，只删译文 SRT 并清 `record.translation`，合成字幕记录与主文件保留，可重新翻译）。每条结果原有的单个「删除」按钮不变；一键删除带类别数量、二次确认与 SSE 推送后的即时刷新，删除前会校验产物名，绝不删到 `out/` 之外的文件。三类 bar 都沿用结果区的展示上限（前 6 条 +「另有 N 个」）。
- 下载成片、SRT/TXT 字幕时，若浏览器支持 File System Access API（`showSaveFilePicker`），会弹出系统「另存为」对话框，建议文件名与产物名一致；需安全上下文（localhost/127.0.0.1 或 HTTPS），Chrome/Edge 桌面可用。Firefox/Safari 等不支持的浏览器自动沿用原来的直接下载，取消对话框不产生文件，写入失败也会降级为普通下载。
- 「Remotion 工作台」按需启动3002并加载当前预览；**工作台修改不自动写回队列任务**。
- 预设保存在浏览器 `localStorage` 的 `acv-presets`，不自动跨设备同步。保存预设时服务端会把引用的标题图/背景图复制到新的 **.data/presets/&lt;UUID&gt;/** 文件夹，并把预设里的图片地址改为 `/presets/…`；清理上传素材不会让预设图片失效。覆盖预设可通过「覆盖已有预设」下拉直接选名字，旧副本在没有其他预设引用时自动删除。

## 5. 忽略名单与个人数据

.gitignore 排除：

- node_modules/、dist/、coverage/、工具缓存和日志；
- .data/ 上传的音频/图片/字幕、任务数据库、工作台草稿；out/ 成片/报告/截图；
- .workbuddy/、个人助手状态、IDE配置、Python虚拟环境、环境变量和私钥；
- 本地历史验收 docs/VALIDATION.md 和一次性 scripts/check-* 诊断；
- 音视频、SRT、模型二进制/权重。

提交范围：源码、维护中的测试/脚本、当前文档、lockfile、公开且有许可证的字体。**忽略不等于删除**，本地个人资料/历史任务/成片仍保留。

清理本地数据：`npm run dev` / `npm run server` 退出时（Ctrl+C、SIGTERM 或子进程退出）会自动执行 `node scripts/cleanup.mjs --apply`。脚本先精简 `.data/jobs.json`：删除素材或归一化音频 WAV 丢失的任务（任何状态）、已完成但成片视频丢失的任务，不限制任务条数；失败/取消与待校对任务不再因状态被删，其引用的素材与产物照常受保护；随后删除 `.data/uploads/` 与 `out/` 中未被剩余任务、`.data/merges.json` 与 `.data/caption-merges.json` 记录引用的文件（每个任务只保护最新关联的译文 SRT，其余脱离关联的翻译字幕一并清理），并同步精简 `.data/assets.json`；不带 `--all`，剩余任务仍引用的素材和成片（含合并成片与合并字幕）不会被删。手动清理（先停止服务）：`npm run clean` 默认只预览，追加 `-- --apply` 才删除；`npm run clean:jobs -- --apply` 只精简任务数据，`npm run clean:uploads -- --apply` 只清上传文件并同步精简 `.data/assets.json`，`npm run clean:outputs -- --apply` 只清 `out/`。默认保留 `jobs.json` 仍引用的音频、图片与成片，需要彻底清空时追加 `-- --all`（相关任务的下载/重试会失效）。**`.data/presets/` 的预设素材副本永远不清理**，删除预设图片请在 GUI 覆盖预设。

关闭控制台窗口或按 Ctrl+Break（`SIGHUP` / `SIGBREAK`）也会触发清理，且清理进程脱离控制台运行以免被一起终止；Windows 只给关窗口约 5 秒清理时间，不能保证每次完成。直接关闭 IDE、kill 终端进程或 kill 进程树属于强制终止，没有任何退出回调可用，只能靠下次启动服务时（3001 未监听时）自动补做一次 `--apply`。

模型缓存默认在项目内 **.cache/audio-caption-tool/**（ggml、CT2 模型与 whisper.cpp 引擎），Hugging Face 下载缓存在 **.cache/huggingface/**；两者都被 `.gitignore` 的 `/.cache/` 规则排除，不进 Git，也不占用 C 盘；新机器重新下载即可。不要把旧机器 .data/、.workbuddy/ 或个人音频复制进提交；预设图片副本在 `.data/` 内，同样只属于本机。

## 6. 常见问题

| 问题                   | 处理                                                        |
| -------------------- | --------------------------------------------------------- |
| PowerShell禁止 npm.ps1 | 用 npm.cmd ci / npm.cmd run dev，或cmd终端；无需放宽全局策略            |
| npm ci 网络失败          | 确认公共 registry.npmjs.org 可访问；不要提交带token的.npmrc             |
| 模型/Chrome下载失败        | 确认 Hugging Face、GitHub release、Remotion下载源可达；首次下载独立于npm安装 |
| 页面空白                 | 看终端/API状态，npm run doctor；用生产GUI3001验证；开发/api/代理不拦截api.ts  |
| 防护软件阻止开发缓存清理         | 不绕过防护；新克隆目录重装或使用生产模式，不必删除个人目录                             |
| 字体缺失                 | 确认克隆含 public/fonts；doctor 会核验SHA256，不需要Git LFS            |
| GPU不可用               | 选CPU继续；按GPU文档检查DLL与Python环境                               |

## 7. 结构与提交前检查

```text
src/           # schema、Remotion composition、字体、字幕与视觉
web/           # React GUI、批次/任务草稿、校对和设置分组
server/        # Fastify、ASR、模型管理、队列与渲染
public/fonts/  # 公开字体、OFL、SHA256清单
scripts/       # 启动、自检、可复用烟测/E2E与提交检查
tests/         # 不需ASR模型的单元回归
docs/          # 当前架构、CPU/GPU搭建、模型与性能、渲染设置、贡献指南
```



```powershell
git pull --ff-only
npm ci
npm run check
npm run build
git add .
npm run check:repository
git diff --cached --stat
git commit -m "Describe changes"
git push
```

## 8. 服务端环境变量

凭据与可选参数写在项目根 `.env.local`（或 `.env`），服务启动时由 Node 22 内置 `process.loadEnvFile` 按 `.env.local` → `.env` 顺序加载，**已存在的进程环境变量优先**，改完需重启服务。两个文件均被 `.gitignore` 排除：本机可在文件里写注释备忘，仓库内以本节为准。字符串配置统一 `.trim()`，空串等同未配置。

### 百度翻译（文本翻译后端）

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `ACV_BAIDU_TRANSLATE_APPID` | 无（必填） | 三个文本端点共用；管理控制台 → 开发者信息 |
| `ACV_BAIDU_TRANSLATE_API_KEY` | 空 | `baidu-llm` / `baidu-llm-nmt` 的 Bearer 鉴权；控制台 → API Key 管理 |
| `ACV_BAIDU_TRANSLATE_SECRET` | 空 | sign 密钥；`baidu` / `baidu-domain` 必需，两个大模型入口无 API Key 时回退用 |
| `ACV_BAIDU_TRANSLATE_QPS` | `1` | 按端点封顶：`baidu` ≤100、`baidu-llm` / `baidu-llm-nmt` ≤10、`baidu-domain` ≤5；非法值回落 1 |
| `ACV_BAIDU_TRANSLATE_REFERENCE` | 空 | 可填写对翻译结果的要求，如“使用学术风格来翻译”，翻译指令 ≤500 字符，超长直接报错 |
| `ACV_BAIDU_TRANSLATE_DOMAIN` | `news` | `baidu-domain` 领域，可选 it / finance / machinery / senimed / novel / academic / aerospace / wiki / news / law / contract；非法值会列出可选值 |

`baidu-llm`（LLM，100 万字符一次性测试额度）与 `baidu-llm-nmt`（NMT，个人认证 100 万字符/月）共用凭据但**模型由所选后端决定**，不再读取 `ACV_BAIDU_TRANSLATE_MODEL`。文本端点之间额度、单价与 QPS 互不相通；额度、已用字符量与余额需登录 [百度翻译控制台总览](https://fanyi-api.baidu.com/manage/overview) 查看（Cookie 登录态，服务端不代查），「设置 → 翻译」后端状态列表下方与翻译弹窗也有入口。`baidu-domain` 只支持中文 / 英语目标语种。

### 百度文档翻译（独立入参）

[接入文档](https://api.fanyi.baidu.com/doc/22) / [产品定价](https://api.fanyi.baidu.com/product/152)。`baidu-doc` 后端**复用上表同一个百度账号的凭据**（`ACV_BAIDU_TRANSLATE_APPID` + `ACV_BAIDU_TRANSLATE_API_KEY`，无 API Key 时用 `ACV_BAIDU_TRANSLATE_SECRET` 走 `HMAC-SHA256(appid + timestamp + 原始 body, 密钥)` 生成 `X-Sign`），须先在控制台开通文档翻译服务；独立的只有文档翻译特有的入参：

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `ACV_BAIDU_DOC_MODEL_TYPE` | `llm` | `input.modelType`；`llm` 一次性 50 万免费字符、`nmt` 企业认证每月 50 万；不受 `ACV_BAIDU_TRANSLATE_MODEL` 影响（该变量已移除） |
| `ACV_BAIDU_DOC_POLL_INTERVAL` | `1000` | 查询翻译进度的间隔（毫秒，下限 200）；查询接口免费但每秒限 5 次，官方建议大文件 10 秒一次 |
| `ACV_BAIDU_DOC_REFERENCE` | 空 | `input.reference` 限制指令，须 <1000 字符 |

提交 `createjob/trans` 后按 `query/trans` 轮询，`status=1` 时从 `fileSrcUrl` 下载译文文件；TXT 逐行严格对齐，行数不符直接取消另存。查询记录 3 小时有效，`input.content` 上限 50M。

### 其它翻译后端

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `ACV_DEEPL_API_KEY` | 无 | 缺失时 `deepl` 后端显示不可用；免费端点 `api-free.deepl.com` |
| `ACV_GOOGLE_TRANSLATE_API_KEY` | 空 | 空则用非公开免费端点；配置后走官方 Cloud Translation v2 |
| `ACV_LOCAL_LLM_URL` | `http://127.0.0.1:11434/v1/chat/completions` | OpenAI 兼容的本机端点 |
| `ACV_LOCAL_LLM_MODEL` | `qwen3:4b-instruct-2507-q4_K_M` | 本机模型名 |
| `ACV_LOCAL_LLM_API_KEY` | 空 | 本机端点的 Bearer key |
| `ACV_LOCAL_LLM_NO_THINK` | 启用 `/no_think` | 仅模型名含 `qwen3` 且不含 `instruct` 时生效；设 `0` 关闭 |
| `ACV_TRANSLATE_GLOSSARY` | 空 | 注入本地 LLM prompt 的术语对照文本 |

### 运行环境

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `ACV_PYTHON` | `.venv/Scripts/python.exe`（Windows）或 `.venv/bin/python`，否则 `python` | GPU ASR 桥接与 `npm run doctor --gpu` |
| `ACV_START_WRAPPER` | 由 `scripts/start.ts` 自动注入 | 内部标记，不要手动配 |

`HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` / `NODE_USE_ENV_PROXY` 由 `npm run start:proxy` 注入；`NODE_TLS_REJECT_UNAUTHORIZED` 若由 IDE / 终端注入，启动包装会在 spawn 子进程时剔除（代理启动除外），`npm run doctor` 会给出提示。

源码沿用目标仓库 [MIT许可证](LICENSE)。字体有各自OFL许可证；Remotion商业使用许可以官方政策为准，MIT不替代依赖许可。

更多：[架构](docs/design.md) · [模型与性能](docs/MODELS.md) · [CPU环境](docs/SETUP-CPU.md) · [GPU搭建](docs/SETUP-GPU.md) · [贡献](docs/CONTRIBUTING.md)。
