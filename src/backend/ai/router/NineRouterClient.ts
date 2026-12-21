import fs from "node:fs";
import path from "node:path";
import type { LLMProvider } from "../../../shared/interfaces/index.js";
import type {
  AIConfig,
  AIModelInfo,
  ChatMessage,
  EmotionType,
  ToolCall,
  ToolDefinition
} from "../../../shared/types/index.js";
import { Logger } from "../../core/logging/Logger.js";
import { humanizeForSpeech } from "../humanizer/ResponseHumanizer.js";
import { OpenAICompatibleProvider } from "../providers/OpenAICompatibleProvider.js";
import type { ToolRegistry } from "../tool-calling/ToolRegistry.js";

const VALID_EMOTIONS = new Set<EmotionType>([
  "neutral",
  "happy",
  "sad",
  "angry",
  "surprised",
  "thinking",
  "laugh",
  "shy",
  "excited",
  "smug",
  "sleepy",
  "confused",
  "love"
]);

export function parseEmotionPrefix(text: string): {
  emotion: EmotionType;
  cleanText: string;
} {
  const match = text.match(/^\s*\[([a-zA-Z]+)\]\s*/);
  if (!match) {
    return { emotion: "neutral", cleanText: text };
  }
  const tag = match[1].toLowerCase() as EmotionType;
  const emotion = VALID_EMOTIONS.has(tag) ? tag : "neutral";
  return {
    emotion,
    cleanText: text.slice(match[0].length)
  };
}

export class SentenceChunker {
  private buffer = "";
  private emotionParsed = false;

  constructor(private readonly minChunkChars = 0) {}

  push(delta: string, onEmotion: (emotion: EmotionType) => void): string[] {
    this.buffer += delta;
    const sentences: string[] = [];

    if (!this.emotionParsed) {
      if (this.buffer.includes("]") || this.buffer.length > 20) {
        const parsed = parseEmotionPrefix(this.buffer);
        this.buffer = parsed.cleanText;
        this.emotionParsed = true;
        onEmotion(parsed.emotion);
      } else {
        return sentences;
      }
    }

    // Split on sentence boundaries once minChunkChars is reached (so VoiceStudio keeps natural multi-sentence prosody)
    const sentenceRegex = /([.!?。！？\n]+)(\s+|$)/;
    const clauseRegex = /([,;:—]+)(\s+|$)/;
    while (true) {
      const match = this.buffer.match(sentenceRegex);
      if (match && match.index !== undefined) {
        const endIdx = match.index + match[0].length;
        if (this.minChunkChars > 0 && endIdx < this.minChunkChars) {
          // Wait for more sentences unless the buffer is already large enough
          const rest = this.buffer.slice(endIdx);
          if (!rest.match(sentenceRegex) && this.buffer.length < this.minChunkChars) {
            break;
          }
          if (endIdx < this.minChunkChars) {
            // Check if a later sentence boundary crosses minChunkChars
            const laterMatch = rest.match(sentenceRegex);
            if (laterMatch && laterMatch.index !== undefined) {
              const combinedEnd = endIdx + laterMatch.index + laterMatch[0].length;
              if (combinedEnd <= 320) {
                const combined = this.buffer.slice(0, combinedEnd).trim();
                this.buffer = this.buffer.slice(combinedEnd);
                if (combined.length > 0) sentences.push(combined);
                continue;
              }
            }
            break;
          }
        }
        const sentence = this.buffer.slice(0, endIdx).trim();
        this.buffer = this.buffer.slice(endIdx);
        if (sentence.length > 0) {
          sentences.push(sentence);
        }
        continue;
      }

      // Split at clause boundary earlier for live speech so TTS starts almost immediately
      if (this.buffer.length >= (this.minChunkChars > 0 && this.minChunkChars <= 40 ? 48 : 220)) {
        const clauseMinIdx = this.minChunkChars > 0 && this.minChunkChars <= 40 ? 18 : 90;
        const clauseMatch = this.buffer.match(clauseRegex);
        if (clauseMatch && clauseMatch.index !== undefined && clauseMatch.index >= clauseMinIdx) {
          const endIdx = clauseMatch.index + clauseMatch[0].length;
          const clause = this.buffer.slice(0, endIdx).trim();
          this.buffer = this.buffer.slice(endIdx);
          if (clause.length > 0) {
            sentences.push(clause);
          }
          continue;
        }
      }
      break;
    }

    return sentences;
  }

  flush(onEmotion: (emotion: EmotionType) => void): string | null {
    if (!this.emotionParsed && this.buffer.length > 0) {
      const parsed = parseEmotionPrefix(this.buffer);
      this.buffer = parsed.cleanText;
      this.emotionParsed = true;
      onEmotion(parsed.emotion);
    }
    const remaining = this.buffer.trim();
    this.buffer = "";
    return remaining.length > 0 ? remaining : null;
  }
}

export class NineRouterClient {
  private readonly logger = new Logger("NineRouterClient");
  private readonly provider: LLMProvider;
  private history: ChatMessage[] = [];
  private liveHistory: ChatMessage[] = [];
  private recentLiveSentences: string[] = [];
  private activeAbortController: AbortController | null = null;
  private readonly maxHistoryMessages = 30;
  private readonly maxLiveHistoryMessages = 48;
  private liveHistoryPath: string | null = null;

  constructor(provider?: LLMProvider) {
    this.provider = provider ?? new OpenAICompatibleProvider();
  }

  setLiveHistoryPath(filePath: string): void {
    this.liveHistoryPath = filePath;
    this.loadLiveHistory();
  }

  private loadLiveHistory(): void {
    if (!this.liveHistoryPath) return;
    try {
      if (!fs.existsSync(this.liveHistoryPath)) return;
      const raw = JSON.parse(fs.readFileSync(this.liveHistoryPath, "utf-8"));
      if (Array.isArray(raw)) {
        this.liveHistory = raw
          .filter((m): m is ChatMessage => Boolean(m && typeof m.role === "string" && typeof m.content === "string"))
          .slice(-this.maxLiveHistoryMessages);
      }
    } catch {
      // Ignore corrupt live history cache
    }
  }

  private saveLiveHistory(): void {
    if (!this.liveHistoryPath) return;
    try {
      fs.mkdirSync(path.dirname(this.liveHistoryPath), { recursive: true });
      fs.writeFileSync(
        this.liveHistoryPath,
        JSON.stringify(this.liveHistory.slice(-this.maxLiveHistoryMessages)),
        "utf-8"
      );
    } catch {
      // Non-fatal persistence error
    }
  }

  async checkHealth(config: AIConfig): Promise<boolean> {
    return this.provider.healthCheck(config.baseUrl, config.apiKey);
  }

  async getModels(config: AIConfig): Promise<AIModelInfo[]> {
    const models = await this.provider.listModels(config.baseUrl, config.apiKey);
    this.logger.info(`Discovered ${models.length} models from ${config.baseUrl}`);
    return models;
  }

  getHistory(): ChatMessage[] {
    return [...this.history];
  }

  clearLiveHistory(): void {
    this.liveHistory = [];
    this.recentLiveSentences = [];
  }

  private sanitizeLiveSentence(text: string): string {
    const cleaned = text
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/\b(?:zythera\.(?:web|ai)\.id|t\.me\/\S+|wa\.me\/\S+)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    const words = cleaned.split(" ").filter(Boolean);
    if (words.length > 24) {
      return `${words.slice(0, 24).join(" ").replace(/[,:;]+$/, "")}.`;
    }
    return cleaned;
  }

  private isTooSimilarToRecentLive(candidate: string): boolean {
    const norm = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, "")
        .split(/\s+/)
        .filter((w) => w.length > 1);
    const candWords = norm(candidate);
    if (candWords.length < 3) return false;
    const candSet = new Set(candWords);
    for (const prev of this.recentLiveSentences) {
      const prevWords = norm(prev);
      if (prevWords.length < 3) continue;
      let overlap = 0;
      for (const w of candSet) {
        if (prevWords.includes(w)) overlap += 1;
      }
      const ratio = overlap / Math.max(candSet.size, prevWords.length);
      if (ratio >= 0.78) return true;
    }
    return false;
  }

  setHistory(messages: ChatMessage[]): void {
    this.history = this.sanitizeHistory(messages.slice(-this.maxHistoryMessages));
  }

  clearHistory(): void {
    this.history = [];
  }

  abortActiveRequest(): void {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
  }

  async resolveEffectiveModel(config: AIConfig): Promise<string> {
    if (config.model && config.model !== "auto") {
      return config.model;
    }
    const models = await this.getModels(config);
    if (models.length === 0) {
      throw new Error("No models available on 9Router");
    }
    return models[0].id;
  }

  async sendMessage(params: {
    userText: string;
    config: AIConfig;
    systemPromptOverride?: string;
    isLiveTurn?: boolean;
    tools?: ToolDefinition[];
    toolRegistry?: ToolRegistry;
    onToken: (delta: string) => void;
    onEmotion: (emotion: EmotionType) => void;
    onSentence: (sentence: string) => void;
    onToolCall?: (ev: { name: string; status: "running" | "done" }) => void;
  }): Promise<ChatMessage> {
    this.abortActiveRequest();
    const abortController = new AbortController();
    this.activeAbortController = abortController;

    const isLive = Boolean(params.isLiveTurn);
    const effectiveModel = await this.resolveEffectiveModel(params.config);
    const effectiveConfig: AIConfig = {
      ...params.config,
      model: effectiveModel,
      temperature: isLive ? Math.min(params.config.temperature, 0.78) : params.config.temperature,
      maxTokens: isLive ? Math.min(Math.max(params.config.maxTokens, 280), 360) : params.config.maxTokens
    };

    const activeHistory = isLive ? this.liveHistory : this.history;
    const historyCheckpoint = activeHistory.length;
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: params.userText,
      timestamp: Date.now()
    };
    activeHistory.push(userMsg);
    if (isLive) {
      if (this.liveHistory.length > this.maxLiveHistoryMessages) {
        this.liveHistory = this.liveHistory.slice(-this.maxLiveHistoryMessages);
      }
    } else {
      this.trimHistory();
    }

    const now = new Date();
    const hour = now.getHours();
    const period =
      hour >= 4 && hour < 11
        ? "pagi"
        : hour >= 11 && hour < 15
          ? "siang"
          : hour >= 15 && hour < 18
            ? "sore"
            : hour >= 18 && hour < 23
              ? "malam"
              : "larut malam / dini hari";
    const timeStr = now.toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
    const dateStr = now.toLocaleDateString("id-ID", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric"
    });
    const timeContext = `\n\n[Waktu Sekarang] ${dateStr}, pukul ${timeStr} (${period}). Selalu sesuaikan sapaan dan konteks obrolan dengan waktu saat ini (misalnya jangan bilang selamat pagi di malam hari, jangan bahas sarapan saat malam, dan peka kalau sudah larut malam/begadang).`;

    const systemMessage: ChatMessage = {
      id: "system",
      role: "system",
      content: `${params.systemPromptOverride ?? effectiveConfig.systemPrompt}${timeContext}`,
      timestamp: 0
    };

    const effectiveTools = isLive
      ? undefined
      : params.tools && params.tools.length > 0
        ? params.tools
        : params.toolRegistry?.getDefinitions();

    const maxToolSteps = isLive ? 1 : 16;
    let finalAssistantMsg: ChatMessage | null = null;
    const recentCallSignatures: string[] = [];
    let liveSentencesSent = 0;

    try {
      for (let step = 0; step < maxToolSteps; step++) {
      const sanitizedActive = this.sanitizeHistory(isLive ? this.liveHistory : this.history);
      if (isLive) {
        this.liveHistory = sanitizedActive;
      } else {
        this.history = sanitizedActive;
      }
      const chunker = new SentenceChunker(isLive ? 22 : 85);
      let detectedEmotion: EmotionType = "neutral";
      const toolCallMap = new Map<
        number,
        { id: string; name: string; arguments: string }
      >();

      const { fullText } = await this.provider.streamChat({
        messages: [systemMessage, ...(isLive ? this.liveHistory : this.history)],
        config: effectiveConfig,
        tools: effectiveTools,
        signal: abortController.signal,
        onChunk: (chunk) => {
          if (!isLive && chunk.toolCalls && chunk.toolCalls.length > 0) {
            for (const tc of chunk.toolCalls) {
              const existing = toolCallMap.get(tc.index) ?? {
                id: tc.id || `call_${step}_${tc.index}`,
                name: "",
                arguments: ""
              };
              if (tc.id) existing.id = tc.id;
              if (tc.name) existing.name += tc.name;
              if (tc.argumentsDelta) existing.arguments += tc.argumentsDelta;
              toolCallMap.set(tc.index, existing);
            }
          }

          if (!chunk.deltaText) return;
          params.onToken(chunk.deltaText);
          const sentences = chunker.push(chunk.deltaText, (emotion) => {
            detectedEmotion = emotion;
            params.onEmotion(emotion);
          });
          for (const s of sentences) {
            const humanized = humanizeForSpeech(s);
            if (!humanized) continue;
            if (isLive) {
              if (liveSentencesSent >= 4) continue;
              const safeSentence = this.sanitizeLiveSentence(humanized);
              if (!safeSentence) continue;
              if (liveSentencesSent === 0 && this.isTooSimilarToRecentLive(safeSentence)) {
                this.logger.info(`Suppressed repetitive live sentence: ${safeSentence}`);
              }
              liveSentencesSent += 1;
              this.recentLiveSentences.push(safeSentence);
              if (this.recentLiveSentences.length > 6) {
                this.recentLiveSentences = this.recentLiveSentences.slice(-6);
              }
              params.onSentence(safeSentence);
            } else {
              params.onSentence(humanized);
            }
          }
        }
      });

      if (!isLive && toolCallMap.size > 0 && params.toolRegistry) {
        const orderedCalls: ToolCall[] = Array.from(toolCallMap.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, tc]) => ({
            id: tc.id,
            type: "function",
            function: {
              name: tc.name,
              arguments: tc.arguments || "{}"
            }
          }));

        this.history.push({
          id: `assistant-tc-${Date.now()}-${step}`,
          role: "assistant",
          content: fullText || "",
          toolCalls: orderedCalls,
          timestamp: Date.now()
        });

        for (const tc of orderedCalls) {
          const sig = `${tc.function.name}:${tc.function.arguments}`;
          recentCallSignatures.push(sig);
          const repeatCount = recentCallSignatures.filter((s) => s === sig).length;

          params.onToolCall?.({ name: tc.function.name, status: "running" });
          let toolResult: unknown;
          if (repeatCount >= 3) {
            toolResult = {
              error: `LOOP_GUARD: Tool "${tc.function.name}" with identical arguments was already called ${repeatCount - 1} times. Inspect previous results, verify state, or choose an alternative approach.`
            };
          } else {
            try {
              const parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<
                string,
                unknown
              >;
              toolResult = await params.toolRegistry.execute(tc.function.name, parsedArgs);
            } catch (err) {
              toolResult = {
                error: err instanceof Error ? err.message : String(err)
              };
            }
          }
          params.onToolCall?.({ name: tc.function.name, status: "done" });

          this.history.push({
            id: `tool-${Date.now()}-${tc.id}`,
            role: "tool",
            toolCallId: tc.id,
            content:
              typeof toolResult === "string"
                ? toolResult
                : JSON.stringify(toolResult),
            timestamp: Date.now()
          });
        }
        continue;
      }

      const tail = chunker.flush((emotion) => {
        detectedEmotion = emotion;
        params.onEmotion(emotion);
      });
      if (tail) {
        const humanizedTail = humanizeForSpeech(tail);
        if (humanizedTail) {
          if (isLive) {
            if (liveSentencesSent < 4) {
              const safeTail = this.sanitizeLiveSentence(humanizedTail);
              if (safeTail) {
                liveSentencesSent += 1;
                this.recentLiveSentences.push(safeTail);
                if (this.recentLiveSentences.length > 6) {
                  this.recentLiveSentences = this.recentLiveSentences.slice(-6);
                }
                params.onSentence(safeTail);
              }
            }
          } else {
            params.onSentence(humanizedTail);
          }
        }
      }

      const { emotion, cleanText } = parseEmotionPrefix(fullText);
      if (emotion !== "neutral") {
        detectedEmotion = emotion;
      }

      const rawFull = humanizeForSpeech(cleanText) || cleanText.trim();
      const humanizedFull = isLive ? this.sanitizeLiveSentence(rawFull) : rawFull;

      finalAssistantMsg = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content: humanizedFull,
        emotion: detectedEmotion,
        timestamp: Date.now()
      };

      if (isLive) {
        this.liveHistory.push(finalAssistantMsg);
        if (this.liveHistory.length > this.maxLiveHistoryMessages) {
          this.liveHistory = this.liveHistory.slice(-this.maxLiveHistoryMessages);
        }
        this.saveLiveHistory();
      } else {
        this.history.push(finalAssistantMsg);
        this.trimHistory();
      }
      break;
      }
    } catch (err) {
      // Roll back failed turn (including dangling user/tool_call messages) so it never poisons future turns
      if (isLive) {
        this.liveHistory.length = Math.min(this.liveHistory.length, historyCheckpoint);
      } else {
        this.history.length = Math.min(this.history.length, historyCheckpoint);
      }
      throw err;
    } finally {
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }
    }

    if (!finalAssistantMsg) {
      finalAssistantMsg = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content: "Maaf, aku butuh terlalu banyak langkah untuk memproses itu.",
        emotion: "thinking",
        timestamp: Date.now()
      };
      this.history.push(finalAssistantMsg);
      this.trimHistory();
    }

    return finalAssistantMsg;
  }

  private trimHistory(): void {
    if (this.history.length > this.maxHistoryMessages) {
      this.history = this.history.slice(-this.maxHistoryMessages);
    }
    this.history = this.sanitizeHistory(this.history);
  }

  /**
   * Ensures every `role: "tool"` message has a matching preceding `assistant.toolCalls[].id`
   * and every `assistant.toolCalls` group has all its tool outputs present.
   * Prevents `No tool call found for function call output with call_id ...` errors.
   */
  private sanitizeHistory(messages: ChatMessage[]): ChatMessage[] {
    const result: ChatMessage[] = [];
    let i = 0;
    while (i < messages.length) {
      const msg = messages[i];
      if (msg.role === "tool") {
        // Drop orphan tool output without a preceding assistant tool_calls message
        i++;
        continue;
      }
      if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
        const expectedIds = new Set(msg.toolCalls.map((tc) => tc.id).filter(Boolean));
        const toolOutputs: ChatMessage[] = [];
        let j = i + 1;
        while (j < messages.length && messages[j].role === "tool") {
          const tMsg = messages[j];
          if (tMsg.toolCallId && expectedIds.has(tMsg.toolCallId)) {
            toolOutputs.push(tMsg);
          }
          j++;
        }
        const answeredIds = new Set(toolOutputs.map((t) => t.toolCallId));
        const allAnswered =
          expectedIds.size > 0 && Array.from(expectedIds).every((id) => answeredIds.has(id));
        if (allAnswered) {
          result.push(msg, ...toolOutputs);
        }
        i = j;
        continue;
      }
      result.push(msg);
      i++;
    }
    return result;
  }
}
