import WebSocket from "ws";
import type { AIConfig, ChatMessage, EmotionType } from "../../../shared/types/index.js";

const DEFAULT_GEMINI_LIVE_MODEL = "models/gemini-live-1";
const DEFAULT_GEMINI_VOICE = "Aoede";
const KEY_COOLDOWN_MS = 60_000;
const PCM_SAMPLE_RATE = 24_000;

export const GEMINI_LIVE_VOICES = [
  "Aoede",
  "Leda",
  "Kore",
  "Zephyr",
  "Puck",
  "Charon",
  "Fenrir",
  "Orus"
] as const;

export function maskApiKey(key: string): string {
  const clean = key.trim();
  if (clean.length <= 8) return "****";
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

export function normalizeGeminiKeys(keys?: string[], envKey?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw?: string) => {
    const clean = (raw ?? "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  if (Array.isArray(keys)) {
    for (const k of keys) add(k);
  }
  add(envKey);
  return out;
}

export function pcm16ToWavBase64(pcmBuffers: Buffer[], sampleRate = PCM_SAMPLE_RATE): string {
  const data = Buffer.concat(pcmBuffers);
  const header = Buffer.alloc(44);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);

  return Buffer.concat([header, data]).toString("base64");
}

function isRetryableKeyError(message: string): boolean {
  return /429|quota|resource_exhausted|rate.?limit|api.?key|permission_denied|unauthenticated|1008|1011/i.test(
    message
  );
}

export interface GeminiLiveRequest {
  userText: string;
  config: AIConfig;
  systemPrompt?: string;
  history?: ChatMessage[];
  signal?: AbortSignal;
  onToken?: (delta: string) => void;
  onEmotion?: (emotion: EmotionType) => void;
  onAudio?: (wavBase64: string, transcript: string) => void;
}

export class GeminiLiveProvider {
  private keyIndex = 0;
  private cooldownUntil = new Map<string, number>();

  private pickKey(keys: string[], now = Date.now()): { key: string; index: number } | null {
    if (keys.length === 0) return null;
    for (let i = 0; i < keys.length; i += 1) {
      const idx = (this.keyIndex + i) % keys.length;
      const candidate = keys[idx];
      const exp = this.cooldownUntil.get(candidate) ?? 0;
      if (exp <= now) {
        this.keyIndex = idx;
        return { key: candidate, index: idx };
      }
    }
    // All keys are in cooldown — try the next one round-robin anyway
    const idx = this.keyIndex % keys.length;
    this.keyIndex = (idx + 1) % keys.length;
    return { key: keys[idx], index: idx };
  }

  private markCooldown(key: string, keys: string[], now = Date.now()): void {
    this.cooldownUntil.set(key, now + KEY_COOLDOWN_MS);
    if (keys.length > 1) {
      this.keyIndex = (this.keyIndex + 1) % keys.length;
    }
  }

  async sendMessage(req: GeminiLiveRequest): Promise<ChatMessage> {
    const keys = normalizeGeminiKeys(req.config.geminiApiKeys, process.env.GEMINI_API_KEY);
    if (keys.length === 0) {
      throw new Error(
        "Gemini API Key belum diisi. Tambahkan minimal 1 API Key di Settings → AI / Gemini Live."
      );
    }

    const model = (req.config.geminiModel || DEFAULT_GEMINI_LIVE_MODEL).trim();
    const voiceName = (req.config.geminiVoice || DEFAULT_GEMINI_VOICE).trim();
    const roundRobin = req.config.geminiKeyMode === "round-robin";
    const brevityRule =
      "[ATURAN WAJIB: Jawab HANYA 1 kalimat pendek dan padat, maksimal 12-15 kata. Selesaikan kalimat sampai titik, jangan bertele-tele.]";
    const conciseSystemPrompt = `${(req.systemPrompt ?? "").trim()}\n\n${brevityRule}`.trim();
    const conciseUserText = `${brevityRule}\n${req.userText}`;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < keys.length; attempt += 1) {
      if (req.signal?.aborted) {
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      const picked = this.pickKey(keys);
      if (!picked) break;
      if (roundRobin && keys.length > 1) {
        this.keyIndex = (picked.index + 1) % keys.length;
      }

      try {
        const result = await this.runSingleTurn({
          apiKey: picked.key,
          model,
          voiceName,
          systemPrompt: conciseSystemPrompt,
          userText: conciseUserText,
          signal: req.signal,
          onToken: req.onToken,
          onAudio: req.onAudio
        });
        req.onEmotion?.("neutral");
        return result;
      } catch (err) {
        const errorObj = err instanceof Error ? err : new Error(String(err));
        if (errorObj.name === "AbortError") throw errorObj;
        lastError = errorObj;
        if (attempt < keys.length - 1 && isRetryableKeyError(errorObj.message)) {
          this.markCooldown(picked.key, keys);
          continue;
        }
        if (isRetryableKeyError(errorObj.message)) {
          this.markCooldown(picked.key, keys);
        }
        throw errorObj;
      }
    }

    throw lastError ?? new Error("Semua Gemini API Key gagal atau terkena limit.");
  }

  private runSingleTurn(params: {
    apiKey: string;
    model: string;
    voiceName: string;
    systemPrompt?: string;
    userText: string;
    signal?: AbortSignal;
    onToken?: (delta: string) => void;
    onAudio?: (wavBase64: string, transcript: string) => void;
  }): Promise<ChatMessage> {
    const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(
      params.apiKey
    )}`;

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const pcmChunks: Buffer[] = [];
      let pcmBytes = 0;
      const STREAM_CHUNK_BYTES = 21_600; // ~0.45s @ 24kHz mono 16-bit PCM
      let transcript = "";
      let settled = false;
      let setupDone = false;

      const flushAudioChunk = () => {
        if (pcmChunks.length === 0) return;
        const batch = pcmChunks.splice(0);
        pcmBytes = 0;
        const wavB64 = pcm16ToWavBase64(batch, PCM_SAMPLE_RATE);
        params.onAudio?.(wavB64, transcript.trim());
      };

      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        params.signal?.removeEventListener("abort", onAbort);
        try {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
          }
        } catch {
          // ignore close errors
        }
        cb();
      };

      const onAbort = () => {
        finish(() => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      };

      const timeoutId = setTimeout(() => {
        finish(() => reject(new Error(`Gemini Live timeout (${maskApiKey(params.apiKey)})`)));
      }, 30_000);

      params.signal?.addEventListener("abort", onAbort, { once: true });

      ws.on("open", () => {
        const setupPayload: Record<string, unknown> = {
          model: params.model.startsWith("models/") ? params.model : `models/${params.model}`,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: params.voiceName
                }
              }
            }
          },
          outputAudioTranscription: {}
        };
        if (params.systemPrompt?.trim()) {
          setupPayload.systemInstruction = {
            parts: [{ text: params.systemPrompt.trim() }]
          };
        }
        ws.send(JSON.stringify({ setup: setupPayload }));
      });

      ws.on("message", (raw) => {
        let msg: any;
        try {
          msg = JSON.parse(raw.toString("utf8"));
        } catch {
          return;
        }

        if (msg?.error) {
          const errText = msg.error.message || JSON.stringify(msg.error);
          finish(() => reject(new Error(`Gemini Live error: ${errText}`)));
          return;
        }

        if (msg?.setupComplete && !setupDone) {
          setupDone = true;
          ws.send(
            JSON.stringify({
              clientContent: {
                turns: [
                  {
                    role: "user",
                    parts: [{ text: params.userText }]
                  }
                ],
                turnComplete: true
              }
            })
          );
          return;
        }

        const serverContent = msg?.serverContent;
        if (!serverContent) return;

        const outText = serverContent?.outputTranscription?.text;
        if (typeof outText === "string" && outText.length > 0) {
          transcript += outText;
          params.onToken?.(outText);
        }

        const parts = serverContent?.modelTurn?.parts;
        if (Array.isArray(parts)) {
          for (const part of parts) {
            const b64 = part?.inlineData?.data;
            if (typeof b64 === "string" && b64.length > 0) {
              const chunk = Buffer.from(b64, "base64");
              pcmChunks.push(chunk);
              pcmBytes += chunk.length;
              if (pcmBytes >= STREAM_CHUNK_BYTES) {
                flushAudioChunk();
              }
            } else if (typeof part?.text === "string" && !outText) {
              transcript += part.text;
              params.onToken?.(part.text);
            }
          }
        }

        if (serverContent?.turnComplete) {
          const cleanText = transcript.trim();
          flushAudioChunk();
          finish(() =>
            resolve({
              id: `asst-${Date.now()}`,
              role: "assistant",
              content: cleanText || "...",
              emotion: "neutral",
              timestamp: Date.now()
            })
          );
        }
      });

      ws.on("error", (err) => {
        finish(() => reject(new Error(`Gemini Live WS error (${maskApiKey(params.apiKey)}): ${err.message}`)));
      });

      ws.on("close", (code, reason) => {
        if (settled) return;
        const reasonStr = reason?.toString("utf8") || "";
        finish(() =>
          reject(
            new Error(`Gemini Live closed (${code}) ${reasonStr} [${maskApiKey(params.apiKey)}]`.trim())
          )
        );
      });
    });
  }
}
