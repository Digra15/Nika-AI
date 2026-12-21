export type MemeSfxKind =
  | "bonk"
  | "shock"
  | "sparkle"
  | "telolet"
  | "sad_trombone"
  | "jedag_jedug"
  | "gaskeun";

export const MEME_SFX_LIST: Array<{ kind: MemeSfxKind; label: string }> = [
  { kind: "bonk", label: "Bonk" },
  { kind: "shock", label: "Vine Boom" },
  { kind: "jedag_jedug", label: "Jedag-Jedug" },
  { kind: "telolet", label: "Telolet" },
  { kind: "sad_trombone", label: "Womp Womp" },
  { kind: "gaskeun", label: "Gaskeun" },
  { kind: "sparkle", label: "Sparkle" }
];

// Optional real drop-in meme audio files placed in src/renderer/assets/sfx/<kind>.mp3|.wav|.ogg
const SFX_MODULES = import.meta.glob("../assets/sfx/*.{mp3,wav,ogg,m4a}", {
  eager: true,
  import: "default"
}) as Record<string, string>;

const SFX_URLS: Record<string, string> = {};
for (const [modPath, url] of Object.entries(SFX_MODULES)) {
  const file = modPath.split("/").pop() ?? "";
  const key = file.replace(/\.(mp3|wav|ogg|m4a)$/i, "").toLowerCase();
  if (key && url) SFX_URLS[key] = url;
}

let sharedCtx: AudioContext | null = null;
function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedCtx) sharedCtx = new AudioCtx();
  if (sharedCtx.state === "suspended") void sharedCtx.resume().catch(() => {});
  return sharedCtx;
}

export function playMemeSfx(kind: MemeSfxKind, volume = 0.28): void {
  const customUrl = SFX_URLS[kind];
  if (customUrl) {
    try {
      const audio = new Audio(customUrl);
      audio.volume = Math.max(0, Math.min(1, volume * 2.4));
      void audio.play().catch(() => {});
      return;
    } catch {
      // Fallback to Web Audio synth below
    }
  }

  try {
    const ctx = getCtx();
    if (!ctx) return;
    const now = ctx.currentTime + 0.01;
    const out = ctx.createGain();
    out.gain.value = Math.max(0, Math.min(0.6, volume));
    out.connect(ctx.destination);

    const tone = (
      type: OscillatorType,
      f0: number,
      f1: number,
      startOffset: number,
      dur: number,
      gainPeak: number
    ) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      const t0 = now + startOffset;
      osc.type = type;
      osc.frequency.setValueAtTime(f0, t0);
      if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(gainPeak, t0 + Math.min(0.018, dur * 0.25));
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      osc.connect(g);
      g.connect(out);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    };

    if (kind === "bonk") {
      tone("triangle", 260, 72, 0, 0.16, 1.0);
      tone("sine", 520, 280, 0.06, 0.18, 0.35);
    } else if (kind === "shock") {
      // Viral Vine Boom sub-bass drop
      tone("sine", 130, 38, 0, 0.62, 1.15);
      tone("triangle", 85, 32, 0, 0.48, 0.55);
    } else if (kind === "telolet") {
      // Iconic "Om Telolet Om" brassy horn pattern
      const seq = [
        [523.25, 0, 0.11],
        [523.25, 0.12, 0.11],
        [659.25, 0.24, 0.13],
        [587.33, 0.39, 0.11],
        [523.25, 0.52, 0.24]
      ];
      for (const [f, t0, d] of seq) {
        tone("sawtooth", f, f * 0.995, t0, d, 0.22);
        tone("square", f * 0.5, f * 0.5, t0, d, 0.1);
      }
    } else if (kind === "sad_trombone") {
      // Classic troll "womp womp womp womp"
      tone("sawtooth", 293.66, 277.18, 0.0, 0.24, 0.26);
      tone("sawtooth", 277.18, 261.63, 0.26, 0.24, 0.24);
      tone("sawtooth", 261.63, 246.94, 0.52, 0.24, 0.22);
      tone("sawtooth", 246.94, 185.0, 0.78, 0.52, 0.28);
    } else if (kind === "jedag_jedug") {
      // Short Indo JJ bass kick drop (4 punchy beats)
      [0, 0.21, 0.42, 0.63].forEach((offset, idx) => {
        const startFreq = idx === 3 ? 190 : 155;
        tone("sine", startFreq, 42, offset, 0.19, 1.0);
        tone("triangle", 880, 220, offset, 0.07, 0.22);
      });
    } else if (kind === "gaskeun") {
      tone("sawtooth", 240, 960, 0, 0.34, 0.26);
      tone("sine", 523.25, 1046.5, 0.28, 0.26, 0.36);
    } else {
      // sparkle
      [880, 1174.66, 1567.98].forEach((f, i) => {
        tone("sine", f, f, i * 0.055, 0.26, 0.34);
      });
    }
  } catch {
    // Ignore Web Audio lock errors
  }
}

export function resolveMemeSfxForGift(gesture: string, transform?: string): MemeSfxKind {
  if (gesture === "bonk_hit") return "bonk";
  if (gesture === "shock_jump" || gesture === "dramatic_gasp") return "shock";
  if (gesture === "spin_dizzy") return "sad_trombone";
  if (transform === "rainbow_party" || gesture === "dance") return "jedag_jedug";
  if (transform === "cyber_gold" || transform === "galaxy_cosmic") return "gaskeun";
  if (transform === "devil_rage") return "shock";
  if (transform === "ice_queen") return "sparkle";
  return "telolet";
}
