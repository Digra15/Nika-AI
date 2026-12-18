import React, { Suspense } from "react";
import type {
  AvatarActivityState,
  EmotionType,
  LiveSpotlightCard,
  MoodType
} from "../../shared/types/index";
import type { AudioPipeline } from "../audio/AudioPipeline";
import type { AvatarGestureType } from "./AvatarController";
import { Nika2DAvatar } from "./Nika2DAvatar";

const LazyAvatar3DCanvas = React.lazy(() => import("./Avatar3DCanvas"));

interface AvatarSceneProps {
  avatarBase64: string | null;
  avatarState: AvatarActivityState;
  emotion: EmotionType;
  mood?: MoodType;
  gestureSignal?: { type: AvatarGestureType; seq: number } | null;
  activeTool?: string | null;
  cameraActive?: boolean;
  petMode?: boolean;
  virtualCamActive?: boolean;
  subtitleText?: string;
  subtitleStartedAt?: number;
  subtitleDurationMs?: number;
  liveSpotlight?: LiveSpotlightCard | null;
  avatarStyle?: "anime" | "wireframe";
  audioPipeline: AudioPipeline;
}

export const AvatarScene: React.FC<AvatarSceneProps> = (props) => {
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
          audioPipeline={props.audioPipeline}
        />
      }
    >
      <LazyAvatar3DCanvas {...props} />
    </Suspense>
  );
};
