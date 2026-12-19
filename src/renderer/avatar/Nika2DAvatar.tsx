import React, { useEffect, useRef, useState } from "react";
import type {
  AvatarActivityState,
  EmotionType,
  LiveSpotlightCard,
  MoodType
} from "../../shared/types/index";
import type { AudioPipeline } from "../audio/AudioPipeline";
import { SpriteController, type AvatarGestureType } from "./AvatarController";

let cachedWireAt = 0;
let cachedWireCols = 0;
let cachedWireRows = 0;
let cachedWireVerts: Array<{ x: number; y: number; luma: number; active: boolean }> = [];

function drawNikaWireframeMesh(
  ctx: CanvasRenderingContext2D,
  charCanvas: HTMLCanvasElement,
  sampleCanvas: HTMLCanvasElement,
  w: number,
  h: number,
  t: number,
  voiceEnergy: number,
  pal: { hue1: number; hue2: number }
): void {
  const boost = Math.min(1, voiceEnergy * 1.5);
  const nowMs = performance.now();
  const cols = 54;
  const rows = 72;

  if (nowMs - cachedWireAt >= 100 || cachedWireVerts.length === 0) {
    cachedWireAt = nowMs;
    if (sampleCanvas.width !== cols || sampleCanvas.height !== rows) {
      sampleCanvas.width = cols;
      sampleCanvas.height = rows;
    }
    const sCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
    if (sCtx) {
      sCtx.clearRect(0, 0, cols, rows);
      sCtx.drawImage(charCanvas, 0, 0, cols, rows);
      const img = sCtx.getImageData(0, 0, cols, rows).data;
      const sx = w / (cols - 1);
      const sy = h / (rows - 1);
      const verts: typeof cachedWireVerts = new Array(cols * rows);

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const p = i * 4;
          const a = img[p + 3];
          const luma = (0.299 * img[p] + 0.587 * img[p + 1] + 0.114 * img[p + 2]) / 255;
          verts[i] = {
            x: c * sx,
            y: r * sy,
            luma,
            active: a >= 45
          };
        }
      }
      cachedWireCols = cols;
      cachedWireRows = rows;
      cachedWireVerts = verts;
    }
  }

  ctx.save();
  // 1. Subtle holographic ghost base so Nika's face, eyes & lip-sync remain clear without looking like flat 2D paint
  ctx.globalAlpha = 0.18 + boost * 0.08;
  ctx.drawImage(charCanvas, 0, 0, w, h);

  // 2. Holographic neon wash (screen blend)
  ctx.globalCompositeOperation = "screen";
  ctx.globalAlpha = 0.28;
  ctx.fillStyle = `hsl(${pal.hue1}, 96%, 56%)`;
  ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 1;

  // 3. Bold glowing triangulated wireframe mesh in the exact shape of Nika
  const cCount = cachedWireCols;
  const rCount = cachedWireRows;
  const verts = cachedWireVerts;
  if (cCount > 1 && rCount > 1 && verts.length === cCount * rCount) {
    ctx.beginPath();
    for (let r = 0; r < rCount - 1; r++) {
      for (let c = 0; c < cCount - 1; c++) {
        const i0 = r * cCount + c;
        const vA = verts[i0];
        const vB = verts[i0 + 1];
        const vD = verts[i0 + cCount];
        const vE = verts[i0 + cCount + 1];
        if (!vA.active || !vB.active || !vD.active || !vE.active) continue;

        // Subtle living hologram micro-wave on mesh vertices
        const wA = Math.sin(t * 3.2 + r * 0.25 + c * 0.15) * (1.2 + boost * 2.6);
        const wB = Math.sin(t * 3.2 + r * 0.25 + (c + 1) * 0.15) * (1.2 + boost * 2.6);
        const wD = Math.sin(t * 3.2 + (r + 1) * 0.25 + c * 0.15) * (1.2 + boost * 2.6);
        const wE = Math.sin(t * 3.2 + (r + 1) * 0.25 + (c + 1) * 0.15) * (1.2 + boost * 2.6);

        ctx.moveTo(vA.x + wA, vA.y);
        ctx.lineTo(vB.x + wB, vB.y);
        ctx.lineTo(vD.x + wD, vD.y);
        ctx.lineTo(vA.x + wA, vA.y);

        ctx.moveTo(vB.x + wB, vB.y);
        ctx.lineTo(vE.x + wE, vE.y);
        ctx.lineTo(vD.x + wD, vD.y);
      }
    }
    ctx.strokeStyle = `hsla(${pal.hue1}, 98%, 74%, ${(0.58 + boost * 0.24).toFixed(3)})`;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Bright neon contour lines on high-contrast features (eyes, bangs, mouth, headphones)
    ctx.beginPath();
    for (let r = 0; r < rCount - 1; r++) {
      for (let c = 0; c < cCount - 1; c++) {
        const i0 = r * cCount + c;
        const vA = verts[i0];
        const vB = verts[i0 + 1];
        const vD = verts[i0 + cCount];
        if (!vA.active) continue;
        if (vB.active && Math.abs(vA.luma - vB.luma) > 0.13) {
          ctx.moveTo(vA.x, vA.y);
          ctx.lineTo(vB.x, vB.y);
        }
        if (vD.active && Math.abs(vA.luma - vD.luma) > 0.13) {
          ctx.moveTo(vA.x, vA.y);
          ctx.lineTo(vD.x, vD.y);
        }
      }
    }
    ctx.strokeStyle = `hsla(${pal.hue2}, 100%, 80%, ${(0.88 + boost * 0.12).toFixed(3)})`;
    ctx.lineWidth = 2.0;
    ctx.stroke();
  }

  ctx.restore();
}

// Auto-discover pose video loops placed in src/renderer/assets/avatar/loops/<pose>.mp4|.webm
const POSE_VIDEO_MODULES = import.meta.glob("../assets/avatar/loops/*.{mp4,webm}", {
  eager: true,
  import: "default"
}) as Record<string, string>;

const POSE_VIDEO_LOOPS: Record<string, string> = {};
for (const [modPath, url] of Object.entries(POSE_VIDEO_MODULES)) {
  const file = modPath.split("/").pop() ?? "";
  const key = file.replace(/\.(mp4|webm)$/i, "").toLowerCase();
  if (key && url) POSE_VIDEO_LOOPS[key] = url;
}
import armsImg from "../assets/avatar/arms.jpg";
import angryImg from "../assets/avatar/angry.jpg";
import backHairImg from "../assets/avatar/back_hair.jpg";
import bangsFrontImg from "../assets/avatar/bangs_front.jpg";
import happyImg from "../assets/avatar/happy.jpg";
import headBlankImg from "../assets/avatar/head_blank.jpg";
import headImg from "../assets/avatar/head.jpg";
import laughImg from "../assets/avatar/laugh.jpg";
import psdMouthOpenImg from "../assets/avatar/psd_mouth_open.jpg";
import sadImg from "../assets/avatar/sad.jpg";
import surprisedImg from "../assets/avatar/surprised.jpg";
import thinkingImg from "../assets/avatar/thinking.jpg";
import torsoImg from "../assets/avatar/torso.jpg";

interface Nika2DAvatarProps {
  avatarState: AvatarActivityState;
  emotion: EmotionType;
  mood?: MoodType;
  gestureSignal?: { type: AvatarGestureType; seq: number } | null;
  activeTool?: string | null;
  cameraActive?: boolean;
  transparentBackground?: boolean;
  virtualCamActive?: boolean;
  virtualCamUnderlayRef?: React.RefObject<HTMLDivElement | null>;
  subtitleText?: string;
  subtitleStartedAt?: number;
  subtitleDurationMs?: number;
  liveSpotlight?: LiveSpotlightCard | null;
  avatarStyle?: "anime" | "wireframe";
  hideCharacter?: boolean;
  audioPipeline: AudioPipeline;
}

const BROWSING_TOOLS = new Set([
  "web_search",
  "web_news",
  "web_browse",
  "web_research",
  "playwright_automate",
  "fact_check",
  "code_assist"
]);

function isBrowsingTool(tool?: string | null): boolean {
  return Boolean(tool && BROWSING_TOOLS.has(tool));
}

function drawHologramScreen(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  toolName: string
): void {
  const cx = w * 0.5;
  const topY = h * 0.54 + Math.sin(t * 2.4) * 4;
  const boxW = w * 0.48;
  const boxH = h * 0.25;
  const skew = boxW * 0.06;

  ctx.save();
  // Projection beam from bottom
  const beamGrad = ctx.createLinearGradient(cx, topY + boxH + 45, cx, topY);
  beamGrad.addColorStop(0, "rgba(34, 211, 238, 0.22)");
  beamGrad.addColorStop(1, "rgba(56, 189, 248, 0.02)");
  ctx.fillStyle = beamGrad;
  ctx.beginPath();
  ctx.moveTo(cx - boxW * 0.18, topY + boxH + 42);
  ctx.lineTo(cx + boxW * 0.18, topY + boxH + 42);
  ctx.lineTo(cx + boxW * 0.5, topY + boxH);
  ctx.lineTo(cx - boxW * 0.5, topY + boxH);
  ctx.closePath();
  ctx.fill();

  // Translucent trapezoid hologram panel
  const panelGrad = ctx.createLinearGradient(cx - boxW * 0.5, topY, cx + boxW * 0.5, topY + boxH);
  panelGrad.addColorStop(0, "rgba(14, 165, 233, 0.22)");
  panelGrad.addColorStop(0.5, "rgba(34, 211, 238, 0.14)");
  panelGrad.addColorStop(1, "rgba(168, 85, 247, 0.22)");
  ctx.fillStyle = panelGrad;
  ctx.strokeStyle = "rgba(56, 239, 255, 0.88)";
  ctx.lineWidth = 2.4;
  ctx.shadowColor = "rgba(34, 211, 238, 0.75)";
  ctx.shadowBlur = 18;

  ctx.beginPath();
  ctx.moveTo(cx - boxW * 0.5 + skew, topY);
  ctx.lineTo(cx + boxW * 0.5 - skew, topY);
  ctx.lineTo(cx + boxW * 0.5, topY + boxH);
  ctx.lineTo(cx - boxW * 0.5, topY + boxH);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Top browser address bar
  ctx.shadowBlur = 0;
  ctx.fillStyle = "rgba(34, 211, 238, 0.35)";
  ctx.fillRect(cx - boxW * 0.39, topY + 12, boxW * 0.78, 12);

  // Pulsing header label
  ctx.fillStyle = "rgba(224, 242, 254, 0.92)";
  ctx.font = "bold 12px monospace";
  ctx.textAlign = "center";
  ctx.fillText(`HOLO-WEB // ${toolName.toUpperCase()}`, cx, topY + 22);

  // Animated scrolling content bars
  for (let i = 0; i < 5; i++) {
    const barY = topY + 36 + i * 18;
    const wave = 0.45 + 0.5 * Math.abs(Math.sin(t * 3.5 + i * 0.9));
    const barW = boxW * 0.72 * wave;
    ctx.fillStyle = i % 2 === 0 ? "rgba(56, 239, 255, 0.5)" : "rgba(192, 132, 252, 0.5)";
    ctx.fillRect(cx - boxW * 0.36, barY, barW, 8);
  }

  // Moving horizontal scanline
  const scanOffset = ((t * 95) % (boxH - 16)) + topY + 8;
  ctx.strokeStyle = "rgba(186, 230, 253, 0.75)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx - boxW * 0.44, scanOffset);
  ctx.lineTo(cx + boxW * 0.44, scanOffset);
  ctx.stroke();

  // Floating holographic data particles
  for (let p = 0; p < 6; p++) {
    const px = cx + Math.sin(t * 2.1 + p * 1.4) * (boxW * 0.46);
    const py = topY + boxH - ((t * 42 + p * 26) % (boxH + 18));
    ctx.fillStyle = p % 2 === 0 ? "rgba(103, 232, 249, 0.85)" : "rgba(216, 180, 254, 0.85)";
    ctx.beginPath();
    ctx.arc(px, py, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawHologramSpectrum(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  mouth: { volume: number; aa: number; ih: number; ou: number; ee: number; oh: number }
): void {
  const energy = Math.min(
    1,
    Math.max(mouth.volume, (mouth.aa + mouth.ih + mouth.ou + mouth.ee + mouth.oh) * 0.42)
  );
  const barCount = 26;
  const half = barCount / 2;
  const panelW = w * 0.54;
  const stepX = panelW / barCount;
  const barW = Math.max(3, stepX * 0.56);
  const cx = w * 0.5;
  const baseY = h * 0.805;
  const maxBarH = h * 0.068;

  ctx.save();
  // Soft holographic baseline glow
  const lineGrad = ctx.createLinearGradient(cx - panelW * 0.5, baseY, cx + panelW * 0.5, baseY);
  lineGrad.addColorStop(0, "rgba(34, 211, 238, 0)");
  lineGrad.addColorStop(0.5, "rgba(56, 239, 255, 0.85)");
  lineGrad.addColorStop(1, "rgba(168, 85, 247, 0)");
  ctx.strokeStyle = lineGrad;
  ctx.lineWidth = 2;
  ctx.shadowColor = "rgba(34, 211, 238, 0.85)";
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.moveTo(cx - panelW * 0.5, baseY);
  ctx.lineTo(cx + panelW * 0.5, baseY);
  ctx.stroke();

  for (let i = 0; i < barCount; i++) {
    const distFromCenter = Math.abs(i - (half - 0.5)) / half;
    const envelope = Math.max(0.22, 1 - distFromCenter * 0.72);
    const vowelBoost =
      i % 5 === 0
        ? mouth.aa
        : i % 5 === 1
          ? mouth.ee
          : i % 5 === 2
            ? mouth.ih
            : i % 5 === 3
              ? mouth.oh
              : mouth.ou;
    const wave =
      0.35 +
      0.65 * Math.abs(Math.sin(t * 11.5 + i * 0.58) * Math.cos(t * 5.2 - i * 0.31));
    const amp = Math.min(1, 0.14 + (energy * 0.75 + vowelBoost * 0.55) * wave) * envelope;
    const bh = Math.max(5, amp * maxBarH);
    const bx = cx - panelW * 0.5 + i * stepX + (stepX - barW) * 0.5;
    const by = baseY - bh;

    const barGrad = ctx.createLinearGradient(bx, by, bx, baseY + bh * 0.28);
    barGrad.addColorStop(0, "rgba(165, 243, 252, 0.96)");
    barGrad.addColorStop(0.55, "rgba(34, 211, 238, 0.84)");
    barGrad.addColorStop(1, "rgba(168, 85, 247, 0.72)");
    ctx.fillStyle = barGrad;
    ctx.shadowColor = "rgba(56, 239, 255, 0.7)";
    ctx.shadowBlur = 10;

    ctx.beginPath();
    ctx.roundRect(bx, by, barW, bh, 3);
    ctx.fill();

    // Subtle mirror reflection below baseline
    ctx.shadowBlur = 0;
    ctx.fillStyle = "rgba(56, 239, 255, 0.24)";
    ctx.beginPath();
    ctx.roundRect(bx, baseY + 3, barW, Math.max(2, bh * 0.32), 2);
    ctx.fill();
  }
  ctx.restore();
}

function getEmotionHoloPalette(
  emotion: EmotionType,
  mood: MoodType | undefined,
  t: number
): { hue1: number; hue2: number } {
  const drift = Math.sin(t * 0.9) * 14;
  switch (emotion) {
    case "happy":
    case "laugh":
      return { hue1: 184 + drift, hue2: 46 + drift };
    case "excited":
    case "surprised":
      return { hue1: 48 + drift, hue2: 192 + drift };
    case "love":
      return { hue1: 326 + drift, hue2: 276 + drift };
    case "angry":
      return { hue1: 354 + drift * 0.5, hue2: 22 + drift * 0.5 };
    case "sad":
      return { hue1: 215 + drift * 0.6, hue2: 248 + drift * 0.6 };
    case "thinking":
      return { hue1: 266 + drift, hue2: 192 + drift };
    default:
      if (mood === "affectionate") return { hue1: 318 + drift, hue2: 270 + drift };
      if (mood === "melancholy" || mood === "calm") return { hue1: 218 + drift * 0.5, hue2: 256 + drift * 0.5 };
      if (mood === "annoyed") return { hue1: 352 + drift * 0.5, hue2: 26 + drift * 0.5 };
      return { hue1: 188 + drift, hue2: 278 + drift };
  }
}

const avatarImageCache = new Map<string, HTMLImageElement | "loading" | "error">();

function getCachedAvatarImage(url?: string): HTMLImageElement | null {
  if (!url) return null;
  const cached = avatarImageCache.get(url);
  if (cached && cached !== "loading" && cached !== "error") {
    return cached.complete && cached.naturalWidth > 0 ? cached : null;
  }
  if (cached === "loading" || cached === "error") return null;

  if (avatarImageCache.size > 120) {
    const oldest = avatarImageCache.keys().next().value;
    if (oldest) avatarImageCache.delete(oldest);
  }
  avatarImageCache.set(url, "loading");
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.referrerPolicy = "no-referrer";
  img.onload = () => avatarImageCache.set(url, img);
  img.onerror = () => avatarImageCache.set(url, "error");
  img.src = url;
  return null;
}

function drawLiveSpotlightCard(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  card: LiveSpotlightCard | null | undefined,
  pal: { hue1: number; hue2: number }
): void {
  if (!card) return;
  ctx.save();

  // Big RPG-style dialogue panel centered across lower-mid frame (below face, above spectrum/subtitle)
  const boxW = Math.min(w * 0.88, 620);
  const padX = 24;
  const padY = 18;
  const bodySize = Math.max(18, Math.round(w * 0.032));
  const avatarSize = Math.max(46, Math.round(bodySize * 2.2));
  const avatarGap = 16;
  const maxTextW = boxW - padX * 2 - avatarSize - avatarGap;
  const bodyFont = `800 ${bodySize}px "Plus Jakarta Sans", "Segoe UI", sans-serif`;
  const tagFont = `900 ${Math.max(12, Math.round(bodySize * 0.62))}px "Orbitron", "Plus Jakarta Sans", sans-serif`;

  let badgeLabel = "💬 KOMENTAR";
  let bodyText = card.text?.trim() || "";
  if (card.kind === "gift") {
    badgeLabel = "🎁 GIFT MASUK";
    bodyText = `Mengirim ${card.giftName ?? "Gift"} x${card.giftCount ?? 1}!`;
  } else if (card.kind === "like_milestone") {
    badgeLabel = "❤️ TAP-TAP MILESTONE";
    bodyText = `Tembus ${(card.totalLikes ?? 500).toLocaleString("id-ID")} Likes!`;
  }

  ctx.font = bodyFont;
  const words = bodyText.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const next = cur ? `${cur} ${word}` : word;
    if (ctx.measureText(next).width <= maxTextW) {
      cur = next;
    } else {
      if (cur) lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  const visibleLines = lines.slice(0, 3);

  const lineStep = Math.round(bodySize * 1.35);
  const boxH = Math.max(96, padY * 2 + 12 + Math.max(avatarSize, visibleLines.length * lineStep));
  const boxX = (w - boxW) * 0.5;
  const boxY = h * 0.64 - boxH * 0.5 + Math.sin(t * 1.6) * 2.5;

  const borderGrad = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY + boxH);
  borderGrad.addColorStop(0, `hsla(${pal.hue1}, 95%, 68%, 0.95)`);
  borderGrad.addColorStop(1, `hsla(${pal.hue2}, 95%, 68%, 0.95)`);

  // Outer RPG dialogue frame
  ctx.fillStyle = "rgba(8, 11, 26, 0.91)";
  ctx.strokeStyle = borderGrad;
  ctx.lineWidth = 3;
  ctx.shadowColor = `hsla(${pal.hue1}, 95%, 62%, 0.55)`;
  ctx.shadowBlur = 20;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 16);
  ctx.fill();
  ctx.stroke();

  // Inner subtle RPG double-border line
  ctx.shadowBlur = 0;
  ctx.strokeStyle = `hsla(${pal.hue2}, 95%, 74%, 0.35)`;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(boxX + 6, boxY + 6, boxW - 12, boxH - 12, 11);
  ctx.stroke();

  // RPG Nameplate Tab on top-left corner of the dialogue box
  ctx.font = tagFont;
  const plateText = `${badgeLabel}  ·  @${card.user}`;
  const plateW = Math.min(boxW - 32, ctx.measureText(plateText).width + 26);
  const plateH = 28;
  const plateX = boxX + 18;
  const plateY = boxY - plateH * 0.58;

  ctx.fillStyle = borderGrad;
  ctx.shadowColor = `hsla(${pal.hue1}, 95%, 60%, 0.6)`;
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.roundRect(plateX, plateY, plateW, plateH, 10);
  ctx.fill();

  ctx.shadowBlur = 0;
  ctx.fillStyle = "#080b1a";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(plateText, plateX + 13, plateY + plateH * 0.52, plateW - 26);

  // Commenter profile picture on the left inside the RPG dialogue box
  const avatarR = avatarSize * 0.5;
  const avatarCx = boxX + padX + avatarR;
  const avatarCy = boxY + boxH * 0.5 + 3;
  const avatarImg = getCachedAvatarImage(card.avatarUrl);

  ctx.save();
  ctx.beginPath();
  ctx.arc(avatarCx, avatarCy, avatarR, 0, Math.PI * 2);
  ctx.clip();
  if (avatarImg) {
    ctx.drawImage(avatarImg, avatarCx - avatarR, avatarCy - avatarR, avatarSize, avatarSize);
  } else {
    const avGrad = ctx.createLinearGradient(
      avatarCx - avatarR,
      avatarCy - avatarR,
      avatarCx + avatarR,
      avatarCy + avatarR
    );
    avGrad.addColorStop(0, `hsla(${pal.hue1}, 85%, 45%, 0.95)`);
    avGrad.addColorStop(1, `hsla(${pal.hue2}, 85%, 40%, 0.95)`);
    ctx.fillStyle = avGrad;
    ctx.fillRect(avatarCx - avatarR, avatarCy - avatarR, avatarSize, avatarSize);
    ctx.fillStyle = "#f8fafc";
    ctx.font = `900 ${Math.round(avatarSize * 0.46)}px "Orbitron", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText((card.user || "?").slice(0, 1).toUpperCase(), avatarCx, avatarCy + 1);
  }
  ctx.restore();

  ctx.strokeStyle = borderGrad;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(avatarCx, avatarCy, avatarR, 0, Math.PI * 2);
  ctx.stroke();

  // RPG Dialogue Body Text
  const textStartX = boxX + padX + avatarSize + avatarGap;
  ctx.font = bodyFont;
  ctx.strokeStyle = "rgba(4, 6, 16, 0.95)";
  ctx.lineWidth = 4;
  ctx.fillStyle = "#f8fafc";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  visibleLines.forEach((line, idx) => {
    const ly = boxY + padY + 8 + idx * lineStep;
    ctx.strokeText(line, textStartX, ly);
    ctx.fillText(line, textStartX, ly);
  });

  // Animated RPG "▼" continue indicator at bottom-right
  const blinkAlpha = 0.45 + 0.55 * Math.abs(Math.sin(t * 4.5));
  ctx.fillStyle = `hsla(${pal.hue1}, 95%, 72%, ${blinkAlpha.toFixed(3)})`;
  ctx.font = `900 ${Math.max(12, Math.round(bodySize * 0.72))}px sans-serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.fillText("▼", boxX + boxW - 14, boxY + boxH - 10);

  ctx.restore();
}

function drawHologramNetwork(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  hue1 = 188,
  hue2 = 278
): void {
  ctx.save();

  // 1. Subtle animated cyberpunk perspective grid & rotating background reticle
  const horizonY = h * 0.56;
  ctx.strokeStyle = `hsla(${hue1}, 90%, 62%, 0.085)`;
  ctx.lineWidth = 1;
  for (let gx = -5; gx <= 5; gx++) {
    ctx.beginPath();
    ctx.moveTo(w * 0.5 + gx * (w * 0.045), horizonY);
    ctx.lineTo(w * 0.5 + gx * (w * 0.19), h);
    ctx.stroke();
  }
  const scrollPhase = (t * 0.45) % 1;
  for (let gy = 0; gy < 7; gy++) {
    const p = (gy + scrollPhase) / 7;
    const yPos = horizonY + p * p * (h - horizonY);
    ctx.strokeStyle = `hsla(${hue2}, 90%, 65%, ${(0.04 + p * 0.09).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(0, yPos);
    ctx.lineTo(w, yPos);
    ctx.stroke();
  }

  // Rotating subtle background cyber reticle behind Nika
  ctx.save();
  ctx.translate(w * 0.5, h * 0.42);
  ctx.rotate(t * 0.16);
  ctx.strokeStyle = `hsla(${hue1}, 95%, 68%, 0.13)`;
  ctx.lineWidth = 1.6;
  ctx.setLineDash([24, 18, 8, 18]);
  ctx.beginPath();
  ctx.arc(0, 0, Math.min(w, h) * 0.34, 0, Math.PI * 2);
  ctx.stroke();
  ctx.rotate(-t * 0.28);
  ctx.strokeStyle = `hsla(${hue2}, 95%, 68%, 0.11)`;
  ctx.setLineDash([12, 22]);
  ctx.beginPath();
  ctx.arc(0, 0, Math.min(w, h) * 0.41, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 2. Dense 38-node drifting hologram mesh with glowing data packets
  const nodeCount = 38;
  const nodes: Array<{ x: number; y: number; r: number; hue: number }> = [];
  for (let i = 0; i < nodeCount; i++) {
    const seed = i * 1.6180339;
    const baseX = ((Math.sin(seed * 3.1) * 0.5 + 0.5) * 0.92 + 0.04) * w;
    const baseY = ((Math.cos(seed * 2.3) * 0.5 + 0.5) * 0.9 + 0.05) * h;
    const x = baseX + Math.sin(t * (0.48 + (i % 5) * 0.09) + seed * 4) * (w * 0.068);
    const y = baseY + Math.cos(t * (0.42 + (i % 4) * 0.1) + seed * 3) * (h * 0.055);
    const hue = i % 2 === 0 ? hue1 + ((i * 9) % 28) : hue2 + ((i * 9) % 28);
    nodes.push({ x, y, r: 2.3 + (i % 4) * 0.75, hue });
  }

  const maxDist = Math.min(w, h) * 0.3;
  ctx.lineWidth = 1.25;
  let packetCounter = 0;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const dx = nodes[i].x - nodes[j].x;
      const dy = nodes[i].y - nodes[j].y;
      const dist = Math.hypot(dx, dy);
      if (dist < maxDist) {
        const ratio = 1 - dist / maxDist;
        const alpha = ratio * 0.44;
        const edgeHue = (nodes[i].hue + nodes[j].hue) * 0.5;
        ctx.strokeStyle = `hsla(${edgeHue}, 94%, 68%, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(nodes[i].x, nodes[i].y);
        ctx.lineTo(nodes[j].x, nodes[j].y);
        ctx.stroke();

        // Glowing data packet zipping along active edges
        if (packetCounter % 5 === 0 && ratio > 0.25) {
          const travel = (t * (0.7 + (packetCounter % 3) * 0.25) + packetCounter * 0.37) % 1;
          const px = nodes[i].x + (nodes[j].x - nodes[i].x) * travel;
          const py = nodes[i].y + (nodes[j].y - nodes[i].y) * travel;
          ctx.fillStyle = `hsla(${edgeHue}, 100%, 82%, 0.85)`;
          ctx.beginPath();
          ctx.arc(px, py, 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
        packetCounter += 1;
      }
    }
  }

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const pulse = 0.55 + 0.45 * Math.sin(t * 2.8 + i);
    ctx.fillStyle = `hsla(${n.hue}, 96%, 74%, ${(0.52 + 0.38 * pulse).toFixed(3)})`;
    ctx.shadowColor = `hsla(${n.hue}, 96%, 66%, 0.85)`;
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawFloatingNikaText(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number
): void {
  ctx.save();
  const cx = w * 0.19 + Math.sin(t * 0.85) * (w * 0.035);
  const cy = h * 0.13 + Math.cos(t * 1.15) * (h * 0.022);
  const rot = Math.sin(t * 0.7) * 0.055;
  const hue1 = (t * 55) % 360;
  const hue2 = (hue1 + 75) % 360;
  const fontSize = Math.max(24, Math.round(w * 0.052));

  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.font = `900 ${fontSize}px "Orbitron", "Trebuchet MS", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const grad = ctx.createLinearGradient(-fontSize * 1.4, -fontSize * 0.4, fontSize * 1.4, fontSize * 0.4);
  grad.addColorStop(0, `hsl(${hue1}, 95%, 68%)`);
  grad.addColorStop(1, `hsl(${hue2}, 95%, 68%)`);

  ctx.shadowColor = `hsla(${hue1}, 95%, 62%, 0.85)`;
  ctx.shadowBlur = 18;
  ctx.strokeStyle = "rgba(8, 12, 28, 0.75)";
  ctx.lineWidth = 4;
  ctx.strokeText("NIKA", 0, 0);
  ctx.fillStyle = grad;
  ctx.fillText("NIKA", 0, 0);

  // Subtle floating mini-tag beneath
  ctx.shadowBlur = 8;
  ctx.font = `700 ${Math.max(9, Math.round(fontSize * 0.28))}px "Orbitron", sans-serif`;
  ctx.fillStyle = `hsla(${hue2}, 95%, 80%, 0.88)`;
  ctx.fillText("✦ VIRTUAL HOST ✦", 0, fontSize * 0.62);
  ctx.restore();
}

function drawNikaHologramFX(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  voiceEnergy: number,
  hue1 = 188,
  hue2 = 278
): void {
  ctx.save();
  const cx = w * 0.5;
  const boost = 1 + Math.min(0.6, voiceEnergy * 1.4);

  // 1. Rotating dual cyberpunk holographic projection rings around Nika's lower body
  const ringY = h * 0.78;
  const rx = w * 0.34;
  const ry = h * 0.048;

  ctx.save();
  ctx.translate(cx, ringY);
  ctx.strokeStyle = `hsla(${hue1}, 95%, 65%, ${(0.42 * boost).toFixed(3)})`;
  ctx.lineWidth = 2;
  ctx.shadowColor = `hsla(${hue1}, 95%, 62%, 0.75)`;
  ctx.shadowBlur = 14;
  ctx.setLineDash([28, 14, 10, 14]);
  ctx.lineDashOffset = -t * 55;
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = `hsla(${hue2}, 92%, 68%, ${(0.34 * boost).toFixed(3)})`;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([16, 22]);
  ctx.lineDashOffset = t * 42;
  ctx.beginPath();
  ctx.ellipse(0, 4, rx * 0.84, ry * 0.74, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 2. Subtle cyberpunk hologram scanlines + sweeping light beam across Nika
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = `hsla(${hue1}, 95%, 68%, 0.048)`;
  const lineOffset = (t * 28) % 6;
  for (let y = lineOffset; y < h * 0.86; y += 6) {
    ctx.fillRect(w * 0.16, y, w * 0.68, 1.5);
  }

  const sweepY = ((t * 0.28) % 1.15) * h * 0.82;
  const beamGrad = ctx.createLinearGradient(0, sweepY - 36, 0, sweepY + 36);
  beamGrad.addColorStop(0, `hsla(${hue1}, 95%, 68%, 0)`);
  beamGrad.addColorStop(0.5, `hsla(${hue1}, 95%, 68%, 0.2)`);
  beamGrad.addColorStop(1, `hsla(${hue2}, 95%, 68%, 0)`);
  ctx.fillStyle = beamGrad;
  ctx.fillRect(w * 0.14, sweepY - 36, w * 0.72, 72);
  ctx.restore();

  // 3. Rising holographic cyber particles around Nika
  for (let i = 0; i < 12; i++) {
    const px = cx + Math.sin(t * 1.1 + i * 1.9) * (w * 0.34);
    const py = h * 0.82 - ((t * (26 + (i % 4) * 9) + i * 53) % (h * 0.7));
    const alpha = 0.35 + 0.45 * Math.sin(t * 3 + i);
    const pHue = i % 2 === 0 ? hue1 : hue2;
    ctx.fillStyle = `hsla(${pHue}, 95%, 72%, ${alpha.toFixed(3)})`;
    ctx.shadowColor = `hsla(${pHue}, 95%, 65%, 0.8)`;
    ctx.shadowBlur = 8;
    ctx.fillRect(px, py, 3, 3);
  }

  // 4. Subtle cyberpunk corner telemetry brackets
  ctx.strokeStyle = `hsla(${hue1}, 95%, 68%, 0.46)`;
  ctx.lineWidth = 1.6;
  const pad = w * 0.04;
  const len = 18;
  // Top-right bracket
  ctx.beginPath();
  ctx.moveTo(w - pad - len, pad);
  ctx.lineTo(w - pad, pad);
  ctx.lineTo(w - pad, pad + len);
  ctx.stroke();
  // Bottom-left bracket
  ctx.beginPath();
  ctx.moveTo(pad, h - pad - len);
  ctx.lineTo(pad, h - pad);
  ctx.lineTo(pad + len, h - pad);
  ctx.stroke();

  ctx.restore();
}

function drawHologramSubtitle(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  rawText: string,
  t: number,
  startedAt = 0,
  durationMs = 0
): void {
  const clean = rawText
    .replace(/\[[^\]]+\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return;

  ctx.save();
  const fontSize = Math.max(17, Math.round(w * 0.029));
  const subtitleFont = `900 ${fontSize}px "Plus Jakarta Sans", "Orbitron", "Arial Black", sans-serif`;
  ctx.font = subtitleFont;
  const maxBoxW = w * 0.88;
  const padX = 20;
  const padY = 12;
  const maxTextW = maxBoxW - padX * 2;

  const words = clean.split(" ");
  const spaceW = ctx.measureText(" ").width;

  // Build wrapped lines keeping exact global word indices for karaoke sync
  const lines: Array<{ words: Array<{ text: string; idx: number; w: number }>; totalW: number }> = [];
  let curWords: Array<{ text: string; idx: number; w: number }> = [];
  let curW = 0;

  for (let i = 0; i < words.length; i++) {
    const wordText = words[i];
    const wordW = ctx.measureText(wordText).width;
    const nextW = curWords.length > 0 ? curW + spaceW + wordW : wordW;
    if (nextW <= maxTextW || curWords.length === 0) {
      curWords.push({ text: wordText, idx: i, w: wordW });
      curW = nextW;
    } else {
      lines.push({ words: curWords, totalW: curW });
      curWords = [{ text: wordText, idx: i, w: wordW }];
      curW = wordW;
    }
  }
  if (curWords.length > 0) {
    lines.push({ words: curWords, totalW: curW });
  }

  // Compute karaoke progress across the spoken sentence
  const elapsed = startedAt > 0 ? Math.max(0, Date.now() - startedAt) : 0;
  const progress = durationMs > 0 ? Math.min(1, elapsed / durationMs) : 1;
  const activeWordIdx = Math.min(words.length - 1, Math.floor(progress * words.length));

  // Find which wrapped line holds the active karaoke word, then show its 2-line page
  let activeLineIdx = 0;
  for (let li = 0; li < lines.length; li++) {
    const lastInLine = lines[li].words[lines[li].words.length - 1]?.idx ?? 0;
    if (activeWordIdx <= lastInLine) {
      activeLineIdx = li;
      break;
    }
    activeLineIdx = li;
  }
  const pageStart = Math.floor(activeLineIdx / 2) * 2;
  const visibleLines = lines.slice(pageStart, pageStart + 2);

  const lineHeight = Math.round(fontSize * 1.36);
  const widestLine = visibleLines.reduce((max, line) => Math.max(max, line.totalW), 0);
  const boxW = Math.min(maxBoxW, Math.max(w * 0.36, widestLine + padX * 2));
  const boxH = visibleLines.length * lineHeight + padY * 2;
  const boxX = (w - boxW) * 0.5;
  const boxY = h * 0.91 - boxH * 0.5;

  const hue = (t * 45) % 360;
  const borderGrad = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY + boxH);
  borderGrad.addColorStop(0, `hsla(${hue}, 92%, 68%, 0.88)`);
  borderGrad.addColorStop(1, `hsla(${(hue + 80) % 360}, 92%, 68%, 0.88)`);

  // Holographic glass subtitle backdrop
  ctx.fillStyle = "rgba(9, 13, 30, 0.84)";
  ctx.strokeStyle = borderGrad;
  ctx.lineWidth = 2.2;
  ctx.shadowColor = `hsla(${hue}, 92%, 62%, 0.45)`;
  ctx.shadowBlur = 16;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 14);
  ctx.fill();
  ctx.stroke();

  // Stylish "NIKA" speaker pill on top-left corner of subtitle box
  ctx.shadowBlur = 8;
  ctx.font = `900 ${Math.max(10, Math.round(fontSize * 0.54))}px "Orbitron", sans-serif`;
  const tagW = 56;
  const tagH = 18;
  ctx.fillStyle = borderGrad;
  ctx.beginPath();
  ctx.roundRect(boxX + 14, boxY - tagH * 0.55, tagW, tagH, 9);
  ctx.fill();
  ctx.fillStyle = "#090d1e";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("NIKA", boxX + 14 + tagW * 0.5, boxY - tagH * 0.55 + tagH * 0.53);

  // Thick bold karaoke words
  ctx.font = subtitleFont;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "rgba(5, 8, 20, 0.96)";
  ctx.lineWidth = 4.5;

  visibleLines.forEach((line, li) => {
    const ly = boxY + padY + lineHeight * (li + 0.52);
    let cursorX = w * 0.5 - line.totalW * 0.5;
    for (let wi = 0; wi < line.words.length; wi++) {
      const item = line.words[wi];
      if (item.idx < activeWordIdx) {
        ctx.fillStyle = "#67e8f9";
        ctx.shadowColor = "rgba(34, 211, 238, 0.55)";
        ctx.shadowBlur = 8;
      } else if (item.idx === activeWordIdx) {
        ctx.fillStyle = "#fde047";
        ctx.shadowColor = "rgba(250, 204, 21, 0.85)";
        ctx.shadowBlur = 14;
      } else {
        ctx.fillStyle = "rgba(248, 250, 252, 0.62)";
        ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
        ctx.shadowBlur = 4;
      }
      ctx.strokeText(item.text, cursorX, ly);
      ctx.fillText(item.text, cursorX, ly);
      cursorX += item.w + spaceW;
    }
  });
  ctx.restore();
}

function drawCameraLookOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  isInspecting: boolean
): void {
  const pulse = 0.55 + 0.45 * Math.sin(t * (isInspecting ? 6 : 2.5));
  const rx = w * 0.16;
  const ry = h * 0.18;
  const size = 26;

  ctx.save();
  ctx.strokeStyle = `rgba(34, 211, 238, ${0.45 + pulse * 0.4})`;
  ctx.lineWidth = 2.2;
  ctx.shadowColor = "rgba(34, 211, 238, 0.65)";
  ctx.shadowBlur = 10;

  // Target reticle near camera gaze direction
  ctx.beginPath();
  ctx.arc(rx, ry, size * (0.85 + pulse * 0.12), 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = `rgba(34, 211, 238, ${0.7 + pulse * 0.3})`;
  ctx.font = "bold 11px monospace";
  ctx.textAlign = "left";
  ctx.fillText(isInspecting ? "CAM // SCANNING" : "CAM // LIVE", rx + size + 10, ry + 4);
  ctx.restore();
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.min(1, Math.max(0, t));
}

function getAuraColor(emotion: EmotionType, avatarState: AvatarActivityState): string {
  if (avatarState === "listening") return "#22d3ee";
  switch (emotion) {
    case "happy":
    case "laugh":
      return "#c084fc";
    case "excited":
      return "#f59e0b";
    case "love":
    case "shy":
      return "#f472b6";
    case "smug":
      return "#a78bfa";
    case "sleepy":
      return "#64748b";
    case "confused":
      return "#38bdf8";
    case "sad":
      return "#60a5fa";
    case "angry":
      return "#fb7185";
    case "surprised":
      return "#facc15";
    case "thinking":
      return "#818cf8";
    default:
      return "#a855f7";
  }
}

/**
 * Flood-fills the dark studio background from the outer image border
 * with 2px smooth anti-aliased edge feathering.
 */
function createCutoutCanvas(
  img: HTMLImageElement,
  tolerance = 42,
  extraDarkCheck = false
): HTMLCanvasElement {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const bgR = data[0];
  const bgG = data[1];
  const bgB = data[2];

  const bgMask = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const isBg = (idx: number): boolean => {
    const o = idx * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    const dr = r - bgR;
    const dg = g - bgG;
    const db = b - bgB;
    if (dr * dr + dg * dg + db * db < tolerance * tolerance) return true;
    // Remove darker shadow spots connected to background (e.g. under chin on isolated head)
    if (extraDarkCheck && r < 40 && g < 35 && b < 55) return true;
    return false;
  };

  const pushIfBg = (x: number, y: number) => {
    const idx = y * w + x;
    if (bgMask[idx]) return;
    if (isBg(idx)) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    pushIfBg(x, 0);
    pushIfBg(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    pushIfBg(0, y);
    pushIfBg(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    data[idx * 4 + 3] = 0;

    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) pushIfBg(x - 1, y);
    if (x < w - 1) pushIfBg(x + 1, y);
    if (y > 0) pushIfBg(x, y - 1);
    if (y < h - 1) pushIfBg(x, y + 1);
  }

  // Pass 1: Erode/feather 2px outer fringe & decontaminate dark studio background halo
  const alphaCopy = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    alphaCopy[i] = data[i * 4 + 3];
  }

  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const idx = y * w + x;
      if (bgMask[idx]) continue;
      let bg1 = 0;
      let bg2 = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (bgMask[(y + dy) * w + (x + dx)]) {
            if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) bg1++;
            else bg2++;
          }
        }
      }
      if (bg1 > 0 || bg2 > 0) {
        const o = idx * 4;
        const r = data[o];
        const g = data[o + 1];
        const b = data[o + 2];
        const dr = r - bgR;
        const dg = g - bgG;
        const db = b - bgB;
        const dist = Math.sqrt(dr * dr + dg * dg + db * db);

        // Soften alpha smoothly on 2px perimeter
        let factor = Math.max(0.08, 1 - bg1 * 0.18 - bg2 * 0.05);
        // Strongly suppress dark studio fringe pixels right on the cut edge
        if (bg1 >= 2 && dist < tolerance * 1.55) {
          factor *= 0.35;
        }
        alphaCopy[idx] = Math.round(255 * factor);

        // Decontaminate dark background color bleed on edge pixels
        if (bg1 > 0 && dist > 1) {
          const lift = Math.min(0.45, bg1 * 0.08);
          data[o] = Math.min(255, Math.round(r + (r - bgR) * lift));
          data[o + 1] = Math.min(255, Math.round(g + (g - bgG) * lift));
          data[o + 2] = Math.min(255, Math.round(b + (b - bgB) * lift));
        }
      }
    }
  }

  for (let i = 0; i < w * h; i++) {
    data[i * 4 + 3] = alphaCopy[i];
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function cropPart(
  src: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number
): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = sw;
  c.height = sh;
  const ctx = c.getContext("2d");
  ctx?.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
  return c;
}

export const Nika2DAvatar: React.FC<Nika2DAvatarProps> = ({
  avatarState,
  emotion,
  mood,
  gestureSignal,
  activeTool,
  cameraActive,
  transparentBackground = false,
  virtualCamActive = false,
  virtualCamUnderlayRef,
  subtitleText = "",
  subtitleStartedAt = 0,
  subtitleDurationMs = 0,
  liveSpotlight = null,
  avatarStyle = "anime",
  hideCharacter = false,
  audioPipeline
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerRef = useRef({ x: 0, y: 0 });
  const spriteCtrlRef = useRef(new SpriteController());
  const [activeLoopVideoUrl, setActiveLoopVideoUrl] = useState<string | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const stateRef = useRef({
    avatarState,
    emotion,
    mood,
    activeTool,
    cameraActive,
    virtualCamActive,
    virtualCamUnderlayRef,
    subtitleText,
    subtitleStartedAt,
    subtitleDurationMs,
    liveSpotlight,
    avatarStyle,
    hideCharacter
  });
  stateRef.current = {
    avatarState,
    emotion,
    mood,
    activeTool,
    cameraActive,
    virtualCamActive,
    virtualCamUnderlayRef,
    subtitleText,
    subtitleStartedAt,
    subtitleDurationMs,
    liveSpotlight,
    avatarStyle,
    hideCharacter
  };

  useEffect(() => {
    if (gestureSignal && gestureSignal.type !== "none") {
      spriteCtrlRef.current.gesture.trigger(
        gestureSignal.type,
        gestureSignal.type === "browsing_holo" ? 3600 : 2200
      );
      const loopUrl = POSE_VIDEO_LOOPS[gestureSignal.type.toLowerCase()] ?? null;
      if (loopUrl) {
        setActiveLoopVideoUrl(loopUrl);
        const timer = window.setTimeout(() => setActiveLoopVideoUrl(null), 3200);
        return () => window.clearTimeout(timer);
      }
    }
    setActiveLoopVideoUrl(null);
    return undefined;
  }, [gestureSignal]);

  useEffect(() => {
    if (isBrowsingTool(activeTool)) {
      const loopUrl = POSE_VIDEO_LOOPS["browsing_holo"] ?? null;
      setActiveLoopVideoUrl(loopUrl);
    } else if (!gestureSignal || gestureSignal.type === "none") {
      setActiveLoopVideoUrl(null);
    }
  }, [activeTool, gestureSignal]);

  useEffect(() => {
    setVideoReady(false);
  }, [activeLoopVideoUrl]);

  useEffect(() => {
    if (cameraActive || activeTool === "camera_see") {
      spriteCtrlRef.current.gesture.trigger("look_camera", activeTool === "camera_see" ? 2600 : 1800);
    }
  }, [cameraActive, activeTool]);

  const rigRef = useRef<{
    ready: boolean;
    w: number;
    h: number;
    torso: HTMLCanvasElement | null;
    backHair: HTMLCanvasElement | null;
    headBlank: HTMLCanvasElement | null;
    bangsFront: HTMLCanvasElement | null;
    head: HTMLCanvasElement | null;
    leftArm: HTMLCanvasElement | null;
    rightArm: HTMLCanvasElement | null;
    leftUpperArm: HTMLCanvasElement | null;
    leftForearm: HTMLCanvasElement | null;
    rightUpperArm: HTMLCanvasElement | null;
    rightForearm: HTMLCanvasElement | null;
    mouthStages: HTMLCanvasElement[];
    mouthCover: HTMLCanvasElement | null;
    mouthSprite: HTMLCanvasElement | null;
    happy: HTMLCanvasElement | null;
    laugh: HTMLCanvasElement | null;
    surprised: HTMLCanvasElement | null;
    thinking: HTMLCanvasElement | null;
    sad: HTMLCanvasElement | null;
    angry: HTMLCanvasElement | null;
  }>({
    ready: false,
    w: 896,
    h: 1200,
    torso: null,
    backHair: null,
    headBlank: null,
    bangsFront: null,
    head: null,
    leftArm: null,
    rightArm: null,
    leftUpperArm: null,
    leftForearm: null,
    rightUpperArm: null,
    rightForearm: null,
    mouthStages: [],
    mouthCover: null,
    mouthSprite: null,
    happy: null,
    laugh: null,
    surprised: null,
    thinking: null,
    sad: null,
    angry: null
  });

  useEffect(() => {
    let cancelled = false;
    const sources = [
      torsoImg,
      backHairImg,
      headBlankImg,
      bangsFrontImg,
      headImg,
      armsImg,
      psdMouthOpenImg,
      happyImg,
      laughImg,
      surprisedImg,
      thinkingImg,
      sadImg,
      angryImg
    ];
    const imgs = sources.map((src) => {
      const im = new Image();
      im.src = src;
      return im;
    });

    Promise.all(
      imgs.map(
        (im) =>
          new Promise<void>((resolve) => {
            if (im.complete) resolve();
            else im.onload = () => resolve();
          })
      )
    ).then(() => {
      if (cancelled) return;
      const [
        imTorso,
        imBackHair,
        imHeadBlank,
        imBangsFront,
        imHead,
        imArms,
        imMouthOpen,
        imHappy,
        imLaugh,
        imSurprised,
        imThinking,
        imSad,
        imAngry
      ] = imgs;

      const torso = createCutoutCanvas(imTorso, 24);
      const backHair = createCutoutCanvas(imBackHair, 42);
      // Fade out upper crown of backHair so only lower neck-level hair peeks behind chin/neck
      const bhCtx = backHair.getContext("2d");
      if (bhCtx) {
        bhCtx.globalCompositeOperation = "destination-out";
        bhCtx.fillStyle = "rgba(0,0,0,1)";
        bhCtx.fillRect(0, 0, backHair.width, backHair.height * 0.29);
        const bhGrad = bhCtx.createLinearGradient(0, backHair.height * 0.29, 0, backHair.height * 0.33);
        bhGrad.addColorStop(0, "rgba(0,0,0,1)");
        bhGrad.addColorStop(1, "rgba(0,0,0,0)");
        bhCtx.fillStyle = bhGrad;
        bhCtx.fillRect(0, backHair.height * 0.29, backHair.width, backHair.height * 0.04);
        bhCtx.globalCompositeOperation = "source-over";
      }
      const headBlank = createCutoutCanvas(imHeadBlank, 46, true);
      const bangsFront = createCutoutCanvas(imBangsFront, 52, true);
      const head = createCutoutCanvas(imHead, 46, true);
      const armsCutout = createCutoutCanvas(imArms, 36);
      const mouthOpen = createCutoutCanvas(imMouthOpen, 34);
      const happy = createCutoutCanvas(imHappy, 42);
      const laugh = createCutoutCanvas(imLaugh, 42, true);
      const surprised = createCutoutCanvas(imSurprised, 42, true);
      const thinking = createCutoutCanvas(imThinking, 42, true);
      const sad = createCutoutCanvas(imSad, 42, true);
      const angry = createCutoutCanvas(imAngry, 42, true);

      // Build 3 clean lip-sync mouth stages with skin-matched cover so closed smile never ghosts
      const mw = Math.round(head.width * 0.11);
      const mh = Math.round(head.height * 0.065);
      const mx = Math.round(head.width * 0.5 - mw * 0.5);
      const my = Math.round(head.height * 0.325 - mh * 0.5);
      const hCtx = head.getContext("2d");
      let skinR = 252;
      let skinG = 234;
      let skinB = 228;
      if (hCtx) {
        const sample = hCtx.getImageData(Math.round(head.width * 0.5), Math.round(head.height * 0.308), 1, 1).data;
        if (sample[3] > 200) {
          skinR = sample[0];
          skinG = sample[1];
          skinB = sample[2];
        }
      }
      const skinColor = `rgb(${skinR}, ${skinG}, ${skinB})`;
      const mouthCover = document.createElement("canvas");
      mouthCover.width = mw;
      mouthCover.height = mh;
      const mcCtx = mouthCover.getContext("2d");
      if (mcCtx) {
        const coverGrad = mcCtx.createRadialGradient(mw * 0.5, mh * 0.5, mw * 0.18, mw * 0.5, mh * 0.5, mw * 0.45);
        coverGrad.addColorStop(0, skinColor);
        coverGrad.addColorStop(0.7, skinColor);
        coverGrad.addColorStop(1, `rgba(${skinR}, ${skinG}, ${skinB}, 0)`);
        mcCtx.fillStyle = coverGrad;
        mcCtx.fillRect(0, 0, mw, mh);
      }

      const mouthSprite = cropPart(mouthOpen, mx, my, mw, mh);

      const mouthStages = [0.42, 0.72, 1.0].map((sy, idx) => {
        const sx = [0.88, 0.96, 1.0][idx];
        const stage = document.createElement("canvas");
        stage.width = mw;
        stage.height = mh;
        const sCtx = stage.getContext("2d");
        if (sCtx) {
          const coverGrad = sCtx.createRadialGradient(mw * 0.5, mh * 0.5, mw * 0.18, mw * 0.5, mh * 0.5, mw * 0.45);
          coverGrad.addColorStop(0, skinColor);
          coverGrad.addColorStop(0.7, skinColor);
          coverGrad.addColorStop(1, `rgba(${skinR}, ${skinG}, ${skinB}, 0)`);
          sCtx.fillStyle = coverGrad;
          sCtx.fillRect(0, 0, mw, mh);

          sCtx.save();
          sCtx.translate(mw * 0.5, mh * 0.5);
          sCtx.scale(sx, sy);
          sCtx.drawImage(mouthOpen, mx, my, mw, mh, -mw * 0.5, -mh * 0.5, mw, mh);
          sCtx.restore();
        }
        return stage;
      });

      const aw = armsCutout.width;
      const ah = armsCutout.height;
      const leftArm = cropPart(armsCutout, 0, 0, Math.floor(aw * 0.5), ah);
      const rightArm = cropPart(armsCutout, Math.floor(aw * 0.5), 0, Math.ceil(aw * 0.5), ah);
      const elbowSplitUpper = Math.floor(ah * 0.54);
      const elbowStartLower = Math.floor(ah * 0.46);
      const leftUpperArm = cropPart(leftArm, 0, 0, leftArm.width, elbowSplitUpper);
      const leftForearm = cropPart(leftArm, 0, elbowStartLower, leftArm.width, ah - elbowStartLower);
      const rightUpperArm = cropPart(rightArm, 0, 0, rightArm.width, elbowSplitUpper);
      const rightForearm = cropPart(rightArm, 0, elbowStartLower, rightArm.width, ah - elbowStartLower);

      rigRef.current = {
        ready: true,
        w: torso.width,
        h: torso.height,
        torso,
        backHair,
        headBlank,
        bangsFront,
        head,
        leftArm,
        rightArm,
        leftUpperArm,
        leftForearm,
        rightUpperArm,
        rightForearm,
        mouthStages,
        mouthCover,
        mouthSprite,
        happy,
        laugh,
        surprised,
        thinking,
        sad,
        angry
      };
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const handleMove = (e: MouseEvent) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      pointerRef.current = {
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny))
      };
    };

    window.addEventListener("mousemove", handleMove);
    return () => window.removeEventListener("mousemove", handleMove);
  }, []);

  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let lastVcamAt = 0;
    let camScale = 1;
    let camPanX = 0;
    let camPanY = 0;
    let vcamCanvas: HTMLCanvasElement | null = null;
    let charCanvas: HTMLCanvasElement | null = null;
    let sampleCanvas: HTMLCanvasElement | null = null;

    const anim = {
      t: 0,
      blink: 0,
      blinkTimer: 0,
      nextBlink: 2.8,
      bodyY: 0,
      bodySX: 1,
      bodySY: 1,
      headX: 0,
      headY: 0,
      headRot: 0,
      hairWindRot: 0,
      hairWindX: 0,
      leftArmRot: 0,
      rightArmRot: 0,
      leftForearmRot: 0.16,
      rightForearmRot: -0.16,
      eyeLookX: 0,
      eyeLookY: 0,
      browY: 0,
      blushMix: 0.2,
      talkMix: 0,
      mouthSX: 1,
      mouthSY: 0.4,
      happyMix: 0,
      volume: 0
    };

    const drawSparkle = (
      ctx: CanvasRenderingContext2D,
      cx: number,
      cy: number,
      r: number,
      color: string,
      rot = 0
    ) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.quadraticCurveTo(r * 0.18, -r * 0.18, r, 0);
      ctx.quadraticCurveTo(r * 0.18, r * 0.18, 0, r);
      ctx.quadraticCurveTo(-r * 0.18, r * 0.18, -r, 0);
      ctx.quadraticCurveTo(-r * 0.18, -r * 0.18, 0, -r);
      ctx.fill();
      ctx.restore();
    };

    const drawHeadAccents = (
      ctx: CanvasRenderingContext2D,
      w: number,
      h: number,
      t: number,
      emo: EmotionType,
      act: AvatarActivityState
    ) => {
      if (act === "listening") {
        // Animated cyber listening rings & floating equalizer bars
        ctx.save();
        ctx.strokeStyle = "#22d3ee";
        ctx.lineWidth = 3;
        for (let i = 0; i < 3; i++) {
          const phase = (t * 1.4 + i * 0.33) % 1;
          ctx.globalAlpha = (1 - phase) * 0.65;
          ctx.beginPath();
          ctx.arc(w * 0.5, h * 0.21, w * (0.26 + phase * 0.12), Math.PI * 1.15, Math.PI * 1.85);
          ctx.stroke();
        }
        ctx.restore();
      }

      if (emo === "happy" || emo === "laugh") {
        const s1 = 16 + Math.sin(t * 5) * 4;
        const s2 = 11 + Math.cos(t * 4.5) * 3;
        drawSparkle(ctx, w * 0.74, h * 0.11 + Math.sin(t * 3.5) * 8, s1, "#f0abfc", t * 1.2);
        drawSparkle(ctx, w * 0.25, h * 0.13 + Math.cos(t * 3.2) * 7, s2, "#22d3ee", -t * 1.4);
        ctx.save();
        ctx.fillStyle = "#c084fc";
        ctx.shadowColor = "#a855f7";
        ctx.shadowBlur = 10;
        ctx.font = "bold 28px sans-serif";
        ctx.globalAlpha = 0.75 + Math.sin(t * 4) * 0.25;
        ctx.fillText("♪", w * 0.77, h * 0.06 - ((t * 18) % 24));
        ctx.restore();
      } else if (emo === "angry") {
        const pulse = 1 + Math.sin(t * 14) * 0.12;
        const shakeX = Math.sin(t * 28) * 2.5;
        ctx.save();
        ctx.translate(w * 0.71 + shakeX, h * 0.11);
        ctx.scale(pulse, pulse);
        ctx.strokeStyle = "#fb7185";
        ctx.shadowColor = "#f43f5e";
        ctx.shadowBlur = 12;
        ctx.lineWidth = 4.5;
        ctx.lineCap = "round";
        for (const [sx, sy] of [
          [-1, -1],
          [1, -1],
          [-1, 1],
          [1, 1]
        ]) {
          ctx.beginPath();
          ctx.moveTo(sx * 16, sy * 4);
          ctx.quadraticCurveTo(sx * 5, sy * 5, sx * 4, sy * 16);
          ctx.stroke();
        }
        ctx.restore();
      } else if (emo === "surprised") {
        const bounce = Math.abs(Math.sin(t * 8)) * -10;
        ctx.save();
        ctx.fillStyle = "#facc15";
        ctx.shadowColor = "#eab308";
        ctx.shadowBlur = 14;
        ctx.font = "900 50px sans-serif";
        ctx.fillText("!!", w * 0.71, h * 0.13 + bounce);
        ctx.restore();
      } else if (emo === "thinking" || act === "thinking") {
        // Rising bubbles + glowing pulsing lightbulb with radiating light rays
        ctx.save();
        const b1 = Math.sin(t * 3.4) * 4;
        const b2 = Math.sin(t * 3.4 - 0.8) * 5;
        ctx.fillStyle = "#a5b4fc";
        ctx.shadowColor = "#818cf8";
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(w * 0.685, h * 0.145 + b1, 5, 0, Math.PI * 2);
        ctx.arc(w * 0.715, h * 0.12 + b2, 7.5, 0, Math.PI * 2);
        ctx.fill();

        const bx = w * 0.765;
        const by = h * 0.08 + Math.sin(t * 2.8) * 5;
        const glowPulse = 0.75 + Math.sin(t * 5.5) * 0.25;

        // Radiating light rays
        ctx.strokeStyle = "#fde047";
        ctx.shadowColor = "#facc15";
        ctx.shadowBlur = 18 * glowPulse;
        ctx.lineWidth = 3.2;
        ctx.lineCap = "round";
        ctx.globalAlpha = glowPulse;
        for (let i = 0; i < 6; i++) {
          const ang = -Math.PI * 0.9 + (i / 5) * Math.PI * 1.1 + Math.sin(t * 2) * 0.08;
          const r1 = 22;
          const r2 = 31 + Math.sin(t * 6 + i) * 3;
          ctx.beginPath();
          ctx.moveTo(bx + Math.cos(ang) * r1, by + Math.sin(ang) * r1);
          ctx.lineTo(bx + Math.cos(ang) * r2, by + Math.sin(ang) * r2);
          ctx.stroke();
        }

        // Lightbulb glass & base
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#fef08a";
        ctx.beginPath();
        ctx.arc(bx, by, 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(bx - 4, by - 4, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#64748b";
        ctx.fillRect(bx - 6, by + 12, 12, 7);
        ctx.restore();
      } else if (emo === "sad") {
        ctx.save();
        ctx.fillStyle = "#7dd3fc";
        ctx.shadowColor = "#38bdf8";
        ctx.shadowBlur = 8;
        for (let i = 0; i < 2; i++) {
          const dropY = ((t * 32 + i * 24) % 44);
          ctx.globalAlpha = 1 - dropY / 44;
          ctx.beginPath();
          ctx.ellipse(w * (0.31 + i * 0.38), h * 0.09 + dropY, 3.5, 6, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      } else if (emo === "shy" || emo === "love") {
        // Floating pink hearts + warm sparkles
        ctx.save();
        ctx.fillStyle = emo === "love" ? "#fb7185" : "#f472b6";
        ctx.shadowColor = "#ec4899";
        ctx.shadowBlur = 12;
        ctx.font = "bold 24px sans-serif";
        for (let i = 0; i < 3; i++) {
          const rise = (t * 28 + i * 22) % 60;
          ctx.globalAlpha = Math.max(0, 1 - rise / 60);
          const hx = w * (i === 0 ? 0.24 : i === 1 ? 0.74 : 0.79) + Math.sin(t * 3 + i) * 6;
          const hy = h * 0.16 - rise;
          ctx.fillText("♥", hx, hy);
        }
        ctx.restore();
      } else if (emo === "excited") {
        const s1 = 18 + Math.sin(t * 7) * 5;
        const s2 = 14 + Math.cos(t * 6) * 4;
        drawSparkle(ctx, w * 0.23, h * 0.12 + Math.sin(t * 5) * 6, s1, "#fde047", t * 2.2);
        drawSparkle(ctx, w * 0.76, h * 0.11 + Math.cos(t * 5) * 6, s2, "#38bdf8", -t * 2.0);
        drawSparkle(ctx, w * 0.71, h * 0.06, 10, "#f472b6", t * 2.5);
      } else if (emo === "smug") {
        drawSparkle(ctx, w * 0.72, h * 0.11 + Math.sin(t * 3) * 3, 14, "#c4b5fd", t * 0.9);
      } else if (emo === "sleepy") {
        ctx.save();
        ctx.fillStyle = "#94a3b8";
        ctx.shadowColor = "#64748b";
        ctx.shadowBlur = 8;
        ctx.font = "bold 24px sans-serif";
        for (let i = 0; i < 3; i++) {
          const rise = (t * 16 + i * 20) % 54;
          ctx.globalAlpha = Math.max(0, 1 - rise / 54);
          ctx.fillText(i === 0 ? "z" : "Z", w * (0.71 + i * 0.03), h * 0.14 - rise);
        }
        ctx.restore();
      } else if (emo === "confused") {
        ctx.save();
        ctx.fillStyle = "#38bdf8";
        ctx.shadowColor = "#0ea5e9";
        ctx.shadowBlur = 12;
        ctx.font = "900 42px sans-serif";
        ctx.fillText("?", w * 0.72, h * 0.13 + Math.sin(t * 4) * 5);
        ctx.restore();
      }

      // Gift / Acting Pose Overlay Particles (heart_pose, celebrate, dance, clap, wave)
      const activePose = spriteCtrlRef.current.gesture.getActiveGesture(performance.now());
      if (activePose === "celebrate") {
        ctx.save();
        const colors = ["#f472b6", "#facc15", "#22d3ee", "#a855f7", "#4ade80"];
        for (let i = 0; i < 14; i++) {
          const px = w * (0.14 + ((i * 0.055 + Math.sin(t * 2 + i) * 0.04) % 0.72));
          const py = ((t * 110 + i * 48) % (h * 0.55));
          ctx.fillStyle = colors[i % colors.length];
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(t * 5 + i);
          ctx.fillRect(-5, -3, 10, 6);
          ctx.restore();
        }
        ctx.restore();
      } else if (activePose === "heart_pose") {
        ctx.save();
        ctx.fillStyle = "#fb7185";
        ctx.shadowColor = "#f43f5e";
        ctx.shadowBlur = 14;
        ctx.font = "bold 28px sans-serif";
        for (let i = 0; i < 5; i++) {
          const rise = (t * 45 + i * 24) % 90;
          ctx.globalAlpha = Math.max(0, 1 - rise / 90);
          ctx.fillText("❤", w * (0.25 + i * 0.12), h * 0.42 - rise);
        }
        ctx.restore();
      } else if (activePose === "dance") {
        ctx.save();
        ctx.fillStyle = "#c084fc";
        ctx.font = "bold 30px sans-serif";
        ctx.fillText("♫", w * 0.2, h * 0.16 + Math.sin(t * 6) * 10);
        ctx.fillText("♪", w * 0.78, h * 0.14 + Math.cos(t * 6) * 10);
        ctx.restore();
      } else if (activePose === "wave" || activePose === "clap" || activePose === "peace_sign") {
        drawSparkle(ctx, w * 0.78, h * 0.32 + Math.sin(t * 8) * 6, 13, "#facc15", t * 3);
      }
    };

    const renderFrame = (now: number) => {
      const delta = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      anim.t += delta;

      const canvas = canvasRef.current;
      const rig = rigRef.current;
      if (
        !canvas ||
        !rig.ready ||
        !rig.torso ||
        !rig.backHair ||
        !rig.headBlank ||
        !rig.bangsFront ||
        !rig.leftArm ||
        !rig.rightArm ||
        rig.mouthStages.length === 0
      ) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      if (canvas.width !== rig.w || canvas.height !== rig.h) {
        canvas.width = rig.w;
        canvas.height = rig.h;
      }

      const mainCtx = canvas.getContext("2d");
      if (!mainCtx) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }
      let ctx: CanvasRenderingContext2D = mainCtx;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      const { avatarState: act, emotion: emo, mood: currentMood } = stateRef.current;
      const mouth = audioPipeline.getMouthMetrics();
      const ctrl = spriteCtrlRef.current;

      // Blinking
      anim.blinkTimer += delta;
      let targetBlink = 0;
      if (ctrl.expression.shouldBlink(emo) && anim.blinkTimer > anim.nextBlink) {
        const elapsed = anim.blinkTimer - anim.nextBlink;
        if (elapsed < 0.14) {
          targetBlink = Math.sin((elapsed / 0.14) * Math.PI);
        } else {
          anim.blinkTimer = 0;
          anim.nextBlink = 2.4 + Math.random() * 2.8;
        }
      }
      anim.blink = targetBlink;

      const { activeTool: curTool, cameraActive: camOn } = stateRef.current;
      if (isBrowsingTool(curTool)) {
        ctrl.gesture.trigger("browsing_holo", 600);
      } else if (curTool === "camera_see") {
        ctrl.gesture.trigger("look_camera", 600);
      }

      const targets = ctrl.emotionAnim.computeTargets({
        t: anim.t,
        emotion: emo,
        avatarState: act,
        mood: currentMood,
        pointer: pointerRef.current,
        mouth,
        lipSync: ctrl.lipSync,
        expression: ctrl.expression,
        gesture: ctrl.gesture,
        nowMs: now
      });

      anim.bodyY = lerp(anim.bodyY, targets.bodyY, delta * 7);
      anim.bodySX = lerp(anim.bodySX, targets.bodySX, delta * 7);
      anim.bodySY = lerp(anim.bodySY, targets.bodySY, delta * 7);
      anim.headX = lerp(anim.headX, targets.headX, delta * 8);
      anim.headY = lerp(anim.headY, targets.headY, delta * 8);
      anim.headRot = lerp(anim.headRot, targets.headRot, delta * 8);
      anim.hairWindRot = lerp(anim.hairWindRot, targets.hairWindRot, delta * 6);
      anim.hairWindX = lerp(anim.hairWindX, targets.hairWindX, delta * 6);
      anim.leftArmRot = 0;
      anim.rightArmRot = 0;
      anim.eyeLookX = lerp(anim.eyeLookX, targets.eyeLookX, delta * 14);
      anim.eyeLookY = lerp(anim.eyeLookY, targets.eyeLookY, delta * 14);
      anim.browY = lerp(anim.browY, targets.browY, delta * 10);
      anim.blushMix = lerp(anim.blushMix, targets.blushMix, delta * 6);
      anim.talkMix = lerp(anim.talkMix, targets.talkMix, delta * 34);
      anim.happyMix = lerp(anim.happyMix, targets.happyMix, delta * 12);
      anim.volume = lerp(anim.volume, mouth.volume, delta * 18);

      ctx.clearRect(0, 0, rig.w, rig.h);

      // 0. Holographic network & color-cycling floating NIKA badge in background (emotion-reactive)
      const holoPal = getEmotionHoloPalette(emo, currentMood, anim.t);
      drawHologramNetwork(ctx, rig.w, rig.h, anim.t, holoPal.hue1, holoPal.hue2);
      drawFloatingNikaText(ctx, rig.w, rig.h, anim.t);

      // Dynamic virtual camera framing (Normal -> Close-up -> Left -> Right every 18s)
      const camShot = Math.floor(anim.t / 18) % 4;
      const targetCam =
        camShot === 1
          ? { scale: 1.15, panX: 0, panY: 0.055 }
          : camShot === 2
            ? { scale: 1.07, panX: -0.065, panY: 0.02 }
            : camShot === 3
              ? { scale: 1.07, panX: 0.065, panY: 0.02 }
              : { scale: 1.0, panX: 0, panY: 0 };
      camScale = lerp(camScale, targetCam.scale, delta * 1.35);
      camPanX = lerp(camPanX, targetCam.panX, delta * 1.35);
      camPanY = lerp(camPanY, targetCam.panY, delta * 1.35);

      ctx.save();
      ctx.translate(rig.w * (0.5 + camPanX), rig.h * (0.45 + camPanY));
      ctx.scale(camScale, camScale);
      ctx.translate(-rig.w * 0.5, -rig.h * 0.45);

      const neckPivotX = rig.w * 0.5;
      const neckPivotY = rig.h * 0.36;

      if (!stateRef.current.hideCharacter) {
        const isWireframe = stateRef.current.avatarStyle === "wireframe";
        if (isWireframe) {
          if (!charCanvas || charCanvas.width !== rig.w || charCanvas.height !== rig.h) {
            charCanvas = document.createElement("canvas");
            charCanvas.width = rig.w;
            charCanvas.height = rig.h;
          }
          const cCtx = charCanvas.getContext("2d");
          if (cCtx) {
            cCtx.clearRect(0, 0, rig.w, rig.h);
            ctx = cCtx;
          }
        }

        // 1. Back Hair Layer (behind torso & head, sways in wind from crown pivot)
      ctx.save();
      ctx.translate(neckPivotX + anim.headX, neckPivotY + anim.headY);
      ctx.rotate(anim.headRot);
      ctx.translate(-neckPivotX, -neckPivotY);

      ctx.translate(rig.w * 0.5 + anim.hairWindX, rig.h * 0.14);
      ctx.rotate(anim.hairWindRot);
      ctx.translate(-rig.w * 0.5, -rig.h * 0.14);
      ctx.drawImage(rig.backHair, 0, 0);
      ctx.restore();

      // 2. Torso & Static Arms Group (breathing chest, arms stay still; poses use dedicated video loops)
      ctx.save();
      ctx.translate(rig.w * 0.5, rig.h);
      ctx.scale(anim.bodySX, anim.bodySY);
      ctx.translate(-rig.w * 0.5, -rig.h + anim.bodyY);

      // 2a. Left & Right Arms kept static in resting pose
      const armScale = 0.72;
      const leftShoulderX = rig.w * 0.272;
      const rightShoulderX = rig.w * 0.728;
      const shoulderY = rig.h * 0.495;

      if (rig.leftArm) {
        ctx.save();
        ctx.translate(leftShoulderX, shoulderY);
        ctx.rotate(0.14);
        ctx.scale(armScale, armScale);
        ctx.drawImage(rig.leftArm, -rig.leftArm.width * 0.44, -rig.leftArm.height * 0.16);
        ctx.restore();
      }

      if (rig.rightArm) {
        ctx.save();
        ctx.translate(rightShoulderX, shoulderY);
        ctx.rotate(-0.14);
        ctx.scale(armScale, armScale);
        ctx.drawImage(rig.rightArm, -rig.rightArm.width * 0.56, -rig.rightArm.height * 0.16);
        ctx.restore();
      }

      // 2b. Torso + Neck on top of shoulder joints
      ctx.drawImage(rig.torso, 0, 0);
      ctx.restore();

      // 3. Head PSD Stack: Blank Face Base -> Active Expression -> Dynamic Blush -> Blink -> Lip-Sync Mouth -> Front Bangs
      ctx.save();
      ctx.translate(neckPivotX + anim.headX, neckPivotY + anim.headY);
      ctx.rotate(anim.headRot);
      ctx.translate(-neckPivotX, -neckPivotY);

      // 3a. Blank face base (skin + headphones + outer hair)
      ctx.drawImage(rig.headBlank, 0, 0);

      // 3b. Active expression face layer (drawn underneath bangsFront)
      const activeHead =
        emo === "laugh" && rig.laugh
          ? rig.laugh
          : emo === "surprised" && rig.surprised
            ? rig.surprised
            : emo === "thinking" && rig.thinking
              ? rig.thinking
              : emo === "sad" && rig.sad
                ? rig.sad
                : emo === "angry" && rig.angry
                  ? rig.angry
                  : rig.head!;
      ctx.drawImage(activeHead, 0, 0);

      // 3c. Happy Face Expression (clean inner-face blend)
      if (anim.happyMix > 0.03 && rig.happy) {
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(rig.w * 0.5, rig.h * 0.285, rig.w * 0.145, rig.h * 0.075, 0, 0, Math.PI * 2);
        ctx.clip();
        ctx.globalAlpha = anim.happyMix;
        ctx.drawImage(rig.happy, 0, 0);
        ctx.restore();
      }

      // 3d. Subtle Procedural Cheek Blush Boost (zero dark halo)
      if (anim.blushMix > 0.18) {
        for (const cx of [rig.w * 0.405, rig.w * 0.595]) {
          const cy = rig.h * 0.296;
          const bGrad = ctx.createRadialGradient(cx, cy, 2, cx, cy, rig.w * 0.042);
          bGrad.addColorStop(0, `rgba(255, 130, 165, ${anim.blushMix * 0.28})`);
          bGrad.addColorStop(1, "rgba(255, 130, 165, 0)");
          ctx.fillStyle = bGrad;
          ctx.beginPath();
          ctx.ellipse(cx, cy, rig.w * 0.042, rig.h * 0.015, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 3d-extra. Keshin2D Procedural Eye/Brow/Mouth Overlays for Extended Expressions
      if (emo === "shy" || emo === "smug" || emo === "sleepy" || emo === "love" || emo === "excited" || emo === "confused") {
        const eyeY = rig.h * 0.258;
        const leftEyeX = rig.w * 0.408;
        const rightEyeX = rig.w * 0.592;
        const eyeRx = rig.w * 0.045;
        const eyeRy = rig.h * 0.03;

        if (emo === "sleepy" || emo === "smug") {
          const coverRatio = emo === "sleepy" ? 0.72 : 0.42;
          for (const cx of [leftEyeX, rightEyeX]) {
            ctx.save();
            ctx.beginPath();
            ctx.ellipse(cx, eyeY, eyeRx, eyeRy, 0, 0, Math.PI * 2);
            ctx.clip();
            const lidBottom = eyeY - eyeRy + coverRatio * (eyeRy * 2);
            ctx.beginPath();
            ctx.rect(cx - eyeRx, eyeY - eyeRy, eyeRx * 2, lidBottom - (eyeY - eyeRy));
            ctx.clip();
            ctx.drawImage(rig.headBlank, 0, 0);
            ctx.strokeStyle = "#31164d";
            ctx.lineWidth = 4;
            ctx.lineCap = "round";
            ctx.beginPath();
            ctx.moveTo(cx - eyeRx * 0.85, lidBottom - 1);
            ctx.lineTo(cx + eyeRx * 0.85, lidBottom - 1);
            ctx.stroke();
            ctx.restore();
          }
        } else if (emo === "love" || emo === "excited") {
          ctx.save();
          ctx.fillStyle = emo === "love" ? "#fb7185" : "#fde047";
          ctx.shadowColor = emo === "love" ? "#f43f5e" : "#facc15";
          ctx.shadowBlur = 10;
          ctx.font = "bold 18px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const sym = emo === "love" ? "♥" : "★";
          ctx.fillText(sym, leftEyeX + anim.eyeLookX * 0.4, eyeY + anim.eyeLookY * 0.4);
          ctx.fillText(sym, rightEyeX + anim.eyeLookX * 0.4, eyeY + anim.eyeLookY * 0.4);
          ctx.restore();
        } else if (emo === "shy") {
          // Cute angled cheek blush hash marks
          ctx.save();
          ctx.strokeStyle = "rgba(244, 114, 182, 0.72)";
          ctx.lineWidth = 2.4;
          ctx.lineCap = "round";
          for (const bx of [rig.w * 0.39, rig.w * 0.585]) {
            const by = rig.h * 0.298;
            for (let k = 0; k < 3; k++) {
              ctx.beginPath();
              ctx.moveTo(bx + k * 7, by + 5);
              ctx.lineTo(bx + k * 7 + 4, by - 5);
              ctx.stroke();
            }
          }
          ctx.restore();
        } else if (emo === "confused") {
          // Asymmetric raised brow cue
          ctx.save();
          ctx.strokeStyle = "#31164d";
          ctx.lineWidth = 3.6;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(leftEyeX - eyeRx * 0.7, eyeY - eyeRy * 1.45);
          ctx.quadraticCurveTo(leftEyeX, eyeY - eyeRy * 1.85, leftEyeX + eyeRx * 0.7, eyeY - eyeRy * 1.45);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 3e. Natural Blink (using headBlank skin + clean curved lash UNDERNEATH bangsFront!)
      if (anim.blink > 0.05 && emo !== "laugh") {
        const eyeY = rig.h * 0.258;
        const leftEyeX = rig.w * 0.408;
        const rightEyeX = rig.w * 0.592;
        const eyeRx = rig.w * 0.045;
        const eyeRy = rig.h * 0.03;

        for (const cx of [leftEyeX, rightEyeX]) {
          ctx.save();
          ctx.beginPath();
          ctx.ellipse(cx, eyeY, eyeRx, eyeRy, 0, 0, Math.PI * 2);
          ctx.clip();
          const lidBottom = eyeY - eyeRy + anim.blink * (eyeRy * 2.05);
          ctx.beginPath();
          ctx.rect(cx - eyeRx, eyeY - eyeRy, eyeRx * 2, lidBottom - (eyeY - eyeRy));
          ctx.clip();
          ctx.drawImage(rig.headBlank, 0, 0);
          ctx.strokeStyle = "#31164d";
          ctx.lineWidth = 4.5;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(cx - eyeRx * 0.82, lidBottom - 2);
          ctx.quadraticCurveTo(cx, lidBottom + 4 * anim.blink, cx + eyeRx * 0.82, lidBottom - 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 3f. A-I-U-E-O Vowel-Aware Lip-Sync Mouth (zero ghosting!)
      const vowelShape = ctrl.lipSync.computeVowelShape(mouth, anim.talkMix);
      if (vowelShape && rig.mouthCover && rig.mouthSprite) {
        anim.mouthSX = lerp(anim.mouthSX, vowelShape.scaleX, delta * 26);
        anim.mouthSY = lerp(anim.mouthSY, vowelShape.scaleY, delta * 26);
        const cx = rig.w * 0.5;
        const cy = rig.h * 0.325;
        ctx.drawImage(
          rig.mouthCover,
          Math.round(cx - rig.mouthCover.width * 0.5),
          Math.round(cy - rig.mouthCover.height * 0.5)
        );
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(anim.mouthSX, anim.mouthSY);
        ctx.drawImage(
          rig.mouthSprite,
          -rig.mouthSprite.width * 0.5,
          -rig.mouthSprite.height * 0.5
        );
        ctx.restore();
      } else {
        anim.mouthSX = lerp(anim.mouthSX, 1, delta * 20);
        anim.mouthSY = lerp(anim.mouthSY, 0.35, delta * 20);
      }

      // 3f. Front Bangs + 'N' Hairclip ON TOP of eyes & eyebrows (with gentle wind sway)
      ctx.save();
      ctx.translate(rig.w * 0.5 + anim.hairWindX * 0.35, rig.h * 0.11);
      ctx.rotate(anim.hairWindRot * 0.25);
      ctx.translate(-rig.w * 0.5, -rig.h * 0.11);
      ctx.drawImage(rig.bangsFront, 0, 0);
      ctx.restore();

      // 3g. Lively Animated Vector Head Accents
      drawHeadAccents(ctx, rig.w, rig.h, anim.t, emo, act);

      ctx.restore();

      if (stateRef.current.avatarStyle === "wireframe" && charCanvas) {
        ctx = mainCtx;
        if (!sampleCanvas) {
          sampleCanvas = document.createElement("canvas");
          sampleCanvas.width = 54;
          sampleCanvas.height = 72;
        }
        drawNikaWireframeMesh(
          ctx,
          charCanvas,
          sampleCanvas,
          rig.w,
          rig.h,
          anim.t,
          mouth.volume,
          holoPal
        );
      }
      }

      // 3h. Cyberpunk Hologram FX around Nika (emotion-reactive + anti-loop live motion)
      drawNikaHologramFX(ctx, rig.w, rig.h, anim.t, mouth.volume, holoPal.hue1, holoPal.hue2);

      // End dynamic virtual camera framing transform
      ctx.restore();

      // 3i. Live Comment / Gift / Like Milestone Spotlight Card on screen
      drawLiveSpotlightCard(ctx, rig.w, rig.h, anim.t, stateRef.current.liveSpotlight, holoPal);

      // 4. Hologram Computer Screen when browsing / researching (or browsing_holo gesture)
      const curPose = ctrl.gesture.getActiveGesture(now);
      if (isBrowsingTool(curTool) && curTool) {
        drawHologramScreen(ctx, rig.w, rig.h, anim.t, curTool);
      } else if (curPose === "browsing_holo") {
        drawHologramScreen(ctx, rig.w, rig.h, anim.t, "web_browse");
      }

      // 5. Camera-looking HUD indicator when webcam is active or camera_see runs
      if (camOn || curTool === "camera_see") {
        drawCameraLookOverlay(ctx, rig.w, rig.h, anim.t, curTool === "camera_see");
      }

      // 6. Hologram audio spectrum when Nika is speaking
      if (act === "talking" || act === "laughing" || mouth.volume > 0.025) {
        drawHologramSpectrum(ctx, rig.w, rig.h, anim.t, mouth);
      }

      // 7. Live subtitle overlay (synced to Electron, Browser Overlay, and Virtual Cam)
      if (stateRef.current.subtitleText) {
        drawHologramSubtitle(
          ctx,
          rig.w,
          rig.h,
          stateRef.current.subtitleText,
          anim.t,
          stateRef.current.subtitleStartedAt,
          stateRef.current.subtitleDurationMs
        );
      }

      if (stateRef.current.virtualCamActive && now - lastVcamAt >= 66) {
        lastVcamAt = now;
        if (!vcamCanvas) {
          vcamCanvas = document.createElement("canvas");
          vcamCanvas.width = 540;
          vcamCanvas.height = 720;
        }
        const vCtx = vcamCanvas.getContext("2d", { willReadFrequently: true });
        if (vCtx) {
          vCtx.fillStyle = "#0b0714";
          vCtx.fillRect(0, 0, 540, 720);
          const wrap = stateRef.current.virtualCamUnderlayRef?.current;
          if (wrap) {
            const glCanvas = Array.from(wrap.querySelectorAll("canvas")).find((el) => el !== canvas);
            if (glCanvas && glCanvas.width > 0 && glCanvas.height > 0) {
              try {
                vCtx.drawImage(glCanvas, 0, 0, 540, 720);
              } catch {
                // Skip transient WebGL readback failure
              }
            }
          }
          vCtx.drawImage(canvas, 0, 0, 540, 720);
          const img = vCtx.getImageData(0, 0, 540, 720);
          window.nikaAPI?.pushVirtualCamFrame?.(540, 720, img.data.buffer);
        }
      }

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [audioPipeline]);

  const aura = getAuraColor(emotion, avatarState);

  return (
    <div
      ref={containerRef}
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: transparentBackground
          ? "transparent"
          : `radial-gradient(circle at 50% 48%, ${aura}30 0%, #0b0714 70%)`,
        position: "relative",
        overflow: "hidden",
        userSelect: "none"
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          maxHeight: "96%",
          maxWidth: "96%",
          objectFit: "contain",
          filter: `drop-shadow(0 0 26px ${aura}55)`,
          opacity: activeLoopVideoUrl && videoReady ? 0 : 1,
          transition: "opacity 420ms ease-in-out"
        }}
      />
      {activeLoopVideoUrl && (
        <video
          key={activeLoopVideoUrl}
          src={activeLoopVideoUrl}
          autoPlay
          loop
          muted
          playsInline
          onCanPlay={() => setVideoReady(true)}
          style={{
            position: "absolute",
            inset: 0,
            margin: "auto",
            maxHeight: "96%",
            maxWidth: "96%",
            objectFit: "contain",
            borderRadius: 16,
            filter: `drop-shadow(0 0 26px ${aura}55)`,
            opacity: videoReady ? 1 : 0,
            transition: "opacity 420ms ease-in-out",
            pointerEvents: "none"
          }}
        />
      )}
    </div>
  );
};
