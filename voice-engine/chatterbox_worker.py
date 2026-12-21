from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import re
import sys
import numpy as np
import torch


def _resolve_ref_wav() -> str:
    env_wav = os.environ.get("NIKA_CHATTERBOX_REF_WAV", "").strip()
    if env_wav and Path(env_wav).exists():
        return env_wav
    local_wav = Path(__file__).resolve().parent / "models" / "pocket-tts" / "nika_voice.wav"
    if local_wav.exists():
        return str(local_wav)
    return ""


def _resolve_emotion_params(text: str) -> tuple[str, float, float]:
    low = text.lower()
    exaggeration = float(os.environ.get("NIKA_CHATTERBOX_EXAGGERATION", "0.55"))
    cfg_weight = float(os.environ.get("NIKA_CHATTERBOX_CFG", "0.40"))

    if re.search(r"\[(whispers?|bisik|berbisik)\]", low):
        exaggeration = 0.32
        cfg_weight = 0.35
    elif re.search(r"\[(angry|marah|kesal)\]", low):
        exaggeration = 0.88
        cfg_weight = 0.55
    elif re.search(r"\[(laughs?|laughter|giggles?|happy|senang|excited|ceria)\]", low):
        exaggeration = 0.82
        cfg_weight = 0.45
    elif re.search(r"\[(mischievously|mischievous|playful|usil|tengil)\]", low):
        exaggeration = 0.72
        cfg_weight = 0.42
    elif re.search(r"\[(sad|sedih|sigh)\]", low):
        exaggeration = 0.42
        cfg_weight = 0.35

    clean = re.sub(r"\[[^\]]+\]", " ", text)
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean, exaggeration, cfg_weight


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

    if use_cuda:
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.benchmark = True

    from chatterbox.mtl_tts import ChatterboxMultilingualTTS, SUPPORTED_LANGUAGES  # type: ignore

    SUPPORTED_LANGUAGES_SET = set(SUPPORTED_LANGUAGES.keys()) if isinstance(SUPPORTED_LANGUAGES, dict) else set(SUPPORTED_LANGUAGES)

    local_dir = Path(__file__).resolve().parent / "models" / "chatterbox"
    required_files = (
        "ve.pt",
        "t3_mtl23ls_v2.safetensors",
        "s3gen.pt",
        "grapheme_mtl_merged_expanded_v1.json",
    )
    if all((local_dir / f).exists() for f in required_files):
        # Load strictly from local disk — never hit HuggingFace or re-download
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        model = ChatterboxMultilingualTTS.from_local(local_dir, device=device)
    else:
        model = ChatterboxMultilingualTTS.from_pretrained(device=device)
    if use_cuda:
        try:
            torch.cuda.empty_cache()
        except Exception:
            pass

    ref_wav = _resolve_ref_wav()
    has_cached_cond = False
    if ref_wav and hasattr(model, "prepare_conditionals"):
        try:
            model.prepare_conditionals(ref_wav, exaggeration=0.55)
            has_cached_cond = True
        except Exception:
            has_cached_cond = False

    sample_rate = int(getattr(model, "sr", 24000))
    sys.stdout.write(
        json.dumps(
            {
                "ready": True,
                "device": device,
                "sample_rate": sample_rate,
                "ref_wav": ref_wav,
                "cached_cond": has_cached_cond,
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
            if not raw_text:
                raise ValueError("Empty text")

            clean_text, exag, cfg_w = _resolve_emotion_params(raw_text)
            if not clean_text:
                raise ValueError("No speakable text after tag stripping")

            lang_code = str(req.get("language") or "id").lower()
            if lang_code.startswith("id"):
                language_id = "id" if "id" in SUPPORTED_LANGUAGES_SET else "ms"
            elif lang_code.startswith("en"):
                language_id = "en"
            else:
                language_id = lang_code if lang_code in SUPPORTED_LANGUAGES_SET else "ms"

            if "exaggeration" in req:
                exag = float(req["exaggeration"])
            if "cfg_weight" in req:
                cfg_w = float(req["cfg_weight"])

            gen_kwargs: dict[str, object] = {
                "language_id": language_id,
                "exaggeration": max(0.0, min(1.5, exag)),
                "cfg_weight": max(0.0, min(1.0, cfg_w)),
            }
            if ref_wav and not has_cached_cond:
                gen_kwargs["audio_prompt_path"] = ref_wav

            with torch.inference_mode():
                wav = model.generate(clean_text, **gen_kwargs)

            wav_np = wav.detach().float().cpu().numpy().squeeze()
            if wav_np.ndim > 1:
                wav_np = wav_np.mean(axis=0)
            peak = float(np.max(np.abs(wav_np))) if wav_np.size else 0.0
            if peak > 1.0:
                wav_np = wav_np / peak

            # Minimal anti-click padding for fast live back-to-back speech
            lead_pad = np.zeros(int(sample_rate * 0.03), dtype=np.float32)
            trail_pad = np.zeros(int(sample_rate * 0.04), dtype=np.float32)
            wav_np = np.concatenate([lead_pad, wav_np.astype(np.float32), trail_pad])

            pcm16 = (np.clip(wav_np, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()
            b64 = base64.b64encode(pcm16).decode("ascii")
            sys.stdout.write(json.dumps({"ok": True, "sample_rate": sample_rate, "pcm_b64": b64}) + "\n")

            req_count += 1
            if use_cuda and req_count % 12 == 0:
                torch.cuda.empty_cache()
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
