"""Low-latency Pipecat pipeline server for Nika-AI / K.A.I.

Connects any OpenAI-compatible LLM (9Router / Ollama / Groq / OpenAI) directly
to in-process local TTS (`TTSManager.synthesize_stream`: Pocket / Supertonic 3 /
F5-TTS / etc.) with aggressive clause-level chunking and barge-in cancellation.

Usage:
  voice-engine\\.venv\\Scripts\\python.exe voice-engine\\pipecat_server.py

Env vars:
  PIPECAT_PORT        (default: 3960)
  LLM_BASE_URL        (default: http://127.0.0.1:20128/v1)
  LLM_API_KEY         (default: sk-local)
  LLM_MODEL           (default: default)
  NIKA_TTS_ENGINE     (default: pocket)
  NIKA_TTS_VOICE_ID   (default: NIKA)
  NIKA_SYSTEM_PROMPT  (optional Indonesian host persona)
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import struct
import sys
from pathlib import Path
from typing import Any, AsyncGenerator, Optional

# Ensure sibling modules in voice-engine/ are importable
ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from loguru import logger
import uvicorn

from pipecat.frames.frames import Frame, LLMContextFrame, LLMFullResponseEndFrame, TextFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineParams, PipelineTask
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.openai.llm import OpenAILLMService
from pipecat.services.tts_service import TTSService

from tts_engine import TTSManager

PORT = int(os.environ.get("PIPECAT_PORT", "3960"))
DEFAULT_BASE_URL = os.environ.get("LLM_BASE_URL", "http://127.0.0.1:20128/v1")
DEFAULT_API_KEY = os.environ.get("LLM_API_KEY", "sk-local")
DEFAULT_MODEL = os.environ.get("LLM_MODEL", "default")
DEFAULT_TTS_ENGINE = os.environ.get("NIKA_TTS_ENGINE", "pocket")
DEFAULT_VOICE_ID = os.environ.get("NIKA_TTS_VOICE_ID", "NIKA")
DEFAULT_SYSTEM_PROMPT = os.environ.get(
    "NIKA_SYSTEM_PROMPT",
    "Kamu adalah host AI live TikTok Bahasa Indonesia yang seru, akrab, dan witty. "
    "Jawab singkat, padat, maksimal 1-2 kalimat pendek (12-18 kata).",
)

CLAUSE_SPLIT_RE = re.compile(r"^([\s\S]+?(?:[.!?]+|[,;:])\s+)")


def pcm16_to_wav_b64(pcm: bytes, sample_rate: int, num_channels: int = 1) -> str:
    """Wrap raw 16-bit PCM bytes into a playable base64 RIFF/WAVE payload."""
    byte_rate = sample_rate * num_channels * 2
    block_align = num_channels * 2
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + len(pcm),
        b"WAVE",
        b"fmt ",
        16,
        1,
        num_channels,
        sample_rate,
        byte_rate,
        block_align,
        16,
        b"data",
        len(pcm),
    )
    return base64.b64encode(header + pcm).decode("ascii")


class LocalInProcessTTSService(TTSService):
    """Pipecat TTSService backed directly by Nika's in-process TTSManager."""

    def __init__(
        self,
        tts_manager: TTSManager,
        ws_send,
        engine: str = DEFAULT_TTS_ENGINE,
        voice_id: str = DEFAULT_VOICE_ID,
        speed: float = 1.0,
        **kwargs: Any,
    ) -> None:
        super().__init__(**kwargs)
        self._tts = tts_manager
        self._ws_send = ws_send
        self._engine = engine
        self._voice_id = voice_id
        self._speed = speed
        self._clause_buf = ""

    async def _speak_clause(self, text: str) -> None:
        clean = text.strip()
        if not clean:
            return
        loop = asyncio.get_running_loop()

        def _run_stream() -> list[tuple[int, bytes]]:
            sr, _used_engine, gen = self._tts.synthesize_stream(
                clean,
                engine=self._engine,
                voice_id=self._voice_id,
                speed=self._speed,
            )
            chunks: list[tuple[int, bytes]] = []
            acc = bytearray()
            # Flush ~0.40s PCM batches for near-Gemini-Live first-audio latency
            target_bytes = int(sr * 2 * 0.40)
            for pcm in gen:
                if not pcm:
                    continue
                acc.extend(pcm)
                if len(acc) >= target_bytes:
                    chunks.append((sr, bytes(acc)))
                    acc.clear()
            if acc:
                chunks.append((sr, bytes(acc)))
            return chunks

        try:
            batches = await loop.run_in_executor(None, _run_stream)
            for sr, pcm in batches:
                await self._ws_send(
                    {
                        "type": "chat-stream",
                        "event": "audio",
                        "audioBase64": pcm16_to_wav_b64(pcm, sr),
                        "text": clean,
                        "sampleRate": sr,
                    }
                )
        except Exception as exc:
            logger.warning(f"[PipecatTTS] Synth error: {exc}")

    async def run_tts(self, text: str) -> AsyncGenerator[Frame, None]:
        await self._speak_clause(text)
        if False:
            yield TextFrame("")


class ClauseTokenStreamer(FrameProcessor):
    """Forwards LLM text tokens immediately to the overlay AND flushes short clauses."""

    def __init__(self, ws_send, tts_svc: LocalInProcessTTSService) -> None:
        super().__init__()
        self._ws_send = ws_send
        self._tts = tts_svc
        self._buf = ""

    async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
        await super().process_frame(frame, direction)
        if isinstance(frame, TextFrame) and frame.text:
            delta = frame.text
            self._buf += delta
            await self._ws_send({"type": "chat-stream", "event": "token", "delta": delta})
            m = CLAUSE_SPLIT_RE.match(self._buf)
            if m and len(m.group(1).split()) >= 4:
                clause = m.group(1)
                self._buf = self._buf[len(clause) :]
                await self._tts._speak_clause(clause)
        elif isinstance(frame, LLMFullResponseEndFrame):
            rem = self._buf.strip()
            self._buf = ""
            if rem:
                await self._tts._speak_clause(rem)
            await self._ws_send({"type": "chat-stream", "event": "done"})
        await self.push_frame(frame, direction)


app = FastAPI(title="Nika Pipecat Low-Latency Router")
tts_manager = TTSManager()


@app.get("/health")
async def health() -> JSONResponse:
    return JSONResponse(
        {
            "ok": True,
            "engine": DEFAULT_TTS_ENGINE,
            "llmBaseUrl": DEFAULT_BASE_URL,
            "llmModel": DEFAULT_MODEL,
        }
    )


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    logger.info("[Pipecat] Client connected")

    async def send_json(payload: dict[str, Any]) -> None:
        await ws.send_text(json.dumps(payload, ensure_ascii=False))

    active_task: Optional[PipelineTask] = None
    active_runner: Optional[asyncio.Task] = None

    try:
        while True:
            raw = await ws.receive_text()
            msg = json.loads(raw)
            if msg.get("type") == "abort":
                if active_task is not None:
                    await active_task.cancel()
                continue

            user_text = str(msg.get("text") or "").strip()
            if not user_text:
                continue

            base_url = str(msg.get("baseUrl") or DEFAULT_BASE_URL).strip()
            api_key = str(msg.get("apiKey") or DEFAULT_API_KEY).strip()
            model = str(msg.get("model") or DEFAULT_MODEL).strip()
            system_prompt = str(msg.get("systemPrompt") or DEFAULT_SYSTEM_PROMPT).strip()
            tts_engine = str(msg.get("ttsEngine") or DEFAULT_TTS_ENGINE).strip()
            voice_id = str(msg.get("voiceId") or DEFAULT_VOICE_ID).strip()

            # Barge-in: cancel previous turn if still running
            if active_task is not None:
                await active_task.cancel()

            llm = OpenAILLMService(api_key=api_key, model=model, base_url=base_url)
            tts_svc = LocalInProcessTTSService(
                tts_manager=tts_manager,
                ws_send=send_json,
                engine=tts_engine,
                voice_id=voice_id,
            )
            streamer = ClauseTokenStreamer(send_json, tts_svc)

            context = LLMContext(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_text},
                ]
            )
            aggregator = LLMContextAggregatorPair(context)
            pipeline = Pipeline([aggregator.user(), llm, streamer])
            active_task = PipelineTask(pipeline, params=PipelineParams(allow_interruptions=True))
            runner = PipelineRunner(handle_sigint=False)

            await send_json({"type": "chat-stream", "event": "start"})
            active_runner = asyncio.create_task(runner.run(active_task))
            await active_task.queue_frames([LLMContextFrame(context)])
            if active_runner:
                await active_runner
    except WebSocketDisconnect:
        logger.info("[Pipecat] Client disconnected")
    finally:
        if active_task is not None:
            try:
                await active_task.cancel()
            except Exception:
                pass


if __name__ == "__main__":
    logger.info(f"[Pipecat] Starting low-latency server on ws://127.0.0.1:{PORT}/ws")
    uvicorn.run(app, host="127.0.0.1", port=PORT)
