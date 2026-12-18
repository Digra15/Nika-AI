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
import type { AvatarGestureType } from "../avatar/AvatarController";
import { AvatarScene } from "../avatar/AvatarScene";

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
  liveStatus: { connected: boolean; username: string | null; viewerCount: number };
  saweriaToast: { donator: string; formattedAmount: string; message: string } | null;
  saweriaLeaderboard: Array<{ donator: string; formattedTotal: string; count: number }>;
  subtitleText?: string;
  subtitleStartedAt?: number;
  subtitleDurationMs?: number;
  liveSpotlight?: LiveSpotlightCard | null;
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
  const [controlsOpen, setControlsOpen] = useState(false);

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
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    document.body.style.overflow = "hidden";

    const es = new EventSource("http://localhost:3950/events");
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as Partial<OverlayState>;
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

          {state.liveChatFeed && state.liveChatFeed.length > 0 && (
            <div
              style={{
                position: "absolute",
                left: 14,
                bottom: 54,
                zIndex: 18,
                width: 240,
                display: "flex",
                flexDirection: "column",
                gap: 5,
                pointerEvents: "none"
              }}
            >
              {state.liveChatFeed.slice(-5).map((item) => (
                <div
                  key={item.id}
                  style={{
                    padding: "6px 9px",
                    borderRadius: 10,
                    background: "rgba(9, 13, 30, 0.72)",
                    border: "1px solid rgba(56, 239, 255, 0.28)",
                    backdropFilter: "blur(6px)",
                    fontSize: 11.5,
                    lineHeight: 1.3,
                    color: "#f8fafc",
                    boxShadow: "0 4px 12px rgba(0,0,0,0.28)",
                    display: "flex",
                    alignItems: "center",
                    gap: 7
                  }}
                >
                  {item.avatarUrl ? (
                    <img
                      src={item.avatarUrl}
                      alt={item.user}
                      referrerPolicy="no-referrer"
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: "50%",
                        objectFit: "cover",
                        flexShrink: 0,
                        border: "1px solid rgba(192, 132, 252, 0.6)"
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: "50%",
                        flexShrink: 0,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 10,
                        fontWeight: 800,
                        background: "rgba(168, 85, 247, 0.35)",
                        border: "1px solid rgba(192, 132, 252, 0.6)",
                        color: "#f3e8ff"
                      }}
                    >
                      {(item.user || "?").slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div style={{ minWidth: 0 }}>
                    <span
                      style={{
                        fontWeight: 700,
                        color:
                          item.kind === "gift"
                            ? "#fde047"
                            : item.kind === "join"
                              ? "#67e8f9"
                              : "#c084fc"
                      }}
                    >
                      @{item.user}
                    </span>{" "}
                    <span style={{ opacity: 0.92 }}>{item.text}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          {state.giftMiniGame && state.giftMiniGame.expiresAt > Date.now() && (
            <div
              style={{
                position: "absolute",
                right: 14,
                bottom: 54,
                zIndex: 19,
                width: 245,
                padding: "9px 11px",
                borderRadius: 12,
                background: "rgba(15, 10, 36, 0.84)",
                border: "1px solid rgba(244, 114, 182, 0.55)",
                backdropFilter: "blur(8px)",
                boxShadow: "0 0 18px rgba(168, 85, 247, 0.35)",
                color: "#f8fafc",
                pointerEvents: "none"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 10.5, fontWeight: 800, color: "#f472b6", letterSpacing: 0.6 }}>
                <span>🎮 {state.giftMiniGame.title}</span>
                <span style={{ color: "#fde047" }}>{state.giftMiniGame.giftName}</span>
              </div>
              <div style={{ fontSize: 11, color: "#cbd5e1", marginTop: 3 }}>
                Trigger: <strong style={{ color: "#67e8f9" }}>@{state.giftMiniGame.triggeredBy}</strong>
              </div>
              <div style={{ fontSize: 11.5, color: "#f8fafc", marginTop: 4, fontWeight: 600 }}>
                {state.giftMiniGame.winner
                  ? `🏆 Pemenang: @${state.giftMiniGame.winner}!`
                  : state.giftMiniGame.instruction}
              </div>
              {state.giftMiniGame.kind === "boss_raid" && state.giftMiniGame.bossMaxHp && (
                <div style={{ marginTop: 6 }}>
                  <div style={{ height: 7, borderRadius: 99, background: "rgba(255,255,255,0.14)", overflow: "hidden" }}>
                    <div
                      style={{
                        height: "100%",
                        width: `${Math.max(0, Math.min(100, ((state.giftMiniGame.bossHp ?? 0) / state.giftMiniGame.bossMaxHp) * 100))}%`,
                        background: "linear-gradient(90deg, #f43f5e, #a855f7)",
                        transition: "width 0.25s ease"
                      }}
                    />
                  </div>
                  <div style={{ fontSize: 10, color: "#fda4af", marginTop: 2, textAlign: "right" }}>
                    HP {state.giftMiniGame.bossHp ?? 0} / {state.giftMiniGame.bossMaxHp}
                  </div>
                </div>
              )}
              {state.giftMiniGame.kind === "dance_fever" && (
                <div style={{ fontSize: 11, color: "#fde047", marginTop: 4, fontWeight: 700 }}>
                  ⚡ Combo: {state.giftMiniGame.score ?? 1}x
                </div>
              )}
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
          activeTool={state.activeTool}
          cameraActive={state.cameraActive}
          petMode={true}
          subtitleText={state.subtitleText}
          subtitleStartedAt={state.subtitleStartedAt}
          subtitleDurationMs={state.subtitleDurationMs}
          liveSpotlight={state.liveSpotlight}
          avatarStyle={avatarStyle}
          audioPipeline={stubAudioPipeline}
        />
      </div>

      {/* Hover-revealed Browser Background Customizer */}
      <div
        onMouseEnter={() => setControlsOpen(true)}
        onMouseLeave={() => setControlsOpen(false)}
        style={{
          position: "absolute",
          bottom: 12,
          left: 12,
          zIndex: 30,
          display: "flex",
          flexDirection: "column",
          gap: 6
        }}
      >
        {controlsOpen ? (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              background: "rgba(15, 12, 28, 0.86)",
              border: "1px solid rgba(255,255,255,0.16)",
              backdropFilter: "blur(14px)",
              color: "#e2e8f0",
              fontSize: 12,
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 6,
              maxWidth: 460
            }}
          >
            {(Object.keys(BG_PRESETS) as Array<keyof typeof BG_PRESETS>).map((key) => (
              <button
                key={key}
                type="button"
                className="nika-btn"
                style={{
                  fontSize: 11.5,
                  padding: "4px 8px",
                  borderColor: bgPreset === key ? "#a855f7" : undefined
                }}
                onClick={() => setBgPreset(key)}
              >
                {BG_PRESETS[key].label}
              </button>
            ))}

            <label
              className="nika-btn"
              style={{ fontSize: 11.5, padding: "3px 8px", display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}
            >
              Warna
              <input
                type="color"
                value={customColor}
                onChange={(e) => {
                  setCustomColor(e.target.value);
                  setBgPreset("custom-color");
                }}
                style={{ width: 20, height: 18, border: "none", background: "none", padding: 0, cursor: "pointer" }}
              />
            </label>

            <label
              className="nika-btn"
              style={{ fontSize: 11.5, padding: "4px 8px", cursor: "pointer" }}
            >
              Upload BG
              <input
                type="file"
                accept="image/*"
                onChange={handleImageUpload}
                style={{ display: "none" }}
              />
            </label>

            <button
              type="button"
              className="nika-btn"
              style={{ fontSize: 11.5, padding: "4px 8px" }}
              onClick={() => setShowHud((v) => !v)}
            >
              {showHud ? "Sembunyikan HUD" : "Tampilkan HUD"}
            </button>

            <button
              type="button"
              className="nika-btn"
              style={{
                fontSize: 11.5,
                padding: "4px 8px",
                borderColor: avatarStyle === "wireframe" ? "#f472b6" : "#a855f7"
              }}
              onClick={() => setAvatarStyle((s) => (s === "wireframe" ? "anime" : "wireframe"))}
            >
              {avatarStyle === "wireframe" ? "🌐 Avatar: Wireframe 3D" : "🎀 Avatar: Anime 2D"}
            </button>
          </div>
        ) : (
          <div
            style={{
              padding: "4px 9px",
              borderRadius: 999,
              background: "rgba(15, 12, 28, 0.38)",
              border: "1px solid rgba(255,255,255,0.12)",
              color: "rgba(255,255,255,0.65)",
              fontSize: 11,
              cursor: "pointer"
            }}
          >
            🎨 BG & HUD
          </div>
        )}
      </div>
    </div>
  );
};
