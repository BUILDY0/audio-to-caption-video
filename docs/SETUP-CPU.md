# CPU 环境

Windows基础安装和开发流程只在 [README](../README.md#1-另一台-windows快速开发) 维护，避免重复说明不一致。模型清单、特点、速度档位与性能要求统一在 [模型与性能](MODELS.md) 维护，本页只写安装、缓存与排错。

## 首次依赖

- Node22.13+ / 24LTS、npm、Git；Windows CPU不需要Python/CUDA/系统ffmpeg/C++编译器。
- npm ci只安装JavaScript和随包Remotion媒体工具。
- GUI选择模型时下载ggml；首次转录自动下载whisper.cpp1.7.6。
- 首次renderMedia下载Chrome Headless Shell。网络须能访问模型、GitHub release和Remotion下载源。

## 缓存与数据

项目根 .cache/audio-caption-tool/ 下分别保存whisper-cpp模型、whisper.cpp引擎、ct2模型，Hugging Face下载缓存在 .cache/huggingface/；均被 /.cache/ 忽略，不占系统盘，另一台电脑可重新下载；不要提交到仓库。

项目.data保存上传与任务，out保存成片，都是忽略目录。字体在public/fonts是公开程序资源，必须随源码克隆。

## Linux（可选）

Linux通过源码安装whisper.cpp，需git、make、cmake与C++编译工具链；例如Ubuntu先安装git/build-essential/cmake，再按README运行npm ci。无Python/CUDA依赖，但Windows验证不替代Linux全流程验证。

## 排错

模型必须安装且与后端兼容；.en只用于英语。时间戳直接使用模型分段，长段显示缩小字号，不重新估算时间。性能问题先把任务并发/渲染线程调至1–2；长音频与大模型按 [速度实测](MODELS.md#速度实测) 在目标机验证。
