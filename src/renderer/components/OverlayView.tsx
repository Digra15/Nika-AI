import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AvatarActivityState, EmotionType, MoodType } from "../../shared/types/index";
import type { AudioPipeline } from "../audio/AudioPipeline";
import type { AvatarGestureType } from "../avatar/AvatarController";
import { AvatarScene } from "../avatar/AvatarScene";

interface OverlayState {
  avatarState: AvatarActivityState;
  emotion: EmotionType;
  mood: MoodType;
  affection: number;
  mouthVolume: number;
  activeTool: string | null;
  cameraActive: boolean;
  gestureSignal: { type: AvatarGestureType; seq: number } | null;
  liveStatus: { connected: boolean; username: string | null; viewerCount: number };
  saweriaToast: { donator: string; formattedAmount: string; message: string } | null;
  saweriaLeaderboard: Array<{ donator: string; formattedTotal: string; count: number }>;
}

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

  const mouthVolumeRef = useRef(0);
  mouthVolumeRef.current = state.mouthVolume;

  const stubAudioPipeline = useMemo(
    () =>
      ({
        getMouthMetrics: () => {
          const v = mouthVolumeRef.current;
          return { volume: v, aa: v, ih: v * 0.4, ou: v * 0.3, ee: v * 0.2, oh: v * 0.3 };
        }
      }) as unknown as AudioPipeline,
    []
  );

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    document.body.style.overflow = "hidden";

    const es = new EventSource("http://127.0.0.1:3950/events");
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

  return (
    <div
      style={{
        width: "100vw",
        height: "100vh",
        position: "relative",
        background: "transparent",
        overflow: "hidden"
      }}
    >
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
            💖 SAWERIA · {state.saweriaToast.donator} · {state.saweriaToast.formattedAmount}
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
            🏆 Top Sawer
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

      <AvatarScene
        avatarBase64={null}
        avatarState={state.avatarState}
        emotion={state.emotion}
        mood={state.mood}
        gestureSignal={state.gestureSignal}
        activeTool={state.activeTool}
        cameraActive={state.cameraActive}
        petMode={true}
        audioPipeline={stubAudioPipeline}
      />
    </div>
  );
};
