import type { AvatarActivityState, EmotionType, MoodType } from "../../shared/types/index.js";
import type { MouthMetrics } from "../audio/AudioPipeline.js";
import type { NikaGiftPropType } from "./NikaGiftProps3D.js";

export type AvatarGestureType =
  | "none"
  | "nod"
  | "tilt"
  | "cheer"
  | "thinking_pose"
  | "bow"
  | "browsing_holo"
  | "look_camera"
  | "wave"
  | "heart_pose"
  | "celebrate"
  | "salute"
  | "shy_fidget"
  | "dance"
  | "shock_jump"
  | "clap"
  | "peace_sign"
  | "dramatic_gasp"
  | "bonk_hit"
  | "spin_dizzy";

export type AvatarTransformType =
  | "none"
  | "cyber_gold"
  | "devil_rage"
  | "ice_queen"
  | "galaxy_cosmic"
  | "rainbow_party";

export interface AvatarFrameTargets {
  bodyY: number;
  bodySX: number;
  bodySY: number;
  headX: number;
  headY: number;
  headRot: number;
  hairWindRot: number;
  hairWindX: number;
  leftArmRot: number;
  rightArmRot: number;
  eyeLookX: number;
  eyeLookY: number;
  browY: number;
  talkMix: number;
  happyMix: number;
  blushMix: number;
}

/** 1. LipSyncController — maps real-time audio metrics to 4-stage mouth openness */
export class LipSyncController {
  computeTarget(
    isTalking: boolean,
    emotion: EmotionType,
    mouth: MouthMetrics,
    t: number
  ): number {
    if (isTalking) {
      const syllableEnergy = mouth.volume * 0.75 + mouth.aa * 0.45;
      return syllableEnergy > 0.14 ? Math.min(1, (syllableEnergy - 0.1) * 1.45) : 0;
    }
    if (emotion === "laugh") {
      return 0.85 + Math.sin(t * 10) * 0.15;
    }
    if (emotion === "surprised") {
      return 0.7;
    }
    return 0;
  }

  getMouthStageIndex(talkMix: number): number | null {
    if (talkMix < 0.18) return null;
    if (talkMix < 0.42) return 0;
    if (talkMix < 0.72) return 1;
    return 2;
  }

  /** Maps spectral vowel energies (A/I/U/E/O) + openness into smooth 2D mouth scaleX/scaleY. */
  computeVowelShape(
    mouth: MouthMetrics,
    talkMix: number
  ): { vowel: "A" | "I" | "U" | "E" | "O"; scaleX: number; scaleY: number } | null {
    if (talkMix < 0.16) return null;
    const open = Math.max(0.2, Math.min(1, talkMix));

    const scores: Array<{ vowel: "A" | "I" | "U" | "E" | "O"; val: number; sx: number; sy: number }> = [
      { vowel: "A", val: mouth.aa, sx: 0.96 + open * 0.14, sy: 0.55 + open * 0.62 },
      { vowel: "I", val: mouth.ih, sx: 1.06 + open * 0.18, sy: 0.32 + open * 0.28 },
      { vowel: "U", val: mouth.ou, sx: 0.56 + open * 0.14, sy: 0.50 + open * 0.42 },
      { vowel: "E", val: mouth.ee, sx: 0.94 + open * 0.16, sy: 0.44 + open * 0.38 },
      { vowel: "O", val: mouth.oh, sx: 0.68 + open * 0.16, sy: 0.64 + open * 0.52 }
    ];

    let best = scores[0];
    for (const s of scores) {
      if (s.val > best.val) best = s;
    }
    return { vowel: best.vowel, scaleX: best.sx, scaleY: best.sy };
  }
}

/** 2. ExpressionManager — resolves active expression layer, blink rules, and cheek blush */
export class ExpressionManager {
  resolveBlushIntensity(emotion: EmotionType, mood?: MoodType): number {
    if (emotion === "shy" || emotion === "love") return 0.92;
    if (emotion === "laugh" || emotion === "happy" || emotion === "excited" || mood === "affectionate") {
      return 0.65;
    }
    if (emotion === "smug") return 0.35;
    if (emotion === "surprised") return 0.35;
    return 0.1;
  }

  shouldBlink(emotion: EmotionType): boolean {
    return emotion !== "laugh" && emotion !== "sleepy";
  }
}

/** 3. GestureController — timed expressive body & head gestures */
export class GestureController {
  private activeGesture: AvatarGestureType = "none";
  private expiresAt = 0;

  trigger(gesture: AvatarGestureType, durationMs = 1600): void {
    this.activeGesture = gesture;
    this.expiresAt = performance.now() + durationMs;
  }

  getActiveGesture(nowMs: number): AvatarGestureType {
    if (this.activeGesture === "none" || nowMs > this.expiresAt) {
      this.activeGesture = "none";
      return "none";
    }
    return this.activeGesture;
  }

  getOffsets(nowMs: number, t: number): {
    headY: number;
    headRot: number;
    bodyY: number;
    leftArmRot: number;
    rightArmRot: number;
  } {
    if (this.activeGesture === "none" || nowMs > this.expiresAt) {
      this.activeGesture = "none";
      return { headY: 0, headRot: 0, bodyY: 0, leftArmRot: 0, rightArmRot: 0 };
    }

    switch (this.activeGesture) {
      case "nod":
        return {
          headY: Math.abs(Math.sin(t * 9)) * 7,
          headRot: 0.02,
          bodyY: 0,
          leftArmRot: 0,
          rightArmRot: 0
        };
      case "tilt":
        return {
          headY: -2,
          headRot: 0.1,
          bodyY: 0,
          leftArmRot: 0.03,
          rightArmRot: -0.02
        };
      case "cheer":
        return {
          headY: Math.abs(Math.sin(t * 6)) * -6,
          headRot: Math.sin(t * 6) * 0.04,
          bodyY: Math.abs(Math.sin(t * 6)) * -5,
          leftArmRot: -0.18 + Math.sin(t * 8) * 0.06,
          rightArmRot: 0.18 - Math.sin(t * 8) * 0.06
        };
      case "thinking_pose":
        return {
          headY: -2,
          headRot: 0.08,
          bodyY: 0,
          leftArmRot: 0.04,
          rightArmRot: 0.14
        };
      case "bow":
        return {
          headY: 10,
          headRot: -0.06,
          bodyY: 6,
          leftArmRot: 0.04,
          rightArmRot: -0.04
        };
      case "browsing_holo":
        return {
          headY: 4 + Math.sin(t * 2.4) * 1.2,
          headRot: -0.03 + Math.sin(t * 2.0) * 0.015,
          bodyY: 1.5,
          leftArmRot: 0.02 + Math.sin(t * 8) * 0.015,
          rightArmRot: -0.02 - Math.cos(t * 8) * 0.015
        };
      case "look_camera":
        return {
          headY: -3,
          headRot: 0.04 + Math.sin(t * 2.2) * 0.02,
          bodyY: -2,
          leftArmRot: 0.05,
          rightArmRot: -0.05
        };
      case "wave":
        return {
          headY: -3 + Math.sin(t * 4) * 2,
          headRot: 0.07 + Math.sin(t * 4) * 0.03,
          bodyY: -2,
          leftArmRot: 0.04,
          rightArmRot: 0.34 + Math.sin(t * 11) * 0.18
        };
      case "heart_pose":
        return {
          headY: -2,
          headRot: 0.06,
          bodyY: Math.sin(t * 4) * -3,
          leftArmRot: -0.26 + Math.sin(t * 5) * 0.03,
          rightArmRot: 0.26 - Math.sin(t * 5) * 0.03
        };
      case "celebrate":
        return {
          headY: Math.abs(Math.sin(t * 8)) * -10,
          headRot: Math.sin(t * 8) * 0.07,
          bodyY: Math.abs(Math.sin(t * 8)) * -9,
          leftArmRot: -0.32 + Math.sin(t * 12) * 0.12,
          rightArmRot: 0.32 - Math.sin(t * 12) * 0.12
        };
      case "salute":
        return {
          headY: -4,
          headRot: -0.03,
          bodyY: -3,
          leftArmRot: 0.02,
          rightArmRot: 0.36
        };
      case "shy_fidget":
        return {
          headY: 5 + Math.sin(t * 6) * 1.5,
          headRot: 0.1 + Math.sin(t * 5) * 0.035,
          bodyY: 2,
          leftArmRot: 0.12 + Math.sin(t * 7) * 0.04,
          rightArmRot: -0.12 - Math.sin(t * 7) * 0.04
        };
      case "dance":
        return {
          headY: Math.abs(Math.sin(t * 6)) * -6,
          headRot: Math.sin(t * 6) * 0.09,
          bodyY: Math.abs(Math.sin(t * 6)) * -6,
          leftArmRot: -0.2 + Math.sin(t * 6) * 0.22,
          rightArmRot: 0.2 + Math.sin(t * 6) * 0.22
        };
      case "shock_jump":
        return {
          headY: -12,
          headRot: -0.08 + Math.sin(t * 24) * 0.03,
          bodyY: -10,
          leftArmRot: -0.25,
          rightArmRot: 0.25
        };
      case "clap":
        return {
          headY: -2 + Math.sin(t * 10) * 1.5,
          headRot: Math.sin(t * 5) * 0.03,
          bodyY: -2,
          leftArmRot: -0.22 + Math.abs(Math.sin(t * 12)) * 0.14,
          rightArmRot: 0.22 - Math.abs(Math.sin(t * 12)) * 0.14
        };
      case "peace_sign":
        return {
          headY: -4,
          headRot: -0.09,
          bodyY: -3,
          leftArmRot: -0.06,
          rightArmRot: 0.3
        };
      case "dramatic_gasp":
        return {
          headY: -7,
          headRot: 0.05,
          bodyY: -4,
          leftArmRot: 0.18,
          rightArmRot: -0.18
        };
      default:
        return { headY: 0, headRot: 0, bodyY: 0, leftArmRot: 0, rightArmRot: 0 };
    }
  }
}

/** 4. EmotionAnimationController — posture & motion driven by emotion and activity state */
export class EmotionAnimationController {
  computeTargets(params: {
    t: number;
    emotion: EmotionType;
    avatarState: AvatarActivityState;
    mood?: MoodType;
    pointer: { x: number; y: number };
    mouth: MouthMetrics;
    lipSync: LipSyncController;
    expression: ExpressionManager;
    gesture: GestureController;
    nowMs: number;
  }): AvatarFrameTargets {
    const {
      t,
      emotion,
      avatarState,
      mood,
      pointer,
      mouth,
      lipSync,
      expression,
      gesture,
      nowMs
    } = params;

    const isTalking = avatarState === "talking" || avatarState === "laughing";
    const breath = Math.sin(t * 1.65);
    const headBreath = Math.sin(t * 1.65 - 0.45);

    let bodyY = -breath * 2.2;
    const bodySX = 1 + breath * 0.005;
    let bodySY = 1 + breath * 0.007;

    let headX = pointer.x * 4.5 + Math.sin(t * 0.9) * 1.5;
    let headY = 14 - headBreath * 2.0 + pointer.y * 2.5;
    let headRot = pointer.x * 0.04 + Math.sin(t * 1.1) * 0.012;

    let leftArmRot = 0.02 + Math.sin(t * 1.65 - 0.4) * 0.02;
    let rightArmRot = -0.02 - Math.sin(t * 1.65 - 0.4) * 0.02;

    const hairWindRot =
      Math.sin(t * 2.1) * 0.018 + Math.sin(t * 4.3) * 0.006 - headRot * 0.2;
    const hairWindX = Math.sin(t * 2.1 - 0.5) * 3.0;

    if (isTalking) {
      headY += Math.sin(t * 5.2) * 2.0 - mouth.volume * 3.5;
      headRot += Math.sin(t * 2.7) * 0.025;
      leftArmRot += Math.sin(t * 2.4) * 0.045 + mouth.volume * 0.025;
      rightArmRot += Math.cos(t * 2.1) * 0.045 - mouth.volume * 0.025;
      if (mouth.volume < 0.08) {
        bodySY += 0.005;
        bodyY -= 1.5;
      }
    } else if (avatarState === "listening") {
      headRot += -0.05;
      headY += -2;
    } else if (emotion === "thinking" || avatarState === "thinking") {
      headRot += 0.065;
      headY += -2;
    } else if (emotion === "happy" || emotion === "laugh") {
      bodyY += Math.abs(Math.sin(t * 3.2)) * -4;
      headY += Math.abs(Math.sin(t * 3.2)) * -5;
      headRot += Math.sin(t * 3.2) * 0.03;
    } else if (emotion === "excited" || emotion === "love") {
      bodyY += Math.abs(Math.sin(t * 4.5)) * -6;
      headY += Math.abs(Math.sin(t * 4.5)) * -6;
      headRot += Math.sin(t * 4.5) * 0.045;
    } else if (emotion === "shy") {
      headY += 4;
      headRot += 0.085;
    } else if (emotion === "smug") {
      headY += -2;
      headRot += -0.06;
    } else if (emotion === "sleepy") {
      headY += 9 + Math.sin(t * 1.2) * 2.5;
      headRot += -0.05 + Math.sin(t * 0.9) * 0.02;
    } else if (emotion === "confused") {
      headY += -2;
      headRot += 0.11;
    } else if (emotion === "sad") {
      headY += 8;
      headRot += -0.035;
    } else if (emotion === "angry") {
      headX += Math.sin(t * 22) * 2.0;
    } else if (emotion === "surprised") {
      headY += -6;
    }

    const g = gesture.getOffsets(nowMs, t);
    const activeG = gesture.getActiveGesture(nowMs);
    headY += g.headY;
    headRot += g.headRot;
    bodyY += g.bodyY;
    leftArmRot += g.leftArmRot;
    rightArmRot += g.rightArmRot;

    const baseEyeX = Math.max(-1, Math.min(1, pointer.x)) * 5.5;
    const baseEyeY = Math.max(-1, Math.min(1, pointer.y)) * 3.5;

    return {
      bodyY,
      bodySX,
      bodySY,
      headX,
      headY,
      headRot,
      hairWindRot,
      hairWindX,
      leftArmRot,
      rightArmRot,
      eyeLookX:
        activeG === "browsing_holo"
          ? Math.sin(t * 3.4) * 3.2
          : activeG === "look_camera"
            ? -2.2 + Math.sin(t * 1.5) * 0.5
            : baseEyeX,
      eyeLookY:
        activeG === "browsing_holo"
          ? 2.8 + Math.sin(t * 2.2) * 0.6
          : activeG === "look_camera"
            ? 0.8
            : baseEyeY,
      browY:
        emotion === "surprised"
          ? -5
          : emotion === "happy" || emotion === "laugh"
            ? -2.5
            : emotion === "angry"
              ? 3.5
              : emotion === "sad"
                ? 2.0
                : 0,
      talkMix: lipSync.computeTarget(isTalking, emotion, mouth, t),
      happyMix: emotion === "happy" && !isTalking ? 1 : 0,
      blushMix: expression.resolveBlushIntensity(emotion, mood)
    };
  }
}

/** 5. SpriteController — coordinates expression, lip-sync, emotion-animation, and gestures */
export class SpriteController {
  readonly lipSync = new LipSyncController();
  readonly expression = new ExpressionManager();
  readonly emotionAnim = new EmotionAnimationController();
  readonly gesture = new GestureController();
}

/** Maps live gift names / counts or social events to expressive acting poses & emotions */
export function resolveGiftReaction(
  giftName = "",
  giftCount = 1,
  diamondCount = 0,
  isMaleRobot = false
): {
  gesture: AvatarGestureType;
  emotion: EmotionType;
  durationMs: number;
  transform: AvatarTransformType;
  prop: NikaGiftPropType;
  isTroll: boolean;
  label?: string;
} {
  const lower = giftName.toLowerCase();
  const coins = Math.max(0, diamondCount * Math.max(1, giftCount));

  if (/chili|cabe|devil|iblis|demon|dragon|naga|fire|api|bomb|bom/.test(lower)) {
    const isTroll = /chili|cabe|bomb|bom/.test(lower);
    return {
      gesture: isTroll ? "bonk_hit" : "celebrate",
      emotion: "angry",
      durationMs: 2800,
      transform: "devil_rage",
      prop: "bat_wings",
      isTroll,
      label: isTroll ? "🔥 KENA TROLL PEDES/BOM!" : "😈 DEVIL RAGE MODE"
    };
  }
  if (/ice|es\b|snow|salju|crystal|diamond|whale|paus|freeze/.test(lower)) {
    const isTroll = /ice|es\b|snow|salju/.test(lower);
    return {
      gesture: isTroll ? "bonk_hit" : "celebrate",
      emotion: isTroll ? "surprised" : "neutral",
      durationMs: 2800,
      transform: "ice_queen",
      prop: "ice_cube",
      isTroll,
      label: isTroll ? "❄️ BEKU KENA ES!" : "❄️ ICE QUEEN MODE"
    };
  }
  if (/galaxy|universe|planet|rocket|roket|castle|yacht|spaceship/.test(lower)) {
    return {
      gesture: "celebrate",
      emotion: "excited",
      durationMs: 3600,
      transform: "galaxy_cosmic",
      prop: "galaxy",
      isTroll: false,
      label: "🌌 GALAXY COSMIC MODE"
    };
  }
  // Exact 12-tier viral coin-effect ladder (applies to both Nika & K.A.I)
  if (coins >= 1000) {
    return {
      gesture: "celebrate",
      emotion: "excited",
      durationMs: 5500,
      transform: "galaxy_cosmic",
      prop: "galaxy",
      isTroll: false,
      label: "FX:LEGENDARY|✨ LEGENDARY TRANSFORMATION!"
    };
  }
  if (coins >= 999) {
    return {
      gesture: "dramatic_gasp",
      emotion: "surprised",
      durationMs: 5000,
      transform: "devil_rage",
      prop: "none",
      isTroll: true,
      label: "FX:SHUTDOWN|⏻ SYSTEM SHUTDOWN..."
    };
  }
  if (coins >= 500) {
    return {
      gesture: "celebrate",
      emotion: "angry",
      durationMs: 5200,
      transform: "devil_rage",
      prop: "crown",
      isTroll: false,
      label: "FX:BOSS|👹 FINAL BOSS BATTLE!"
    };
  }
  if (coins >= 150) {
    return {
      gesture: "spin_dizzy",
      emotion: "surprised",
      durationMs: 4200,
      transform: "galaxy_cosmic",
      prop: "galaxy",
      isTroll: true,
      label: "FX:PORTAL|🌀 PORTAL DIMENSI!"
    };
  }
  if (coins >= 100) {
    return {
      gesture: "shock_jump",
      emotion: "surprised",
      durationMs: 4200,
      transform: "devil_rage",
      prop: "splash",
      isTroll: true,
      label: "FX:FIRE|🔥 KEBAKARAN! SIRAM AIR!"
    };
  }
  if (coins >= 99) {
    return {
      gesture: "bonk_hit",
      emotion: "confused",
      durationMs: 4000,
      transform: "none",
      prop: "none",
      isTroll: true,
      label: "FX:CRASH|💥 SYSTEM CRASH!"
    };
  }
  if (coins >= 50) {
    return {
      gesture: "shock_jump",
      emotion: "surprised",
      durationMs: 3800,
      transform: "ice_queen",
      prop: "none",
      isTroll: true,
      label: "FX:SHOCK|⚡ KESETRUM! MODE ROBOT!"
    };
  }
  if (coins >= 30) {
    return {
      gesture: "dance",
      emotion: "laugh",
      durationMs: 4500,
      transform: "rainbow_party",
      prop: "none",
      isTroll: true,
      label: "FX:FLIP|🙃 LAYAR TERBALIK!"
    };
  }
  if (coins >= 25) {
    return {
      gesture: "shy_fidget",
      emotion: "sad",
      durationMs: 4000,
      transform: "ice_queen",
      prop: "none",
      isTroll: true,
      label: "FX:BSOD|💙 BLUE SCREEN! DI-HACK!"
    };
  }
  if (coins >= 20) {
    return {
      gesture: "bonk_hit",
      emotion: "angry",
      durationMs: 3400,
      transform: "devil_rage",
      prop: "boxing_glove",
      isTroll: true,
      label: "FX:RED_GLITCH|🔨 RED GLITCH! PUKUL LAYAR!"
    };
  }
  if (coins >= 10) {
    return {
      gesture: "dramatic_gasp",
      emotion: "surprised",
      durationMs: 3600,
      transform: "none",
      prop: "angel_wings",
      isTroll: true,
      label: "FX:ERROR_POPUP|⚠ ERROR: UNINSTALL.EXE!"
    };
  }
  if (coins === 1 || (/rose|mawar|flower|bunga/.test(lower) && giftCount <= 1)) {
    return {
      gesture: "bonk_hit",
      emotion: "angry",
      durationMs: 3000,
      transform: "devil_rage",
      prop: "bat_wings",
      isTroll: true,
      label: `FX:GREEN_GLITCH|⚠ GREEN GLITCH! (${giftName || "Rose"} x1)`
    };
  }
  if (/angel|malaikat|heart|love|hati|kiss/.test(lower)) {
    return {
      gesture: "heart_pose",
      emotion: "love",
      durationMs: 3000,
      transform: "cyber_gold",
      prop: "angel_wings",
      isTroll: false,
      label: "👼 ANGEL MODE"
    };
  }
  if (/music|mic|dj|dance|party|disco|confetti|panda|gg/.test(lower)) {
    return {
      gesture: "dance",
      emotion: "laugh",
      durationMs: 3200,
      transform: "rainbow_party",
      prop: "sunglasses",
      isTroll: false,
      label: "🌈 RAINBOW PARTY MODE"
    };
  }
  if (/donat|doughnut|cake|kue|pie/.test(lower)) {
    return {
      gesture: "bonk_hit",
      emotion: "surprised",
      durationMs: 2600,
      transform: "none",
      prop: "doughnut",
      isTroll: true,
      label: `🍩 BONK! (${giftName || "Doughnut"})`
    };
  }
  if (/tomato|tomat|egg|telur|hammer|palu|sandal|slipper|punch|tinju|glove|snowball|lemon|poop|toilet|cactus/.test(lower)) {
    return {
      gesture: "bonk_hit",
      emotion: "surprised",
      durationMs: 2400,
      transform: "none",
      prop: "boxing_glove",
      isTroll: true,
      label: `🥊 KO! (${giftName || "Troll"})`
    };
  }
  if (/ghost|hantu|skull|tengkorak|spider|laba|scream|kaget|shock|thunder|petir/.test(lower)) {
    return {
      gesture: "shock_jump",
      emotion: "surprised",
      durationMs: 2400,
      transform: "none",
      prop: "revenge_target",
      isTroll: true,
      label: `🎯 TARGET! (${giftName || "Troll"})`
    };
  }
  if (/glasses|kacamata|star|bintang/.test(lower)) {
    return { gesture: "clap", emotion: "happy", durationMs: 2600, transform: "none", prop: "sunglasses", isTroll: false };
  }
  if (/wizard|sihir|magic|witch/.test(lower)) {
    return { gesture: "cheer", emotion: "excited", durationMs: 2800, transform: "none", prop: "wizard_hat", isTroll: false };
  }
  if (/fox|rubah|cat|kucing/.test(lower)) {
    return { gesture: "shy_fidget", emotion: "happy", durationMs: 2800, transform: "none", prop: "fox_hat", isTroll: false };
  }
  if (/cap|topi/.test(lower)) {
    return { gesture: "nod", emotion: "happy", durationMs: 2600, transform: "none", prop: "cap", isTroll: false };
  }
  if (/hat|fedora/.test(lower)) {
    return { gesture: "nod", emotion: "happy", durationMs: 2600, transform: "none", prop: "hat", isTroll: false };
  }
  if (/rose|mawar|flower|bunga|coffee|kopi|perfume|parfum|tea|teh/.test(lower)) {
    return { gesture: "heart_pose", emotion: "love", durationMs: 2800, transform: "none", prop: "splash", isTroll: false };
  }
  if (isMaleRobot) {
    if (coins >= 50 || giftCount >= 20 || /crown|mahkota|lion|singa|galaxy|universe|dragon|naga/.test(lower)) {
      return {
        gesture: "celebrate",
        emotion: "excited",
        durationMs: 4200,
        transform: "cyber_gold",
        prop: "crown",
        isTroll: false,
        label: "👑 MAHKOTA SULTAN K.A.I"
      };
    }
    if (coins >= 10 || giftCount >= 10 || /angel|wing|sayap/.test(lower)) {
      return {
        gesture: "celebrate",
        emotion: "excited",
        durationMs: 3600,
        transform: "cyber_gold",
        prop: "angel_wings",
        isTroll: false,
        label: "⚡ SAYAP & AURA K.A.I"
      };
    }
    return {
      gesture: "bonk_hit",
      emotion: "angry",
      durationMs: 2800,
      transform: "devil_rage",
      prop: "bat_wings",
      isTroll: true,
      label: `⚠ ERROR! GIFT KECIL (${giftName || "Receh"})`
    };
  }
  const base = resolveGiftPoseAndEmotion(giftName, giftCount);
  return { ...base, transform: "none", prop: "none", isTroll: false };
}

export function resolveGiftPoseAndEmotion(
  giftName = "",
  giftCount = 1
): { gesture: AvatarGestureType; emotion: EmotionType; durationMs: number } {
  const lower = giftName.toLowerCase();
  if (/tomato|tomat|egg|telur|hammer|palu|sandal|slipper|bomb|bom|punch|tinju|glove|snowball|chili|cabe|lemon|pie|cake|kue|donat|ice/.test(lower)) {
    return { gesture: "bonk_hit", emotion: "surprised", durationMs: 2200 };
  }
  if (/ghost|hantu|skull|tengkorak|spider|laba|scream|kaget|shock|thunder|petir/.test(lower)) {
    return { gesture: "shock_jump", emotion: "surprised", durationMs: 2200 };
  }
  if (/rose|mawar|flower|bunga|heart|love|hati|kiss/.test(lower)) {
    return { gesture: "heart_pose", emotion: "love", durationMs: 2800 };
  }
  if (/galaxy|universe|lion|singa|rocket|roket|castle|yacht|dragon|crown|mahkota/.test(lower) || giftCount >= 10) {
    return { gesture: "celebrate", emotion: "excited", durationMs: 3600 };
  }
  if (/gg|clap|applause|trophy|piala|star|bintang/.test(lower)) {
    return { gesture: "clap", emotion: "happy", durationMs: 2400 };
  }
  if (/music|mic|dj|dance|party|disco/.test(lower)) {
    return { gesture: "dance", emotion: "laugh", durationMs: 3200 };
  }
  if (/coffee|kopi|tea|teh|candy/.test(lower)) {
    return { gesture: "shy_fidget", emotion: "shy", durationMs: 2500 };
  }
  if (giftCount >= 3) {
    return { gesture: "cheer", emotion: "excited", durationMs: 2600 };
  }
  return { gesture: "bow", emotion: "happy", durationMs: 2200 };
}
