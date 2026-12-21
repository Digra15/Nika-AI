from __future__ import annotations

import asyncio
import json
import os
import sys
import time

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse
import numpy as np
from pydantic import BaseModel

from stt_engine import FasterWhisperSTTEngine, SherpaStreamingSTTEngine
from tts_engine import TTSManager
from vad_engine import SileroVADEngine
from voice_analyzer import VoiceAnalyzer

def _resolve_compute_device() -> tuple[str, str, bool]:
    requested = os.getenv("NIKA_STT_DEVICE", "auto").strip().lower()
    cuda_available = False
    try:
        import torch
        cuda_available = bool(torch.cuda.is_available())
    except Exception:
        cuda_available = False
    if not cuda_available:
        try:
            import ctranslate2
            cuda_available = ctranslate2.get_cuda_device_count() > 0
        except Exception:
            pass

    if requested == "cpu":
        return "cpu", "int8", cuda_available
    if requested == "cuda":
        if cuda_available:
            return "cuda", "float16", True
        print("[voice-sidecar] CUDA requested but unavailable, falling back to CPU.", flush=True)
        return "cpu", "int8", False
    # auto
    if cuda_available:
        return "cuda", "float16", True
    return "cpu", "int8", False


_COMPUTE_DEVICE, _COMPUTE_TYPE, _CUDA_AVAILABLE = _resolve_compute_device()
print(f"[voice-sidecar] Compute device: {_COMPUTE_DEVICE} ({_COMPUTE_TYPE}), cuda_available={_CUDA_AVAILABLE}", flush=True)

vad_engine = SileroVADEngine(
    threshold=float(os.getenv("NIKA_VAD_THRESHOLD", "0.5")),
    min_silence_ms=int(os.getenv("NIKA_VAD_MIN_SILENCE_MS", "550")),
)
sherpa_stt = SherpaStreamingSTTEngine(
    language=os.getenv("NIKA_STT_LANGUAGE", "auto"),
)
whisper_fallback = FasterWhisperSTTEngine(
    model_name="small",
    device=_COMPUTE_DEVICE,
    compute_type=_COMPUTE_TYPE,
    language=os.getenv("NIKA_STT_LANGUAGE", "auto"),
)
stt_engine = sherpa_stt if sherpa_stt.is_available_on_disk() else whisper_fallback
tts_manager = TTSManager(device=_COMPUTE_DEVICE)
voice_analyzer = VoiceAnalyzer()
_last_spoken_text = ""


def _register_tts_wav_voiceprint(wav_bytes: bytes) -> None:
    """Decode WAV header minimally and learn Nika's own TTS voiceprint."""
    try:
        import io
        import wave

        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            sr = wf.getframerate()
            channels = wf.getnchannels()
            raw = wf.readframes(min(wf.getnframes(), sr * 4))
        pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        if channels > 1:
            pcm = pcm.reshape(-1, channels).mean(axis=1)
        if sr != 16000 and pcm.size > 0:
            new_len = int(pcm.size * 16000 / sr)
            if new_len > 0:
                idx = np.linspace(0, pcm.size - 1, new_len)
                pcm = np.interp(idx, np.arange(pcm.size), pcm).astype(np.float32)
        voice_analyzer.register_self_voice(pcm, 16000)
    except Exception:
        pass


def _register_tts_pcm_voiceprint(pcm_bytes: bytes, sr: int) -> None:
    """Learn Nika's own TTS voiceprint from raw 16-bit mono PCM bytes."""
    try:
        if not pcm_bytes:
            return
        pcm = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        if sr != 16000 and pcm.size > 0:
            new_len = int(pcm.size * 16000 / sr)
            if new_len > 0:
                idx = np.linspace(0, pcm.size - 1, new_len)
                pcm = np.interp(idx, np.arange(pcm.size), pcm).astype(np.float32)
        if pcm.size > 0:
            voice_analyzer.register_self_voice(pcm, 16000)
    except Exception:
        pass


async def _load_models():
    # Start Local Chatterbox (single-model multilingual GPU CUDA) warmup immediately at startup
    if tts_manager.chatterbox_local.is_available():
        async def _warm_chatterbox():
            try:
                print("[voice-sidecar] Loading Local Chatterbox (GPU CUDA)...", flush=True)
                await asyncio.to_thread(tts_manager.chatterbox_local.load)
                print("[voice-sidecar] Local Chatterbox ready", flush=True)
            except Exception as exc:
                print(f"[voice-sidecar] Failed to load Local Chatterbox: {exc}", flush=True)

        asyncio.create_task(_warm_chatterbox())

    # Start Local OmniVoice (GPU CUDA) warmup immediately at startup without blocking VAD/STT/Pocket
    if tts_manager.omnivoice_local.is_available():
        async def _warm_omnivoice():
            try:
                print("[voice-sidecar] Loading Local OmniVoice (GPU CUDA)...", flush=True)
                await asyncio.to_thread(tts_manager.omnivoice_local.load)
                print("[voice-sidecar] Local OmniVoice ready", flush=True)
            except Exception as exc:
                print(f"[voice-sidecar] Failed to load Local OmniVoice: {exc}", flush=True)

        asyncio.create_task(_warm_omnivoice())

    async def load_vad():
        try:
            print("[voice-sidecar] Loading Silero VAD...", flush=True)
            await asyncio.to_thread(vad_engine.load)
            print("[voice-sidecar] Silero VAD ready", flush=True)
        except Exception as exc:
            print(f"[voice-sidecar] Failed to load Silero VAD: {exc}", flush=True)

    async def load_primary_stt():
        try:
            print(f"[voice-sidecar] Loading STT model '{stt_engine.model_name}'...", flush=True)
            await asyncio.to_thread(stt_engine.load)
            print(f"[voice-sidecar] STT model '{stt_engine.model_name}' ready", flush=True)
        except Exception as exc:
            print(f"[voice-sidecar] Failed to load STT model '{stt_engine.model_name}': {exc}", flush=True)

    async def load_tts():
        if tts_manager.pocket.is_available():
            try:
                print("[voice-sidecar] Loading Pocket TTS (Nika voice clone)...", flush=True)
                await asyncio.to_thread(tts_manager.pocket.load)
                print("[voice-sidecar] Pocket TTS ready", flush=True)
            except Exception as exc:
                print(f"[voice-sidecar] Failed to load Pocket TTS: {exc}", flush=True)

    # Defer Whisper fallback loading concurrently in background
    if stt_engine is sherpa_stt and os.getenv("NIKA_LOAD_WHISPER_FALLBACK", "1") != "0":
        async def _warm_whisper_fallback():
            try:
                await asyncio.to_thread(whisper_fallback.load)
                print("[voice-sidecar] Whisper fallback ready", flush=True)
            except Exception as exc:
                print(f"[voice-sidecar] Failed to load Whisper fallback: {exc}", flush=True)

        asyncio.create_task(_warm_whisper_fallback())

    # Load Silero VAD, primary Sherpa STT, and fast Pocket TTS fallback in parallel
    await asyncio.gather(load_vad(), load_primary_stt(), load_tts())


@asynccontextmanager
async def lifespan(_app: FastAPI):
    asyncio.create_task(_load_models())
    try:
        yield
    finally:
        tts_manager.chatterbox_local.stop()
        tts_manager.omnivoice_local.stop()


app = FastAPI(title="NIKA Local Voice Engine", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Sample-Rate", "X-Nika-TTS-Engine"],
)


class SynthesizeRequest(BaseModel):
    text: str
    engine: str = "auto"
    voice_id: str = "id_ID-news_tts-medium"
    voice_en: str = "af_heart"
    speed: float = 1.0
    language: Optional[str] = None


class ConfigRequest(BaseModel):
    vad_threshold: Optional[float] = None
    vad_min_silence_ms: Optional[int] = None
    stt_language: Optional[str] = None
    stt_model: Optional[str] = None


@app.get("/health")
async def health():
    engines = tts_manager.active_engines()
    return {
        "vadReady": vad_engine.is_ready,
        "sttReady": stt_engine.is_ready,
        "ttsReady": len(engines) > 0,
        "activeTtsEngines": engines,
        "computeDevice": _COMPUTE_DEVICE,
        "cudaAvailable": _CUDA_AVAILABLE,
    }


@app.post("/config")
async def update_config(req: ConfigRequest):
    vad_engine.update_config(req.vad_threshold, req.vad_min_silence_ms)
    if req.stt_language is not None:
        stt_engine.update_config(language=req.stt_language)
    if req.stt_model is not None and req.stt_model != stt_engine.model_name:
        asyncio.create_task(asyncio.to_thread(stt_engine.update_config, None, req.stt_model))
    return {"ok": True}


@app.post("/tts/synthesize")
async def synthesize(req: SynthesizeRequest):
    global _last_spoken_text
    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text is empty")
    try:
        _last_spoken_text = text
        wav_bytes, used_engine = await asyncio.to_thread(
            tts_manager.synthesize,
            text,
            req.engine,
            req.voice_id,
            req.voice_en,
            req.speed,
            req.language,
        )
        asyncio.create_task(asyncio.to_thread(_register_tts_wav_voiceprint, wav_bytes))
        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={"X-Nika-TTS-Engine": used_engine},
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/tts/stream")
async def synthesize_stream(req: SynthesizeRequest):
    global _last_spoken_text
    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text is empty")
    try:
        _last_spoken_text = text
        sample_rate, used_engine, pcm_iter = await asyncio.to_thread(
            tts_manager.synthesize_stream,
            text,
            req.engine,
            req.voice_id,
            req.voice_en,
            req.speed,
            req.language,
        )

        def _wrapped_iter():
            sample_buf = bytearray()
            max_sample_bytes = sample_rate * 2 * 4  # up to 4s for self-voiceprint
            registered = False
            for chunk in pcm_iter:
                if not registered and chunk:
                    sample_buf.extend(chunk)
                    if len(sample_buf) >= max_sample_bytes:
                        registered = True
                        _register_tts_pcm_voiceprint(bytes(sample_buf[:max_sample_bytes]), sample_rate)
                yield chunk
            if not registered and sample_buf:
                _register_tts_pcm_voiceprint(bytes(sample_buf), sample_rate)

        return StreamingResponse(
            _wrapped_iter(),
            media_type="audio/pcm",
            headers={
                "X-Sample-Rate": str(sample_rate),
                "X-Nika-TTS-Engine": used_engine,
            },
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


class RenameSpeakerRequest(BaseModel):
    id: str
    label: str


@app.get("/speakers")
async def get_speakers():
    return {"speakers": voice_analyzer.list_speakers()}


@app.post("/speakers/rename")
async def rename_speaker(req: RenameSpeakerRequest):
    ok = voice_analyzer.rename_speaker(req.id, req.label)
    if not ok:
        raise HTTPException(status_code=404, detail="Speaker not found or invalid label")
    return {"ok": True, "speakers": voice_analyzer.list_speakers()}


@app.delete("/speakers")
async def clear_speakers():
    voice_analyzer.clear_speakers()
    return {"ok": True, "speakers": []}


@app.websocket("/ws/audio")
async def audio_stream(websocket: WebSocket):
    await websocket.accept()
    print("[voice-sidecar] WebSocket /ws/audio connected", flush=True)
    vad_engine.reset()
    last_partial_at = 0.0
    partial_task: Optional[asyncio.Task] = None
    stt_lock = asyncio.Lock()
    use_streaming_stt = isinstance(stt_engine, SherpaStreamingSTTEngine)
    sherpa_stream = stt_engine.create_stream() if use_streaming_stt else None
    last_stream_text = ""

    async def run_partial(buf):
        if stt_lock.locked():
            return
        try:
            async with stt_lock:
                tr = await asyncio.to_thread(stt_engine.transcribe, buf, True)
            if tr.text:
                await websocket.send_json(
                    {
                        "type": "partial_transcript",
                        "text": tr.text,
                        "language": tr.language,
                        "confidence": tr.confidence,
                        "isPartial": True,
                    }
                )
        except Exception:
            pass

    try:
        while True:
            message = await websocket.receive()
            if "text" in message and message["text"]:
                try:
                    cmd = json.loads(message["text"])
                    if cmd.get("type") == "config":
                        vad_engine.update_config(
                            cmd.get("vadThreshold"),
                            cmd.get("vadMinSilenceMs"),
                        )
                        if "sttLanguage" in cmd:
                            stt_engine.update_config(language=cmd["sttLanguage"])
                    elif cmd.get("type") == "reset":
                        vad_engine.reset()
                        if use_streaming_stt and sherpa_stream is not None:
                            stt_engine.reset_stream(sherpa_stream)
                            last_stream_text = ""
                    elif cmd.get("type") == "playback_state":
                        playing = bool(cmd.get("playing", False))
                        vad_engine.set_playback_active(playing)
                        if "text" in cmd and cmd.get("text"):
                            _last_spoken_text = str(cmd.get("text"))
                        if playing:
                            vad_engine.reset()
                            if use_streaming_stt and sherpa_stream is not None:
                                stt_engine.reset_stream(sherpa_stream)
                                last_stream_text = ""
                except Exception:
                    pass
                continue

            pcm_bytes = message.get("bytes")
            if not pcm_bytes:
                continue

            results = vad_engine.process_pcm16(pcm_bytes)
            now = time.monotonic()

            if use_streaming_stt:
                if sherpa_stream is None and stt_engine.is_ready:
                    sherpa_stream = stt_engine.create_stream()

                vad_speech_started = False
                vad_speech_ended = False
                ended_segment = None
                for res in results:
                    if res.event == "speech_start":
                        vad_speech_started = True
                        print(f"[voice-sidecar] VAD speech_start (prob={res.speech_prob:.2f})", flush=True)
                        await websocket.send_json({"type": "vad", "active": True, "prob": res.speech_prob})
                    elif res.event == "speech_end":
                        vad_speech_ended = True
                        ended_segment = res.audio_segment
                        if ended_segment is not None and ended_segment.size > 0:
                            seg_peak = float(np.max(np.abs(ended_segment)))
                            seg_rms = float(np.sqrt(np.mean(np.square(ended_segment))))
                            print(f"[voice-sidecar] VAD speech_end (samples={ended_segment.size}, peak={seg_peak:.4f}, rms={seg_rms:.4f})", flush=True)
                        else:
                            print("[voice-sidecar] VAD speech_end", flush=True)
                        await websocket.send_json({"type": "vad", "active": False, "prob": res.speech_prob})

                if sherpa_stream is not None:
                    if vad_speech_started and vad_engine._pre_roll:
                        pre_audio = np.concatenate(vad_engine._pre_roll)
                        stt_engine.feed_float32(sherpa_stream, pre_audio)

                    text = ""
                    is_endpoint = False
                    if vad_engine._in_speech or vad_speech_started or vad_speech_ended:
                        text, is_endpoint = stt_engine.feed_pcm16(sherpa_stream, pcm_bytes)
                        if text and text != last_stream_text:
                            last_stream_text = text
                            src_info = voice_analyzer.classify_audio_source(
                                vad_engine.get_current_buffer(),
                                spoken_text=_last_spoken_text if vad_engine.is_echo_guard_active() else "",
                                transcript=text,
                            )
                            if vad_engine.is_echo_guard_active() and src_info["source"] == "self":
                                print(f"[voice-sidecar] Suppressed self-echo partial: {text!r}", flush=True)
                                continue
                            print(f"[voice-sidecar] Sherpa partial ({src_info['source']}): {text!r}", flush=True)
                            await websocket.send_json(
                                {
                                    "type": "partial_transcript",
                                    "text": text,
                                    "language": stt_engine.language if stt_engine.language != "auto" else "id",
                                    "confidence": 0.92,
                                    "isPartial": True,
                                    "source": src_info["source"],
                                }
                            )

                    if is_endpoint or vad_speech_ended:
                        final_text = text or last_stream_text
                        if vad_speech_ended and not is_endpoint:
                            flushed = stt_engine.flush_stream(sherpa_stream)
                            if flushed:
                                final_text = flushed
                        if not final_text and vad_speech_ended and ended_segment is not None and ended_segment.size >= 8000 and whisper_fallback.is_ready:
                            async with stt_lock:
                                wres = await asyncio.to_thread(whisper_fallback.transcribe, ended_segment, False)
                            if wres.text:
                                final_text = wres.text
                                print(f"[voice-sidecar] Whisper fallback final: {final_text!r}", flush=True)
                        if final_text:
                            src_info = voice_analyzer.classify_audio_source(
                                ended_segment,
                                spoken_text=_last_spoken_text if vad_engine.is_echo_guard_active() else "",
                                transcript=final_text,
                            )
                            if src_info["source"] == "self":
                                print(f"[voice-sidecar] Ignored self-echo final ({src_info['reason']}): {final_text!r}", flush=True)
                                stt_engine.reset_stream(sherpa_stream)
                                last_stream_text = ""
                                continue
                            voice_emotion = (
                                voice_analyzer.analyze_emotion(ended_segment)
                                if ended_segment is not None
                                else {"emotion": "neutral", "energy": 0.0, "pitchHz": 0.0}
                            )
                            speaker_info = (
                                voice_analyzer.identify_speaker(ended_segment)
                                if ended_segment is not None
                                else {"id": "spk-1", "label": "Speaker 1", "confidence": 0.5, "isNew": False}
                            )
                            print(
                                f"[voice-sidecar] Sherpa final ({src_info['source']}, {speaker_info['label']}, {voice_emotion['emotion']}): {final_text!r}",
                                flush=True,
                            )
                            await websocket.send_json(
                                {
                                    "type": "final_transcript",
                                    "text": final_text,
                                    "language": stt_engine.language if stt_engine.language != "auto" else "id",
                                    "confidence": 0.95,
                                    "isPartial": False,
                                    "source": src_info["source"],
                                    "voiceEmotion": voice_emotion,
                                    "speaker": speaker_info,
                                }
                            )
                            stt_engine.reset_stream(sherpa_stream)
                            last_stream_text = ""
                        elif is_endpoint or vad_speech_ended:
                            print("[voice-sidecar] Sherpa speech_end but empty text", flush=True)
                            stt_engine.reset_stream(sherpa_stream)
                            last_stream_text = ""
                continue

            for res in results:
                if res.event == "speech_start":
                    print(f"[voice-sidecar] VAD speech_start (prob={res.speech_prob:.2f})", flush=True)
                    await websocket.send_json({"type": "vad", "active": True, "prob": res.speech_prob})
                elif res.event == "speech_end" and res.audio_segment is not None:
                    print(f"[voice-sidecar] VAD speech_end (samples={res.audio_segment.size})", flush=True)
                    if partial_task and not partial_task.done():
                        partial_task.cancel()
                    await websocket.send_json({"type": "vad", "active": False, "prob": res.speech_prob})
                    async with stt_lock:
                        tr = await asyncio.to_thread(stt_engine.transcribe, res.audio_segment, False)
                    print(f"[voice-sidecar] STT final: {tr.text!r} (lang={tr.language})", flush=True)
                    if tr.text:
                        await websocket.send_json(
                            {
                                "type": "final_transcript",
                                "text": tr.text,
                                "language": tr.language,
                                "confidence": tr.confidence,
                                "isPartial": False,
                            }
                        )
                elif (
                    res.is_speech
                    and stt_engine.model_name in ("tiny", "base", "small")
                    and (now - last_partial_at) > 1.6
                    and (partial_task is None or partial_task.done())
                ):
                    buf = vad_engine.get_current_buffer()
                    if buf is not None and buf.size >= 8000:
                        last_partial_at = now
                        partial_task = asyncio.create_task(run_partial(buf.copy()))
    except WebSocketDisconnect:
        if partial_task and not partial_task.done():
            partial_task.cancel()
        vad_engine.reset()


if __name__ == "__main__":
    import uvicorn

    host = os.getenv("NIKA_VOICE_HOST", "127.0.0.1")
    port = int(os.getenv("NIKA_VOICE_PORT", "20135"))
    uvicorn.run(app, host=host, port=port, log_level="info")
