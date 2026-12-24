import React, { Suspense, useEffect, useRef, useState } from "react";
import type {
  AvatarActivityState,
  EmotionType,
  LiveSpotlightCard,
  MoodType
} from "../../shared/types/index";
import type { AudioPipeline } from "../audio/AudioPipeline";
import type { AvatarGestureType, AvatarTransformType } from "./AvatarController";
import type { NikaGiftPropType } from "./NikaGiftProps3D";
import { Nika2DAvatar, type HudLayout, type HudVisibility } from "./Nika2DAvatar";
import nikaVrmUrl from "../assets/avatar/nika_3d.vrm?url";
import nikaMaleVrmUrl from "../assets/avatar/nika_male_3d.vrm?url";

const LazyAvatar3DCanvas = React.lazy(() => import("./Avatar3DCanvas"));

interface AvatarSceneProps {
  avatarBase64: string | null;
  avatarState: AvatarActivityState;
  emotion: EmotionType;
  mood?: MoodType;
  gestureSignal?: { type: AvatarGestureType; seq: number } | null;
  transformSignal?: { type: AvatarTransformType; prop?: NikaGiftPropType; seq: number; label?: string } | null;
  activeTool?: string | null;
  cameraActive?: boolean;
  petMode?: boolean;
  virtualCamActive?: boolean;
  subtitleText?: string;
  subtitleStartedAt?: number;
  subtitleDurationMs?: number;
  liveSpotlight?: LiveSpotlightCard | null;
  mvpUser?: { user: string; score: number } | null;
  hudVisibility?: HudVisibility;
  hudLayout?: HudLayout;
  avatarStyle?: "anime" | "wireframe";
  avatarGender?: "female" | "male";
  brandName?: string;
  avatarScale?: number;
  audioPipeline: AudioPipeline;
}

export const AvatarScene: React.FC<AvatarSceneProps> = (props) => {
  const sceneWrapRef = useRef<HTMLDivElement | null>(null);
  const [activeCoinFx, setActiveCoinFx] = useState<{ code: string; text: string } | null>(null);

  useEffect(() => {
    const raw = props.transformSignal?.label ?? "";
    if (!props.transformSignal?.seq) return;
    if (raw.startsWith("FX:")) {
      const sep = raw.indexOf("|");
      const code = sep > 0 ? raw.slice(3, sep) : raw.slice(3);
      const text = sep > 0 ? raw.slice(sep + 1) : code;
      setActiveCoinFx({ code, text });
      const ms = code === "LEGENDARY" || code === "BOSS" || code === "SHUTDOWN" ? 5000 : code === "FLIP" ? 4500 : 3400;
      const timer = window.setTimeout(() => setActiveCoinFx(null), ms);
      return () => window.clearTimeout(timer);
    }
    if (/ERROR/i.test(raw)) {
      setActiveCoinFx({ code: "RED_GLITCH", text: raw });
      const timer = window.setTimeout(() => setActiveCoinFx(null), 2800);
      return () => window.clearTimeout(timer);
    }
  }, [props.transformSignal?.seq, props.transformSignal?.label]);

  if (!props.avatarBase64 && props.avatarStyle === "wireframe") {
    return (
      <div ref={sceneWrapRef} style={{ position: "relative", width: "100%", height: "100%" }}>
        <div
          style={{
            position: "absolute",
            inset: 0,
            transform: [
              props.avatarScale && props.avatarScale !== 1 ? `scale(${props.avatarScale})` : "",
              activeCoinFx?.code === "FLIP" ? "rotate(180deg)" : ""
            ]
              .filter(Boolean)
              .join(" ") || undefined,
            transformOrigin: "center 45%",
            transition: "transform 0.35s ease"
          }}
        >
          <Suspense fallback={null}>
            <LazyAvatar3DCanvas
              avatarBase64={null}
              avatarUrl={props.avatarGender === "male" ? nikaMaleVrmUrl : nikaVrmUrl}
              wireframeHolo={true}
              avatarGender={props.avatarGender}
              avatarState={props.avatarState}
              emotion={props.emotion}
              mood={props.mood}
              gestureSignal={props.gestureSignal}
              transformSignal={props.transformSignal}
              activeTool={props.activeTool}
              cameraActive={props.cameraActive}
              petMode={true}
              audioPipeline={props.audioPipeline}
            />
          </Suspense>
        </div>
        <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
          <Nika2DAvatar
            avatarState={props.avatarState}
            emotion={props.emotion}
            mood={props.mood}
            gestureSignal={props.gestureSignal}
            activeTool={props.activeTool}
            cameraActive={props.cameraActive}
            transparentBackground={true}
            virtualCamActive={props.virtualCamActive}
            virtualCamUnderlayRef={sceneWrapRef}
            subtitleText={props.subtitleText}
            subtitleStartedAt={props.subtitleStartedAt}
            subtitleDurationMs={props.subtitleDurationMs}
            liveSpotlight={props.liveSpotlight}
            mvpUser={props.mvpUser}
            hudVisibility={props.hudVisibility}
            hudLayout={props.hudLayout}
            avatarStyle="anime"
            brandName={props.brandName}
            hideCharacter={true}
            audioPipeline={props.audioPipeline}
          />
        </div>
        {activeCoinFx && (
          <div
            className={`nika-fx-overlay ${
              activeCoinFx.code === "GREEN_GLITCH"
                ? "nika-fx-green-glitch"
                : activeCoinFx.code === "RED_GLITCH"
                  ? "nika-error-glitch"
                  : activeCoinFx.code === "BSOD"
                    ? "nika-fx-bsod"
                    : activeCoinFx.code === "SHOCK"
                      ? "nika-fx-shock"
                      : activeCoinFx.code === "CRASH"
                        ? "nika-fx-crash"
                        : activeCoinFx.code === "FIRE"
                          ? "nika-fx-fire"
                          : activeCoinFx.code === "PORTAL"
                            ? "nika-fx-portal"
                            : activeCoinFx.code === "BOSS"
                              ? "nika-fx-boss"
                              : activeCoinFx.code === "SHUTDOWN"
                                ? "nika-fx-shutdown"
                                : activeCoinFx.code === "LEGENDARY"
                                  ? "nika-fx-legendary"
                                  : ""
            }`}
          >
            {activeCoinFx.code === "ERROR_POPUP" ? (
              <div className="nika-fx-popup-card">
                <div style={{ fontWeight: 800, marginBottom: 6 }}>⚠ UNINSTALLING.EXE</div>
                <div>Menghapus sistem sendiri... 84%</div>
              </div>
            ) : (
              <div className="nika-error-banner">{activeCoinFx.text}</div>
            )}
          </div>
        )}
      </div>
    );
  }

  if (!props.avatarBase64) {
    return (
      <Nika2DAvatar
        avatarState={props.avatarState}
        emotion={props.emotion}
        mood={props.mood}
        gestureSignal={props.gestureSignal}
        activeTool={props.activeTool}
        cameraActive={props.cameraActive}
        transparentBackground={props.petMode}
        virtualCamActive={props.virtualCamActive}
        subtitleText={props.subtitleText}
        subtitleStartedAt={props.subtitleStartedAt}
        subtitleDurationMs={props.subtitleDurationMs}
        liveSpotlight={props.liveSpotlight}
        mvpUser={props.mvpUser}
        hudVisibility={props.hudVisibility}
        hudLayout={props.hudLayout}
        avatarStyle={props.avatarStyle}
        audioPipeline={props.audioPipeline}
      />
    );
  }

  return (
    <Suspense
      fallback={
        <Nika2DAvatar
          avatarState={props.avatarState}
          emotion={props.emotion}
          mood={props.mood}
          gestureSignal={props.gestureSignal}
          activeTool={props.activeTool}
          cameraActive={props.cameraActive}
          transparentBackground={props.petMode}
          virtualCamActive={props.virtualCamActive}
          subtitleText={props.subtitleText}
          subtitleStartedAt={props.subtitleStartedAt}
          subtitleDurationMs={props.subtitleDurationMs}
          liveSpotlight={props.liveSpotlight}
          mvpUser={props.mvpUser}
          audioPipeline={props.audioPipeline}
        />
      }
    >
      <LazyAvatar3DCanvas {...props} />
    </Suspense>
  );
};
