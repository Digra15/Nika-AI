import React, { useEffect, useRef, useState } from "react";
import {
  Brain,
  Check,
  Cpu,
  Mic,
  Radio,
  Sliders,
  Sparkles,
  X
} from "lucide-react";
import { PERSONA_PRESETS } from "../../shared/personaPresets";
import type {
  AIModelInfo,
  AppSettings,
  EmotionType,
  MemoryItem,
  NikaMindState,
  PersonaPresetId
} from "../../shared/types/index";
import type { AvatarGestureType } from "../avatar/AvatarController";

import type {
  SaweriaStatusDTO,
  TikTokLiveDemoResult,
  TikTokLiveStatusDTO,
  VirtualCamStatusDTO
} from "../types/window";

type SettingsTab = "ai" | "persona" | "voice" | "memory" | "live" | "system";

interface SettingsModalProps {
  settings: AppSettings;
  models: AIModelInfo[];
  onClose: () => void;
  onLiveUpdate: (updated: AppSettings) => Promise<void>;
  onTestAndLoadModels: (aiConfig: AppSettings["ai"]) => Promise<{
    online: boolean;
    models: AIModelInfo[];
    error?: string;
  }>;
  onMindChange?: (mind: NikaMindState) => void;
  onRunLivePrompt?: (prompt: string) => void;
  onPreviewAvatar?: (opts: {
    emotion?: EmotionType;
    gesture?: AvatarGestureType;
    giftName?: string;
    giftCount?: number;
  }) => void;
}

const TABS: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
  { id: "ai", label: "AI & Model", icon: <Cpu size={15} /> },
  { id: "persona", label: "Persona", icon: <Sparkles size={15} /> },
  { id: "voice", label: "Voice & Audio", icon: <Mic size={15} /> },
  { id: "memory", label: "Mood & Memory", icon: <Brain size={15} /> },
  { id: "live", label: "TikTok Live", icon: <Radio size={15} /> },
  { id: "system", label: "Tampilan", icon: <Sliders size={15} /> }
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  models,
  onClose,
  onLiveUpdate,
  onTestAndLoadModels,
  onMindChange,
  onRunLivePrompt,
  onPreviewAvatar
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>("ai");
  const [draft, setDraft] = useState<AppSettings>(() => structuredClone(settings));
  const [geminiKeysText, setGeminiKeysText] = useState<string>(() =>
    (settings.ai.geminiApiKeys ?? []).join("\n")
  );
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [syncState, setSyncState] = useState<"idle" | "saving" | "saved">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testingModels, setTestingModels] = useState(false);
  const [modelStatus, setModelStatus] = useState<string | null>(null);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [mind, setMind] = useState<NikaMindState | null>(null);
  const [newMemoryText, setNewMemoryText] = useState("");
  const [speakers, setSpeakers] = useState<Array<{ id: string; label: string; samples: number }>>([]);
  const [liveUsername, setLiveUsername] = useState("@zythera15");
  const [liveStatus, setLiveStatus] = useState<TikTokLiveStatusDTO | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [demoResult, setDemoResult] = useState<TikTokLiveDemoResult | null>(null);
  const [demoRunning, setDemoRunning] = useState(false);
  const [saweriaKey, setSaweriaKey] = useState("");
  const [saweriaStatus, setSaweriaStatus] = useState<SaweriaStatusDTO | null>(null);
  const [saweriaBusy, setSaweriaBusy] = useState(false);
  const [saweriaError, setSaweriaError] = useState<string | null>(null);
  const [vcamStatus, setVcamStatus] = useState<VirtualCamStatusDTO | null>(null);
  const [vcamError, setVcamError] = useState<string | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void navigator.mediaDevices.enumerateDevices().then((devices) => {
      setAudioInputs(devices.filter((d) => d.kind === "audioinput"));
      setAudioOutputs(devices.filter((d) => d.kind === "audiooutput"));
      setVideoInputs(devices.filter((d) => d.kind === "videoinput"));
    });
    if (window.nikaAPI?.getMemorySnapshot) {
      void window.nikaAPI.getMemorySnapshot().then((snap) => {
        setMemories(snap.memories);
        setMind(snap.mind);
      });
    }
    void fetch(`http://${settings.voice.host}:${settings.voice.port}/speakers`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { speakers?: Array<{ id: string; label: string; samples: number }> } | null) => {
        if (d?.speakers) setSpeakers(d.speakers);
      })
      .catch(() => {});
    void window.nikaAPI?.getTikTokLiveStatus?.().then(setLiveStatus).catch(() => {});
    const offLive = window.nikaAPI?.onTikTokLiveStatus?.(setLiveStatus);
    void window.nikaAPI?.getSaweriaStatus?.().then(setSaweriaStatus).catch(() => {});
    const offSawer = window.nikaAPI?.onSaweriaStatus?.(setSaweriaStatus);
    void window.nikaAPI?.getVirtualCamStatus?.().then(setVcamStatus).catch(() => {});
    const offVcam = window.nikaAPI?.onVirtualCamStatus?.(setVcamStatus);
    return () => {
      offLive?.();
      offSawer?.();
      offVcam?.();
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const commitUpdate = async (next: AppSettings) => {
    setSyncState("saving");
    setSaveError(null);
    try {
      await onLiveUpdate(next);
      setSyncState("saved");
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      setSyncState("idle");
    }
  };

  const applyInstant = (next: AppSettings) => {
    setDraft(next);
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    void commitUpdate(next);
  };

  const applyDebounced = (next: AppSettings) => {
    setDraft(next);
    setSyncState("saving");
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      void commitUpdate(next);
    }, 280);
  };

  const handleTestModels = async () => {
    setTestingModels(true);
    setModelStatus(null);
    try {
      const result = await onTestAndLoadModels(draft.ai);
      if (!result.online) {
        setModelStatus(result.error || "9Router offline or API key rejected");
      } else if (result.models.length === 0) {
        setModelStatus("Connected, but 0 models returned by 9Router");
      } else {
        setModelStatus(`Terhubung — ${result.models.length} model tersedia`);
      }
    } finally {
      setTestingModels(false);
    }
  };

  const handlePresetChange = (presetId: PersonaPresetId) => {
    const found = PERSONA_PRESETS.find((p) => p.id === presetId);
    const next: AppSettings = found
      ? {
          ...draft,
          persona: { ...draft.persona, preset: presetId, ...found.config }
        }
      : {
          ...draft,
          persona: { ...draft.persona, preset: presetId }
        };
    applyInstant(next);
  };

  const handleAddMemory = async () => {
    const clean = newMemoryText.trim();
    if (!clean || !window.nikaAPI?.addMemory) return;
    const added = await window.nikaAPI.addMemory({
      content: clean,
      category: "fact",
      importance: 4
    });
    if (added) {
      setNewMemoryText("");
      const snap = await window.nikaAPI.getMemorySnapshot();
      setMemories(snap.memories);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    if (!window.nikaAPI?.deleteMemory) return;
    await window.nikaAPI.deleteMemory(id);
    setMemories((prev) => prev.filter((m) => m.id !== id));
  };

  const handleClearMemories = async () => {
    if (!window.nikaAPI?.clearMemories) return;
    await window.nikaAPI.clearMemories();
    setMemories([]);
  };

  const handleResetMind = async () => {
    if (!window.nikaAPI?.resetMind) return;
    const reset = await window.nikaAPI.resetMind();
    setMind(reset);
    onMindChange?.(reset);
  };

  const currentTabTitle = TABS.find((t) => t.id === activeTab)?.label ?? "Settings";

  return (
    <div className="nika-modal-backdrop" onClick={onClose}>
      <div className="nika-settings-shell" onClick={(e) => e.stopPropagation()}>
        <aside className="nika-settings-nav">
          <div className="nika-settings-nav-title">Pengaturan NIKA</div>
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`nika-nav-item ${activeTab === tab.id ? "active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </aside>

        <section className="nika-settings-body">
          <header className="nika-settings-header">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 15, fontWeight: 600, color: "#f8fafc" }}>
                {currentTabTitle}
              </span>
              {syncState === "saving" && (
                <span style={{ fontSize: 11.5, color: "#7dd3fc" }}>Menyimpan...</span>
              )}
              {syncState === "saved" && (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 11.5,
                    color: "#34d399"
                  }}
                >
                  <Check size={12} /> Tersimpan real-time
                </span>
              )}
            </div>
            <button className="nika-btn" type="button" onClick={onClose} title="Tutup">
              <X size={14} /> Tutup
            </button>
          </header>

          <div className="nika-settings-content">
            {saveError && (
              <div
                className="nika-card"
                style={{ borderColor: "rgba(251,113,133,0.45)", color: "#fecdd3", fontSize: 12 }}
              >
                Gagal sinkron: {saveError}
              </div>
            )}

            {activeTab === "ai" && (
              <>
                <div className="nika-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>9Router AI Gateway</div>
                    <div style={{ fontSize: 12, color: "#94a3b8" }}>
                      {modelStatus || "Uji koneksi & muat daftar model aktif"}
                    </div>
                  </div>
                  <button
                    className="nika-btn active"
                    type="button"
                    onClick={() => void handleTestModels()}
                    disabled={testingModels}
                  >
                    {testingModels ? "Memuat..." : "Test & Load Models"}
                  </button>
                </div>

                <div className="nika-field-grid">
                  <label className="nika-field">
                    Base URL
                    <input
                      className="nika-input"
                      value={draft.ai.baseUrl}
                      onChange={(e) =>
                        applyDebounced({
                          ...draft,
                          ai: { ...draft.ai, baseUrl: e.target.value }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    API Key
                    <input
                      className="nika-input"
                      type="password"
                      value={draft.ai.apiKey}
                      onChange={(e) =>
                        applyDebounced({
                          ...draft,
                          ai: { ...draft.ai, apiKey: e.target.value }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    Model
                    <select
                      className="nika-select"
                      value={draft.ai.model}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          ai: { ...draft.ai, model: e.target.value }
                        })
                      }
                    >
                      <option value="auto">auto (First Available)</option>
                      {models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.id} ({m.ownedBy})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="nika-field">
                    Reasoning Effort
                    <select
                      className="nika-select"
                      value={draft.ai.reasoningEffort}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          ai: {
                            ...draft.ai,
                            reasoningEffort: e.target.value as AppSettings["ai"]["reasoningEffort"]
                          }
                        })
                      }
                    >
                      <option value="none">None (Tercepat)</option>
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                    </select>
                  </label>
                  <label className="nika-field">
                    Temperature ({draft.ai.temperature})
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={draft.ai.temperature}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          ai: { ...draft.ai, temperature: Number(e.target.value) }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    Max Tokens ({draft.ai.maxTokens})
                    <input
                      type="range"
                      min={256}
                      max={4096}
                      step={128}
                      value={draft.ai.maxTokens}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          ai: { ...draft.ai, maxTokens: Number(e.target.value) }
                        })
                      }
                    />
                  </label>
                </div>
              </>
            )}

            {activeTab === "persona" && (
              <>
                <div className="nika-field-grid">
                  <label className="nika-field">
                    Preset Persona
                    <select
                      className="nika-select"
                      value={draft.persona.preset}
                      onChange={(e) => handlePresetChange(e.target.value as PersonaPresetId)}
                    >
                      {PERSONA_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                      <option value="custom">Custom</option>
                    </select>
                  </label>
                  <label className="nika-field">
                    Nama Karakter
                    <input
                      className="nika-input"
                      value={draft.persona.name}
                      onChange={(e) =>
                        applyDebounced({
                          ...draft,
                          persona: { ...draft.persona, name: e.target.value }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    Panggilan ke User
                    <input
                      className="nika-input"
                      value={draft.persona.userCallName}
                      placeholder="kamu / kakak / nama"
                      onChange={(e) =>
                        applyDebounced({
                          ...draft,
                          persona: { ...draft.persona, userCallName: e.target.value }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    Gaya Bicara
                    <input
                      className="nika-input"
                      value={draft.persona.speakingStyle}
                      onChange={(e) =>
                        applyDebounced({
                          ...draft,
                          persona: {
                            ...draft.persona,
                            preset: "custom",
                            speakingStyle: e.target.value
                          }
                        })
                      }
                    />
                  </label>
                </div>
                <label className="nika-field" style={{ marginBottom: 12 }}>
                  Kepribadian / Sifat
                  <textarea
                    className="nika-textarea"
                    value={draft.persona.personality}
                    onChange={(e) =>
                      applyDebounced({
                        ...draft,
                        persona: {
                          ...draft.persona,
                          preset: "custom",
                          personality: e.target.value
                        }
                      })
                    }
                  />
                </label>
                <label className="nika-field" style={{ marginBottom: 12 }}>
                  Backstory Singkat
                  <textarea
                    className="nika-textarea"
                    value={draft.persona.backstory}
                    onChange={(e) =>
                      applyDebounced({
                        ...draft,
                        persona: {
                          ...draft.persona,
                          preset: "custom",
                          backstory: e.target.value
                        }
                      })
                    }
                  />
                </label>
                <label className="nika-field">
                  Instruksi Tambahan
                  <input
                    className="nika-input"
                    value={draft.persona.customInstructions}
                    placeholder="Contoh: Suka bahas game & anime, tetap santai..."
                    onChange={(e) =>
                      applyDebounced({
                        ...draft,
                        persona: { ...draft.persona, customInstructions: e.target.value }
                      })
                    }
                  />
                </label>
              </>
            )}

            {activeTab === "voice" && (
              <>
                <div className="nika-field-grid">
                  <label className="nika-field">
                    STT Language
                    <select
                      className="nika-select"
                      value={draft.voice.sttLanguage}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: {
                            ...draft.voice,
                            sttLanguage: e.target.value as AppSettings["voice"]["sttLanguage"]
                          }
                        })
                      }
                    >
                      <option value="auto">Auto Detect (ID / EN)</option>
                      <option value="id">Indonesian (id)</option>
                      <option value="en">English (en)</option>
                    </select>
                  </label>
                  <label className="nika-field">
                    STT Model
                    <select
                      className="nika-select"
                      value={draft.voice.sttModel}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, sttModel: e.target.value }
                        })
                      }
                    >
                      <option value="sherpa-zipformer-id-en">
                        Sherpa Streaming (ID + EN, Real-time)
                      </option>
                      <option value="tiny">Whisper tiny (fastest)</option>
                      <option value="base">Whisper base</option>
                      <option value="small">Whisper small</option>
                      <option value="medium">Whisper medium</option>
                      <option value="large-v3-turbo">Whisper large-v3-turbo</option>
                    </select>
                  </label>
                  <label className="nika-field">
                    Perangkat Komputasi (CPU / GPU)
                    <select
                      className="nika-select"
                      value={draft.voice.computeDevice ?? "auto"}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: {
                            ...draft.voice,
                            computeDevice: e.target.value as "auto" | "cuda" | "cpu"
                          }
                        })
                      }
                    >
                      <option value="auto">Auto (GPU CUDA jika tersedia)</option>
                      <option value="cuda">GPU NVIDIA (CUDA)</option>
                      <option value="cpu">CPU Only</option>
                    </select>
                  </label>
                  <label className="nika-field">
                    VAD Sensitivity ({draft.voice.vadThreshold})
                    <input
                      type="range"
                      min={0.2}
                      max={0.8}
                      step={0.05}
                      value={draft.voice.vadThreshold}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, vadThreshold: Number(e.target.value) }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    End-of-Speech Silence ({draft.voice.vadMinSilenceMs} ms)
                    <input
                      type="range"
                      min={250}
                      max={1000}
                      step={50}
                      value={draft.voice.vadMinSilenceMs}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, vadMinSilenceMs: Number(e.target.value) }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    Microphone
                    <select
                      className="nika-select"
                      value={draft.voice.inputDeviceId}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, inputDeviceId: e.target.value }
                        })
                      }
                    >
                      <option value="default">System Default</option>
                      {audioInputs.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label || `Mic ${d.deviceId.slice(0, 6)}`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="nika-field">
                    Speaker / Output Audio
                    <select
                      className="nika-select"
                      value={draft.voice.outputDeviceId || "default"}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, outputDeviceId: e.target.value }
                        })
                      }
                    >
                      <option value="default">System Default</option>
                      {audioOutputs.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label || `Speaker ${d.deviceId.slice(0, 6)}`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="nika-field">
                    Wake Word
                    <input
                      className="nika-input"
                      value={draft.voice.wakeWord}
                      onChange={(e) =>
                        applyDebounced({
                          ...draft,
                          voice: { ...draft.voice, wakeWord: e.target.value }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    TTS Engine
                    <select
                      className="nika-select"
                      value={draft.voice.ttsEngine}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: {
                            ...draft.voice,
                            ttsEngine: e.target.value as AppSettings["voice"]["ttsEngine"]
                          }
                        })
                      }
                    >
                      <option value="auto">Auto (Chatterbox Lokal / VoiceStudio / Pocket ID / Kokoro EN)</option>
                      <option value="gemini-live">Gemini Live (LLM + Audio Real-Time, 0 VRAM, Multi-Key)</option>
                      <option value="supertonic">Supertonic 3 (ONNX CPU, 0 VRAM, 31 Bahasa + Tag)</option>
                      <option value="f5tts-local">F5-TTS Indo V2 (Zero-Shot Nika Clone, GPU)</option>
                      <option value="chatterbox-local">Chatterbox Lokal (Single-Model Multilingual, Ekspresif)</option>
                      <option value="voicestudio">VoiceStudio Headless (127.0.0.1:3900)</option>
                      <option value="pocket">Pocket TTS (Nika Voice Clone Offline)</option>
                      <option value="edge">Edge Neural (id-ID-GadisNeural)</option>
                      <option value="piper">Piper TTS</option>
                      <option value="kokoro">Kokoro TTS</option>
                    </select>
                  </label>
                  {draft.voice.ttsEngine === "gemini-live" && (
                    <div
                      style={{
                        gridColumn: "1 / -1",
                        display: "grid",
                        gap: 10,
                        padding: 12,
                        borderRadius: 10,
                        border: "1px solid rgba(56, 189, 248, 0.35)",
                        background: "rgba(15, 23, 42, 0.45)"
                      }}
                    >
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
                        <label className="nika-field">
                          Gemini Live Voice
                          <select
                            className="nika-select"
                            value={draft.ai.geminiVoice || "Aoede"}
                            onChange={(e) =>
                              applyInstant({
                                ...draft,
                                ai: { ...draft.ai, geminiVoice: e.target.value }
                              })
                            }
                          >
                            {["Aoede", "Leda", "Kore", "Zephyr", "Puck", "Charon", "Fenrir", "Orus"].map((v) => (
                              <option key={v} value={v}>
                                {v}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="nika-field">
                          Mode Rotasi Key
                          <select
                            className="nika-select"
                            value={draft.ai.geminiKeyMode || "fallback"}
                            onChange={(e) =>
                              applyInstant({
                                ...draft,
                                ai: {
                                  ...draft.ai,
                                  geminiKeyMode: e.target.value as "fallback" | "round-robin"
                                }
                              })
                            }
                          >
                            <option value="fallback">Fallback (Ganti saat limit)</option>
                            <option value="round-robin">Round-Robin (Bagi rata)</option>
                          </select>
                        </label>
                        <label className="nika-field">
                          Gemini Live Model
                          <input
                            className="nika-input"
                            value={draft.ai.geminiModel || "models/gemini-live-1"}
                            placeholder="models/gemini-live-1"
                            onChange={(e) =>
                              applyInstant({
                                ...draft,
                                ai: { ...draft.ai, geminiModel: e.target.value }
                              })
                            }
                          />
                        </label>
                      </div>
                      <label className="nika-field">
                        Gemini API Keys (1 key per baris — otomatis rotasi saat limit)
                        <textarea
                          className="nika-textarea"
                          rows={4}
                          placeholder={"AIzaSy...key1\nAIzaSy...key2\nAIzaSy...key3"}
                          value={geminiKeysText}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setGeminiKeysText(raw);
                            const keys = raw
                              .split(/\r?\n|,/)
                              .map((s) => s.trim())
                              .filter(Boolean);
                            applyInstant({
                              ...draft,
                              ai: { ...draft.ai, geminiApiKeys: keys }
                            });
                          }}
                        />
                      </label>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, opacity: 0.85 }}>
                        <span>
                          Total key aktif: <strong>{(draft.ai.geminiApiKeys ?? []).length}</strong>
                          {(draft.ai.geminiApiKeys ?? []).length > 0
                            ? ` (${(draft.ai.geminiApiKeys ?? [])
                                .map((k) => (k.length > 8 ? `${k.slice(0, 4)}...${k.slice(-4)}` : "****"))
                                .join(", ")})`
                            : ""}
                        </span>
                        {(draft.ai.geminiApiKeys ?? []).length > 1 && (
                          <button
                            type="button"
                            className="nika-btn"
                            onClick={() => {
                              const keys = draft.ai.geminiApiKeys ?? [];
                              if (keys.length < 2) return;
                              const rotated = [...keys.slice(1), keys[0]];
                              setGeminiKeysText(rotated.join("\n"));
                              applyInstant({
                                ...draft,
                                ai: { ...draft.ai, geminiApiKeys: rotated }
                              });
                            }}
                          >
                            Ganti Key Utama ↻
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {draft.voice.ttsEngine === "supertonic" && (
                    <label className="nika-field">
                      Supertonic 3 Voice Preset
                      <select
                        className="nika-select"
                        value={["NIKA", "F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"].includes(draft.voice.ttsVoiceId) ? draft.voice.ttsVoiceId : "F1"}
                        onChange={(e) =>
                          applyInstant({
                            ...draft,
                            voice: { ...draft.voice, ttsVoiceId: e.target.value }
                          })
                        }
                      >
                        <option value="NIKA">NIKA — Custom Clone (nika_style.json)</option>
                        <option value="F1">F1 — Female (Natural)</option>
                        <option value="F2">F2 — Female</option>
                        <option value="F3">F3 — Female</option>
                        <option value="F4">F4 — Female</option>
                        <option value="F5">F5 — Female</option>
                        <option value="M1">M1 — Male</option>
                        <option value="M2">M2 — Male</option>
                        <option value="M3">M3 — Male</option>
                        <option value="M4">M4 — Male</option>
                        <option value="M5">M5 — Male</option>
                      </select>
                    </label>
                  )}
                  <label className="nika-field">
                    Speaking Speed ({draft.voice.ttsSpeed}x)
                    <input
                      type="range"
                      min={0.6}
                      max={1.5}
                      step={0.05}
                      value={draft.voice.ttsSpeed}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, ttsSpeed: Number(e.target.value) }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    Karakter Suara Nika
                    <select
                      className="nika-select"
                      value={draft.voice.voiceTone ?? "auto"}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: {
                            ...draft.voice,
                            voiceTone: e.target.value as NonNullable<AppSettings["voice"]["voiceTone"]>
                          }
                        })
                      }
                    >
                      <option value="auto">Auto (Ikuti Emosi & Tag)</option>
                      <option value="energik">Energik / Semangat</option>
                      <option value="mellow">Mellow / Hangat Lembut</option>
                      <option value="menggoda">Menggoda / Berbisik Manis</option>
                      <option value="tengil">Tengil / Usil Ceria</option>
                    </select>
                  </label>
                  <label className="nika-field">
                    Jeda Napas Antar Kalimat ({draft.voice.sentencePauseMs ?? 480} ms)
                    <input
                      type="range"
                      min={100}
                      max={2000}
                      step={50}
                      value={draft.voice.sentencePauseMs ?? 480}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, sentencePauseMs: Number(e.target.value) }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    Tarik Napas Natural
                    <select
                      className="nika-select"
                      value={(draft.voice.breathAudioEnabled ?? true) ? "true" : "false"}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, breathAudioEnabled: e.target.value === "true" }
                        })
                      }
                    >
                      <option value="true">Aktif (Natural Inhale)</option>
                      <option value="false">Nonaktif (Hening Saja)</option>
                    </select>
                  </label>
                  <label className="nika-field">
                    Volume Tarik Napas ({Math.round((draft.voice.breathVolume ?? 0.1) * 100)}%)
                    <input
                      type="range"
                      min={0}
                      max={0.5}
                      step={0.02}
                      value={draft.voice.breathVolume ?? 0.1}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, breathVolume: Number(e.target.value) }
                        })
                      }
                    />
                  </label>
                  <label className="nika-field">
                    Potong Ucapan (Speech Interruption)
                    <select
                      className="nika-select"
                      value={(draft.voice.bargeInEnabled ?? true) ? "true" : "false"}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, bargeInEnabled: e.target.value === "true" }
                        })
                      }
                    >
                      <option value="true">Aktif (Boleh Potong Ucapan)</option>
                      <option value="false">Nonaktif</option>
                    </select>
                  </label>
                  <label className="nika-field">
                    Filter Pembicara (Voice Privacy)
                    <select
                      className="nika-select"
                      value={(draft.voice.ownerOnlyMode ?? false) ? "true" : "false"}
                      onChange={(e) =>
                        applyInstant({
                          ...draft,
                          voice: { ...draft.voice, ownerOnlyMode: e.target.value === "true" }
                        })
                      }
                    >
                      <option value="false">Semua Orang</option>
                      <option value="true">Hanya Pemilik (Speaker 1)</option>
                    </select>
                  </label>
                </div>

                <div className="nika-card">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                      Pengenalan Suara Pembicara (Speaker Recognition)
                    </div>
                    {speakers.length > 0 && (
                      <button
                        className="nika-btn danger"
                        type="button"
                        onClick={async () => {
                          await fetch(`http://${draft.voice.host}:${draft.voice.port}/speakers`, {
                            method: "DELETE"
                          }).catch(() => {});
                          setSpeakers([]);
                        }}
                      >
                        Reset Speaker
                      </button>
                    )}
                  </div>
                  {speakers.length === 0 ? (
                    <div style={{ fontSize: 12, color: "#94a3b8" }}>
                      Belum ada profil suara terekam. Bicara lewat mic agar Nika otomatis mengenali dan membedakan suara orang.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {speakers.map((s) => (
                        <div key={s.id} className="nika-boot-row" style={{ gap: 10 }}>
                          <input
                            className="nika-input"
                            style={{ flex: 1, minWidth: 0, maxWidth: 240, padding: "4px 8px" }}
                            value={s.label}
                            onChange={(e) => {
                              const val = e.target.value;
                              setSpeakers((prev) =>
                                prev.map((item) => (item.id === s.id ? { ...item, label: val } : item))
                              );
                            }}
                            onBlur={(e) => {
                              void fetch(
                                `http://${draft.voice.host}:${draft.voice.port}/speakers/rename`,
                                {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({ id: s.id, label: e.target.value })
                                }
                              ).catch(() => {});
                            }}
                          />
                          <span style={{ fontSize: 11.5, color: "#94a3b8" }}>
                            {s.samples} sampel suara
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}

            {activeTab === "memory" && (
              <>
                {mind && (
                  <div className="nika-card">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                      <div>
                        <span style={{ fontSize: 12, color: "#94a3b8" }}>Mood Saat Ini: </span>
                        <strong style={{ fontSize: 14, color: "#7dd3fc" }}>{mind.mood}</strong>
                      </div>
                      <button className="nika-btn" type="button" onClick={() => void handleResetMind()}>
                        Reset Mood
                      </button>
                    </div>
                    <div className="nika-field-grid" style={{ marginBottom: 0 }}>
                      {[
                        { label: "Happiness", val: mind.happiness },
                        { label: "Affection", val: mind.affection },
                        { label: "Energy", val: mind.energy },
                        { label: "Trust", val: mind.trust }
                      ].map((m) => (
                        <div key={m.label}>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                            <span style={{ color: "#cbd5e1" }}>{m.label}</span>
                            <span style={{ color: "#94a3b8", fontVariantNumeric: "tabular-nums" }}>{m.val}%</span>
                          </div>
                          <div className="nika-meter-track">
                            <div className="nika-meter-fill" style={{ width: `${m.val}%` }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                  <input
                    className="nika-input"
                    placeholder="Tambah memori baru tentangmu..."
                    value={newMemoryText}
                    onChange={(e) => setNewMemoryText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleAddMemory();
                      }
                    }}
                  />
                  <button className="nika-btn active" type="button" onClick={() => void handleAddMemory()}>
                    Tambah
                  </button>
                  {memories.length > 0 && (
                    <button className="nika-btn danger" type="button" onClick={() => void handleClearMemories()}>
                      Hapus Semua
                    </button>
                  )}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {memories.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "#94a3b8", padding: "12px 0" }}>
                      Belum ada memori tersimpan. Nika otomatis mengingat fakta penting saat ngobrol.
                    </div>
                  ) : (
                    memories.map((m) => (
                      <div
                        key={m.id}
                        className="nika-boot-row"
                        style={{ padding: "8px 12px" }}
                      >
                        <span>
                          <strong style={{ color: "#c084fc", marginRight: 8 }}>[{m.category}]</strong>
                          {m.content}
                        </span>
                        <button
                          className="nika-btn"
                          type="button"
                          style={{ padding: "2px 8px" }}
                          onClick={() => void handleDeleteMemory(m.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}

            {activeTab === "live" && (
              <>
                <div className="nika-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>TikTok Live Host (Zythera)</div>
                      <div style={{ fontSize: 12, color: liveStatus?.connected ? "#34d399" : "#94a3b8" }}>
                        {liveStatus?.connected
                          ? `LIVE @${liveStatus.username ?? "-"} • ${liveStatus.viewerCount} penonton • antrean ${liveStatus.queueSize}`
                          : "Belum terhubung ke room live"}
                      </div>
                    </div>
                    <button
                      className="nika-btn active"
                      type="button"
                      disabled={demoRunning}
                      onClick={() => {
                        setDemoRunning(true);
                        setLiveError(null);
                        void window.nikaAPI
                          .runTikTokLiveDemo()
                          .then((res) => {
                            setDemoResult(res);
                            if (onRunLivePrompt) {
                              const top = res.ordered[0];
                              const topLine = top
                                ? top.type === "gift"
                                  ? `Sapa dan ucapkan terima kasih hangat ke @${top.user} yang baru kirim ${top.giftName ?? "gift"} x${top.giftCount ?? 1}.`
                                  : `Jawab pertanyaan dari @${top.user}: "${top.text ?? ""}" dengan santai.`
                                : "";
                              const repoHint = res.idleTurn?.repo
                                ? `Repo trending pilihan: ${res.idleTurn.repo.fullName} (${res.idleTurn.repo.language}).`
                                : "";
                              const combined = [
                                "Kamu sedang live streaming santai sebagai Nika dari tim Zythera (zythera.ai.id). JANGAN pernah bilang 'chat lagi sepi' atau baca instruksi sistem.",
                                topLine,
                                "Setelah menyapa atau menjawab, lanjutkan transisi natural seperti manusia: tanya penonton lagi pada ngulik apa hari ini, lalu bilang 'sambil nunggu kalian komen, kita bahas apa ya? Oke, aku coba cari dulu deh repo yang lagi trending dan asik buat dibahas.'",
                                repoHint,
                                "Tulis 2-4 kalimat lisan pendek dengan tanda baca lengkap (titik, koma, tanda tanya) agar nada bacanya enak dan tidak kaku."
                              ]
                                .filter(Boolean)
                                .join("\n");
                              onRunLivePrompt(combined);
                            }
                            if (res.ordered[0]?.type === "gift") {
                              onPreviewAvatar?.({
                                giftName: res.ordered[0].giftName,
                                giftCount: res.ordered[0].giftCount
                              });
                            }
                          })
                          .catch((err) =>
                            setLiveError(err instanceof Error ? err.message : String(err))
                          )
                          .finally(() => setDemoRunning(false));
                      }}
                    >
                      {demoRunning ? "Menjalankan Demo..." : "Tes Demo Live"}
                    </button>
                  </div>

                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      className="nika-input"
                      style={{ flex: 1 }}
                      placeholder="@username TikTok yang sedang live"
                      value={liveUsername}
                      onChange={(e) => setLiveUsername(e.target.value)}
                    />
                    {liveStatus?.connected ? (
                      <button
                        className="nika-btn"
                        type="button"
                        disabled={liveBusy}
                        onClick={() => {
                          setLiveBusy(true);
                          setLiveError(null);
                          void window.nikaAPI
                            .disconnectTikTokLive()
                            .then(setLiveStatus)
                            .catch((err) =>
                              setLiveError(err instanceof Error ? err.message : String(err))
                            )
                            .finally(() => setLiveBusy(false));
                        }}
                      >
                        Putus
                      </button>
                    ) : (
                      <button
                        className="nika-btn"
                        type="button"
                        disabled={liveBusy || !liveUsername.trim()}
                        onClick={() => {
                          setLiveBusy(true);
                          setLiveError(null);
                          void window.nikaAPI
                            .connectTikTokLive(liveUsername)
                            .then(setLiveStatus)
                            .catch((err) =>
                              setLiveError(err instanceof Error ? err.message : String(err))
                            )
                            .finally(() => setLiveBusy(false));
                        }}
                      >
                        {liveBusy ? "Menghubungkan..." : "Connect Live"}
                      </button>
                    )}
                  </div>

                  {(liveError || liveStatus?.lastError) && (
                    <div style={{ fontSize: 12, color: "#fda4af" }}>
                      {liveError || liveStatus?.lastError}
                    </div>
                  )}

                  <div
                    style={{
                      marginTop: 8,
                      paddingTop: 10,
                      borderTop: "1px solid rgba(255,255,255,0.08)",
                      display: "grid",
                      gap: 8
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong style={{ fontSize: 12.5, color: "#fde68a" }}>
                        💖 Saweria Alert & Leaderboard
                      </strong>
                      <span style={{ fontSize: 11.5, color: saweriaStatus?.connected ? "#86efac" : "#94a3b8" }}>
                        {saweriaStatus?.connected
                          ? `Terhubung (${saweriaStatus.totalReceived} saweran)`
                          : saweriaStatus?.connecting
                            ? "Menghubungkan..."
                            : "Belum terhubung"}
                      </span>
                    </div>

                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        className="nika-input"
                        style={{ flex: 1 }}
                        placeholder="Stream Key atau URL Overlay Saweria (https://saweria.co/widgets/alert?streamKey=...)"
                        value={saweriaKey}
                        onChange={(e) => setSaweriaKey(e.target.value)}
                      />
                      {saweriaStatus?.connected ? (
                        <button
                          className="nika-btn"
                          type="button"
                          disabled={saweriaBusy}
                          onClick={() => {
                            setSaweriaBusy(true);
                            setSaweriaError(null);
                            void window.nikaAPI
                              .disconnectSaweria()
                              .then(setSaweriaStatus)
                              .catch((err) =>
                                setSaweriaError(err instanceof Error ? err.message : String(err))
                              )
                              .finally(() => setSaweriaBusy(false));
                          }}
                        >
                          Putus
                        </button>
                      ) : (
                        <button
                          className="nika-btn"
                          type="button"
                          disabled={saweriaBusy || !saweriaKey.trim()}
                          onClick={() => {
                            setSaweriaBusy(true);
                            setSaweriaError(null);
                            void window.nikaAPI
                              .connectSaweria(saweriaKey)
                              .then(setSaweriaStatus)
                              .catch((err) =>
                                setSaweriaError(err instanceof Error ? err.message : String(err))
                              )
                              .finally(() => setSaweriaBusy(false));
                          }}
                        >
                          Connect Saweria
                        </button>
                      )}
                    </div>

                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        className="nika-btn"
                        type="button"
                        onClick={() => {
                          void window.nikaAPI.testSaweriaDonation({
                            donator: "Sultan Zythera",
                            amount: 50000,
                            message: "Semangat terus Nika, cek bio zythera.web.id!"
                          });
                        }}
                      >
                        Tes Saweran (Rp 50rb)
                      </button>
                      <button
                        className="nika-btn"
                        type="button"
                        onClick={() => {
                          void window.nikaAPI.resetSaweriaLeaderboard().then(setSaweriaStatus);
                        }}
                      >
                        Reset Leaderboard
                      </button>
                    </div>

                    {(saweriaError || saweriaStatus?.lastError) && (
                      <div style={{ fontSize: 12, color: "#fda4af" }}>
                        {saweriaError || saweriaStatus?.lastError}
                      </div>
                    )}
                  </div>

                  <div
                    style={{
                      marginTop: 8,
                      paddingTop: 10,
                      borderTop: "1px solid rgba(255,255,255,0.08)",
                      display: "grid",
                      gap: 6
                    }}
                  >
                    <strong style={{ fontSize: 12.5, color: "#67e8f9" }}>
                      🌐 Browser Source Overlay (TikTok LIVE Studio / OBS)
                    </strong>
                    <div style={{ fontSize: 11.5, color: "#94a3b8" }}>
                      Tempel URL ini di TikTok LIVE Studio → Add Source → Link/Browser Source (800×1000, 60fps) supaya transparan 100% dan anti-lag:
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        className="nika-input"
                        style={{ flex: 1 }}
                        readOnly
                        value="http://localhost:3950/overlay"
                      />
                      <button
                        className="nika-btn"
                        type="button"
                        onClick={() =>
                          void navigator.clipboard?.writeText("http://localhost:3950/overlay")
                        }
                      >
                        Salin URL
                      </button>
                    </div>
                  </div>

                  <div
                    style={{
                      marginTop: 8,
                      paddingTop: 10,
                      borderTop: "1px solid rgba(255,255,255,0.08)",
                      display: "grid",
                      gap: 6
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong style={{ fontSize: 12.5, color: "#a7f3d0" }}>
                        📷 Virtual Camera (UnityCapture)
                      </strong>
                      <span
                        style={{
                          fontSize: 11.5,
                          color: vcamStatus?.receiverConnected
                            ? "#86efac"
                            : vcamStatus?.running
                              ? "#fde68a"
                              : "#94a3b8"
                        }}
                      >
                        {vcamStatus?.receiverConnected
                          ? `Streaming ke TikTok Studio (${vcamStatus.framesSent} frame)`
                          : vcamStatus?.running
                            ? "Aktif — pilih 'Unity Video Capture' di TikTok Studio"
                            : "Nonaktif"}
                      </span>
                    </div>
                    <div style={{ fontSize: 11.5, color: "#94a3b8" }}>
                      Pastikan driver UnityCapture sudah terinstall di Windows, lalu nyalakan Virtual Cam di bawah dan pilih kamera <strong>Unity Video Capture</strong> di TikTok LIVE Studio.
                    </div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      {vcamStatus?.running ? (
                        <button
                          className="nika-btn"
                          type="button"
                          onClick={() => {
                            setVcamError(null);
                            void window.nikaAPI
                              .stopVirtualCam()
                              .then(setVcamStatus)
                              .catch((err) =>
                                setVcamError(err instanceof Error ? err.message : String(err))
                              );
                          }}
                        >
                          Stop Virtual Cam
                        </button>
                      ) : (
                        <button
                          className="nika-btn"
                          type="button"
                          onClick={() => {
                            setVcamError(null);
                            void window.nikaAPI
                              .startVirtualCam()
                              .then(setVcamStatus)
                              .catch((err) =>
                                setVcamError(err instanceof Error ? err.message : String(err))
                              );
                          }}
                        >
                          Start Virtual Cam
                        </button>
                      )}
                    </div>
                    {(vcamError || vcamStatus?.lastError) && (
                      <div style={{ fontSize: 12, color: "#fda4af" }}>
                        {vcamError || vcamStatus?.lastError}
                      </div>
                    )}
                    <label className="nika-field" style={{ marginTop: 4 }}>
                      Output Suara Nika (Pilih Speaker atau CABLE Input)
                      <select
                        className="nika-select"
                        value={draft.voice.outputDeviceId || "default"}
                        onChange={(e) =>
                          applyInstant({
                            ...draft,
                            voice: { ...draft.voice, outputDeviceId: e.target.value }
                          })
                        }
                      >
                        <option value="default">System Default</option>
                        {audioOutputs.map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label || `Speaker ${d.deviceId.slice(0, 6)}`}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {onPreviewAvatar && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, paddingTop: 4 }}>
                      <span style={{ fontSize: 11.5, color: "#94a3b8", width: "100%" }}>
                        Trigger Demo Pose Gift:
                      </span>
                      {[
                        { label: "Rose", giftName: "Rose", giftCount: 1 },
                        { label: "Galaxy", giftName: "Galaxy", giftCount: 1 },
                        { label: "Music DJ", giftName: "Music", giftCount: 1 },
                        { label: "Coffee", giftName: "Coffee", giftCount: 1 },
                        { label: "GG Clap", giftName: "GG", giftCount: 1 }
                      ].map((g) => (
                        <button
                          key={g.label}
                          type="button"
                          className="nika-btn"
                          style={{ fontSize: 11.5, padding: "4px 9px" }}
                          onClick={() =>
                            onPreviewAvatar({ giftName: g.giftName, giftCount: g.giftCount })
                          }
                        >
                          {g.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {demoResult && (
                  <div className="nika-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>Hasil Simulasi Demo</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                      <div style={{ color: "#94a3b8", fontWeight: 600 }}>Filter Event Masuk:</div>
                      {demoResult.accepted.map((ev, idx) => (
                        <div key={`${ev.user}-${idx}`} style={{ color: ev.accepted ? "#cbd5e1" : "#fda4af" }}>
                          {ev.accepted ? "✓" : "✕ [SPAM]"} <b>{ev.user}</b> ({ev.type}): {ev.detail}
                        </div>
                      ))}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                      <div style={{ color: "#94a3b8", fontWeight: 600 }}>Urutan Prioritas Dibaca Nika:</div>
                      {demoResult.ordered.map((ev, idx) => (
                        <div key={`ord-${ev.user}-${idx}`} style={{ color: "#a7f3d0" }}>
                          {idx + 1}. <b>{ev.user}</b> ({ev.type}) — {ev.text ?? `${ev.giftName ?? ""} x${ev.giftCount ?? 1}`}
                        </div>
                      ))}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                      <div style={{ color: "#94a3b8", fontWeight: 600 }}>
                        Prompt Saat Chat Sepi ({demoResult.idleTurn.kind}):
                      </div>
                      <div style={{ color: "#e2e8f0", whiteSpace: "pre-wrap", lineHeight: 1.45 }}>
                        {demoResult.idleTurn.prompt}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            {activeTab === "system" && (
              <div className="nika-field-grid">
                <label className="nika-field">
                  Bahasa Utama
                  <select
                    className="nika-select"
                    value={draft.ui.language}
                    onChange={(e) =>
                      applyInstant({
                        ...draft,
                        ui: { ...draft.ui, language: e.target.value as "id" | "en" }
                      })
                    }
                  >
                    <option value="id">Indonesia</option>
                    <option value="en">English</option>
                  </select>
                </label>
                <label className="nika-field">
                  Always on Top
                  <select
                    className="nika-select"
                    value={draft.ui.alwaysOnTop ? "true" : "false"}
                    onChange={(e) =>
                      applyInstant({
                        ...draft,
                        ui: { ...draft.ui, alwaysOnTop: e.target.value === "true" }
                      })
                    }
                  >
                    <option value="false">Normal Window</option>
                    <option value="true">Selalu di Atas (Always on Top)</option>
                  </select>
                </label>
                <label className="nika-field">
                  Kamera (Webcam Device)
                  <select
                    className="nika-select"
                    value={draft.ui.cameraDeviceId ?? "default"}
                    onChange={(e) =>
                      applyInstant({
                        ...draft,
                        ui: { ...draft.ui, cameraDeviceId: e.target.value }
                      })
                    }
                  >
                    <option value="default">System Default</option>
                    {videoInputs.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || `Camera ${d.deviceId.slice(0, 6)}`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="nika-field">
                  Resolusi Kamera
                  <select
                    className="nika-select"
                    value={draft.ui.cameraResolution ?? "1280x720"}
                    onChange={(e) =>
                      applyInstant({
                        ...draft,
                        ui: {
                          ...draft.ui,
                          cameraResolution: e.target.value as
                            | "auto"
                            | "320x240"
                            | "640x360"
                            | "640x480"
                            | "1280x720"
                        }
                      })
                    }
                  >
                    <option value="1280x720">1280x720 (720p HD, Rekomendasi)</option>
                    <option value="640x360">640x360 (Widescreen 16:9, Aman)</option>
                    <option value="640x480">640x480 (Standard 4:3, 30fps)</option>
                    <option value="320x240">320x240 (Ultra Ringan, 15fps)</option>
                    <option value="auto">Auto (Default Kamera)</option>
                  </select>
                </label>
                <label className="nika-field">
                  Backend Kamera
                  <select
                    className="nika-select"
                    value={draft.ui.cameraBackend ?? "ffmpeg-dshow"}
                    onChange={(e) =>
                      applyInstant({
                        ...draft,
                        ui: {
                          ...draft.ui,
                          cameraBackend: e.target.value as "auto" | "ffmpeg-dshow" | "webrtc"
                        }
                      })
                    }
                  >
                    <option value="ffmpeg-dshow">DirectShow (ffmpeg - Bypass Crash)</option>
                    <option value="auto">Auto (WebRTC + Fallback ffmpeg)</option>
                    <option value="webrtc">Browser WebRTC (getUserMedia)</option>
                  </select>
                </label>

                {onPreviewAvatar && (
                  <div
                    className="nika-card"
                    style={{
                      gridColumn: "1 / -1",
                      display: "flex",
                      flexDirection: "column",
                      gap: 10
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                      Demo Ekspresi & Pose Acting (Keshin2D)
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {(
                        [
                          "neutral",
                          "happy",
                          "laugh",
                          "excited",
                          "love",
                          "shy",
                          "smug",
                          "thinking",
                          "surprised",
                          "confused",
                          "sleepy",
                          "sad",
                          "angry"
                        ] as EmotionType[]
                      ).map((emo) => (
                        <button
                          key={emo}
                          type="button"
                          className="nika-btn"
                          style={{ fontSize: 11.5, padding: "4px 8px" }}
                          onClick={() => onPreviewAvatar({ emotion: emo })}
                        >
                          {emo}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {(
                        [
                          "wave",
                          "heart_pose",
                          "celebrate",
                          "dance",
                          "clap",
                          "peace_sign",
                          "salute",
                          "shy_fidget",
                          "shock_jump",
                          "dramatic_gasp",
                          "nod",
                          "tilt",
                          "cheer",
                          "thinking_pose",
                          "bow"
                        ] as AvatarGestureType[]
                      ).map((pose) => (
                        <button
                          key={pose}
                          type="button"
                          className="nika-btn active"
                          style={{ fontSize: 11.5, padding: "4px 8px" }}
                          onClick={() => onPreviewAvatar({ gesture: pose })}
                        >
                          {pose}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
