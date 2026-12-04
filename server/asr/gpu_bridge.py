"""Optional GPU bridge. CPU mode never imports or invokes this file."""
import argparse
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import threading
import time

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
DLL_HANDLES = []
# Keep Hugging Face's download cache inside the project, not on the user's C: drive.
os.environ.setdefault("HF_HOME", str(Path(__file__).resolve().parents[2] / ".cache" / "huggingface"))

def emit(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)

def configure_cuda():
    if os.name == "nt":
        spec = importlib.util.find_spec("nvidia")
        if spec and spec.submodule_search_locations:
            for root in spec.submodule_search_locations:
                for directory in Path(root).glob("*/bin"):
                    DLL_HANDLES.append(os.add_dll_directory(str(directory)))
                for directory in Path(root).glob("*/lib"):
                    DLL_HANDLES.append(os.add_dll_directory(str(directory)))
        for library in ("cublas64_12.dll", "cudnn64_9.dll"):
            DLL_HANDLES.append(ctypes.WinDLL(library))
    else:
        for library in ("libcublas.so.12", "libcudnn.so.9"):
            DLL_HANDLES.append(ctypes.CDLL(library, mode=ctypes.RTLD_GLOBAL))

def probe():
    try:
        configure_cuda()
        import ctranslate2
        import faster_whisper
        count = ctranslate2.get_cuda_device_count()
        if count < 1:
            raise RuntimeError("没有可用的 NVIDIA CUDA 设备")
        supported = ctranslate2.get_supported_compute_types("cuda")
        if "int8_float16" not in supported:
            raise RuntimeError("GPU 不支持 int8_float16")
        emit({"available": True, "reason": "CUDA 设备、cuBLAS/cuDNN 与 CTranslate2 探测通过"})
    except Exception as exc:
        emit({"available": False, "reason": str(exc)})

def download(args):
    from huggingface_hub import HfApi, hf_hub_download
    target = Path(args.target)
    target.mkdir(parents=True, exist_ok=True)
    info = HfApi().model_info(args.repo, files_metadata=True)
    allowed = {"model.bin", "config.json", "tokenizer.json", "vocabulary.json", "vocabulary.txt", "preprocessor_config.json", "tokenizer_config.json", "special_tokens_map.json"}
    files = [f for f in info.siblings if f.rfilename in allowed]
    if not {"model.bin", "config.json"}.issubset({f.rfilename for f in files}):
        raise RuntimeError("仓库不是完整的 CT2 Whisper 模型")
    total = sum(f.size or 0 for f in files)
    complete = 0
    verified = []
    for entry in files:
        finished = threading.Event()
        result = []
        errors = []
        def fetch_file():
            try:
                result.append(hf_hub_download(repo_id=args.repo, filename=entry.rfilename, revision=info.sha, local_dir=str(target)))
            except Exception as exc:
                errors.append(exc)
            finally:
                finished.set()
        worker = threading.Thread(target=fetch_file, daemon=True)
        worker.start()
        while not finished.wait(0.3):
            partial = sum(p.stat().st_size for p in target.rglob("*.incomplete") if p.is_file())
            emit({"event": "progress", "downloadedBytes": min(total, complete + partial), "totalBytes": total})
        if errors:
            raise errors[0]
        file = Path(result[0])
        size = file.stat().st_size
        if entry.size is not None and size != entry.size:
            raise RuntimeError("文件体积校验失败: " + entry.rfilename)
        lfs = getattr(entry, "lfs", None)
        expected = getattr(lfs, "sha256", None) if lfs else None
        if expected:
            digest = hashlib.sha256()
            with file.open("rb") as source:
                for chunk in iter(lambda: source.read(4 * 1024 * 1024), b""):
                    digest.update(chunk)
            if digest.hexdigest() != expected:
                raise RuntimeError("SHA256 校验失败: " + entry.rfilename)
        verified.append({"path": entry.rfilename, "bytes": size})
        complete += size
        emit({"event": "progress", "downloadedBytes": complete, "totalBytes": total})
    (target / ".verified.json").write_text(json.dumps({"repo": args.repo, "revision": info.sha, "files": verified}), encoding="utf-8")
    emit({"event": "done"})

def transcribe(args):
    configure_cuda()
    from faster_whisper import WhisperModel, BatchedInferencePipeline
    model = WhisperModel(args.model, device="cuda", compute_type="int8_float16", local_files_only=True)
    pipeline = BatchedInferencePipeline(model=model)
    # Batched decoding defaults to without_timestamps=True, which emits one long
    # segment per VAD speech chunk. Keep Whisper timestamp tokens so GPU segments
    # use the same sentence-level granularity as whisper.cpp on CPU.
    segments, info = pipeline.transcribe(
        args.audio,
        language=None if args.language == "auto" else args.language,
        batch_size=args.batch_size,
        word_timestamps=False,
        vad_filter=True,
        without_timestamps=False,
    )
    lines = []
    for segment in segments:
        text = segment.text.strip()
        if text:
            lines.append({"text": text, "startMs": round(segment.start * 1000), "endMs": round(segment.end * 1000)})
        emit({"event": "progress", "progress": min(1, segment.end / max(info.duration, 0.001))})
    emit({"lines": lines})

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["probe", "download", "transcribe"])
    parser.add_argument("--repo")
    parser.add_argument("--target")
    parser.add_argument("--model")
    parser.add_argument("--audio")
    parser.add_argument("--language", default="en")
    parser.add_argument("--batch-size", type=int, default=8)
    args = parser.parse_args()
    try:
        {"probe": probe, "download": lambda: download(args), "transcribe": lambda: transcribe(args)}[args.command]()
    except Exception as exc:
        print(str(exc), file=sys.stderr, flush=True)
        sys.exit(1)
