# faster-whisper GPU 可选扩展

GPU 仅加速转录，不加速 Remotion 浏览器画面渲染。本项目 CPU 路径独立，不安装这些依赖也能运行。

## 前置条件

- NVIDIA RTX 4060 Laptop / 同类 CUDA GPU；最新兼容驱动。
- Python 3.10~3.12 推荐；实际依赖支持范围以 faster-whisper / CTranslate2 当前发行版本为准。
- CUDA 12 cuBLAS 与 cuDNN 9 动态库。**不需要安装 PyTorch**。

```bash
py -3.12 -m venv .venv
# 直接使用虚拟环境Python，不必激活脚本或修改执行策略
.venv\Scripts\python.exe -m pip install -r server/asr/requirements-gpu.txt
```

Windows 可安装支持 Windows 的 NVIDIA 官方 CUDA / cuDNN 发行包，将 DLL 的 bin 目录加入 PATH。若选用 NVIDIA pip CUDA 库，应先确认该版本提供 Windows wheel；桥接会尝试加载 nvidia/_/bin、nvidia/_/lib 下 DLL。Linux 可安装 NVIDIA pip 库：

```bash
python -m pip install nvidia-cublas-cu12 "nvidia-cudnn-cu12==9.*"
# 将这些包里的 lib 目录加入 LD_LIBRARY_PATH，然后启动 Node 服务。
```

项目内 `.venv` 会被服务自动使用（Windows 为 `.venv\Scripts\python.exe`，Linux 为 `.venv/bin/python`），无需激活虚拟环境、设置环境变量或调整全局执行策略；`.venv` 不存在时回退到 PATH 中的 `python`。探测、CT2 模型下载与 GPU 转录共用这一路径，可用 `npm run doctor -- --gpu` 查看实际使用的 Python。

只有改用项目外的 Python 时才需要显式覆盖：

```powershell
$env:ACV_PYTHON = "D:\path\to\other\python.exe"
npm start
```

`ACV_PYTHON` 是可选高级设置，不是日常 GUI 必需配置。

## 检测与模型

```bash
.venv\Scripts\python.exe server/asr/gpu_bridge.py probe
```

检测过程加载 cuBLAS / cuDNN → 检查 CTranslate2 CUDA 设备数量 → 检查 int8_float16 支持。它不是基于 torch.cuda 检测，也不依赖 PyTorch。检测不保证大模型一定有足够显存，真实转录仍可能因显存不足失败。

1. GUI 选择 GPU，按需下载 `fw-large-v3-turbo`（多语种快速）、`fw-large-v3`（多语种精度上限）、`fw-distil-large-v3.5.en`（仅英文高速）或 `fw-small.en`（英文轻量）。
2. 为自动回退另外下载对应 CPU 模型 `large-v3-turbo`、`large-v3` 或 `small.en`。
3. 使用 **auto**：可用 CT2 模型存在时走 GPU；环境 / 模型不可用时回退 CPU；运行期 GPU 失败也尝试回退 CPU并显示原因。
4. 使用 **gpu**：环境或模型不可用明确报错，不静默回退；多个 CT2 模型共享同一 CPU 回退模型时以界面选中的为准。
5. 使用 **cpu**：只调用 whisper.cpp，不触发 Python 转录。

各模型的体积、语言、特点、速度档位与 CPU 回退关系见 [模型与性能](MODELS.md)。

推理使用 `WhisperModel(device='cuda', compute_type='int8_float16', local_files_only=True)`，经 `BatchedInferencePipeline` 以 `batch_size=8, word_timestamps=False, vad_filter=True, without_timestamps=False` 转录（见 `server/asr/gpu_bridge.py`）。批处理默认关闭时间戳 token，会把每个 VAD 语音块输出成一条几十秒的长字幕；这里显式开启 Whisper 原生时间戳切句，以 CPU 的句级分段为基准，同时保留批处理加速。VAD 静音过滤、模型与量化差异仍会造成边界和文字不完全一致。批处理 + VAD 的时间戳映射偶尔把后一段起点映射到前一段终点之前（蒸馏模型更明显），`server/asr/faster-whisper.ts` 只把这些非法边界收敛到前一段结束或音频时长，不改文本、不切句，因此不会因时间轴校验而整段转录失败。GPU 转录全局串行，不因两任务并发而加载两个大模型。

## 正式机待验收

- 确认 RTX 4060 探测正确，真实转录没有显存溢出。
- 按 [速度实测](MODELS.md#速度实测) 用同一模型 / 音频比较 CPU 与 GPU 的真实耗时和文本差异，并记录显存峰值。
- 显存不足时先关闭其他 GPU 应用；需要进一步调批大小时修改桥接参数并重新验证。
- 禁用 GPU 动态库后确认 auto 回退，强制 GPU 显示错误。

不同运行时、解码参数、量化方式会产生文字差异。不能保证 CPU / GPU 字幕逐字一致，也不能承诺所有音频在 8GB 显存下都成功；正式机应实测。

CT2 下载通过 Hugging Face 元数据、固定 revision、逐文件体积与可用 LFS SHA256 校验；不把 ggml 文件当 CT2 使用。
