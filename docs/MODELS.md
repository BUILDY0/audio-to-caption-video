# 模型特点、速度与性能要求

本页汇总 CPU / GPU 各模型的特点、相对速度档位和运行要求。模型清单、体积与回退关系的唯一来源是 `server/models/registry.json`；推理参数来自 `server/asr/whisper-cpp.ts`、`server/asr/faster-whisper.ts` 和 `server/asr/gpu_bridge.py`。体积按 1 MiB = 1048576 B 换算。

**速度口径**：仓库内没有跨机器统一的基准数据，下表的「速度档」只是按模型规模与结构（turbo / 蒸馏解码层数更少）推断的**同后端相对顺序**，不是实测倍速，也不是性能承诺。真实耗时、加速倍率和显存占用须按本文「速度实测」方法在目标机器测量后记录。

## 后端对比

| 项目 | CPU | GPU |
| --- | --- | --- |
| 运行时 | whisper.cpp 1.7.6（Windows 官方二进制，Linux 源码编译） | Python + faster-whisper >=1.1,<2 / CTranslate2 |
| 权重格式 | ggml 单文件，`.cache/audio-caption-tool/whisper-cpp/` | CT2 目录，`.cache/audio-caption-tool/ct2/<id>/` |
| 推理参数 | `-ng`；`-t min(8, max(1, availableParallelism()-1))`；关闭逐词时间戳、按词拆分与翻译 | `device=cuda`、`compute_type=int8_float16`、`local_files_only=True`；`BatchedInferencePipeline(batch_size=8, word_timestamps=False, vad_filter=True, without_timestamps=False)` |
| 并发 | 任务并发 1–2（默认 1，队列上限 2） | `gpuGate` 全局串行，任务并发设为 2 也不会同时加载两个模型 |
| 语言 | `.en` 仅英语，其余为多语言 | 同上，`fw-distil-large-v3.5.en` 仅英语 |
| 分段 | 保留模型原始 segment 与时间，不二次切句 | 同上；显式开启时间戳 token 切句以贴近 CPU 粒度，VAD 仍会过滤静音；批处理偶发的段间时间回退只在适配器收敛非法边界（不改文本、不切句），分段与 CPU 不保证一致 |
| 渲染 | Remotion Chrome Headless Shell，渲染线程 1–8（默认按 CPU 核数自动，上限 8） | GPU 只加速 ASR，不加速浏览器画面 |

## CPU 模型（whisper.cpp / ggml）

速度档为 CPU 后端内的相对推断：极快 → 快 → 中 → 中慢 → 慢 → 最慢。

| 模型 | 体积 | 语言 | 特点 | 速度档 | 适用 |
| --- | --- | --- | --- | --- | --- |
| `tiny` | 74.1 MiB | 多语言 | 最小、精度最低 | 极快 | 多语言链路验证 |
| `tiny.en` | 74.1 MiB（约 78 MB） | 仅英语 | 首次烟测默认验证模型 | 极快 | 快速英文出片验证 |
| `base` | 141.1 MiB | 多语言 | 略优于 tiny | 快 | 低配置多语言草稿 |
| `base.en` | 141.1 MiB | 仅英语 | 略优于 tiny.en | 快 | 低配置英文草稿 |
| `small` | 465.0 MiB | 多语言 | 质量与耗时均衡 | 中 | 中文、西、意、法等常规转录 |
| `small.en` | 465.0 MiB | 仅英语 | 表单默认 `modelId` | 中 | 英文常规转录 |
| `medium` | 1.43 GiB | 多语言 | 精度提升，CPU 时间明显增加 | 慢 | 有多核 CPU 时的质量折中 |
| `medium.en` | 1.43 GiB | 仅英语 | 英文精度提升 | 慢 | 英文高质量草稿 |
| `large-v1` | 2.88 GiB | 多语言 | 早期 large 版本 | 最慢 | 兼容 / 对比旧结果 |
| `large-v2` | 2.88 GiB | 多语言 | 早期 large 版本 | 最慢 | 兼容 / 对比旧结果 |
| `large-v3` | 2.88 GiB | 多语言 | 精度上限 | 最慢 | 不赶时间的高质量转录 |
| `large-v3-turbo` | 1.51 GiB | 多语言 | 解码层精简（32→4），体积约为 large-v3 一半，明显快于 large-v3 | 中慢 | CPU 上兼顾多语言质量与耗时 |

## GPU 模型（faster-whisper / CT2）

速度档为 GPU 后端内、同为 `int8_float16` + `batch_size=8` 时的相对推断。所有 CT2 模型都通过 Hugging Face 元数据、固定 revision、逐文件体积与可用 LFS SHA256 校验，不能把 ggml 文件当 CT2 使用。

| 模型 | 来源仓库 | 体积 | 语言 | 特点 | 速度档 | `auto` 回退 CPU 模型 |
| --- | --- | --- | --- | --- | --- | --- |
| `fw-small.en` | `Systran/faster-whisper-small.en` | 463.6 MiB | 仅英语 | 最轻量、显存占用最低 | 极快 | `small.en` |
| `fw-distil-large-v3.5.en` | `distil-whisper/distil-large-v3.5-ct2` | 1.41 GiB | 仅英语 | 蒸馏解码层数少，英文高速 | 快 | `large-v3`（多语言，速度与文本可能不同） |
| `fw-large-v3-turbo` | `deepdml/faster-whisper-large-v3-turbo-ct2` | 1.51 GiB | 多语言 | 速度与质量折中，日常首选 | 中 | `large-v3-turbo` |
| `fw-large-v3` | `Systran/faster-whisper-large-v3` | 2.88 GiB | 多语言 | 精度上限，权重与批处理显存最高 | 慢 | `large-v3` |

`fw-distil-large-v3.5.en` 与 `fw-large-v3` 共用 `large-v3` 作为回退模型；`auto` 下界面选中的 CT2 模型若已安装则优先，否则按注册表顺序选第一个与回退模型匹配且已安装的 CT2 模型。

## 性能要求

### CPU 路径

- 硬件：多核 CPU；`-t` 实际取 `availableParallelism() - 1`，最少 1、最多 8 线程，超过 8 核不会继续增加转录线程。
- 内存：需容纳模型权重并留出解码缓冲余量；2.88 GiB 级 large 模型在低内存机器上会显著变慢或失败。程序不做内存检查，这是选型建议而非硬性门槛。
- 依赖：Windows 只需 Node 22.13+ / 24 LTS、npm、Git；不需要 Python、CUDA、系统 ffmpeg 或 C++ 编译器。Linux 源码安装 whisper.cpp 需要 git / make / cmake 与 C++ 工具链。
- 首次下载：whisper.cpp 1.7.6 引擎与所选 ggml 模型；12 个 ggml 全下约 14.35 GiB。

### GPU 路径

- 硬件：NVIDIA CUDA GPU，`docs/SETUP-GPU.md` 以 RTX 4060 Laptop / 同类 CUDA GPU 为参考，并说明不能承诺所有音频在 8GB 显存下都成功；探测要求 CUDA 设备数 >= 1 且 CTranslate2 支持 `int8_float16`，不需要 PyTorch。
- 软件：Python 3.10–3.12 推荐，`server/asr/requirements-gpu.txt` 的 faster-whisper 与 huggingface-hub；CUDA 12 cuBLAS 与 cuDNN 9 动态库（Windows 为 `cublas64_12.dll` / `cudnn64_9.dll`）。探测结果缓存 30 秒。
- 显存：权重 + 批处理激活 + VAD 都要占显存，`batch_size=8` 越大占用越高；8 GiB 不保证所有音频和大模型成功。不足时先关闭其他 GPU 程序，再调小 `--batch-size`（`server/asr/faster-whisper.ts` 传参，`gpu_bridge.py` 默认 8）并重新验证。探测通过不等于真实转录一定不溢出。
- 首次下载：对应 CT2 模型；4 个 CT2 按注册表体积合计约 6.25 GiB（含少量配置文件，Hugging Face 缓存和下载临时目录会额外占空间）。

### 通用与渲染

- `src/schema.ts` 默认 `jobConcurrency=1`、`renderConcurrency` 按 `round(min(8, max(1, 可用核数/2)))` 自动取值（与 Remotion 默认一致）；性能问题先把任务并发调到 1、渲染线程调到 1–2。等待校对不占计算槽；计算槽按阶段（转录 / 渲染）分配，`gpuGate` 等锁与在线翻译也不占槽；已转录完任务的渲染优先于新任务的转录准入，CPU-only 大批量也不会卡在转录 40%。
- 渲染由 Remotion 浏览器完成，耗时取决于分辨率、帧率、音频时长与渲染线程；GPU 不参与。首次渲染另需下载 Chrome Headless Shell。`server/render.ts` 每次渲染复用同一个 Chrome 实例给 `selectComposition` 与 `renderMedia` / `renderStill`，编码参数集中在 `ENCODING`（`x264Preset=faster`、`jpegQuality=80`）；改值须用同一段音频实测耗时与体积。
- 缓存位于项目内 `.cache/`（不进 Git、不占系统盘）；`HF_HOME` 由 `server/asr/gpu_bridge.py` 默认指向项目内，若手动设置 `HF_HOME` / `HF_HUB_CACHE` 等环境变量则以其为准，可能落在系统盘。首次下载须可访问 Hugging Face、GitHub release 与 Remotion 下载源，缓存完成后可离线处理。
- 强制 `cpu` 只走 whisper.cpp；强制 `gpu` 环境或模型不可用时明确报错；`auto` 回退必须已下载上表对应的 ggml 模型。

## 速度实测

按本文方法的 CPU / GPU 对比验收尚未完成（`scripts/verify.ts` 的 `unverified` 列表也保留这些项目）。本机已做过 GPU 单轮实测（240 秒音频、`batch_size` 4 与 8、4 个 CT2 模型的耗时与显存峰值），结果按本文规则留档在 `out/validation/gpu-benchmark.md`（本地保留、不提交）；但未做双次稳定耗时和 CPU / GPU / `auto` 对比，按维护规则不把单次数据写成本页结论。目标机按下述方法测量：

1. 固定同一段音频（建议 2–5 分钟，语言与噪声接近实际素材）、同一语言设置和语音起点，关闭其他占 CPU / GPU 的程序。
2. 每个模型单独跑两次：第一次含模型加载与 CUDA 初始化，第二次为稳定耗时；分别记录 CPU、GPU 与 `auto` 回退结果。
3. 记录机器 / CPU / 内存 / GPU / 驱动、whisper.cpp 版本、Python 与 faster-whisper / CTranslate2 版本、模型与后端、`batch_size`、音频时长、转录 wall-clock 耗时、显存峰值和字幕行数 / 文本差异。
4. 计算 `RTF = 转录耗时 / 音频时长`、`实时倍率 = 音频时长 / 转录耗时`；GPU 加速倍率只在同模型族、同音频、同参数下用 `CPU 耗时 / GPU 耗时` 比较。
5. 结果写 `out/validation`（本地保留、不提交）。只有注明环境与参数后才把结论写入本页或 README；不同运行时、VAD、批处理和量化会产生文字差异，CPU / GPU 字幕不保证逐字一致。

记录模板：

| 日期 | 机器 | 后端 | 模型 | 音频时长 | 转录耗时 | RTF | 显存峰值 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 待实测 |  |  |  |  |  |  |  |  |

## 选型建议

- 首次出片 / 烟测：CPU `tiny.en`，仅英文、下载最快；正式英文可换 `small.en`。
- 中文、西班牙语、意大利语、法语等：必须用多语言模型，CPU 选 `large-v3-turbo`，GPU 选 `fw-large-v3-turbo`。
- 英文高速：GPU `fw-distil-large-v3.5.en`（仅英语）。
- 精度优先：CPU `large-v3` 或 GPU `fw-large-v3`，接受更长耗时与更高显存。
- 用 `auto` 时同时下载 CT2 模型和表中对应的 ggml 回退模型；只用强制 `gpu` 可以省略回退模型，但失败不会自动切换。

## 维护规则

- 新增 / 删除 / 改名模型：先改 `server/models/registry.json`，再同步本页两张表、回退关系、`docs/SETUP-GPU.md` 的模型列表与相关测试。
- 改推理参数：同步 `docs/SETUP-GPU.md` 与本页「后端对比」；改并发默认值（`src/schema.ts`）时同步「性能要求」。
- 体积以注册表的 `bytes` 为准。ggml 下载按文件体积校验；CT2 按 `.verified.json`、Hugging Face 元数据与 LFS SHA256 校验，两类权重不可混用。
- 不要把本机单次耗时写成通用结论，也不要写无实测来源的倍速数字；安装与排错分别留在 `docs/SETUP-CPU.md`、`docs/SETUP-GPU.md`，本页只维护模型、速度和性能要求。
