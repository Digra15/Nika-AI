from __future__ import annotations

import base64
import io
import json
import os
import re
import subprocess
import sys
import threading
import wave
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Iterator, Optional

import numpy as np
import soundfile as sf


MODELS_DIR = Path(__file__).resolve().parent / "models"
os.environ.setdefault("HF_HOME", str(MODELS_DIR / ".hf_cache"))

INDONESIAN_HINTS = {
    "aku", "kamu", "saya", "anda", "yang", "dan", "ini", "itu", "tidak", "nggak",
    "gak", "bisa", "ada", "untuk", "dengan", "dari", "ke", "di", "halo", "hai",
    "selamat", "terima", "kasih", "apa", "kenapa", "bagaimana", "lagi", "banget",
    "iya", "ya", "sudah", "belum", "mau", "jadi", "kalau", "karena", "atau",
}


ENGLISH_HINTS = {
    "the", "is", "are", "you", "and", "that", "this", "what", "how", "why",
    "yes", "no", "hello", "hey", "sure", "okay", "please", "thank", "thanks",
    "can", "will", "with", "for", "from", "have", "your", "here", "there",
}


def detect_text_language(text: str) -> str:
    words = set(re.findall(r"[a-zA-Z]+", text.lower()))
    if not words:
        return "id"
    id_hits = len(words & INDONESIAN_HINTS)
    en_hits = len(words & ENGLISH_HINTS)
    if en_hits >= 2 and id_hits == 0:
        return "en"
    return "id"


_SATUAN = ["", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan"]

_BULAN_ID = [
    "",
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember",
]


def _int_to_id_words(n: int) -> str:
    if n == 0:
        return "nol"
    if n < 0:
        return "minus " + _int_to_id_words(-n)
    if n < 10:
        return _SATUAN[n]
    if n == 10:
        return "sepuluh"
    if n == 11:
        return "sebelas"
    if n < 20:
        return _SATUAN[n - 10] + " belas"
    if n < 100:
        rem = n % 10
        return (_SATUAN[n // 10] + " puluh" + (" " + _SATUAN[rem] if rem else "")).strip()
    if n < 200:
        rem = n - 100
        return ("seratus" + (" " + _int_to_id_words(rem) if rem else "")).strip()
    if n < 1000:
        rem = n % 100
        return (_SATUAN[n // 100] + " ratus" + (" " + _int_to_id_words(rem) if rem else "")).strip()
    if n < 2000:
        rem = n - 1000
        return ("seribu" + (" " + _int_to_id_words(rem) if rem else "")).strip()
    if n < 1_000_000:
        rem = n % 1000
        return (_int_to_id_words(n // 1000) + " ribu" + (" " + _int_to_id_words(rem) if rem else "")).strip()
    if n < 1_000_000_000:
        rem = n % 1_000_000
        return (_int_to_id_words(n // 1_000_000) + " juta" + (" " + _int_to_id_words(rem) if rem else "")).strip()
    if n < 1_000_000_000_000:
        rem = n % 1_000_000_000
        return (_int_to_id_words(n // 1_000_000_000) + " miliar" + (" " + _int_to_id_words(rem) if rem else "")).strip()
    if n < 1_000_000_000_000_000:
        rem = n % 1_000_000_000_000
        return (_int_to_id_words(n // 1_000_000_000_000) + " triliun" + (" " + _int_to_id_words(rem) if rem else "")).strip()
    return " ".join(_int_to_id_words(int(d)) for d in str(n))


def _digits_to_id_words(digits: str) -> str:
    return " ".join("nol" if d == "0" else _SATUAN[int(d)] for d in digits)


_ID_PRONUNCIATION_MAP = (
    (r"\brame\b", "ramai"),
    (r"\bramein\b", "ramaiin"),
    (r"\bngeramein\b", "ngeramaiin"),
    (r"\bcape\b", "capek"),
    (r"\bcabe\b", "cabai"),
    (r"\bsante\b", "santai"),
    (r"\bpake\b", "pakai"),
    (r"\bsampe\b", "sampai"),
    (r"\bbgt\b", "banget"),
    (r"\bgpp\b", "gak apa apa"),
    (r"\bgapapa\b", "gak apa apa"),
    (r"\budh\b", "udah"),
)


def _normalize_id_pronunciation(text: str) -> str:
    """Fix informal Indonesian spellings that G2P/multilingual TTS engines often mispronounce."""
    for pattern, repl in _ID_PRONUNCIATION_MAP:
        text = re.sub(pattern, repl, text, flags=re.IGNORECASE)
    return text


def _normalize_id_numbers(text: str) -> str:
    # 1. Currency: Rp 279.819 / Rp1.500.000
    text = re.sub(
        r"\bRp\.?\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?",
        lambda m: (
            f"{_int_to_id_words(int(m.group(1).replace('.', '')))} rupiah"
            + (f" {_int_to_id_words(int(m.group(2)))} sen" if m.group(2) and int(m.group(2)) > 0 else "")
        ),
        text,
        flags=re.IGNORECASE,
    )

    # 2. Numeric dates: 13/08/2026 or 13-08-2026
    def _date_repl(m: re.Match[str]) -> str:
        day, month, year = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= day <= 31 and 1 <= month <= 12:
            return f"{_int_to_id_words(day)} {_BULAN_ID[month]} {_int_to_id_words(year)}"
        return m.group(0)

    text = re.sub(r"\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b", _date_repl, text)

    # 3. Time: 14:30 or 08:05
    def _time_repl(m: re.Match[str]) -> str:
        hh, mm = int(m.group(1)), int(m.group(2))
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            if mm == 0:
                return _int_to_id_words(hh)
            mm_words = f"nol {_SATUAN[mm]}" if mm < 10 else _int_to_id_words(mm)
            return f"{_int_to_id_words(hh)} {mm_words}"
        return m.group(0)

    text = re.sub(r"\b(\d{1,2}):(\d{2})\b", _time_repl, text)

    # 4. Temperature & units
    text = re.sub(r"°\s*C\b", " derajat celcius", text, flags=re.IGNORECASE)
    text = re.sub(r"°\s*F\b", " derajat fahrenheit", text, flags=re.IGNORECASE)
    text = re.sub(r"\b(\d+(?:[.,]\d+)?)\s*%", lambda m: f"{m.group(1)} persen", text)

    # 5. Common Indonesian abbreviations & units so TTS doesn't spell letters awkwardly
    unit_map = {
        r"\bWIB\b": "waktu indonesia barat",
        r"\bWITA\b": "waktu indonesia tengah",
        r"\bWIT\b": "waktu indonesia timur",
        r"\bdll\.?": "dan lain lain",
        r"\bdsb\.?": "dan sebagainya",
        r"\bdst\.?": "dan seterusnya",
        r"\bdkk\.?": "dan kawan kawan",
        r"\b(\d+)\s*kg\b": r"\1 kilogram",
        r"\b(\d+)\s*km\b": r"\1 kilometer",
        r"\b(\d+)\s*cm\b": r"\1 sentimeter",
        r"\b(\d+)\s*mm\b": r"\1 milimeter",
        r"\b(\d+)\s*GB\b": r"\1 gigabita",
        r"\b(\d+)\s*MB\b": r"\1 megabita",
    }
    for pat, rep in unit_map.items():
        text = re.sub(pat, rep, text, flags=re.IGNORECASE)

    # 6. Ordinals: ke-1, ke-2, ke-13
    text = re.sub(
        r"\bke-(\d+)\b",
        lambda m: f"ke{_int_to_id_words(int(m.group(1)))}",
        text,
        flags=re.IGNORECASE,
    )

    # 7. Thousand-separated numbers: 279.819 or 1.500.000
    text = re.sub(
        r"\b(\d{1,3}(?:\.\d{3})+)\b",
        lambda m: _int_to_id_words(int(m.group(1).replace(".", ""))),
        text,
    )

    # 8. Decimals with comma: 36,5 or 3,14
    text = re.sub(
        r"\b(\d+),(\d+)\b",
        lambda m: f"{_int_to_id_words(int(m.group(1)))} koma {_digits_to_id_words(m.group(2))}",
        text,
    )

    # 9. Remaining standalone integers (up to 15 digits)
    text = re.sub(
        r"\b(\d{1,15})\b",
        lambda m: _int_to_id_words(int(m.group(1))),
        text,
    )
    return text


def clean_text_for_tts(text: str, keep_omnivoice_tags: bool = False) -> str:
    """Strip markdown, brackets, emojis, and normalize numbers so TTS only uses punctuation for intonation."""
    cleaned = text
    tag_placeholders: list[tuple[str, str]] = []
    if keep_omnivoice_tags:
        def _map_tag(match: re.Match[str]) -> str:
            raw = match.group(1).strip().lower()
            mapped = ""
            if raw in ("laughs", "laugh", "giggle", "giggles", "chuckle", "chuckles", "laughter"):
                mapped = "[laughter]"
            elif raw in ("whisper", "whispers", "bisik", "berbisik"):
                mapped = "[whisper]"
            elif raw in ("sigh", "sighs", "hela"):
                mapped = "[sigh]"
            if mapped:
                token = f"XNVTAG{len(tag_placeholders)}X"
                tag_placeholders.append((token, mapped))
                return f" {token} "
            return " "
        cleaned = re.sub(r"\[([^\]]*)\]", _map_tag, cleaned)
    else:
        # Remove [emotion] or stage-direction tags
        cleaned = re.sub(r"\[[^\]]*\]", " ", cleaned)
    # Remove markdown formatting markers
    cleaned = re.sub(r"[`*_~#>]+", " ", cleaned)
    # Normalize Indonesian currency, percent, numbers, and common mispronounced slang
    cleaned = _normalize_id_numbers(cleaned)
    cleaned = _normalize_id_pronunciation(cleaned)
    # Replace pauses / dashes / colons / semicolons with natural comma pause
    cleaned = re.sub(r"[—–;:\n\r]+", ", ", cleaned)
    # Remove quotes, parentheses, slashes, and misc symbols
    cleaned = re.sub(r"[\"'“”‘’()\[\]{}/\\|@^+=<>$%*&]+", " ", cleaned)
    # Collapse ellipsis into a gentle comma pause and convert '!' to '.' so PocketTTS never reads '!' aloud
    cleaned = re.sub(r"\.{3,}", ", ", cleaned)
    cleaned = re.sub(r"\.{2}", ".", cleaned)
    cleaned = re.sub(r"!+", ".", cleaned)
    cleaned = re.sub(r"\?{2,}", "?", cleaned)
    # Keep only letters, digits, whitespace, and basic intonation (, . ?)
    cleaned = re.sub(r"[^\w\s,.?]", " ", cleaned, flags=re.UNICODE)
    cleaned = re.sub(r"\s+([,.?])", r"\1", cleaned)
    cleaned = re.sub(r"([,.?]){2,}", r"\1", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ,.-")
    for token, mapped in tag_placeholders:
        cleaned = cleaned.replace(token, mapped)
    return cleaned


class TTSAdapter(ABC):
    name: str

    @abstractmethod
    def is_available(self) -> bool:
        ...

    @abstractmethod
    def synthesize_wav(self, text: str, voice: str, speed: float = 1.0) -> bytes:
        ...


class PiperTTSAdapter(TTSAdapter):
    name = "piper"

    PIPER_VOICES = {
        "id_ID-news_tts-medium": (
            "rhasspy/piper-voices",
            "id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx",
            "id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx.json",
        ),
        "en_US-lessac-medium": (
            "rhasspy/piper-voices",
            "en/en_US/lessac/medium/en_US-lessac-medium.onnx",
            "en/en_US/lessac/medium/en_US-lessac-medium.onnx.json",
        ),
    }

    def __init__(self, use_cuda: bool = False) -> None:
        self._voices: dict[str, object] = {}
        self._use_cuda = use_cuda
        self._piper_mod = None
        try:
            import piper  # type: ignore
            self._piper_mod = piper
        except Exception:
            self._piper_mod = None

    def is_available(self) -> bool:
        return self._piper_mod is not None

    def _ensure_model(self, voice_id: str) -> Path:
        piper_dir = MODELS_DIR / "piper"
        piper_dir.mkdir(parents=True, exist_ok=True)
        model_path = piper_dir / f"{voice_id}.onnx"
        config_path = piper_dir / f"{voice_id}.onnx.json"

        if model_path.exists() and config_path.exists():
            return model_path

        spec = self.PIPER_VOICES.get(voice_id)
        if spec is None:
            raise FileNotFoundError(f"Unknown Piper voice '{voice_id}' and local file not found")

        repo_id, onnx_file, json_file = spec
        from huggingface_hub import hf_hub_download

        dl_onnx = hf_hub_download(repo_id=repo_id, filename=onnx_file, local_dir=str(piper_dir / "_hf"))
        dl_json = hf_hub_download(repo_id=repo_id, filename=json_file, local_dir=str(piper_dir / "_hf"))
        Path(dl_onnx).replace(model_path)
        Path(dl_json).replace(config_path)
        return model_path

    def _get_voice(self, voice_id: str):
        if voice_id not in self._voices:
            from piper import PiperVoice  # type: ignore
            model_path = self._ensure_model(voice_id)
            try:
                self._voices[voice_id] = PiperVoice.load(str(model_path), use_cuda=self._use_cuda)
            except Exception:
                self._voices[voice_id] = PiperVoice.load(str(model_path))
        return self._voices[voice_id]

    def synthesize_wav(self, text: str, voice: str, speed: float = 1.0) -> bytes:
        piper_voice = self._get_voice(voice)
        buf = io.BytesIO()
        length_scale = 1.0 / max(0.5, min(2.0, speed))
        with wave.open(buf, "wb") as wav_file:
            # piper >= 1.3 supports SynthesisConfig or synthesize_wav
            try:
                from piper.config import SynthesisConfig  # type: ignore
                syn_cfg = SynthesisConfig(length_scale=length_scale)
                piper_voice.synthesize_wav(text, wav_file, syn_config=syn_cfg)
            except Exception:
                piper_voice.synthesize(text, wav_file, length_scale=length_scale)
        return buf.getvalue()

    def synthesize_pcm_stream(
        self, text: str, voice: str, speed: float = 1.0
    ) -> tuple[int, Iterator[bytes]]:
        piper_voice = self._get_voice(voice)
        sample_rate = int(getattr(getattr(piper_voice, "config", None), "sample_rate", 22050))
        length_scale = 1.0 / max(0.5, min(2.0, speed))

        def _gen() -> Iterator[bytes]:
            try:
                from piper.config import SynthesisConfig  # type: ignore
                syn_cfg = SynthesisConfig(length_scale=length_scale)
                for chunk in piper_voice.synthesize(text, syn_config=syn_cfg):
                    pcm = getattr(chunk, "audio_int16_bytes", None)
                    if pcm:
                        yield pcm
                return
            except Exception:
                pass

            wav_bytes = self.synthesize_wav(text, voice, speed)
            with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
                raw = wf.readframes(wf.getnframes())
            step = 4096
            for i in range(0, len(raw), step):
                yield raw[i : i + step]

        return sample_rate, _gen()


class KokoroTTSAdapter(TTSAdapter):
    name = "kokoro"

    def __init__(self) -> None:
        self._kokoro = None
        self._available = False
        try:
            import kokoro_onnx  # type: ignore
            self._kokoro_cls = kokoro_onnx.Kokoro
            self._available = True
        except Exception:
            self._kokoro_cls = None
            self._available = False

    def is_available(self) -> bool:
        return self._available

    def _ensure_loaded(self):
        if self._kokoro is not None:
            return self._kokoro

        kokoro_dir = MODELS_DIR / "kokoro"
        kokoro_dir.mkdir(parents=True, exist_ok=True)
        model_path = kokoro_dir / "kokoro-v1.0.onnx"
        voices_path = kokoro_dir / "voices-v1.0.bin"

        if not model_path.exists() or not voices_path.exists():
            from huggingface_hub import hf_hub_download
            if not model_path.exists():
                hf_hub_download(
                    repo_id="thewh1teagle/kokoro-onnx",
                    filename="kokoro-v1.0.onnx",
                    local_dir=str(kokoro_dir),
                )
            if not voices_path.exists():
                hf_hub_download(
                    repo_id="thewh1teagle/kokoro-onnx",
                    filename="voices-v1.0.bin",
                    local_dir=str(kokoro_dir),
                )

        self._kokoro = self._kokoro_cls(str(model_path), str(voices_path))
        return self._kokoro

    def synthesize_wav(self, text: str, voice: str, speed: float = 1.0) -> bytes:
        kokoro = self._ensure_loaded()
        samples, sample_rate = kokoro.create(
            text,
            voice=voice or "af_heart",
            speed=max(0.5, min(2.0, speed)),
            lang="en-us",
        )
        buf = io.BytesIO()
        sf.write(buf, np.asarray(samples, dtype=np.float32), sample_rate, format="WAV")
        return buf.getvalue()

    def synthesize_pcm_stream(
        self, text: str, voice: str, speed: float = 1.0
    ) -> tuple[int, Iterator[bytes]]:
        kokoro = self._ensure_loaded()
        samples, sample_rate = kokoro.create(
            text,
            voice=voice or "af_heart",
            speed=max(0.5, min(2.0, speed)),
            lang="en-us",
        )
        arr = np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0)
        pcm_bytes = (arr * 32767.0).astype(np.int16).tobytes()

        def _gen() -> Iterator[bytes]:
            step = 4096
            for i in range(0, len(pcm_bytes), step):
                yield pcm_bytes[i : i + step]

        return int(sample_rate), _gen()


class PocketTTSAdapter(TTSAdapter):
    name = "pocket"

    def __init__(self, device: str = "cpu") -> None:
        self._model = None
        self._voice_state = None
        self._device = device
        self._available = False
        self._config_base = MODELS_DIR / "pocket-tts" / "indonesian_6l"
        self._voice_wav = MODELS_DIR / "pocket-tts" / "nika_voice.wav"
        try:
            import pocket_tts  # noqa: F401
            self._available = (
                self._config_base.with_suffix(".yaml").exists()
                and self._voice_wav.exists()
            )
        except Exception:
            self._available = False

    def is_available(self) -> bool:
        return self._available

    @property
    def is_ready(self) -> bool:
        return self._model is not None and self._voice_state is not None

    def load(self) -> None:
        if self.is_ready or not self._available:
            return
        from pocket_tts import TTSModel

        self._model = TTSModel.load_model(
            str(self._config_base),
            temp=0.30,
            eos_threshold=-2.0,
        )
        if self._device == "cuda":
            try:
                import torch
                if torch.cuda.is_available() and hasattr(self._model, "to"):
                    self._model = self._model.to("cuda")
            except Exception as exc:
                print(f"[PocketTTS] CUDA move skipped ({exc}), using CPU.", flush=True)
        self._voice_state = self._model.get_state_for_audio_prompt(str(self._voice_wav))

    @staticmethod
    def _split_clauses_with_pauses(text: str) -> list[tuple[str, float]]:
        parts = re.split(r"([,;:])\s+", text.strip())
        clauses: list[tuple[str, float]] = []
        buf = ""
        i = 0
        while i < len(parts):
            seg = parts[i]
            punct = parts[i + 1] if i + 1 < len(parts) else ""
            i += 2 if punct else 1
            candidate = (buf + " " + seg).strip() if buf else seg.strip()
            if punct and len(candidate) >= 30:
                pause_sec = 0.12 if punct == "," else 0.20
                clauses.append((candidate + punct, pause_sec))
                buf = ""
            else:
                buf = candidate + (punct if punct else "")
        if buf.strip():
            clauses.append((buf.strip(), 0.14))
        return clauses or [(text.strip(), 0.14)]

    def synthesize_wav(self, text: str, voice: str = "", speed: float = 1.0) -> bytes:
        self.load()
        assert self._model is not None and self._voice_state is not None
        sample_rate = int(self._model.sample_rate)
        segments: list[np.ndarray] = []
        for clause, pause_sec in self._split_clauses_with_pauses(text):
            audio = self._model.generate_audio(
                self._voice_state, clause, frames_after_eos=4, copy_state=True
            )
            arr = np.asarray(audio.detach().cpu().numpy(), dtype=np.float32)
            arr = np.clip(arr * 1.85, -0.98, 0.98)
            segments.append(arr)
            segments.append(np.zeros(int(sample_rate * pause_sec), dtype=np.float32))
        samples = np.concatenate(segments) if segments else np.zeros(int(sample_rate * 0.1), dtype=np.float32)
        buf = io.BytesIO()
        sf.write(buf, samples, sample_rate, format="WAV")
        return buf.getvalue()

    def synthesize_pcm_stream(
        self, text: str, voice: str = "", speed: float = 1.0
    ) -> tuple[int, Iterator[bytes]]:
        self.load()
        assert self._model is not None and self._voice_state is not None
        sample_rate = int(self._model.sample_rate)
        clauses = self._split_clauses_with_pauses(text)

        def _gen() -> Iterator[bytes]:
            step = 65536
            for clause, pause_sec in clauses:
                # Buffer full clause first so CPU jitter never creates micro-gaps/stuttering in Web Audio
                audio = self._model.generate_audio(
                    self._voice_state, clause, frames_after_eos=4, copy_state=True
                )
                arr = np.asarray(audio.detach().cpu().numpy(), dtype=np.float32)
                arr = np.clip(arr * 1.85, -0.98, 0.98)
                pcm = np.concatenate(
                    [arr, np.zeros(int(sample_rate * pause_sec), dtype=np.float32)]
                )
                raw = (pcm * 32767.0).astype(np.int16).tobytes()
                for i in range(0, len(raw), step):
                    yield raw[i : i + step]

        return sample_rate, _gen()


class EdgeTTSAdapter(TTSAdapter):
    """Microsoft Edge Neural TTS (prosody & punctuation aware, Nika pitch/rate tuned)."""

    name = "edge"

    def __init__(self) -> None:
        self._available = False
        try:
            import edge_tts  # noqa: F401
            import av  # noqa: F401
            self._available = True
        except Exception:
            self._available = False

    def is_available(self) -> bool:
        return self._available

    @staticmethod
    def _format_rate(speed: float) -> str:
        # Base -6% keeps id-ID-GadisNeural relaxed and clear at speed=1.0
        pct = int(round((max(0.6, min(1.6, speed)) - 1.0) * 80 - 6))
        pct = max(-45, min(50, pct))
        return f"+{pct}%" if pct >= 0 else f"{pct}%"

    @staticmethod
    async def _fetch_mp3(text: str, voice: str, rate: str, pitch: str) -> bytes:
        import edge_tts

        communicate = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
        chunks: list[bytes] = []
        async for item in communicate.stream():
            if item.get("type") == "audio" and item.get("data"):
                chunks.append(item["data"])
        if not chunks:
            raise RuntimeError("Edge TTS returned no audio data")
        return b"".join(chunks)

    @staticmethod
    def _decode_mp3_to_pcm(mp3_bytes: bytes, target_rate: int = 24000) -> bytes:
        import av

        resampler = av.AudioResampler(format="s16", layout="mono", rate=target_rate)
        pcm_parts: list[bytes] = []
        with av.open(io.BytesIO(mp3_bytes)) as container:
            for frame in container.decode(audio=0):
                for out_frame in resampler.resample(frame):
                    arr = out_frame.to_ndarray()
                    pcm_parts.append(arr.astype(np.int16).tobytes())
            for out_frame in resampler.resample(None):
                arr = out_frame.to_ndarray()
                pcm_parts.append(arr.astype(np.int16).tobytes())
        return b"".join(pcm_parts)

    def _synthesize_pcm(self, text: str, voice: str, speed: float) -> tuple[int, bytes]:
        import asyncio

        chosen_voice = voice if voice in ("id-ID-GadisNeural", "id-ID-ArdiNeural", "en-US-AriaNeural", "en-US-AvaNeural") else "id-ID-GadisNeural"
        rate_str = self._format_rate(speed)
        pitch_str = "+8Hz"
        mp3_bytes = asyncio.run(self._fetch_mp3(text, chosen_voice, rate_str, pitch_str))
        sample_rate = 24000
        pcm_bytes = self._decode_mp3_to_pcm(mp3_bytes, target_rate=sample_rate)
        tail = np.zeros(int(sample_rate * 0.18), dtype=np.int16).tobytes()
        return sample_rate, pcm_bytes + tail

    def synthesize_wav(self, text: str, voice: str = "id-ID-GadisNeural", speed: float = 1.0) -> bytes:
        sample_rate, pcm_bytes = self._synthesize_pcm(text, voice, speed)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(pcm_bytes)
        return buf.getvalue()

    def synthesize_pcm_stream(
        self, text: str, voice: str = "id-ID-GadisNeural", speed: float = 1.0
    ) -> tuple[int, Iterator[bytes]]:
        sample_rate, pcm_bytes = self._synthesize_pcm(text, voice, speed)

        def _gen() -> Iterator[bytes]:
            step = 4096
            for i in range(0, len(pcm_bytes), step):
                yield pcm_bytes[i : i + step]

        return sample_rate, _gen()


class VoiceStudioAdapter(TTSAdapter):
    """Bridge to local headless VoiceStudio / OpenAI-compatible TTS server (default :3900)."""

    name = "voicestudio"

    def __init__(self) -> None:
        self.base_url = os.environ.get("NIKA_VOICESTUDIO_URL", "http://127.0.0.1:3900").rstrip("/")
        self.model = os.environ.get("NIKA_VOICESTUDIO_MODEL", "omnivoice")
        self.default_voice = os.environ.get("NIKA_VOICESTUDIO_VOICE", "nika")
        self.api_key = os.environ.get("NIKA_VOICESTUDIO_API_KEY", "")
        self.seed = int(os.environ.get("NIKA_VOICESTUDIO_SEED", "42"))
        self._health_checked_at = 0.0
        self._healthy = False

    def _resolve_voice(self, voice: str) -> str:
        # Ignore Piper/Kokoro voice IDs passed by NIKA settings when routing to VoiceStudio
        if not voice or voice.startswith(("id_ID-", "en_US-", "af_", "bf_", "am_")):
            return self.default_voice
        return voice

    def is_available(self) -> bool:
        import time
        import urllib.request

        now = time.monotonic()
        if now - self._health_checked_at < 15.0:
            return self._healthy
        self._health_checked_at = now
        try:
            req = urllib.request.Request(f"{self.base_url}/health", method="GET")
            with urllib.request.urlopen(req, timeout=0.6) as resp:
                self._healthy = 200 <= resp.status < 300
        except Exception:
            self._healthy = False
        return self._healthy

    def _request_audio(
        self,
        text: str,
        voice: str,
        speed: float,
        response_format: str,
        language: Optional[str] = None,
    ) -> bytes:
        import json
        import urllib.request

        payload = json.dumps(
            {
                "model": self.model,
                "voice": self._resolve_voice(voice),
                "input": text,
                "speed": max(0.6, min(1.6, speed)),
                "response_format": response_format,
                "seed": self.seed,
                **({"language": language} if language in ("id", "en") else {}),
            }
        ).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        req = urllib.request.Request(
            f"{self.base_url}/v1/audio/speech",
            data=payload,
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30.0) as resp:
            return resp.read()

    def synthesize_wav(
        self, text: str, voice: str = "", speed: float = 1.0, language: Optional[str] = None
    ) -> bytes:
        return self._request_audio(text, voice, speed, "wav", language=language)

    def synthesize_pcm_stream(
        self, text: str, voice: str = "", speed: float = 1.0, language: Optional[str] = None
    ) -> tuple[int, Iterator[bytes]]:
        import json
        import urllib.request

        payload = json.dumps(
            {
                "model": self.model,
                "voice": self._resolve_voice(voice),
                "input": text,
                "speed": max(0.6, min(1.6, speed)),
                "response_format": "pcm",
                "stream_format": "audio",
                "seed": self.seed,
                **({"language": language} if language in ("id", "en") else {}),
            }
        ).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        req = urllib.request.Request(
            f"{self.base_url}/v1/audio/speech",
            data=payload,
            headers=headers,
            method="POST",
        )
        sample_rate = int(os.environ.get("NIKA_VOICESTUDIO_SAMPLE_RATE", "24000"))
        resp = urllib.request.urlopen(req, timeout=45.0)
        first_chunk = resp.read(4096)
        if not first_chunk:
            resp.close()
            raise RuntimeError("VoiceStudio returned empty audio stream")

        def _gen() -> Iterator[bytes]:
            try:
                yield first_chunk
                while True:
                    chunk = resp.read(4096)
                    if not chunk:
                        break
                    yield chunk
                yield np.zeros(int(sample_rate * 0.18), dtype=np.int16).tobytes()
            finally:
                resp.close()

        return sample_rate, _gen()


class LocalOmniVoiceAdapter(TTSAdapter):
    """Persistent headless OmniVoice worker running directly on local GPU without VoiceStudio."""

    name = "omnivoice-local"

    def __init__(self) -> None:
        self.worker_script = Path(__file__).resolve().parent / "omnivoice_worker.py"
        self.python_exe = os.environ.get(
            "NIKA_OMNIVOICE_PYTHON",
            r"D:\VoiceStudio\project\.venv\Scripts\python.exe",
        )
        self.model_dir = os.environ.get(
            "NIKA_OMNIVOICE_MODEL_DIR",
            r"D:\VoiceStudio\models\models--k2-fsa--OmniVoice\snapshots\c5fdb5ccb189668d56333f77ba2629f4cd7535f4",
        )
        self.seed = int(os.environ.get("NIKA_OMNIVOICE_SEED", "42"))
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen[str]] = None
        self._ready = False

    def is_available(self) -> bool:
        return (
            self.worker_script.exists()
            and Path(self.python_exe).exists()
            and Path(self.model_dir).exists()
        )

    def is_ready(self) -> bool:
        return self._ready and self._proc is not None and self._proc.poll() is None

    def _ensure_worker_locked(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc

        if not self.is_available():
            raise RuntimeError("Local OmniVoice worker, Python venv, or model directory not found")

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen(
            [self.python_exe, str(self.worker_script)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=creationflags,
        )
        assert proc.stdout is not None

        while True:
            line = proc.stdout.readline()
            if not line:
                rc = proc.poll()
                raise RuntimeError(f"Local OmniVoice worker exited during startup (code={rc})")
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                payload = json.loads(line)
            except Exception:
                continue
            if payload.get("ready"):
                self._proc = proc
                self._ready = True
                return proc
            if payload.get("error"):
                proc.terminate()
                self._ready = False
                raise RuntimeError(f"Local OmniVoice worker failed: {payload['error']}")

    def load(self) -> None:
        with self._lock:
            self._ensure_worker_locked()

    def stop(self) -> None:
        with self._lock:
            self._ready = False
            proc = self._proc
            self._proc = None
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass

    def _synthesize_pcm(self, text: str, speed: float = 1.0, language: str = "id") -> tuple[int, bytes]:
        req_line = json.dumps(
            {
                "text": text,
                "language": language,
                "speed": max(0.5, min(2.0, float(speed))),
                "seed": self.seed,
            },
            ensure_ascii=False,
        ) + "\n"

        with self._lock:
            for attempt in range(2):
                proc = self._ensure_worker_locked()
                assert proc.stdin is not None and proc.stdout is not None
                try:
                    proc.stdin.write(req_line)
                    proc.stdin.flush()
                    while True:
                        line = proc.stdout.readline()
                        if not line:
                            raise EOFError("Local OmniVoice worker closed stdout")
                        line = line.strip()
                        if not line.startswith("{"):
                            continue
                        resp = json.loads(line)
                        if not resp.get("ok"):
                            raise RuntimeError(resp.get("error", "Local OmniVoice synthesis error"))
                        sr = int(resp.get("sample_rate", 24000))
                        pcm_bytes = base64.b64decode(resp["pcm_b64"])
                        return sr, pcm_bytes
                except (BrokenPipeError, EOFError, OSError) as exc:
                    self._proc = None
                    self._ready = False
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    if attempt == 1:
                        raise RuntimeError(f"Local OmniVoice worker communication failed: {exc}") from exc

        raise RuntimeError("Local OmniVoice synthesis failed")

    def synthesize_wav(
        self, text: str, voice_id: str = "", speed: float = 1.0, language: str = "id"
    ) -> bytes:
        sample_rate, pcm_bytes = self._synthesize_pcm(text, speed=speed, language=language)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(pcm_bytes)
        return buf.getvalue()

    def synthesize_pcm_stream(
        self, text: str, voice_id: str = "", speed: float = 1.0, language: str = "id"
    ) -> tuple[int, Iterator[bytes]]:
        sample_rate, pcm_bytes = self._synthesize_pcm(text, speed=speed, language=language)

        def _gen() -> Iterator[bytes]:
            # Stream in large ~1.36s chunks (65536 bytes) so Web Audio schedules fewer buffers without micro-gaps
            step = 65536
            for i in range(0, len(pcm_bytes), step):
                yield pcm_bytes[i : i + step]

        return sample_rate, _gen()


class LocalChatterboxAdapter(TTSAdapter):
    """Single-model headless Chatterbox Multilingual worker optimized for low-VRAM GPU."""

    name = "chatterbox-local"

    def __init__(self) -> None:
        self.worker_script = Path(__file__).resolve().parent / "chatterbox_worker.py"
        default_py = Path(__file__).resolve().parent / ".venv" / "Scripts" / "python.exe"
        self.python_exe = os.environ.get("NIKA_CHATTERBOX_PYTHON", str(default_py))
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen[str]] = None
        self._ready = False

    def is_available(self) -> bool:
        return self.worker_script.exists() and Path(self.python_exe).exists()

    def is_ready(self) -> bool:
        return self._ready and self._proc is not None and self._proc.poll() is None

    def _ensure_worker_locked(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        if not self.is_available():
            raise RuntimeError("Local Chatterbox worker or Python venv not found")

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen(
            [self.python_exe, str(self.worker_script)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=creationflags,
        )
        assert proc.stdout is not None
        while True:
            line = proc.stdout.readline()
            if not line:
                rc = proc.poll()
                raise RuntimeError(f"Local Chatterbox worker exited during startup (code={rc})")
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                payload = json.loads(line)
            except Exception:
                continue
            if payload.get("ready"):
                self._proc = proc
                self._ready = True
                return proc
            if payload.get("error"):
                proc.terminate()
                self._ready = False
                raise RuntimeError(f"Local Chatterbox worker failed: {payload['error']}")

    def load(self) -> None:
        with self._lock:
            self._ensure_worker_locked()

    def stop(self) -> None:
        with self._lock:
            self._ready = False
            proc = self._proc
            self._proc = None
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass

    def _synthesize_pcm(self, text: str, speed: float = 1.0, language: str = "id") -> tuple[int, bytes]:
        req_line = json.dumps({"text": text, "language": language, "speed": speed}, ensure_ascii=False) + "\n"
        with self._lock:
            for attempt in range(2):
                proc = self._ensure_worker_locked()
                assert proc.stdin is not None and proc.stdout is not None
                try:
                    proc.stdin.write(req_line)
                    proc.stdin.flush()
                    while True:
                        line = proc.stdout.readline()
                        if not line:
                            raise EOFError("Local Chatterbox worker closed stdout")
                        line = line.strip()
                        if not line.startswith("{"):
                            continue
                        resp = json.loads(line)
                        if not resp.get("ok"):
                            raise RuntimeError(resp.get("error", "Local Chatterbox synthesis error"))
                        return int(resp.get("sample_rate", 24000)), base64.b64decode(resp["pcm_b64"])
                except (BrokenPipeError, EOFError, OSError) as exc:
                    self._proc = None
                    self._ready = False
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    if attempt == 1:
                        raise RuntimeError(f"Local Chatterbox worker communication failed: {exc}") from exc
        raise RuntimeError("Local Chatterbox synthesis failed")

    def synthesize_wav(
        self, text: str, voice_id: str = "", speed: float = 1.0, language: str = "id"
    ) -> bytes:
        sample_rate, pcm_bytes = self._synthesize_pcm(text, speed=speed, language=language)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(pcm_bytes)
        return buf.getvalue()

    def synthesize_pcm_stream(
        self, text: str, voice_id: str = "", speed: float = 1.0, language: str = "id"
    ) -> tuple[int, Iterator[bytes]]:
        sample_rate, pcm_bytes = self._synthesize_pcm(text, speed=speed, language=language)

        def _gen() -> Iterator[bytes]:
            step = 65536
            for i in range(0, len(pcm_bytes), step):
                yield pcm_bytes[i : i + step]

        return sample_rate, _gen()


class SupertonicAdapter(TTSAdapter):
    """Lightweight ONNX CPU multilingual TTS (31 languages incl. ID/EN, 0 MB VRAM, expression tags)."""

    name = "supertonic"

    def __init__(self) -> None:
        self._tts = None
        self._styles: dict[str, object] = {}
        self._lock = threading.Lock()
        self._default_voice = os.environ.get("NIKA_SUPERTONIC_VOICE", "F1").strip() or "F1"
        self._custom_style_path = MODELS_DIR / "supertonic" / "nika_style.json"
        self._steps = int(os.environ.get("NIKA_SUPERTONIC_STEPS", "8"))
        self._available = False
        try:
            import supertonic  # noqa: F401
            self._available = True
        except Exception:
            self._available = False

    def is_available(self) -> bool:
        return self._available

    @property
    def is_ready(self) -> bool:
        return self._tts is not None

    @staticmethod
    def _map_tags_for_supertonic(text: str) -> str:
        s = re.sub(r"\[(laughs?|laughter|giggles?|chuckles?)\]", " <laugh> ", text, flags=re.IGNORECASE)
        s = re.sub(r"\[(sigh|sighs|helah\s*napas)\]", " <sigh> ", s, flags=re.IGNORECASE)
        s = re.sub(r"\[(breath|breaths|napas)\]", " <breath> ", s, flags=re.IGNORECASE)
        s = re.sub(r"\[[^\]]+\]", " ", s)
        s = re.sub(r"\s+", " ", s).strip()
        return s

    def load(self) -> None:
        if self.is_ready or not self._available:
            return
        with self._lock:
            if self._tts is not None:
                return
            os.environ.setdefault("HF_HOME", str(MODELS_DIR / ".hf_cache"))
            os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
            from supertonic import TTS

            self._tts = TTS(model="supertonic-3", auto_download=True)
            self._styles[self._default_voice] = self._tts.get_voice_style(voice_name=self._default_voice)
            if self._custom_style_path.exists():
                try:
                    self._styles["NIKA"] = self._tts.get_voice_style_from_path(str(self._custom_style_path))
                except Exception as exc:
                    print(f"[Supertonic] Failed to load custom nika_style.json: {exc}", flush=True)

    def _synthesize_pcm(self, raw_text: str, speed: float = 1.0, language: str = "id", voice_id: str = "") -> tuple[int, bytes]:
        self.load()
        assert self._tts is not None
        clean = self._map_tags_for_supertonic(raw_text)
        if not clean:
            raise ValueError("No speakable text for Supertonic")
        lang = "id" if language == "id" else "en" if language == "en" else language
        valid_voices = ("NIKA", "F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5")
        vname = voice_id if voice_id in valid_voices else self._default_voice
        if vname == "NIKA" and "NIKA" not in self._styles and not self._custom_style_path.exists():
            vname = self._default_voice
        req_speed = max(0.7, min(1.5, float(speed)))
        # Keep Supertonic's duration predictor in its safe articulation range so short words are never skipped
        model_speed = max(0.85, min(1.12, req_speed))
        extra_speed = max(0.82, min(1.28, req_speed / model_speed))
        steps = max(4, min(16, self._steps + (2 if req_speed > 1.05 else 0)))
        with self._lock:
            style = self._styles.get(vname)
            if style is None:
                if vname == "NIKA" and self._custom_style_path.exists():
                    style = self._tts.get_voice_style_from_path(str(self._custom_style_path))
                else:
                    style = self._tts.get_voice_style(voice_name=vname)
                self._styles[vname] = style
            wav, _dur = self._tts.synthesize(
                text=clean,
                voice_style=style,
                lang=lang,
                total_steps=steps,
                speed=model_speed,
                silence_duration=0.14,
            )
        sr = int(getattr(self._tts, "sample_rate", 44100))
        arr = np.asarray(wav, dtype=np.float32).squeeze()
        if arr.ndim > 1:
            arr = arr.mean(axis=0)
        if abs(extra_speed - 1.0) > 0.01 and arr.size > 16:
            new_len = max(16, int(round(arr.size / extra_speed)))
            arr = np.interp(
                np.linspace(0, arr.size - 1, new_len, dtype=np.float32),
                np.arange(arr.size, dtype=np.float32),
                arr,
            ).astype(np.float32)
        peak = float(np.max(np.abs(arr))) if arr.size else 0.0
        if peak > 0.98:
            arr = arr / peak * 0.98
        pcm16 = (np.clip(arr, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()
        return sr, pcm16

    def synthesize_wav(self, text: str, voice_id: str = "", speed: float = 1.0, language: str = "id") -> bytes:
        sr, pcm_bytes = self._synthesize_pcm(text, speed=speed, language=language, voice_id=voice_id)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            wf.writeframes(pcm_bytes)
        return buf.getvalue()

    def synthesize_pcm_stream(self, text: str, voice_id: str = "", speed: float = 1.0, language: str = "id") -> tuple[int, Iterator[bytes]]:
        sr, pcm_bytes = self._synthesize_pcm(text, speed=speed, language=language, voice_id=voice_id)

        def _gen() -> Iterator[bytes]:
            step = 65536
            for i in range(0, len(pcm_bytes), step):
                yield pcm_bytes[i : i + step]

        return sr, _gen()


class LocalF5TTSAdapter(TTSAdapter):
    """Opt-in headless F5-TTS Indo V2 worker (zero-shot Nika clone, on-demand)."""

    name = "f5tts-local"

    def __init__(self) -> None:
        self.worker_script = Path(__file__).resolve().parent / "f5tts_worker.py"
        default_py = Path(__file__).resolve().parent / ".venv" / "Scripts" / "python.exe"
        self.python_exe = os.environ.get("NIKA_F5TTS_PYTHON", str(default_py))
        self.model_dir = MODELS_DIR / "f5-tts-indo-v2"
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen[str]] = None
        self._ready = False

    def is_available(self) -> bool:
        return (
            self.worker_script.exists()
            and Path(self.python_exe).exists()
            and self.model_dir.exists()
            and any(self.model_dir.rglob("*.pt"))
        )

    def is_ready(self) -> bool:
        return self._ready and self._proc is not None and self._proc.poll() is None

    def _ensure_worker_locked(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        if not self.is_available():
            raise RuntimeError("Local F5-TTS worker, venv, or model checkpoint not found")
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen(
            [self.python_exe, str(self.worker_script)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=creationflags,
        )
        assert proc.stdout is not None
        while True:
            line = proc.stdout.readline()
            if not line:
                rc = proc.poll()
                raise RuntimeError(f"Local F5-TTS worker exited during startup (code={rc})")
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                payload = json.loads(line)
            except Exception:
                continue
            if payload.get("ready"):
                self._proc = proc
                self._ready = True
                return proc
            if payload.get("error"):
                proc.terminate()
                self._ready = False
                raise RuntimeError(f"Local F5-TTS worker failed: {payload['error']}")

    def stop(self) -> None:
        with self._lock:
            self._ready = False
            proc = self._proc
            self._proc = None
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass

    def _synthesize_pcm(self, text: str, speed: float = 1.0) -> tuple[int, bytes]:
        req_line = json.dumps({"text": text, "speed": max(0.7, min(1.4, float(speed)))}, ensure_ascii=False) + "\n"
        with self._lock:
            for attempt in range(2):
                proc = self._ensure_worker_locked()
                assert proc.stdin is not None and proc.stdout is not None
                try:
                    proc.stdin.write(req_line)
                    proc.stdin.flush()
                    while True:
                        line = proc.stdout.readline()
                        if not line:
                            raise EOFError("Local F5-TTS worker closed stdout")
                        line = line.strip()
                        if not line.startswith("{"):
                            continue
                        resp = json.loads(line)
                        if not resp.get("ok"):
                            raise RuntimeError(resp.get("error", "Local F5-TTS synthesis error"))
                        return int(resp.get("sample_rate", 24000)), base64.b64decode(resp["pcm_b64"])
                except (BrokenPipeError, EOFError, OSError) as exc:
                    self._proc = None
                    self._ready = False
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    if attempt == 1:
                        raise RuntimeError(f"Local F5-TTS worker communication failed: {exc}") from exc
        raise RuntimeError("Local F5-TTS synthesis failed")

    def synthesize_wav(self, text: str, voice_id: str = "", speed: float = 1.0) -> bytes:
        sr, pcm_bytes = self._synthesize_pcm(text, speed=speed)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            wf.writeframes(pcm_bytes)
        return buf.getvalue()

    def synthesize_pcm_stream(self, text: str, voice_id: str = "", speed: float = 1.0) -> tuple[int, Iterator[bytes]]:
        sr, pcm_bytes = self._synthesize_pcm(text, speed=speed)

        def _gen() -> Iterator[bytes]:
            step = 65536
            for i in range(0, len(pcm_bytes), step):
                yield pcm_bytes[i : i + step]

        return sr, _gen()


class TTSManager:
    """Manages local TTS adapters with automatic language-aware routing."""

    def __init__(self, device: str = "cpu") -> None:
        use_cuda = device == "cuda"
        self.supertonic = SupertonicAdapter()
        self.f5tts_local = LocalF5TTSAdapter()
        self.chatterbox_local = LocalChatterboxAdapter()
        self.omnivoice_local = LocalOmniVoiceAdapter()
        self.voicestudio = VoiceStudioAdapter()
        self.edge = EdgeTTSAdapter()
        self.pocket = PocketTTSAdapter(device=device)
        self.piper = PiperTTSAdapter(use_cuda=use_cuda)
        self.kokoro = KokoroTTSAdapter()

    def active_engines(self) -> list[str]:
        engines: list[str] = []
        if self.supertonic.is_available():
            engines.append("supertonic")
        if self.f5tts_local.is_available():
            engines.append("f5tts-local")
        if self.chatterbox_local.is_available():
            engines.append("chatterbox-local")
        if self.voicestudio.is_available():
            engines.append("voicestudio")
        if self.edge.is_available():
            engines.append("edge")
        if self.pocket.is_available():
            engines.append("pocket")
        if self.piper.is_available():
            engines.append("piper")
        if self.kokoro.is_available():
            engines.append("kokoro")
        return engines

    def synthesize(
        self,
        text: str,
        engine: str = "auto",
        voice_id: str = "id_ID-news_tts-medium",
        voice_en: str = "af_heart",
        speed: float = 1.0,
        language_hint: Optional[str] = None,
    ) -> tuple[bytes, str]:
        raw_for_tags = text
        text = clean_text_for_tts(text)
        if not text:
            raise ValueError("No speakable text after sanitization")
        lang = language_hint if language_hint in ("id", "en") else detect_text_language(text)

        if engine == "supertonic" and self.supertonic.is_available():
            try:
                return self.supertonic.synthesize_wav(raw_for_tags, voice_id, speed, language=lang), "supertonic"
            except Exception as exc:
                print(f"[TTSManager] Supertonic failed ({exc}), falling back.", flush=True)

        if engine == "f5tts-local" and self.f5tts_local.is_available():
            try:
                return self.f5tts_local.synthesize_wav(text, voice_id, speed), "f5tts-local"
            except Exception as exc:
                print(f"[TTSManager] Local F5-TTS failed ({exc}), falling back.", flush=True)

        # Legacy saved config "omnivoice-local" now routes directly to lighter Chatterbox worker
        if engine in ("chatterbox-local", "omnivoice-local"):
            try:
                return self.chatterbox_local.synthesize_wav(text, "", speed, language=lang), "chatterbox-local"
            except Exception as exc:
                print(f"[TTSManager] Local Chatterbox failed ({exc}), falling back.", flush=True)

        if engine == "voicestudio":
            try:
                return self.voicestudio.synthesize_wav(text, "", speed, language=lang), "voicestudio"
            except Exception as exc:
                print(f"[TTSManager] VoiceStudio failed ({exc}), falling back.", flush=True)

        if engine == "edge" and self.edge.is_available():
            edge_voice = "id-ID-GadisNeural" if lang == "id" else "en-US-AriaNeural"
            return self.edge.synthesize_wav(text, edge_voice, speed), "edge"

        if engine == "pocket" and self.pocket.is_available():
            return self.pocket.synthesize_wav(text, voice_id, speed), "pocket"

        if engine == "kokoro" and self.kokoro.is_available():
            return self.kokoro.synthesize_wav(text, voice_en, speed), "kokoro"

        if engine == "piper" and self.piper.is_available():
            chosen_voice = voice_id if lang == "id" else "en_US-lessac-medium"
            return self.piper.synthesize_wav(text, chosen_voice, speed), "piper"

        # Auto routing: Local Chatterbox (once warmed up) -> VoiceStudio headless -> Pocket Nika Clone -> Piper -> Kokoro
        if self.chatterbox_local.is_ready():
            try:
                return self.chatterbox_local.synthesize_wav(text, "", speed, language=lang), "chatterbox-local"
            except Exception as exc:
                print(f"[TTSManager] Auto Local Chatterbox failed ({exc}), falling back.", flush=True)

        if self.voicestudio.is_available():
            try:
                return self.voicestudio.synthesize_wav(text, "", speed, language=lang), "voicestudio"
            except Exception:
                pass

        if lang == "id" and self.pocket.is_available():
            return self.pocket.synthesize_wav(text, voice_id, speed), "pocket"

        if lang == "id" and self.piper.is_available():
            return self.piper.synthesize_wav(text, voice_id, speed), "piper"

        if self.kokoro.is_available():
            return self.kokoro.synthesize_wav(text, voice_en, speed), "kokoro"

        if self.piper.is_available():
            chosen_voice = voice_id if lang == "id" else "en_US-lessac-medium"
            return self.piper.synthesize_wav(text, chosen_voice, speed), "piper"

        raise RuntimeError("No local TTS engine is available")

    def synthesize_stream(
        self,
        text: str,
        engine: str = "auto",
        voice_id: str = "id_ID-news_tts-medium",
        voice_en: str = "af_heart",
        speed: float = 1.0,
        language_hint: Optional[str] = None,
    ) -> tuple[int, str, Iterator[bytes]]:
        raw_text = text
        omni_text = clean_text_for_tts(raw_text, keep_omnivoice_tags=True)
        text = clean_text_for_tts(raw_text)
        if not text:
            raise ValueError("No speakable text after sanitization")
        lang = language_hint if language_hint in ("id", "en") else detect_text_language(text)

        if engine == "supertonic" and self.supertonic.is_available():
            try:
                sr, gen = self.supertonic.synthesize_pcm_stream(raw_text, voice_id, speed, language=lang)
                return sr, "supertonic", gen
            except Exception as exc:
                print(f"[TTSManager] Supertonic stream failed ({exc}), falling back.", flush=True)

        if engine == "f5tts-local" and self.f5tts_local.is_available():
            try:
                sr, gen = self.f5tts_local.synthesize_pcm_stream(text, voice_id, speed)
                return sr, "f5tts-local", gen
            except Exception as exc:
                print(f"[TTSManager] Local F5-TTS stream failed ({exc}), falling back.", flush=True)

        if engine in ("chatterbox-local", "omnivoice-local"):
            try:
                sr, gen = self.chatterbox_local.synthesize_pcm_stream(raw_text, "", speed, language=lang)
                return sr, "chatterbox-local", gen
            except Exception as exc:
                print(f"[TTSManager] Local Chatterbox stream failed ({exc}), falling back.", flush=True)

        if engine == "voicestudio":
            try:
                sr, gen = self.voicestudio.synthesize_pcm_stream(text, "", speed, language=lang)
                return sr, "voicestudio", gen
            except Exception as exc:
                print(f"[TTSManager] VoiceStudio stream failed ({exc}), falling back.", flush=True)

        if engine == "edge" and self.edge.is_available():
            edge_voice = "id-ID-GadisNeural" if lang == "id" else "en-US-AriaNeural"
            sr, gen = self.edge.synthesize_pcm_stream(text, edge_voice, speed)
            return sr, "edge", gen

        if engine == "pocket" and self.pocket.is_available():
            sr, gen = self.pocket.synthesize_pcm_stream(text, voice_id, speed)
            return sr, "pocket", gen

        if engine == "kokoro" and self.kokoro.is_available():
            sr, gen = self.kokoro.synthesize_pcm_stream(text, voice_en, speed)
            return sr, "kokoro", gen

        if engine == "piper" and self.piper.is_available():
            chosen_voice = voice_id if lang == "id" else "en_US-lessac-medium"
            sr, gen = self.piper.synthesize_pcm_stream(text, chosen_voice, speed)
            return sr, "piper", gen

        if self.chatterbox_local.is_ready():
            try:
                sr, gen = self.chatterbox_local.synthesize_pcm_stream(raw_text, "", speed, language=lang)
                return sr, "chatterbox-local", gen
            except Exception as exc:
                print(f"[TTSManager] Auto Local Chatterbox stream failed ({exc}), falling back.", flush=True)

        if self.voicestudio.is_available():
            try:
                sr, gen = self.voicestudio.synthesize_pcm_stream(text, "", speed, language=lang)
                return sr, "voicestudio", gen
            except Exception:
                pass

        if lang == "id" and self.pocket.is_available():
            sr, gen = self.pocket.synthesize_pcm_stream(text, voice_id, speed)
            return sr, "pocket", gen

        if lang == "id" and self.piper.is_available():
            sr, gen = self.piper.synthesize_pcm_stream(text, voice_id, speed)
            return sr, "piper", gen

        if self.kokoro.is_available():
            sr, gen = self.kokoro.synthesize_pcm_stream(text, voice_en, speed)
            return sr, "kokoro", gen

        if self.piper.is_available():
            chosen_voice = voice_id if lang == "id" else "en_US-lessac-medium"
            sr, gen = self.piper.synthesize_pcm_stream(text, chosen_voice, speed)
            return sr, "piper", gen

        raise RuntimeError("No local TTS engine is available")
