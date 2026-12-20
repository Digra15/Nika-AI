from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import sys
import numpy as np
import torch


def _resolve_model_dir() -> str:
    env_dir = os.environ.get("NIKA_OMNIVOICE_MODEL_DIR", "").strip()
    if env_dir and Path(env_dir).exists():
        return env_dir
    snap_root = Path(r"D:\VoiceStudio\models\models--k2-fsa--OmniVoice\snapshots")
    if snap_root.exists():
        snaps = sorted([p for p in snap_root.iterdir() if p.is_dir()])
        if snaps:
            return str(snaps[-1])
    return "k2-fsa/OmniVoice"


def _resolve_ref_wav() -> str:
    env_wav = os.environ.get("NIKA_OMNIVOICE_REF_WAV", "").strip()
    if env_wav and Path(env_wav).exists():
        return env_wav
    local_wav = Path(__file__).resolve().parent / "models" / "pocket-tts" / "nika_voice.wav"
    if local_wav.exists():
        return str(local_wav)
    vs_wav = Path(r"D:\VoiceStudio\data\voices\4dc4340a.wav")
    if vs_wav.exists():
        return str(vs_wav)
    return ""


DEFAULT_NIKA_REF_TEXT = (
    "Ehehehe, kamu ketahuan yaa! Ihihi, makasih sudah datang, Nika seneng banget! Sini deh, Nika mau bisikin sesuatu, hehehe."
)


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")

    hf_home = os.environ.get("NIKA_OMNIVOICE_HF_HOME", r"D:\VoiceStudio\models")
    if Path(hf_home).exists():
        os.environ.setdefault("HF_HOME", hf_home)

    from omnivoice import OmniVoice  # type: ignore

    model_dir = _resolve_model_dir()
    ref_wav = _resolve_ref_wav()
    ref_text = os.environ.get("NIKA_OMNIVOICE_REF_TEXT", "").strip()
    is_default_nika_wav = bool(ref_wav and Path(ref_wav).name == "nika_voice.wav" and not ref_text)
    if is_default_nika_wav:
        ref_text = DEFAULT_NIKA_REF_TEXT
    use_cuda = torch.cuda.is_available() and os.environ.get("NIKA_STT_DEVICE", "auto") != "cpu"
    device_map = "cuda:0" if use_cuda else "cpu"
    dtype = torch.float16 if use_cuda else torch.float32

    model = OmniVoice.from_pretrained(
        model_dir,
        device_map=device_map,
        dtype=dtype,
        load_asr=False,
        local_files_only=Path(model_dir).exists(),
    )

    cached_prompt = None
    if ref_wav:
        ref_audio_arg: object = ref_wav
        if is_default_nika_wav:
            try:
                import soundfile as sf

                ref_samples, ref_sr = sf.read(ref_wav, dtype="float32")
                if ref_samples.ndim > 1:
                    ref_samples = ref_samples.mean(axis=1)
                # Keep full clean expressive reference (up to 12.5s) matching DEFAULT_NIKA_REF_TEXT
                max_samples = int(ref_sr * 12.5)
                if ref_samples.shape[0] > max_samples:
                    ref_samples = ref_samples[:max_samples]
                ref_audio_arg = (torch.from_numpy(ref_samples).unsqueeze(0), int(ref_sr))
            except Exception:
                ref_audio_arg = ref_wav
        cached_prompt = model.create_voice_clone_prompt(
            ref_audio=ref_audio_arg,
            ref_text=ref_text if ref_text else None,
            preprocess_prompt=True,
        )

    sys.stdout.write(
        json.dumps({"ready": True, "device": device_map, "model_dir": model_dir, "ref_wav": ref_wav})
        + "\n"
    )
    sys.stdout.flush()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            text = str(req.get("text", "")).strip()
            if not text:
                raise ValueError("Empty text")
            lang_code = req.get("language")
            language = (
                "Indonesian"
                if lang_code == "id"
                else "English"
                if lang_code == "en"
                else None
            )
            speed = float(req.get("speed", 1.0))
            seed = int(req.get("seed", 42))
            num_step = int(req.get("num_step", 32))
            guidance_scale = float(req.get("guidance_scale", 2.5))

            # Expressive tag-driven prosody modulation for OmniVoice
            low_t = text.lower()
            if "[whisper]" in low_t:
                speed = max(0.75, speed * 0.94)
                guidance_scale = min(3.2, guidance_scale + 0.35)
            elif "[laughter]" in low_t:
                speed = min(1.3, speed * 1.04)

            torch.manual_seed(seed)
            if use_cuda:
                torch.cuda.manual_seed_all(seed)

            tensors = model.generate(
                text=text,
                language=language,
                voice_clone_prompt=cached_prompt,
                speed=max(0.5, min(1.8, speed)),
                seed=seed,
                num_step=num_step,
                guidance_scale=guidance_scale,
                denoise=True,
                postprocess_output=True,
            )
            wav_tensor = tensors[0].detach().float().cpu().numpy().squeeze()
            peak = float(np.max(np.abs(wav_tensor))) if wav_tensor.size else 0.0
            if peak > 1.0:
                wav_tensor = wav_tensor / peak
            # Pad 120ms leading and 100ms trailing silence so Windows audio device wakeup / fade-in never clips opening or ending syllables
            lead_pad = np.zeros(int(24000 * 0.12), dtype=np.float32)
            trail_pad = np.zeros(int(24000 * 0.10), dtype=np.float32)
            wav_tensor = np.concatenate([lead_pad, wav_tensor.astype(np.float32), trail_pad])
            pcm16 = (np.clip(wav_tensor, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()
            b64 = base64.b64encode(pcm16).decode("ascii")
            sys.stdout.write(json.dumps({"ok": True, "sample_rate": 24000, "pcm_b64": b64}) + "\n")
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
