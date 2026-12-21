from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import re
import sys
import numpy as np
import torch


DEFAULT_NIKA_REF_TEXT = (
    "Ehehehe, kamu ketahuan yaa! Ihihi, makasih sudah datang, Nika seneng banget! Sini deh, Nika mau bisikin sesuatu, hehehe."
)


def _resolve_model_files() -> tuple[str, str]:
    base_dir = Path(__file__).resolve().parent / "models" / "f5-tts-indo-v2"
    ckpt = os.environ.get("NIKA_F5TTS_CKPT", "").strip()
    vocab = os.environ.get("NIKA_F5TTS_VOCAB", "").strip()
    if not ckpt or not Path(ckpt).exists():
        pts = sorted(base_dir.rglob("*.pt")) + sorted(base_dir.rglob("*.safetensors"))
        ckpt = str(pts[0]) if pts else ""
    if not vocab or not Path(vocab).exists():
        vfiles = sorted(base_dir.rglob("vocab.txt"))
        vocab = str(vfiles[0]) if vfiles else ""
    return ckpt, vocab


def _resolve_ref_wav() -> str:
    env_wav = os.environ.get("NIKA_F5TTS_REF_WAV", "").strip()
    if env_wav and Path(env_wav).exists():
        return env_wav
    local_wav = Path(__file__).resolve().parent / "models" / "pocket-tts" / "nika_voice.wav"
    if local_wav.exists():
        return str(local_wav)
    return ""


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")

    hf_dir = Path(__file__).resolve().parent / "models" / ".hf_cache"
    hf_dir.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("HF_HOME", str(hf_dir))
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

    use_cuda = torch.cuda.is_available() and os.environ.get("NIKA_STT_DEVICE", "auto") != "cpu"
    device = "cuda" if use_cuda else "cpu"
    nfe_step = int(os.environ.get("NIKA_F5TTS_NFE", "16"))

    ckpt_file, vocab_file = _resolve_model_files()
    ref_wav = _resolve_ref_wav()
    ref_text = os.environ.get("NIKA_F5TTS_REF_TEXT", "").strip() or DEFAULT_NIKA_REF_TEXT

    if not ckpt_file or not Path(ckpt_file).exists():
        sys.stdout.write(json.dumps({"error": f"F5-TTS checkpoint not found in models/f5-tts-indo-v2"}) + "\n")
        sys.stdout.flush()
        return

    # Stub training-only modules eagerly imported by f5_tts.model.__init__
    import types
    for _mod in ("wandb", "f5_tts.model.trainer"):
        if _mod not in sys.modules:
            _stub = types.ModuleType(_mod)
            if _mod == "f5_tts.model.trainer":
                _stub.Trainer = object  # type: ignore[attr-defined]
            sys.modules[_mod] = _stub

    from f5_tts.api import F5TTS  # type: ignore

    tts = F5TTS(
        model="F5TTS_v1_Base",
        ckpt_file=ckpt_file,
        vocab_file=vocab_file if vocab_file else "",
        device=device,
    )

    sample_rate = int(getattr(tts, "target_sample_rate", 24000))
    sys.stdout.write(
        json.dumps(
            {
                "ready": True,
                "device": device,
                "sample_rate": sample_rate,
                "ckpt": ckpt_file,
                "ref_wav": ref_wav,
            }
        )
        + "\n"
    )
    sys.stdout.flush()

    req_count = 0
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            raw_text = str(req.get("text", "")).strip()
            clean_text = re.sub(r"\[[^\]]+\]", " ", raw_text)
            clean_text = re.sub(r"\s+", " ", clean_text).strip()
            if not clean_text:
                raise ValueError("Empty text")

            speed = max(0.7, min(1.4, float(req.get("speed", 1.0))))
            with torch.inference_mode():
                wav, sr, _ = tts.infer(
                    ref_file=ref_wav,
                    ref_text=ref_text,
                    gen_text=clean_text,
                    nfe_step=max(8, min(32, nfe_step)),
                    speed=speed,
                    remove_silence=False,
                )

            arr = np.asarray(wav, dtype=np.float32).squeeze()
            if arr.ndim > 1:
                arr = arr.mean(axis=0)
            peak = float(np.max(np.abs(arr))) if arr.size else 0.0
            if peak > 0.98:
                arr = arr / peak * 0.98

            out_sr = int(sr) if sr else sample_rate
            lead_pad = np.zeros(int(out_sr * 0.03), dtype=np.float32)
            trail_pad = np.zeros(int(out_sr * 0.06), dtype=np.float32)
            arr = np.concatenate([lead_pad, arr.astype(np.float32), trail_pad])
            pcm16 = (np.clip(arr, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()
            b64 = base64.b64encode(pcm16).decode("ascii")
            sys.stdout.write(json.dumps({"ok": True, "sample_rate": out_sr, "pcm_b64": b64}) + "\n")

            req_count += 1
            if use_cuda and req_count % 10 == 0:
                torch.cuda.empty_cache()
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
