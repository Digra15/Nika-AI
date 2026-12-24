import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { spawn, type ChildProcess } from "child_process";
import { WebSocketServer, WebSocket } from "ws";
import { GeminiLiveProvider } from "../backend/ai/providers/GeminiLiveProvider.js";
import { TikTokLiveConnectorService } from "../backend/live/TikTokLiveConnectorService.js";
import type { AIConfig } from "../shared/types/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "../..");
const DIST_DIR = path.join(PROJECT_ROOT, "dist");
const DATA_DIR = path.join(PROJECT_ROOT, "data");
const SETTINGS_FILE = path.join(DATA_DIR, "web-settings.json");
const PORT = Number(process.env.NIKA_PORT || 3950);

interface WebSettings {
  aiMode: "auto" | "gemini-live" | "pipecat";
  geminiApiKeys: string[];
  geminiKeyMode: "fallback" | "round-robin";
  geminiVoice: string;
  geminiModel: string;
  routerBaseUrl: string;
  routerApiKey: string;
  routerModel: string;
  ttsEngine: string;
  ttsVoiceId: string;
  ttsUrl: string;
  tiktokUsername: string;
  systemPrompt: string;
}

const DEFAULT_SETTINGS: WebSettings = {
  aiMode: "auto",
  geminiApiKeys: [],
  geminiKeyMode: "fallback",
  geminiVoice: "Aoede",
  geminiModel: "models/gemini-live-1",
  routerBaseUrl: "http://127.0.0.1:20128/v1",
  routerApiKey: "",
  routerModel: "",
  ttsEngine: "pocket",
  ttsVoiceId: "NIKA",
  ttsUrl: "http://127.0.0.1:8765",
  tiktokUsername: "",
  systemPrompt:
    "Kamu adalah host AI interaktif yang seru, akrab, dan witty untuk live TikTok Bahasa Indonesia. Jawab singkat, padat, maksimal 1 kalimat pendek (12-15 kata)."
};

function loadSettings(): WebSettings {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
      return { ...DEFAULT_SETTINGS, ...parsed };
    }
  } catch {
    // Use defaults if file is missing or invalid
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(next: WebSettings): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), "utf8");
}

function toAIConfig(s: WebSettings): AIConfig {
  return {
    baseUrl: s.routerBaseUrl,
    apiKey: s.routerApiKey,
    geminiApiKeys: s.geminiApiKeys,
    geminiKeyMode: s.geminiKeyMode,
    geminiVoice: s.geminiVoice,
    geminiModel: s.geminiModel,
    model: s.routerModel || s.geminiModel,
    temperature: 0.7,
    maxTokens: 256,
    reasoningEffort: "none",
    systemPrompt: s.systemPrompt
  };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".wav": "audio/wav",
  ".glb": "model/gltf-binary",
  ".vrm": "model/gltf-binary",
  ".wasm": "application/wasm"
};

let settings = loadSettings();
const gemini = new GeminiLiveProvider();
const clients = new Set<WebSocket>();
let activeAbort: AbortController | null = null;
let chatBusy = false;

function broadcast(payload: Record<string, unknown>): void {
  const msg = JSON.stringify(payload);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

async function synthesizeViaLocalTts(text: string, signal: AbortSignal): Promise<string | null> {
  const clean = text.replace(/\[[^\]]+\]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  try {
    const base = settings.ttsUrl.replace(/\/+$/, "");
    const res = await fetch(`${base}/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: clean, language: "id" }),
      signal
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 44 ? buf.toString("base64") : null;
  } catch {
    return null;
  }
}

/**
 * Fallback Mini-9Router pipeline:
 * Calls any OpenAI-compatible /chat/completions endpoint with SSE streaming,
 * cuts completed clauses/sentences on the fly, and immediately emits both
 * `token` (text) and `audio` (local TTS WAV) over the unified WebSocket.
 */
async function runRouterWithTts(
  userText: string,
  requestId: string,
  signal: AbortSignal
): Promise<string> {
  const base = settings.routerBaseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (settings.routerApiKey) headers.Authorization = `Bearer ${settings.routerApiKey}`;

  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: settings.routerModel || "default",
      stream: true,
      messages: [
        { role: "system", content: settings.systemPrompt },
        { role: "user", content: userText }
      ]
    }),
    signal
  });
  if (!res.ok || !res.body) {
    throw new Error(`Mini-9Router LLM error: HTTP ${res.status}`);
  }

  let fullText = "";
  let sentenceBuf = "";
  const decoder = new TextDecoder();
  let sseBuf = "";
  const ttsTasks: Promise<void>[] = [];

  const flushSentence = (force = false) => {
    const match = force
      ? sentenceBuf.trim()
      : sentenceBuf.match(/^([\s\S]+?[.!?]+(?:\s|$))/)?.[1]?.trim();
    if (!match) return;
    sentenceBuf = force ? "" : sentenceBuf.slice(sentenceBuf.indexOf(match) + match.length);
    const snapshotText = fullText.trim();
    const task = synthesizeViaLocalTts(match, signal).then((audioBase64) => {
      if (audioBase64) {
        broadcast({ type: "chat-stream", requestId, event: "audio", audioBase64, text: snapshotText });
      }
    });
    ttsTasks.push(task);
  };

  for await (const chunk of res.body) {
    sseBuf += decoder.decode(chunk, { stream: true });
    const lines = sseBuf.split(/\r?\n/);
    sseBuf = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const parsed = JSON.parse(data);
        const delta = parsed?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          fullText += delta;
          sentenceBuf += delta;
          broadcast({ type: "chat-stream", requestId, event: "token", delta });
          flushSentence(false);
        }
      } catch {
        // Ignore partial JSON lines
      }
    }
  }
  flushSentence(true);
  await Promise.allSettled(ttsTasks);
  return fullText.trim();
}

async function runUnifiedTurn(userText: string, requestId = `web-${Date.now()}`): Promise<void> {
  if (!userText.trim()) return;
  activeAbort?.abort();
  activeAbort = new AbortController();
  const signal = activeAbort.signal;
  chatBusy = true;

  try {
    // 1. Primary: Gemini Live native LLM + audio (multi-key Fallback / Round-Robin)
    if (settings.geminiApiKeys.length > 0 || process.env.GEMINI_API_KEY) {
      try {
        const msg = await gemini.sendMessage({
          userText,
          config: toAIConfig(settings),
          systemPrompt: settings.systemPrompt,
          signal,
          onToken: (delta) => broadcast({ type: "chat-stream", requestId, event: "token", delta }),
          onEmotion: (emotion) => broadcast({ type: "chat-stream", requestId, event: "emotion", emotion }),
          onAudio: (audioBase64, text) =>
            broadcast({ type: "chat-stream", requestId, event: "audio", audioBase64, text })
        });
        broadcast({ type: "chat-stream", requestId, event: "done", provider: "gemini-live", message: msg });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        const msg = err instanceof Error ? err.message : String(err);
        broadcast({ type: "chat-stream", requestId, event: "fallback", reason: msg });
      }
    }

    // 2. Fallback: Mini-9Router (OpenAI-compatible LLM + streaming local TTS)
    const content = await runRouterWithTts(userText, requestId, signal);
    broadcast({
      type: "chat-stream",
      requestId,
      event: "done",
      provider: "mini-9router-tts",
      message: {
        id: requestId,
        role: "assistant",
        content: content || "...",
        emotion: "neutral",
        timestamp: Date.now()
      }
    });
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    if (e.name !== "AbortError") {
      broadcast({ type: "chat-stream", requestId, event: "error", error: e.message });
    }
  } finally {
    chatBusy = false;
  }
}

const tiktokLive = new TikTokLiveConnectorService({
  callbacks: {
    onEvent: (ev) => {
      broadcast({ type: "live-event", event: ev });
      if (!chatBusy && (ev.type === "comment" || ev.type === "gift")) {
        const turn = tiktokLive.consumeNextTurnPrompt();
        if (turn?.prompt) void runUnifiedTurn(turn.prompt);
      }
    },
    onStatusChange: (status) => {
      broadcast({ type: "live-status", status });
    },
    onIdleTurn: (turn) => {
      if (!chatBusy && turn?.prompt) void runUnifiedTurn(turn.prompt);
    }
  }
});

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString("utf8");
      if (body.length > 256_000) reject(new Error("Payload too large"));
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || `127.0.0.1:${PORT}`}`);

  try {
    if (url.pathname === "/api/settings" && req.method === "GET") {
      return sendJson(res, 200, settings);
    }
    if (url.pathname === "/api/settings" && req.method === "POST") {
      const body = await readJsonBody(req);
      settings = {
        ...settings,
        ...(body.aiMode === "auto" || body.aiMode === "gemini-live" || body.aiMode === "pipecat" ? { aiMode: body.aiMode } : {}),
        ...(Array.isArray(body.geminiApiKeys) ? { geminiApiKeys: body.geminiApiKeys.map((k: unknown) => String(k).trim()).filter(Boolean) } : {}),
        ...(body.geminiKeyMode === "fallback" || body.geminiKeyMode === "round-robin" ? { geminiKeyMode: body.geminiKeyMode } : {}),
        ...(typeof body.geminiVoice === "string" && body.geminiVoice.trim() ? { geminiVoice: body.geminiVoice.trim() } : {}),
        ...(typeof body.geminiModel === "string" && body.geminiModel.trim() ? { geminiModel: body.geminiModel.trim() } : {}),
        ...(typeof body.routerBaseUrl === "string" ? { routerBaseUrl: body.routerBaseUrl.trim() } : {}),
        ...(typeof body.routerApiKey === "string" ? { routerApiKey: body.routerApiKey.trim() } : {}),
        ...(typeof body.routerModel === "string" ? { routerModel: body.routerModel.trim() } : {}),
        ...(typeof body.ttsEngine === "string" && body.ttsEngine.trim() ? { ttsEngine: body.ttsEngine.trim() } : {}),
        ...(typeof body.ttsVoiceId === "string" ? { ttsVoiceId: body.ttsVoiceId.trim() } : {}),
        ...(typeof body.ttsUrl === "string" ? { ttsUrl: body.ttsUrl.trim() } : {}),
        ...(typeof body.tiktokUsername === "string" ? { tiktokUsername: body.tiktokUsername.trim() } : {}),
        ...(typeof body.systemPrompt === "string" ? { systemPrompt: body.systemPrompt } : {})
      };
      saveSettings(settings);
      return sendJson(res, 200, settings);
    }
    if (url.pathname === "/api/models" && req.method === "POST") {
      const body = await readJsonBody(req);
      const base = String(body.baseUrl || settings.routerBaseUrl || "").replace(/\/+$/, "");
      const apiKey = String(body.apiKey ?? settings.routerApiKey ?? "").trim();
      if (!base) return sendJson(res, 400, { error: "Base URL kosong.", models: [] });
      const headers: Record<string, string> = {};
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const resp = await fetch(`${base}/models`, { headers });
      if (!resp.ok) {
        return sendJson(res, resp.status, { error: `HTTP ${resp.status}`, models: [] });
      }
      const data: any = await resp.json().catch(() => ({}));
      const list = Array.isArray(data?.data)
        ? data.data.map((m: any) => String(m?.id || "")).filter(Boolean)
        : [];
      return sendJson(res, 200, { models: list });
    }
    if (url.pathname === "/api/live/status" && req.method === "GET") {
      return sendJson(res, 200, tiktokLive.getStatus());
    }
    if (url.pathname === "/api/live/connect" && req.method === "POST") {
      const body = await readJsonBody(req);
      const username = String(body.username || settings.tiktokUsername || "").trim();
      const status = await tiktokLive.connect(username);
      settings = { ...settings, tiktokUsername: username };
      saveSettings(settings);
      return sendJson(res, 200, status);
    }
    if (url.pathname === "/api/live/disconnect" && req.method === "POST") {
      await tiktokLive.disconnect();
      return sendJson(res, 200, tiktokLive.getStatus());
    }
    if (url.pathname === "/api/chat" && req.method === "POST") {
      const body = await readJsonBody(req);
      const text = String(body.text || "").trim();
      if (!text) return sendJson(res, 400, { error: "Teks kosong." });
      const requestId = `web-${Date.now()}`;
      void runUnifiedTurn(text, requestId);
      return sendJson(res, 200, { ok: true, requestId });
    }
    if (url.pathname === "/api/abort" && req.method === "POST") {
      activeAbort?.abort();
      activeAbort = null;
      return sendJson(res, 200, { ok: true });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return sendJson(res, 500, { error: msg });
  }

  const relPath = url.pathname === "/" || url.pathname === "/overlay" ? "/index.html" : url.pathname;
  const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
  let filePath = path.join(DIST_DIR, safePath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, "index.html");
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify({ type: "live-status", status: tiktokLive.getStatus() }));
  ws.on("close", () => clients.delete(ws));
});

let pipecatProc: ChildProcess | null = null;

function startPipecatSidecar(): void {
  if (process.env.NIKA_NO_PIPECAT === "1") return;
  const venvPy = path.join(PROJECT_ROOT, "voice-engine", ".venv", "Scripts", "python.exe");
  const scriptPath = path.join(PROJECT_ROOT, "voice-engine", "pipecat_server.py");
  if (!fs.existsSync(venvPy) || !fs.existsSync(scriptPath)) {
    console.warn("[Mini-9Router Live] Pipecat script or venv not found; skipping auto-start.");
    return;
  }
  pipecatProc = spawn(venvPy, [scriptPath], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      LLM_BASE_URL: settings.routerBaseUrl,
      LLM_API_KEY: settings.routerApiKey || "sk-local",
      LLM_MODEL: settings.routerModel || "default",
      NIKA_TTS_ENGINE: settings.ttsEngine || "pocket",
      NIKA_TTS_VOICE_ID: settings.ttsVoiceId || "NIKA",
      NIKA_SYSTEM_PROMPT: settings.systemPrompt
    },
    stdio: "inherit"
  });
  pipecatProc.on("exit", (code) => {
    console.log(`[Mini-9Router Live] Pipecat exited (code ${code ?? "null"})`);
    pipecatProc = null;
  });
}

function stopPipecatSidecar(): void {
  if (pipecatProc && !pipecatProc.killed) {
    pipecatProc.kill();
    pipecatProc = null;
  }
}

process.on("SIGINT", () => {
  stopPipecatSidecar();
  process.exit(0);
});
process.on("SIGTERM", () => {
  stopPipecatSidecar();
  process.exit(0);
});
process.on("exit", stopPipecatSidecar);

server.listen(PORT, "127.0.0.1", () => {
  startPipecatSidecar();
  console.log(`[Mini-9Router Live] Ready (no Electron — single command!):`);
  console.log(`  Overlay & Settings : http://127.0.0.1:${PORT}/?overlay=1`);
  console.log(`  Unified Live WS    : ws://127.0.0.1:${PORT}/ws`);
  console.log(`  Pipecat TTS WS     : ws://127.0.0.1:3960/ws`);
});
