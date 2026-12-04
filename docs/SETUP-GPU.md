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

如果使用虚拟环境，在同一激活终端运行 `npm start`，或显式指定 Python 可执行文件：

```powershell
$env:ACV_PYTHON = (Resolve-Path ".venv/Scripts/python.exe").Path
npm start
```

这个环境变量是可选高级设置，不是日常 GUI 必需配置。

## 检测与模型

```bash
.venv\Scripts\python.exe server/asr/gpu_bridge.py probe
```

检测过程加载 cuBLAS / cuDNN → 检查 CTranslate2 CUDA 设备数量 → 检查 int8_float16 支持。它不是基于 torch.cuda 检测，也不依赖 PyTorch。检测不保证大模型一定有足够显存，真实转录仍可能因显存不足失败。

1. GUI 选择 GPU，下载 `fw-large-v3-turbo`（或 `fw-small.en`）。
2. 为自动回退另外下载对应 CPU 模型 `large-v3-turbo`（或 `small.en`）。
3. 使用 **auto**：可用 CT2 模型存在时走 GPU；环境 / 模型不可用时回退 CPU；运行期 GPU 失败也尝试回退 CPU并显示原因。
4. 使用 **gpu**：环境或模型不可用明确报错，不静默回退。
5. 使用 **cpu**：只调用 whisper.cpp，不触发 Python 转录。

推理使用 `WhisperModel(device='cuda', compute_type='int8_float16')` + `BatchedInferencePipeline(batch_size=4, word_timestamps=False)`。GPU 转录全局串行，不因两任务并发而加载两个大模型。

## 正式机待验收

- 确认 RTX 4060 探测正确，真实转录没有显存溢出。
- 用同一模型 / 音频比较 CPU 与 GPU 的真实耗时和文本差异。
- 显存不足时先关闭其他 GPU 应用；需要进一步调批大小时修改桥接参数并重新验证。
- 禁用 GPU 动态库后确认 auto 回退，强制 GPU 显示错误。

不同运行时、解码参数、量化方式会产生文字差异。不能保证 CPU / GPU 字幕逐字一致，也不能承诺所有音频在 8GB 显存下都成功；正式机应实测。

CT2 下载通过 Hugging Face 元数据、固定 revision、逐文件体积与可用 LFS SHA256 校验；不把 ggml 文件当 CT2 使用。
