import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AvatarActivityState,
  EmotionType,
  GiftMiniGameState,
  LiveChatFeedItem,
  LiveSpotlightCard,
  MoodType
} from "../../shared/types/index";
import type { AudioPipeline } from "../audio/AudioPipeline";
import { MEME_SFX_LIST, playMemeSfx, resolveMemeSfxForGift, type MemeSfxKind } from "../audio/memeSfx";
import {
  resolveGiftReaction,
  type AvatarGestureType,
  type AvatarTransformType
} from "../avatar/AvatarController";
import type { NikaGiftPropType } from "../avatar/NikaGiftProps3D";
import { AvatarScene } from "../avatar/AvatarScene";
import type { HudElementKey, HudLayout, HudVisibility } from "../avatar/Nika2DAvatar";

const HUD_EDIT_ITEMS: Array<{ key: HudElementKey; label: string; ax: number; ay: number }> = [
  { key: "mvp", label: "MVP", ax: 0.5, ay: 0.135 },
  { key: "commands", label: "Command", ax: 0.5, ay: 0.175 },
  { key: "disapa", label: "DISAPA", ax: 0.5, ay: 0.565 },
  { key: "spotlight", label: "Spotlight", ax: 0.5, ay: 0.67 },
  { key: "subtitle", label: "Subtitle", ax: 0.5, ay: 0.89 },
  { key: "equalizer", label: "Equalizer", ax: 0.5, ay: 0.955 }
];

interface OverlayState {
  avatarState: AvatarActivityState;
  emotion: EmotionType;
  mood: MoodType;
  affection: number;
  mouthVolume: number;
  mouthMetrics?: { volume: number; aa: number; ih: number; ou: number; ee: number; oh: number };
  activeTool: string | null;
  cameraActive: boolean;
  gestureSignal: { type: AvatarGestureType; seq: number } | null;
  transformSignal?: { type: AvatarTransformType; prop?: NikaGiftPropType; seq: number; label?: string } | null;
  liveStatus: { connected: boolean; username: string | null; viewerCount: number };
  saweriaToast: { donator: string; formattedAmount: string; message: string } | null;
  saweriaLeaderboard: Array<{ donator: string; formattedTotal: string; count: number }>;
  subtitleText?: string;
  subtitleStartedAt?: number;
  subtitleDurationMs?: number;
  liveSpotlight?: LiveSpotlightCard | null;
  mvpUser?: { user: string; score: number } | null;
  sfxEvent?: { kind: MemeSfxKind; seq: number } | null;
  liveSubMode?: "solo" | "pk" | "cohost";
  pkOpponent?: string;
  liveChatFeed?: LiveChatFeedItem[];
  giftMiniGame?: GiftMiniGameState | null;
}

type BgPresetId = "auto" | "cyber" | "dark" | "green" | "blue" | "transparent" | "custom-color" | "custom-image";

const AUTO_THEMES = [
  "radial-gradient(circle at 50% 40%, #3b0764 0%, #1e1b4b 45%, #090612 100%)",
  "radial-gradient(circle at 42% 38%, #0e7490 0%, #172554 48%, #060914 100%)",
  "radial-gradient(circle at 58% 42%, #831843 0%, #311042 48%, #0a0514 100%)",
  "radial-gradient(circle at 48% 36%, #065f46 0%, #0f172a 50%, #050811 100%)",
  "radial-gradient(circle at 52% 44%, #4338ca 0%, #1e1b4b 48%, #070612 100%)"
];

const BG_PRESETS: Record<Exclude<BgPresetId, "custom-color" | "custom-image">, { label: string; css: string }> = {
  auto: {
    label: "Auto Dinamis",
    css: AUTO_THEMES[0]
  },
  cyber: {
    label: "Cyber Neon",
    css: AUTO_THEMES[0]
  },
  dark: {
    label: "Studio Dark",
    css: "radial-gradient(circle at 50% 45%, #1e293b 0%, #09090b 85%)"
  },
  green: {
    label: "Chroma Green",
    css: "#00ff00"
  },
  blue: {
    label: "Chroma Blue",
    css: "#0047bb"
  },
  transparent: {
    label: "Transparan",
    css: "transparent"
  }
};

export const OverlayView: React.FC = () => {
  const [state, setState] = useState<OverlayState>({
    avatarState: "idle",
    emotion: "neutral",
    mood: "cheerful",
    affection: 75,
    mouthVolume: 0,
    activeTool: null,
    cameraActive: false,
    gestureSignal: null,
    liveStatus: { connected: false, username: null, viewerCount: 0 },
    saweriaToast: null,
    saweriaLeaderboard: []
  });

  const [bgPreset, setBgPreset] = useState<BgPresetId>(() => {
    const saved = localStorage.getItem("nika_overlay_bg_preset") as BgPresetId | null;
    return saved || "auto";
  });
  const [autoThemeIdx, setAutoThemeIdx] = useState(0);
  const [customColor, setCustomColor] = useState<string>(
    () => localStorage.getItem("nika_overlay_bg_color") || "#1a1033"
  );
  const [customImage, setCustomImage] = useState<string>(
    () => localStorage.getItem("nika_overlay_bg_image") || ""
  );
  const [showHud, setShowHud] = useState<boolean>(
    () => localStorage.getItem("nika_overlay_show_hud") !== "0"
  );
  const [avatarStyle, setAvatarStyle] = useState<"wireframe" | "anime">(() => {
    const saved = localStorage.getItem("nika_overlay_avatar_style_v4");
    return saved === "anime" ? "anime" : "wireframe";
  });
  const [avatarGender, setAvatarGender] = useState<"female" | "male">(() => {
    const saved = localStorage.getItem("nika_overlay_avatar_gender");
    return saved === "male" ? "male" : "female";
  });
  const [brandName, setBrandName] = useState<string>(() => {
    return localStorage.getItem("nika_overlay_brand_name") ?? "";
  });
  const [avatarScale, setAvatarScale] = useState<number>(() => {
    const saved = Number(localStorage.getItem("nika_overlay_avatar_scale"));
    return Number.isFinite(saved) && saved >= 0.45 && saved <= 1.6 ? saved : 1;
  });
  const [hudVisibility, setHudVisibility] = useState<HudVisibility>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("nika_overlay_hud_prefs") || "null");
      if (saved && typeof saved === "object") return saved as HudVisibility;
    } catch {
      // Ignore corrupt prefs
    }
    return { mvp: true, disapa: true, spotlight: true, subtitle: true, equalizer: true, commands: true };
  });
  const [hudLayout, setHudLayout] = useState<HudLayout>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("nika_overlay_hud_layout") || "null");
      if (saved && typeof saved === "object") return saved as HudLayout;
    } catch {
      // Ignore corrupt layout
    }
    return {};
  });
  const [editHudMode, setEditHudMode] = useState(false);
  const [webModeAvailable, setWebModeAvailable] = useState(false);
  const [webAiMode, setWebAiMode] = useState<"auto" | "gemini-live" | "pipecat">("auto");
  const [webKeysText, setWebKeysText] = useState("");
  const [webKeyMode, setWebKeyMode] = useState<"fallback" | "round-robin">("fallback");
  const [webVoice, setWebVoice] = useState("Aoede");
  const [webGeminiModel, setWebGeminiModel] = useState("models/gemini-live-1");
  const [webRouterUrl, setWebRouterUrl] = useState("http://127.0.0.1:20128/v1");
  const [webRouterKey, setWebRouterKey] = useState("");
  const [webRouterModel, setWebRouterModel] = useState("");
  const [webTtsEngine, setWebTtsEngine] = useState("pocket");
  const [webTtsVoiceId, setWebTtsVoiceId] = useState("NIKA");
  const [webSystemPrompt, setWebSystemPrompt] = useState("");
  const [webTiktok, setWebTiktok] = useState("");
  const [webTestChat, setWebTestChat] = useState("");
  const [webStatusMsg, setWebStatusMsg] = useState<string | null>(null);
  useEffect(() => {
    void fetch("/api/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        setWebModeAvailable(true);
        setWebAiMode(data.aiMode === "gemini-live" || data.aiMode === "pipecat" ? data.aiMode : "auto");
        setWebKeysText(Array.isArray(data.geminiApiKeys) ? data.geminiApiKeys.join("\n") : "");
        setWebKeyMode(data.geminiKeyMode === "round-robin" ? "round-robin" : "fallback");
        setWebVoice(data.geminiVoice || "Aoede");
        setWebGeminiModel(data.geminiModel || "models/gemini-live-1");
        setWebRouterUrl(data.routerBaseUrl || "http://127.0.0.1:20128/v1");
        setWebRouterKey(data.routerApiKey || "");
        setWebRouterModel(data.routerModel || "");
        setWebTtsEngine(data.ttsEngine || "pocket");
        setWebTtsVoiceId(data.ttsVoiceId || "NIKA");
        setWebSystemPrompt(data.systemPrompt || "");
        setWebTiktok(data.tiktokUsername || "");
      })
      .catch(() => {});
  }, []);
  const saveWebSettings = async () => {
    const geminiApiKeys = webKeysText.split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean);
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aiMode: webAiMode,
        geminiApiKeys,
        geminiKeyMode: webKeyMode,
        geminiVoice: webVoice,
        geminiModel: webGeminiModel,
        routerBaseUrl: webRouterUrl,
        routerApiKey: webRouterKey,
        routerModel: webRouterModel,
        ttsEngine: webTtsEngine,
        ttsVoiceId: webTtsVoiceId,
        systemPrompt: webSystemPrompt,
        tiktokUsername: webTiktok
      })
    });
    setWebStatusMsg(res.ok ? `✓ Tersimpan (${webAiMode}, ${geminiApiKeys.length} key)` : "Gagal simpan");
  };
  const connectWebLive = async () => {
    setWebStatusMsg("Menghubungkan...");
    const res = await fetch("/api/live/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: webTiktok })
    });
    const data = await res.json().catch(() => ({}));
    setWebStatusMsg(res.ok ? `✓ Live @${data.username || webTiktok}` : data.error || "Gagal connect");
  };
  const disconnectWebLive = async () => {
    await fetch("/api/live/disconnect", { method: "POST" });
    setWebStatusMsg("Disconnected");
  };
  const sendWebTestChat = async () => {
    const text = webTestChat.trim();
    if (!text) return;
    setWebTestChat("");
    await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text })
    });
    setWebStatusMsg("Mengirim ke Gemini Live...");
  };
  const dragRef = useRef<{
    key: HudElementKey;
    startX: number;
    startY: number;
    origDx: number;
    origDy: number;
  } | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const lastSfxSeqRef = useRef<number>(0);

  const mouthMetricsRef = useRef({ volume: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
  mouthMetricsRef.current = state.mouthMetrics ?? {
    volume: state.mouthVolume,
    aa: state.mouthVolume,
    ih: 0,
    ou: 0,
    ee: 0,
    oh: 0
  };

  const stubAudioPipeline = useMemo(
    () =>
      ({
        getMouthMetrics: () => mouthMetricsRef.current
      }) as unknown as AudioPipeline,
    []
  );

  useEffect(() => {
    localStorage.setItem("nika_overlay_bg_preset", bgPreset);
  }, [bgPreset]);

  useEffect(() => {
    localStorage.setItem("nika_overlay_bg_color", customColor);
  }, [customColor]);

  useEffect(() => {
    localStorage.setItem("nika_overlay_show_hud", showHud ? "1" : "0");
  }, [showHud]);

  useEffect(() => {
    localStorage.setItem("nika_overlay_avatar_style_v4", avatarStyle);
  }, [avatarStyle]);

  useEffect(() => {
    localStorage.setItem("nika_overlay_avatar_gender", avatarGender);
  }, [avatarGender]);

  useEffect(() => {
    localStorage.setItem("nika_overlay_brand_name", brandName);
  }, [brandName]);

  useEffect(() => {
    localStorage.setItem("nika_overlay_avatar_scale", String(avatarScale));
  }, [avatarScale]);

  useEffect(() => {
    localStorage.setItem("nika_overlay_hud_prefs", JSON.stringify(hudVisibility));
  }, [hudVisibility]);

  useEffect(() => {
    localStorage.setItem("nika_overlay_hud_layout", JSON.stringify(hudLayout));
  }, [hudLayout]);

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    document.body.style.overflow = "hidden";

    const es = new EventSource("http://localhost:3950/events");
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as Partial<OverlayState>;
        if (data.sfxEvent && data.sfxEvent.seq > lastSfxSeqRef.current) {
          lastSfxSeqRef.current = data.sfxEvent.seq;
          playMemeSfx(data.sfxEvent.kind);
        }
        setState((prev) => ({ ...prev, ...data }));
      } catch {
        // Ignore malformed SSE packet
      }
    };
    return () => es.close();
  }, []);

  useEffect(() => {
    if (bgPreset !== "auto") return;
    const timer = window.setInterval(() => {
      setAutoThemeIdx((i) => (i + 1) % AUTO_THEMES.length);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [bgPreset]);

  const backgroundStyle: React.CSSProperties =
    bgPreset === "custom-image" && customImage
      ? {
          backgroundImage: `url(${customImage})`,
          backgroundSize: "cover",
          backgroundPosition: "center"
        }
      : bgPreset === "custom-color"
        ? { background: customColor }
        : bgPreset === "auto"
          ? { background: AUTO_THEMES[autoThemeIdx], transition: "background 2.4s ease" }
          : { background: BG_PRESETS[bgPreset === "custom-image" ? "cyber" : bgPreset].css };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      try {
        localStorage.setItem("nika_overlay_bg_image", dataUrl);
      } catch {
        // Ignore quota exceeded for very large images
      }
      setCustomImage(dataUrl);
      setBgPreset("custom-image");
    };
    reader.readAsDataURL(file);
  };

  return (
    <div
      style={{
        width: "100vw",
        height: "100vh",
        position: "relative",
        overflow: "hidden",
        ...backgroundStyle
      }}
    >
      {showHud && (
        <>
          <div className="nika-hud-top-left">
            {state.liveStatus.connected && (
              <span className="nika-pill live">
                <span className="nika-hud-dot live" />
                LIVE {state.liveStatus.username ? `@${state.liveStatus.username}` : ""} · 👥{" "}
                {state.liveStatus.viewerCount}
              </span>
            )}
            {state.liveSubMode === "pk" && (
              <span
                className="nika-pill"
                style={{
                  background: "rgba(225, 29, 72, 0.85)",
                  borderColor: "rgba(251, 113, 133, 0.7)",
                  color: "#fff"
                }}
              >
                ⚔️ PK{state.pkOpponent ? ` vs ${state.pkOpponent}` : ""}
              </span>
            )}
            {state.liveSubMode === "cohost" && (
              <span
                className="nika-pill"
                style={{
                  background: "rgba(14, 165, 233, 0.85)",
                  borderColor: "rgba(56, 189, 248, 0.7)",
                  color: "#fff"
                }}
              >
                🎙️ CO-HOST{state.pkOpponent ? ` · ${state.pkOpponent}` : ""}
              </span>
            )}
            <span className="nika-pill bio">🔗 zythera.web.id</span>
          </div>

          {state.saweriaToast && (
            <div className="nika-saweria-toast">
              <div style={{ fontSize: 12, fontWeight: 700, color: "#fde68a" }}>
                💖 {state.liveStatus.connected ? "Apresiasi" : "SAWERIA"} · {state.saweriaToast.donator} ·{" "}
                {state.saweriaToast.formattedAmount}
              </div>
              {state.saweriaToast.message && (
                <div style={{ fontSize: 12.5, marginTop: 3, color: "#ffffff" }}>
                  “{state.saweriaToast.message}”
                </div>
              )}
            </div>
          )}

          {state.saweriaLeaderboard.length > 0 && (
            <div className="nika-saweria-board">
              <div style={{ fontWeight: 700, color: "#fde68a", marginBottom: 5 }}>
                🏆 {state.liveStatus.connected ? "Top Support" : "Top Sawer"}
              </div>
              <div style={{ display: "grid", gap: 4 }}>
                {state.saweriaLeaderboard.slice(0, 3).map((entry, idx) => (
                  <div
                    key={entry.donator}
                    style={{ display: "flex", justifyContent: "space-between", gap: 6 }}
                  >
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {idx === 0 ? "🥇" : idx === 1 ? "🥈" : "🥉"} {entry.donator}
                    </span>
                    <span style={{ color: "#fcd34d", fontWeight: 600, flexShrink: 0 }}>
                      {entry.formattedTotal}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <AvatarScene
          avatarBase64={null}
          avatarState={state.avatarState}
          emotion={state.emotion}
          mood={state.mood}
          gestureSignal={state.gestureSignal}
          transformSignal={state.transformSignal}
          activeTool={state.activeTool}
          cameraActive={state.cameraActive}
          petMode={true}
          subtitleText={state.subtitleText}
          subtitleStartedAt={state.subtitleStartedAt}
          subtitleDurationMs={state.subtitleDurationMs}
          liveSpotlight={state.liveSpotlight}
          mvpUser={state.mvpUser}
          hudVisibility={hudVisibility}
          hudLayout={hudLayout}
          avatarStyle={avatarStyle}
          avatarGender={avatarGender}
          brandName={brandName.trim() || (avatarGender === "male" ? "K . A . I" : "N . I . K . A")}
          avatarScale={avatarScale}
          audioPipeline={stubAudioPipeline}
        />
      </div>

      {/* Interactive Drag & Resize HUD Handles when Edit Mode is active */}
      {editHudMode && (
        <div
          style={{ position: "absolute", inset: 0, zIndex: 25, touchAction: "none" }}
          onPointerMove={(e) => {
            const drag = dragRef.current;
            if (!drag) return;
            const dx = Math.max(-0.48, Math.min(0.48, drag.origDx + (e.clientX - drag.startX) / window.innerWidth));
            const dy = Math.max(-0.48, Math.min(0.48, drag.origDy + (e.clientY - drag.startY) / window.innerHeight));
            setHudLayout((prev) => ({
              ...prev,
              [drag.key]: {
                dx,
                dy,
                scale: prev[drag.key]?.scale ?? 1
              }
            }));
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
        >
          {HUD_EDIT_ITEMS.map(({ key, label, ax, ay }) => {
            if (hudVisibility[key] === false) return null;
            const tf = hudLayout[key] ?? { dx: 0, dy: 0, scale: 1 };
            const leftPct = (ax + tf.dx) * 100;
            const topPct = (ay + tf.dy) * 100;
            const stepScale = (delta: number) =>
              setHudLayout((prev) => {
                const cur = prev[key] ?? { dx: 0, dy: 0, scale: 1 };
                const nextScale = Math.max(0.55, Math.min(1.8, Math.round((cur.scale + delta) * 10) / 10));
                return { ...prev, [key]: { ...cur, scale: nextScale } };
              });
            return (
              <div
                key={key}
                onPointerDown={(e) => {
                  if ((e.target as HTMLElement).tagName === "BUTTON") return;
                  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                  dragRef.current = {
                    key,
                    startX: e.clientX,
                    startY: e.clientY,
                    origDx: tf.dx,
                    origDy: tf.dy
                  };
                }}
                style={{
                  position: "absolute",
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  transform: "translate(-50%, -50%)",
                  padding: "4px 8px",
                  borderRadius: 999,
                  background: "rgba(15, 12, 32, 0.86)",
                  border: "1.5px dashed #38bdf8",
                  color: "#f8fafc",
                  fontSize: 11,
                  fontWeight: 700,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  cursor: "grab",
                  userSelect: "none",
                  whiteSpace: "nowrap",
                  boxShadow: "0 4px 14px rgba(0,0,0,0.45)"
                }}
              >
                <span>✥ {label} {Math.round(tf.scale * 100)}%</span>
                <button
                  type="button"
                  onClick={() => stepScale(-0.1)}
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 999,
                    border: "1px solid rgba(255,255,255,0.28)",
                    background: "rgba(255,255,255,0.12)",
                    color: "#fff",
                    cursor: "pointer",
                    lineHeight: 1
                  }}
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={() => stepScale(0.1)}
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 999,
                    border: "1px solid rgba(255,255,255,0.28)",
                    background: "rgba(255,255,255,0.12)",
                    color: "#fff",
                    cursor: "pointer",
                    lineHeight: 1
                  }}
                >
                  +
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* 9:16 Portrait-safe BG, HUD & Meme SFX Controls */}
      <div
        style={{
          position: "absolute",
          bottom: 10,
          left: 8,
          right: 8,
          zIndex: 30,
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-start",
          gap: 6,
          pointerEvents: "none"
        }}
      >
        {controlsOpen ? (
          <div
            style={{
              pointerEvents: "auto",
              width: "100%",
              maxWidth: 420,
              maxHeight: "62vh",
              overflowY: "auto",
              padding: "10px 11px",
              borderRadius: 12,
              background: "rgba(15, 12, 28, 0.9)",
              border: "1px solid rgba(255,255,255,0.18)",
              backdropFilter: "blur(14px)",
              color: "#e2e8f0",
              fontSize: 11.5,
              display: "grid",
              gap: 8
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontWeight: 700, color: "#e9d5ff" }}>Pengaturan Overlay (9:16)</span>
              <button
                type="button"
                className="nika-btn"
                style={{ fontSize: 11, padding: "2px 8px" }}
                onClick={() => setControlsOpen(false)}
              >
                Tutup
              </button>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
              {(Object.keys(BG_PRESETS) as Array<keyof typeof BG_PRESETS>).map((key) => (
                <button
                  key={key}
                  type="button"
                  className="nika-btn"
                  style={{
                    fontSize: 11,
                    padding: "3px 7px",
                    borderColor: bgPreset === key ? "#a855f7" : undefined
                  }}
                  onClick={() => setBgPreset(key)}
                >
                  {BG_PRESETS[key].label}
                </button>
              ))}
              <label
                className="nika-btn"
                style={{ fontSize: 11, padding: "2px 7px", display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" }}
              >
                Warna
                <input
                  type="color"
                  value={customColor}
                  onChange={(e) => {
                    setCustomColor(e.target.value);
                    setBgPreset("custom-color");
                  }}
                  style={{ width: 18, height: 16, border: "none", background: "none", padding: 0, cursor: "pointer" }}
                />
              </label>
              <label className="nika-btn" style={{ fontSize: 11, padding: "3px 7px", cursor: "pointer" }}>
                Upload BG
                <input type="file" accept="image/*" onChange={handleImageUpload} style={{ display: "none" }} />
              </label>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                className="nika-btn"
                style={{
                  fontSize: 11,
                  padding: "3px 8px",
                  borderColor: avatarStyle === "wireframe" ? "#f472b6" : "#a855f7"
                }}
                onClick={() => setAvatarStyle((s) => (s === "wireframe" ? "anime" : "wireframe"))}
              >
                {avatarStyle === "wireframe" ? "Wireframe 3D" : "Anime 2D"}
              </button>
              {avatarStyle === "wireframe" && (
                <button
                  type="button"
                  className="nika-btn"
                  style={{
                    fontSize: 11,
                    padding: "3px 8px",
                    borderColor: avatarGender === "male" ? "#38bdf8" : "#f472b6"
                  }}
                  onClick={() => setAvatarGender((g) => (g === "male" ? "female" : "male"))}
                >
                  {avatarGender === "male" ? "♂ Cowok" : "♀ Cewek"}
                </button>
              )}
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, color: "#e2e8f0" }}>
                <span>Nama</span>
                <input
                  type="text"
                  value={brandName}
                  placeholder={avatarGender === "male" ? "K . A . I" : "N . I . K . A"}
                  onChange={(e) => setBrandName(e.target.value)}
                  style={{
                    width: 118,
                    padding: "3px 8px",
                    borderRadius: 6,
                    border: "1px solid rgba(255,255,255,0.22)",
                    background: "rgba(15, 23, 42, 0.72)",
                    color: "#f8fafc",
                    fontSize: 11
                  }}
                />
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, color: "#e2e8f0" }}>
                <span>Ukuran {Math.round(avatarScale * 100)}%</span>
                <input
                  type="range"
                  min={0.45}
                  max={1.5}
                  step={0.05}
                  value={avatarScale}
                  onChange={(e) => setAvatarScale(Number(e.target.value))}
                  style={{ width: 92, cursor: "pointer" }}
                />
              </label>
            </div>

            <div style={{ fontSize: 10.5, color: "#cbd5e1", fontWeight: 600 }}>Tampilkan & Atur Posisi HUD:</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
              <button
                type="button"
                className="nika-btn"
                style={{
                  fontSize: 11,
                  padding: "3px 8px",
                  borderColor: editHudMode ? "#38bdf8" : "#c084fc",
                  background: editHudMode ? "rgba(56,189,248,0.2)" : undefined
                }}
                onClick={() => setEditHudMode((v) => !v)}
              >
                {editHudMode ? "✓ Selesai Atur Posisi" : "✋ Atur Posisi HUD"}
              </button>
              <button
                type="button"
                className="nika-btn"
                style={{ fontSize: 11, padding: "3px 8px" }}
                onClick={() => setHudLayout({})}
              >
                ↺ Reset Posisi
              </button>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
              <button
                type="button"
                className="nika-btn"
                style={{ fontSize: 11, padding: "3px 7px", borderColor: showHud ? "#22d3ee" : undefined }}
                onClick={() => setShowHud((v) => !v)}
              >
                {showHud ? "✓ Info Live" : "Info Live"}
              </button>
              {(
                [
                  ["mvp", "MVP"],
                  ["commands", "Info Command"],
                  ["disapa", "DISAPA"],
                  ["spotlight", "Spotlight"],
                  ["subtitle", "Subtitle"],
                  ["equalizer", "Equalizer"]
                ] as Array<[keyof HudVisibility, string]>
              ).map(([key, label]) => {
                const on = hudVisibility[key] !== false;
                return (
                  <button
                    key={key}
                    type="button"
                    className="nika-btn"
                    style={{ fontSize: 11, padding: "3px 7px", borderColor: on ? "#a855f7" : undefined }}
                    onClick={() => setHudVisibility((prev) => ({ ...prev, [key]: prev[key] === false }))}
                  >
                    {on ? `✓ ${label}` : label}
                  </button>
                );
              })}
            </div>

            <div style={{ fontSize: 10.5, color: "#cbd5e1", fontWeight: 600 }}>Tes Gift FX (1 – 1.000+ koin):</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {[
                { label: "1·Green", coins: 1, name: "Rose" },
                { label: "10·Error", coins: 10, name: "Gift" },
                { label: "20·Red", coins: 20, name: "Gift" },
                { label: "25·BSOD", coins: 25, name: "Gift" },
                { label: "30·Flip", coins: 30, name: "Gift" },
                { label: "50·Shock", coins: 50, name: "Gift" },
                { label: "99·Crash", coins: 99, name: "Gift" },
                { label: "100·Fire", coins: 100, name: "Gift" },
                { label: "150·Portal", coins: 150, name: "Gift" },
                { label: "500·Boss", coins: 500, name: "Gift" },
                { label: "999·Off", coins: 999, name: "Gift" },
                { label: "1000+·Max", coins: 1000, name: "Galaxy" }
              ].map((g) => (
                <button
                  key={g.coins}
                  type="button"
                  className="nika-btn"
                  style={{ fontSize: 10, padding: "2px 6px", borderColor: g.coins >= 500 ? "#facc15" : g.coins >= 100 ? "#fb923c" : "#38bdf8" }}
                  onClick={() => {
                    const r = resolveGiftReaction(g.name, 1, g.coins, avatarGender === "male");
                    const now = Date.now();
                    playMemeSfx(resolveMemeSfxForGift(r.gesture, r.transform));
                    setState((prev) => ({
                      ...prev,
                      emotion: r.emotion,
                      gestureSignal: { type: r.gesture, seq: now },
                      transformSignal: { type: r.transform, prop: r.prop, seq: now, label: r.label },
                      liveSpotlight: {
                        kind: "gift",
                        user: "TestSultan",
                        giftName: g.name,
                        giftCount: 1,
                        seq: now
                      }
                    }));
                  }}
                >
                  {g.label}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 10.5, color: "#cbd5e1", fontWeight: 600 }}>Tes SFX Meme Indo:</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
              {MEME_SFX_LIST.map((s) => (
                <button
                  key={s.kind}
                  type="button"
                  className="nika-btn"
                  style={{ fontSize: 10.5, padding: "3px 7px" }}
                  onClick={() => playMemeSfx(s.kind)}
                >
                  🔊 {s.label}
                </button>
              ))}
            </div>
            {webModeAvailable && (
              <div
                style={{
                  marginTop: 8,
                  paddingTop: 8,
                  borderTop: "1px solid rgba(255,255,255,0.12)",
                  display: "grid",
                  gap: 6,
                  maxHeight: 270,
                  overflowY: "auto",
                  paddingRight: 2
                }}
              >
                <div style={{ fontSize: 10.5, color: "#38bdf8", fontWeight: 700 }}>
                  ⚙ Settings Lengkap (Tanpa Electron · Mini-9Router + Pipecat)
                </div>
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                  <select
                    value={webAiMode}
                    onChange={(e) => setWebAiMode(e.target.value as "auto" | "gemini-live" | "pipecat")}
                    style={{ fontSize: 10.5, padding: "2px 4px", borderRadius: 5, background: "#0f172a", color: "#38bdf8", border: "1px solid rgba(56,189,248,0.4)" }}
                  >
                    <option value="auto">Auto (Gemini → Pipecat)</option>
                    <option value="pipecat">Pipecat (9Router + TTS Lokal)</option>
                    <option value="gemini-live">Gemini Live Saja</option>
                  </select>
                  <button type="button" className="nika-btn" style={{ fontSize: 10.5, padding: "3px 10px", borderColor: "#22c55e" }} onClick={() => void saveWebSettings()}>
                    💾 Simpan Semua
                  </button>
                </div>
                <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 600 }}>9Router / OpenAI-Compatible LLM + TTS Lokal:</div>
                <input
                  type="text"
                  value={webRouterUrl}
                  onChange={(e) => setWebRouterUrl(e.target.value)}
                  placeholder="Base URL (http://127.0.0.1:20128/v1)"
                  style={{ fontSize: 10.5, padding: "3px 6px", borderRadius: 5, background: "rgba(15,23,42,0.78)", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                />
                <div style={{ display: "flex", gap: 5 }}>
                  <input
                    type="password"
                    value={webRouterKey}
                    onChange={(e) => setWebRouterKey(e.target.value)}
                    placeholder="9Router API Key"
                    style={{ flex: 1, fontSize: 10.5, padding: "3px 6px", borderRadius: 5, background: "rgba(15,23,42,0.78)", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                  />
                  <input
                    type="text"
                    value={webRouterModel}
                    onChange={(e) => setWebRouterModel(e.target.value)}
                    placeholder="Model LLM"
                    style={{ flex: 1, fontSize: 10.5, padding: "3px 6px", borderRadius: 5, background: "rgba(15,23,42,0.78)", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                  />
                </div>
                <div style={{ display: "flex", gap: 5 }}>
                  <select
                    value={webTtsEngine}
                    onChange={(e) => setWebTtsEngine(e.target.value)}
                    style={{ flex: 1, fontSize: 10.5, padding: "2px 4px", borderRadius: 5, background: "#0f172a", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                  >
                    <option value="pocket">Pocket TTS (Nika Clone)</option>
                    <option value="supertonic">Supertonic 3 (0 VRAM)</option>
                    <option value="f5tts-local">F5-TTS Indo V2 (GPU)</option>
                    <option value="edge">Edge Neural</option>
                  </select>
                  <input
                    type="text"
                    value={webTtsVoiceId}
                    onChange={(e) => setWebTtsVoiceId(e.target.value)}
                    placeholder="Voice ID (NIKA / F1)"
                    style={{ flex: 1, fontSize: 10.5, padding: "3px 6px", borderRadius: 5, background: "rgba(15,23,42,0.78)", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                  />
                </div>
                <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 600 }}>Gemini Live (Opsional / Multi-Key):</div>
                <textarea
                  rows={2}
                  value={webKeysText}
                  onChange={(e) => setWebKeysText(e.target.value)}
                  placeholder={"Gemini API Keys (1 key per baris)"}
                  style={{
                    width: "100%",
                    padding: "4px 6px",
                    borderRadius: 6,
                    border: "1px solid rgba(255,255,255,0.22)",
                    background: "rgba(15, 23, 42, 0.78)",
                    color: "#f8fafc",
                    fontSize: 10.5
                  }}
                />
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                  <select
                    value={webVoice}
                    onChange={(e) => setWebVoice(e.target.value)}
                    style={{ fontSize: 10.5, padding: "2px 4px", borderRadius: 5, background: "#0f172a", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                  >
                    {["Aoede", "Leda", "Kore", "Zephyr", "Puck", "Charon", "Fenrir", "Orus"].map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                  <select
                    value={webKeyMode}
                    onChange={(e) => setWebKeyMode(e.target.value as "fallback" | "round-robin")}
                    style={{ fontSize: 10.5, padding: "2px 4px", borderRadius: 5, background: "#0f172a", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                  >
                    <option value="fallback">Fallback</option>
                    <option value="round-robin">Round-Robin</option>
                  </select>
                  <input
                    type="text"
                    value={webGeminiModel}
                    onChange={(e) => setWebGeminiModel(e.target.value)}
                    placeholder="models/gemini-live-1"
                    style={{ flex: 1, fontSize: 10.5, padding: "2px 6px", borderRadius: 5, background: "rgba(15,23,42,0.78)", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                  />
                </div>
                <textarea
                  rows={2}
                  value={webSystemPrompt}
                  onChange={(e) => setWebSystemPrompt(e.target.value)}
                  placeholder="System prompt / persona..."
                  style={{
                    width: "100%",
                    padding: "4px 6px",
                    borderRadius: 6,
                    border: "1px solid rgba(255,255,255,0.22)",
                    background: "rgba(15, 23, 42, 0.78)",
                    color: "#f8fafc",
                    fontSize: 10.5
                  }}
                />
                <div style={{ display: "flex", gap: 5 }}>
                  <input
                    type="text"
                    value={webTiktok}
                    onChange={(e) => setWebTiktok(e.target.value)}
                    placeholder="@username TikTok"
                    style={{ flex: 1, fontSize: 10.5, padding: "3px 6px", borderRadius: 5, background: "rgba(15,23,42,0.78)", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                  />
                  <button type="button" className="nika-btn" style={{ fontSize: 10.5, padding: "3px 7px", borderColor: "#22d3ee" }} onClick={() => void connectWebLive()}>
                    Connect
                  </button>
                  <button type="button" className="nika-btn" style={{ fontSize: 10.5, padding: "3px 7px" }} onClick={() => void disconnectWebLive()}>
                    Stop
                  </button>
                </div>
                <div style={{ display: "flex", gap: 5 }}>
                  <input
                    type="text"
                    value={webTestChat}
                    onChange={(e) => setWebTestChat(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && void sendWebTestChat()}
                    placeholder="Test chat..."
                    style={{ flex: 1, fontSize: 10.5, padding: "3px 6px", borderRadius: 5, background: "rgba(15,23,42,0.78)", color: "#fff", border: "1px solid rgba(255,255,255,0.2)" }}
                  />
                  <button type="button" className="nika-btn" style={{ fontSize: 10.5, padding: "3px 7px" }} onClick={() => void sendWebTestChat()}>
                    Kirim
                  </button>
                </div>
                {webStatusMsg && <div style={{ fontSize: 10, color: "#93c5fd" }}>{webStatusMsg}</div>}
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setControlsOpen(true)}
            style={{
              pointerEvents: "auto",
              padding: "5px 10px",
              borderRadius: 999,
              background: "rgba(15, 12, 28, 0.52)",
              border: "1px solid rgba(255,255,255,0.16)",
              color: "rgba(255,255,255,0.8)",
              fontSize: 11,
              cursor: "pointer"
            }}
          >
            🎨 BG & HUD
          </button>
        )}
      </div>
    </div>
  );
};
