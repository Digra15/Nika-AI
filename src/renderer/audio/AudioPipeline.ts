import type { ListeningMode, TranscriptEvent, VoiceConfig } from "../../shared/types/index";

export interface MouthMetrics {
  volume: number;
  aa: number;
  ih: number;
  ou: number;
  ee: number;
  oh: number;
}

export interface AudioPipelineCallbacks {
  onVadChange: (active: boolean) => void;
  onPartialTranscript: (ev: TranscriptEvent) => void;
  onFinalTranscript: (ev: TranscriptEvent) => void;
  onInterrupt: () => void;
  onSpeakingChange: (speaking: boolean) => void;
  onSocketStatus: (connected: boolean) => void;
  onMicStatus?: (active: boolean, error?: string) => void;
}

export class AudioPipeline {
  private ws: WebSocket | null = null;
  private micContext: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private workletNode: AudioWorkletNode | null = null;

  private playbackContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private audioQueue: AudioBuffer[] = [];
  private activeSource: AudioBufferSourceNode | null = null;
  private scheduledSources = new Set<AudioBufferSourceNode>();
  private nextScheduleTime = 0;
  private isPlaying = false;
  private lastSpokenEndedAt = 0;
  private lastSpokenText = "";

  private listeningMode: ListeningMode = "auto";
  private wakeWord = "nika";
  private bargeInEnabled = true;
  private ownerOnlyMode = false;
  private voiceTone: NonNullable<VoiceConfig["voiceTone"]> = "auto";
  private outputDeviceId = "default";
  private outputDevicePromise: Promise<void> | null = null;
  private wakeWindowUntil = 0;
  private pttPressed = false;
  private reconnectTimer: number | null = null;
  private bargeInTimer: number | null = null;
  private disposed = false;
  private resampleCarry: Float32Array = new Float32Array(0);

  constructor(private readonly callbacks: AudioPipelineCallbacks) {}

  async start(config: VoiceConfig): Promise<void> {
    this.disposed = false;
    this.listeningMode = config.listeningMode;
    this.wakeWord = config.wakeWord.toLowerCase().trim();
    this.bargeInEnabled = config.bargeInEnabled ?? true;
    this.ownerOnlyMode = config.ownerOnlyMode ?? false;
    this.voiceTone = config.voiceTone ?? "auto";
    this.outputDeviceId = config.outputDeviceId || "default";
    this.ensurePlaybackContext();
    void this.applyOutputDevice();
    this.connectWebSocket(config);
    await this.startMicrophone(config.inputDeviceId);
  }

  updateConfig(config: VoiceConfig): void {
    this.listeningMode = config.listeningMode;
    this.wakeWord = config.wakeWord.toLowerCase().trim();
    this.bargeInEnabled = config.bargeInEnabled ?? true;
    this.ownerOnlyMode = config.ownerOnlyMode ?? false;
    const nextOut = config.outputDeviceId || "default";
    if (nextOut !== this.outputDeviceId) {
      this.outputDeviceId = nextOut;
      void this.applyOutputDevice();
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: "config",
          vadThreshold: config.vadThreshold,
          vadMinSilenceMs: config.vadMinSilenceMs,
          sttLanguage: config.sttLanguage
        })
      );
    }
  }

  setPushToTalk(active: boolean): void {
    this.pttPressed = active;
  }

  async restartMicrophone(inputDeviceId: string): Promise<void> {
    this.stopMicrophone();
    await this.startMicrophone(inputDeviceId);
  }

  async ensureActive(config: VoiceConfig): Promise<void> {
    if (
      !this.ws ||
      (this.ws.readyState !== WebSocket.OPEN && this.ws.readyState !== WebSocket.CONNECTING)
    ) {
      this.connectWebSocket(config);
    }
    if (this.micContext && this.micContext.state === "suspended") {
      await this.micContext.resume();
    }
    if (!this.micStream) {
      await this.startMicrophone(config.inputDeviceId);
    }
  }

  isSocketOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private ensurePlaybackContext(): AudioContext {
    if (!this.playbackContext) {
      this.playbackContext = new AudioContext();
      this.analyser = this.playbackContext.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.35;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      // Stabilizer compressor/limiter keeps Nika's volume even and clip-free across all emotions
      const compressor = this.playbackContext.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.14;
      const outputGain = this.playbackContext.createGain();
      outputGain.gain.value = 1.45;
      this.analyser.connect(compressor);
      compressor.connect(outputGain);
      outputGain.connect(this.playbackContext.destination);
      this.outputDevicePromise = this.applyOutputDevice();
    }
    if (this.playbackContext.state === "suspended") {
      void this.playbackContext.resume();
    }
    return this.playbackContext;
  }

  private resolveVoiceStyle(
    text?: string,
    emotion?: string
  ): "normal" | "angry" | "sad" | "whisper" | "mischievous" | "happy" | "energik" {
    const raw = (text ?? "").toLowerCase();
    if (/\[(whispers?|bisik|berbisik)\]/.test(raw)) return "whisper";
    if (/\[(mischievously|mischievous|playful|usil|tengil)\]/.test(raw)) return "mischievous";
    if (/\[(laughs?|giggles?|chuckles?|happy|senang|excited|ceria)\]/.test(raw)) return "happy";
    if (/\[(angry|marah|kesal)\]/.test(raw)) return "angry";
    if (/\[(sad|sedih)\]/.test(raw)) return "sad";
    if (this.voiceTone === "energik") return "energik";
    if (this.voiceTone === "mellow") return "sad";
    if (this.voiceTone === "menggoda") return "whisper";
    if (this.voiceTone === "tengil") return "mischievous";
    const emo = (emotion ?? "").toLowerCase();
    if (emo === "angry") return "angry";
    if (emo === "sad") return "sad";
    if (emo === "shy") return "whisper";
    if (emo === "happy" || emo === "laugh" || emo === "excited") return "happy";
    return "normal";
  }

  private connectWithVoiceEmotion(
    ctx: AudioContext,
    source: AudioBufferSourceNode,
    text?: string,
    emotion?: string
  ): void {
    if (!this.analyser) return;
    const style = this.resolveVoiceStyle(text, emotion);
    if (style === "normal") {
      source.playbackRate.value = 1.0;
      source.connect(this.analyser);
      return;
    }

    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    if (style === "angry") {
      source.playbackRate.value = 1.06;
      filter.type = "peaking";
      filter.frequency.value = 2400;
      filter.Q.value = 1.1;
      filter.gain.value = 3.8;
      gain.gain.value = 1.12;
    } else if (style === "sad") {
      source.playbackRate.value = 0.93;
      filter.type = "lowpass";
      filter.frequency.value = 3600;
      filter.Q.value = 0.7;
      gain.gain.value = 0.85;
    } else if (style === "mischievous") {
      source.playbackRate.value = 1.04;
      filter.type = "peaking";
      filter.frequency.value = 3000;
      filter.Q.value = 1.2;
      filter.gain.value = 2.6;
      gain.gain.value = 1.02;
    } else if (style === "energik") {
      source.playbackRate.value = 1.07;
      filter.type = "highshelf";
      filter.frequency.value = 2800;
      filter.gain.value = 3.2;
      gain.gain.value = 1.08;
    } else if (style === "happy") {
      source.playbackRate.value = 1.03;
      filter.type = "highshelf";
      filter.frequency.value = 3400;
      filter.gain.value = 2.2;
      gain.gain.value = 1.04;
    } else {
      // whisper: airy, soft, intimate with low chest frequencies rolled off
      source.playbackRate.value = 0.96;
      filter.type = "highpass";
      filter.frequency.value = 380;
      filter.Q.value = 0.8;
      gain.gain.value = 0.62;
    }

    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.analyser);
  }

  private async applyOutputDevice(): Promise<void> {
    if (!this.playbackContext) return;
    const ctxWithSink = this.playbackContext as AudioContext & {
      setSinkId?: (sinkId: string) => Promise<void>;
    };
    if (typeof ctxWithSink.setSinkId !== "function") return;
    try {
      const sinkId = !this.outputDeviceId || this.outputDeviceId === "default" ? "" : this.outputDeviceId;
      await ctxWithSink.setSinkId(sinkId);
    } catch (err) {
      console.warn("Failed to switch audio output device:", err);
    }
  }

  private connectWebSocket(config: VoiceConfig): void {
    if (this.disposed) return;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }

    const url = `ws://${config.host}:${config.port}/ws/audio`;
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";

    ws.onopen = () => {
      console.info("[AudioPipeline] WebSocket /ws/audio connected");
      this.callbacks.onSocketStatus(true);
      ws.send(
        JSON.stringify({
          type: "config",
          vadThreshold: config.vadThreshold,
          vadMinSilenceMs: config.vadMinSilenceMs,
          sttLanguage: config.sttLanguage
        })
      );
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      try {
        const msg = JSON.parse(event.data) as {
          type: string;
          active?: boolean;
          text?: string;
          language?: string;
          confidence?: number;
          source?: "self" | "owner" | "other";
          voiceEmotion?: TranscriptEvent["voiceEmotion"];
          speaker?: TranscriptEvent["speaker"];
        };

        if (msg.type === "vad") {
          const active = Boolean(msg.active);
          this.callbacks.onVadChange(active);
          // Do NOT interrupt TTS on raw VAD energy alone (speaker echo / cough / TV).
          // Wait for verified partial/final transcript from owner or explicit stop command.
          if (!active && this.bargeInTimer !== null) {
            clearTimeout(this.bargeInTimer);
            this.bargeInTimer = null;
          }
        } else if (msg.type === "partial_transcript" && msg.text) {
          const cleanPartial = msg.text.trim();
          const lowerPartial = cleanPartial.toLowerCase();
          const source = msg.source ?? "owner";
          const inTailCooldown = !this.isPlaying && Date.now() - this.lastSpokenEndedAt < 650;

          // Ignore Nika's own echo or post-TTS reverb tail
          if (source === "self" || inTailCooldown) {
            return;
          }

          const hasInterruptKeyword =
            /\b(stop|diam|berhenti|bentar|tunggu|cukup|tutup|pause)\b/i.test(lowerPartial) ||
            Boolean(this.wakeWord && lowerPartial.includes(this.wakeWord));
          const wordCount = cleanPartial.split(/\s+/).filter(Boolean).length;
          const isClearOwnerInterruption =
            source === "owner" && (wordCount >= 2 || cleanPartial.length >= 8);

          if (
            this.isPlaying &&
            this.bargeInEnabled &&
            this.listeningMode !== "muted" &&
            (hasInterruptKeyword || isClearOwnerInterruption)
          ) {
            if (this.bargeInTimer !== null) {
              clearTimeout(this.bargeInTimer);
              this.bargeInTimer = null;
            }
            this.stopPlayback();
            this.callbacks.onInterrupt();
          }
          this.callbacks.onPartialTranscript({
            text: msg.text,
            language: msg.language || "id",
            confidence: msg.confidence ?? 0.8,
            isPartial: true,
            timestamp: Date.now()
          });
        } else if (msg.type === "final_transcript" && msg.text) {
          const clean = msg.text.trim();
          if (!clean) return;
          if (msg.source === "self") return;
          const lowerClean = clean.toLowerCase();
          const hasWakeWord = Boolean(this.wakeWord && lowerClean.includes(this.wakeWord));

          if (
            this.ownerOnlyMode &&
            ((msg.source && msg.source !== "owner") ||
              (msg.speaker && msg.speaker.id !== "spk-1")) &&
            !hasWakeWord
          ) {
            return;
          }

          if (this.listeningMode === "wake-word" && this.wakeWord) {
            const nowMs = Date.now();
            if (hasWakeWord) {
              this.wakeWindowUntil = nowMs + 20_000;
            } else if (nowMs <= this.wakeWindowUntil) {
              this.wakeWindowUntil = nowMs + 20_000;
            } else {
              return;
            }
          }
          this.callbacks.onFinalTranscript({
            text: clean,
            language: msg.language || "id",
            confidence: msg.confidence ?? 0.9,
            isPartial: false,
            timestamp: Date.now(),
            voiceEmotion: msg.voiceEmotion,
            speaker: msg.speaker
          });
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onclose = () => {
      this.callbacks.onSocketStatus(false);
      if (!this.disposed) {
        this.reconnectTimer = window.setTimeout(() => {
          this.connectWebSocket(config);
        }, 2500);
      }
    };

    ws.onerror = () => {
      this.callbacks.onSocketStatus(false);
    };

    this.ws = ws;
  }

  private downsampleWithCarry(input: Float32Array, inputSampleRate: number): Int16Array {
    if (inputSampleRate === 16000) {
      const out = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) {
        const s = Math.max(-1, Math.min(1, input[i]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      return out;
    }

    const combined = new Float32Array(this.resampleCarry.length + input.length);
    combined.set(this.resampleCarry, 0);
    combined.set(input, this.resampleCarry.length);

    const ratio = inputSampleRate / 16000;
    const outputLength = Math.floor(combined.length / ratio);
    const consumed = Math.floor(outputLength * ratio);
    this.resampleCarry = combined.slice(consumed);

    const output = new Int16Array(outputLength);
    for (let i = 0; i < outputLength; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(combined.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      const count = Math.max(1, end - start);
      for (let j = start; j < end; j++) {
        sum += combined[j];
      }
      const sample = Math.max(-1, Math.min(1, sum / count));
      output[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }

    return output;
  }

  private async startMicrophone(deviceId: string): Promise<void> {
    try {
      const baseAudio: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1
      };

      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio:
            deviceId && deviceId !== "default"
              ? { ...baseAudio, deviceId: { exact: deviceId } }
              : baseAudio
        });
      } catch (err) {
        if (deviceId && deviceId !== "default") {
          this.micStream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
        } else {
          throw err;
        }
      }

      this.micContext = new AudioContext();
      if (this.micContext.state === "suspended") {
        await this.micContext.resume();
      }
      const source = this.micContext.createMediaStreamSource(this.micStream);
      const silentGain = this.micContext.createGain();
      silentGain.gain.value = 0;

      const handleChunk = (input: Float32Array) => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        if (this.listeningMode === "muted") return;
        if (this.listeningMode === "push-to-talk" && !this.pttPressed) return;

        const pcm16 = this.downsampleWithCarry(input, this.micContext?.sampleRate ?? 48000);
        if (pcm16.length > 0) {
          this.ws.send(pcm16.buffer);
        }
      };

      // Prefer off-main-thread AudioWorkletNode so mic processing never janks UI/animations
      if (this.micContext.audioWorklet) {
        try {
          const workletCode = `
            class NikaMicProcessor extends AudioWorkletProcessor {
              constructor() {
                super();
                this._buf = new Float32Array(1024);
                this._idx = 0;
              }
              process(inputs) {
                const input = inputs[0];
                if (!input || !input[0]) return true;
                const ch = input[0];
                for (let i = 0; i < ch.length; i++) {
                  this._buf[this._idx++] = ch[i];
                  if (this._idx >= this._buf.length) {
                    const out = this._buf.slice();
                    this.port.postMessage(out, [out.buffer]);
                    this._idx = 0;
                  }
                }
                return true;
              }
            }
            registerProcessor("nika-mic-processor", NikaMicProcessor);
          `;
          const blob = new Blob([workletCode], { type: "application/javascript" });
          const workletUrl = URL.createObjectURL(blob);
          await this.micContext.audioWorklet.addModule(workletUrl);
          URL.revokeObjectURL(workletUrl);
          const worklet = new AudioWorkletNode(this.micContext, "nika-mic-processor");
          worklet.port.onmessage = (e: MessageEvent<Float32Array>) => handleChunk(e.data);
          source.connect(worklet);
          worklet.connect(silentGain);
          silentGain.connect(this.micContext.destination);
          this.workletNode = worklet;
          this.callbacks.onMicStatus?.(true);
          return;
        } catch (err) {
          console.warn("[AudioPipeline] AudioWorklet fallback to ScriptProcessor:", err);
        }
      }

      this.processorNode = this.micContext.createScriptProcessor(2048, 1, 1);
      this.processorNode.onaudioprocess = (event) => {
        handleChunk(event.inputBuffer.getChannelData(0));
      };

      source.connect(this.processorNode);
      this.processorNode.connect(silentGain);
      silentGain.connect(this.micContext.destination);
      this.callbacks.onMicStatus?.(true);
    } catch (err) {
      this.callbacks.onMicStatus?.(false, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  private stopMicrophone(): void {
    this.resampleCarry = new Float32Array(0);
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    this.processorNode?.disconnect();
    this.processorNode = null;
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    void this.micContext?.close();
    this.micContext = null;
    this.callbacks.onMicStatus?.(false);
  }

  async enqueueWavBase64(base64Audio: string): Promise<void> {
    const ctx = this.ensurePlaybackContext();
    const binary = atob(base64Audio);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
    this.audioQueue.push(audioBuffer);
    if (!this.isPlaying) {
      this.playNext();
    }
  }

  private setSpeakingState(speaking: boolean): void {
    if (this.isPlaying !== speaking) {
      this.isPlaying = speaking;
      if (!speaking) {
        this.lastSpokenEndedAt = Date.now();
        if (this.listeningMode === "wake-word" && this.wakeWindowUntil > 0) {
          this.wakeWindowUntil = Date.now() + 20_000;
        }
      }
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(
          JSON.stringify({
            type: "playback_state",
            playing: speaking,
            text: speaking ? this.lastSpokenText : ""
          })
        );
      }
      this.callbacks.onSpeakingChange(speaking);
    }
  }

  private playNext(): void {
    const next = this.audioQueue.shift();
    if (!next || !this.playbackContext || !this.analyser) {
      this.setSpeakingState(false);
      return;
    }

    this.setSpeakingState(true);

    const source = this.playbackContext.createBufferSource();
    source.buffer = next;
    source.connect(this.analyser);
    source.onended = () => {
      if (this.activeSource === source) {
        this.activeSource = null;
        this.playNext();
      }
    };

    this.activeSource = source;
    source.start();
  }

  async fetchSpeechBuffer(params: {
    text: string;
    config: VoiceConfig;
    language?: string;
    signal?: AbortSignal;
  }): Promise<{ sampleRate: number; usedEngine: string; chunks: Float32Array[] } | null> {
    if (params.signal?.aborted) return null;
    const url = `http://${params.config.host}:${params.config.port}/tts/stream`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: params.signal,
      body: JSON.stringify({
        text: params.text,
        engine: params.config.ttsEngine,
        voice_id: params.config.ttsVoiceId,
        voice_en: params.config.ttsVoiceEn,
        speed: params.config.ttsSpeed,
        language: params.language
      })
    });

    if (!res.ok || !res.body) {
      throw new Error(`TTS stream failed (${res.status})`);
    }

    const sampleRate = Number(res.headers.get("X-Sample-Rate") || 22050);
    const usedEngine = (res.headers.get("X-Nika-TTS-Engine") || "").toLowerCase();
    const reader = res.body.getReader();
    const chunks: Float32Array[] = [];
    let leftoverByte: number | null = null;

    while (true) {
      if (params.signal?.aborted) {
        await reader.cancel();
        return null;
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;

      let bytes = value;
      if (leftoverByte !== null) {
        const merged = new Uint8Array(bytes.length + 1);
        merged[0] = leftoverByte;
        merged.set(bytes, 1);
        bytes = merged;
        leftoverByte = null;
      }
      if (bytes.length % 2 === 1) {
        leftoverByte = bytes[bytes.length - 1];
        bytes = bytes.subarray(0, bytes.length - 1);
      }
      if (bytes.length < 2) continue;

      const sampleCount = bytes.length / 2;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const samples = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        samples[i] = view.getInt16(i * 2, true) / 32768;
      }
      chunks.push(samples);
    }

    if (chunks.length === 0) return null;
    return { sampleRate, usedEngine, chunks };
  }

  async playSpeechBuffer(
    fetched: { sampleRate: number; usedEngine: string; chunks: Float32Array[] },
    params: {
      text: string;
      config: VoiceConfig;
      emotion?: string;
      signal?: AbortSignal;
      hasMoreQueued?: () => boolean;
    }
  ): Promise<void> {
    if (params.signal?.aborted || fetched.chunks.length === 0) return;

    const ctx = this.ensurePlaybackContext();
    if (this.outputDevicePromise) {
      await this.outputDevicePromise.catch(() => {});
    }
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (!this.analyser || params.signal?.aborted) return;

    const nowMs = Date.now();
    this.lastSpokenText = params.text;
    const isContinuingUtterance = nowMs - this.lastSpokenEndedAt < 2500;
    const breathEnabled = params.config.breathAudioEnabled ?? true;
    const breathVol = params.config.breathVolume ?? 0.18;
    const { sampleRate, usedEngine, chunks } = fetched;
    const isVoiceStudio = usedEngine === "voicestudio" || usedEngine === "omnivoice-local";

    const totalSamples = chunks.reduce((sum, c) => sum + c.length, 0);
    if (totalSamples === 0) return;

    const audioBuf = ctx.createBuffer(1, totalSamples, sampleRate);
    const channel = audioBuf.getChannelData(0);
    let offset = 0;
    for (const c of chunks) {
      channel.set(c, offset);
      offset += c.length;
    }

    // Gentle 6ms fade-in and 12ms fade-out on the single sentence buffer
    const fadeIn = Math.min(channel.length, Math.floor(sampleRate * 0.006));
    for (let i = 0; i < fadeIn; i++) {
      channel[i] *= i / fadeIn;
    }
    const fadeOut = Math.min(channel.length, Math.floor(sampleRate * 0.012));
    for (let i = 0; i < fadeOut; i++) {
      channel[channel.length - 1 - i] *= i / fadeOut;
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuf;
    this.connectWithVoiceEmotion(ctx, source, params.text, params.emotion);

    const minStart = ctx.currentTime + 0.03;
    let startAt = this.nextScheduleTime > minStart ? this.nextScheduleTime : minStart;
    if (!isVoiceStudio && isContinuingUtterance && breathEnabled && breathVol > 0.01) {
      this.playSoftBreathInhale(ctx, breathVol, Math.max(ctx.currentTime + 0.01, startAt - 0.14));
      startAt = Math.max(startAt, ctx.currentTime + 0.16);
    }

    const effectiveDur = audioBuf.duration / Math.max(0.5, source.playbackRate.value);
    const sentenceEndTime = startAt + effectiveDur;
    this.nextScheduleTime = sentenceEndTime;
    this.scheduledSources.add(source);
    this.setSpeakingState(true);

    source.onended = () => {
      this.scheduledSources.delete(source);
      if (
        !params.hasMoreQueued?.() &&
        this.scheduledSources.size === 0 &&
        !this.activeSource &&
        this.audioQueue.length === 0
      ) {
        this.nextScheduleTime = 0;
        this.setSpeakingState(false);
      }
    };

    source.start(startAt);

    let pauseMs = 0;
    if (!isVoiceStudio) {
      const basePause = Math.max(120, Math.min(2000, params.config.sentencePauseMs ?? 720));
      const trimmed = params.text.trim();
      pauseMs = basePause;
      if (/\.\.\.$|…$/.test(trimmed)) pauseMs = basePause + 220;
      else if (/[?!]$/.test(trimmed)) pauseMs = basePause + 140;
      else if (/[,]$/.test(trimmed)) pauseMs = Math.max(220, Math.round(basePause * 0.48));
      else if (/[;:]$/.test(trimmed)) pauseMs = Math.max(280, Math.round(basePause * 0.62));
    }

    const tailMarginMs = isVoiceStudio ? 18 : 110;
    if (sentenceEndTime > ctx.currentTime && !params.signal?.aborted) {
      const remainingMs =
        Math.max(0, (sentenceEndTime - ctx.currentTime) * 1000) + tailMarginMs + pauseMs;
      await new Promise<void>((resolve) => {
        if (params.signal?.aborted) {
          resolve();
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(() => {
          params.signal?.removeEventListener("abort", onAbort);
          resolve();
        }, remainingMs);
        params.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }

    if (
      !params.hasMoreQueued?.() &&
      this.scheduledSources.size === 0 &&
      !this.activeSource &&
      this.audioQueue.length === 0
    ) {
      this.nextScheduleTime = 0;
      this.setSpeakingState(false);
    }
    if (!params.signal?.aborted) {
      this.lastSpokenEndedAt = Date.now();
    }
  }

  async streamSpeech(params: {
    text: string;
    config: VoiceConfig;
    language?: string;
    emotion?: string;
    signal?: AbortSignal;
    hasMoreQueued?: () => boolean;
    onAudioStart?: (delayMs: number) => void;
    onDurationUpdate?: (totalDurationMs: number) => void;
  }): Promise<void> {
    const ctx = this.ensurePlaybackContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (!this.analyser) return;

    const nowMs = Date.now();
    this.lastSpokenText = params.text;
    const isContinuingUtterance = nowMs - this.lastSpokenEndedAt < 2500;
    const breathEnabled = params.config.breathAudioEnabled ?? true;
    const breathVol = params.config.breathVolume ?? 0.18;

    // Keep speaking state active while fetching next VoiceStudio sentence so echo-guard never drops mid-reply
    this.setSpeakingState(true);

    const url = `http://${params.config.host}:${params.config.port}/tts/stream`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: params.signal,
      body: JSON.stringify({
        text: params.text,
        engine: params.config.ttsEngine,
        voice_id: params.config.ttsVoiceId,
        voice_en: params.config.ttsVoiceEn,
        speed: params.config.ttsSpeed,
        language: params.language
      })
    });

    if (!res.ok || !res.body) {
      if (!params.hasMoreQueued?.()) {
        this.setSpeakingState(false);
      }
      throw new Error(`TTS stream failed (${res.status})`);
    }

    const sampleRate = Number(res.headers.get("X-Sample-Rate") || 22050);
    const usedEngine = (res.headers.get("X-Nika-TTS-Engine") || "").toLowerCase();
    const isVoiceStudio = usedEngine === "voicestudio" || usedEngine === "omnivoice-local";
    // Keep native 1.0 playbackRate so Web Audio never lowers pitch or blurs consonants
    const reader = res.body.getReader();
    let leftoverByte: number | null = null;
    let sentenceEndTime = 0;
    let isFirstChunk = true;
    let isStreamingChunks = true;
    let lastChannel: Float32Array | null = null;
    let totalDurationMs = 0;

    while (true) {
      if (params.signal?.aborted) {
        await reader.cancel();
        break;
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;

      let bytes = value;
      if (leftoverByte !== null) {
        const merged = new Uint8Array(bytes.length + 1);
        merged[0] = leftoverByte;
        merged.set(bytes, 1);
        bytes = merged;
        leftoverByte = null;
      }
      if (bytes.length % 2 === 1) {
        leftoverByte = bytes[bytes.length - 1];
        bytes = bytes.subarray(0, bytes.length - 1);
      }
      if (bytes.length < 2) continue;

      const sampleCount = bytes.length / 2;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const audioBuf = ctx.createBuffer(1, sampleCount, sampleRate);
      const channel = audioBuf.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        channel[i] = view.getInt16(i * 2, true) / 32768;
      }

      // Gentle 6ms fade-in on the first chunk to eliminate pop/click
      if (isFirstChunk) {
        const fadeIn = Math.min(channel.length, Math.floor(sampleRate * 0.006));
        for (let i = 0; i < fadeIn; i++) {
          channel[i] *= i / fadeIn;
        }
      }
      lastChannel = channel;

      const source = ctx.createBufferSource();
      source.buffer = audioBuf;
      this.connectWithVoiceEmotion(ctx, source, params.text, params.emotion);

      // Tight low-latency lead buffer for fast TTS startup without clipping
      const minStart = ctx.currentTime + (isFirstChunk ? 0.045 : 0.02);
      let startAt = this.nextScheduleTime > minStart ? this.nextScheduleTime : minStart;

      // Schedule breath inhale RIGHT before the first word actually starts (not needed for VoiceStudio which handles prosody natively)
      if (isFirstChunk) {
        isFirstChunk = false;
        if (!isVoiceStudio && isContinuingUtterance && breathEnabled && breathVol > 0.01) {
          this.playSoftBreathInhale(ctx, breathVol, Math.max(ctx.currentTime + 0.01, startAt - 0.14));
          startAt = Math.max(startAt, ctx.currentTime + 0.16);
        }
        const startDelayMs = Math.max(0, Math.round((startAt - ctx.currentTime) * 1000));
        params.onAudioStart?.(startDelayMs);
      }

      const effectiveDur = audioBuf.duration / Math.max(0.5, source.playbackRate.value);
      totalDurationMs += Math.round(effectiveDur * 1000);
      params.onDurationUpdate?.(totalDurationMs);

      this.nextScheduleTime = startAt + effectiveDur;
      sentenceEndTime = this.nextScheduleTime;

      this.scheduledSources.add(source);
      this.setSpeakingState(true);

      source.onended = () => {
        this.scheduledSources.delete(source);
        // Only drop speaking state once streaming loop has finished AND no queued sentences remain
        if (
          !isStreamingChunks &&
          !params.hasMoreQueued?.() &&
          this.scheduledSources.size === 0 &&
          !this.activeSource &&
          this.audioQueue.length === 0
        ) {
          this.nextScheduleTime = 0;
          this.setSpeakingState(false);
        }
      };

      source.start(startAt);
    }

    isStreamingChunks = false;

    // Gentle 12ms fade-out on the last received chunk if still buffered (avoids abrupt cut)
    if (lastChannel && lastChannel.length > 0 && sentenceEndTime > ctx.currentTime + 0.02) {
      const fadeOut = Math.min(lastChannel.length, Math.floor(sampleRate * 0.012));
      for (let i = 0; i < fadeOut; i++) {
        lastChannel[lastChannel.length - 1 - i] *= i / fadeOut;
      }
    }

    // VoiceStudio already inserts natural pauses at commas & punctuation; avoid double-pausing
    let pauseMs = 0;
    if (!isVoiceStudio) {
      const basePause = Math.max(120, Math.min(2000, params.config.sentencePauseMs ?? 720));
      const trimmed = params.text.trim();
      pauseMs = basePause;
      if (/\.\.\.$|…$/.test(trimmed)) pauseMs = basePause + 220;
      else if (/[?!]$/.test(trimmed)) pauseMs = basePause + 140;
      else if (/[,]$/.test(trimmed)) pauseMs = Math.max(220, Math.round(basePause * 0.48));
      else if (/[;:]$/.test(trimmed)) pauseMs = Math.max(280, Math.round(basePause * 0.62));
    }

    const tailMarginMs = isVoiceStudio ? 80 : 220;
    if (sentenceEndTime > ctx.currentTime && !params.signal?.aborted) {
      const remainingMs =
        Math.max(0, (sentenceEndTime - ctx.currentTime) * 1000) + tailMarginMs + pauseMs;
      await new Promise<void>((resolve) => {
        if (params.signal?.aborted) {
          resolve();
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(() => {
          params.signal?.removeEventListener("abort", onAbort);
          resolve();
        }, remainingMs);
        params.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    if (
      !params.hasMoreQueued?.() &&
      this.scheduledSources.size === 0 &&
      !this.activeSource &&
      this.audioQueue.length === 0
    ) {
      this.nextScheduleTime = 0;
      this.setSpeakingState(false);
    }
    if (!params.signal?.aborted) {
      this.lastSpokenEndedAt = Date.now();
    }
  }

  private playSoftBreathInhale(ctx: AudioContext, volume: number, startAt?: number): void {
    if (!this.analyser) return;
    const durationSec = 0.14;
    const sampleCount = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    let prev = 0;
    for (let i = 0; i < sampleCount; i++) {
      const t = i / sampleCount;
      const env = Math.pow(Math.sin(Math.PI * t), 1.8);
      const white = Math.random() * 2 - 1;
      prev = (prev + 0.04 * white) / 1.04;
      data[i] = (prev * 2.2 + white * 0.2) * env;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 950;
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(0.5, volume)) * 0.18;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.analyser);
    src.start(startAt ?? ctx.currentTime + 0.02);
  }

  playGiftSfx(kind: "bonk" | "shock" | "sparkle"): void {
    try {
      const ctx = this.ensurePlaybackContext();
      const now = ctx.currentTime + 0.01;
      const out = ctx.createGain();
      out.gain.value = 0.22;
      out.connect(ctx.destination);

      if (kind === "bonk") {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(68, now + 0.16);
        g.gain.setValueAtTime(0.95, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
        osc.connect(g);
        g.connect(out);
        osc.start(now);
        osc.stop(now + 0.2);
      } else if (kind === "shock") {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(620, now);
        osc.frequency.exponentialRampToValueAtTime(140, now + 0.14);
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.28);
        g.gain.setValueAtTime(0.32, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
        osc.connect(g);
        g.connect(out);
        osc.start(now);
        osc.stop(now + 0.32);
      } else {
        const notes = [880, 1174.66, 1567.98];
        notes.forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          const t0 = now + i * 0.06;
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, t0);
          g.gain.setValueAtTime(0.001, t0);
          g.gain.linearRampToValueAtTime(0.32, t0 + 0.02);
          g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.26);
          osc.connect(g);
          g.connect(out);
          osc.start(t0);
          osc.stop(t0 + 0.28);
        });
      }
    } catch {
      // Ignore Web Audio errors when autoplay is locked
    }
  }

  stopPlayback(): void {
    this.audioQueue = [];
    this.nextScheduleTime = 0;
    for (const src of this.scheduledSources) {
      try {
        src.stop();
      } catch {
        // Already stopped
      }
    }
    this.scheduledSources.clear();
    if (this.activeSource) {
      try {
        this.activeSource.stop();
      } catch {
        // Already stopped
      }
      this.activeSource = null;
    }
    this.setSpeakingState(false);
  }

  getMouthMetrics(): MouthMetrics {
    if (!this.isPlaying || !this.analyser || !this.freqData) {
      return { volume: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    }

    this.analyser.getByteFrequencyData(this.freqData);
    const len = this.freqData.length;
    let total = 0;
    let low = 0;
    let mid = 0;
    let high = 0;

    for (let i = 0; i < len; i++) {
      const v = this.freqData[i] / 255;
      total += v;
      if (i < len * 0.2) low += v;
      else if (i < len * 0.55) mid += v;
      else high += v;
    }

    const volume = Math.min(1, (total / len) * 3.2);
    const lowNorm = Math.min(1, (low / (len * 0.2)) * 2.4);
    const midNorm = Math.min(1, (mid / (len * 0.35)) * 2.8);
    const highNorm = Math.min(1, (high / (len * 0.45)) * 3.0);

    return {
      volume,
      aa: Math.min(1, midNorm * 0.9 + lowNorm * 0.3),
      ih: Math.min(1, highNorm * 0.7),
      ou: Math.min(1, lowNorm * 0.8),
      ee: Math.min(1, (midNorm + highNorm) * 0.45),
      oh: Math.min(1, (lowNorm + midNorm) * 0.4)
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
    }
    this.stopPlayback();
    this.stopMicrophone();
    this.ws?.close();
    this.ws = null;
    void this.playbackContext?.close();
    this.playbackContext = null;
  }
}
