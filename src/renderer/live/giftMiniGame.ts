import type { GiftMiniGameState } from "../../shared/types";

export function resolveGiftMiniGame(params: {
  user: string;
  giftName?: string;
  giftCount?: number;
  diamondCount?: number;
  now?: number;
}): GiftMiniGameState {
  const now = params.now ?? Date.now();
  const giftName = (params.giftName || "Gift").trim();
  const giftCount = Math.max(1, params.giftCount ?? 1);
  const coins = Math.max(0, (params.diamondCount ?? 0) * giftCount);
  const id = `mg-${now}-${Math.random().toString(36).slice(2, 6)}`;

  if (
    coins >= 50 ||
    /singa|lion|universe|whale|paus|dragon|naga|rocket|roket|castle|istana|crown|mahkota|planet/i.test(giftName)
  ) {
    const maxHp = Math.max(120, Math.min(600, (coins || 60) * 2));
    return {
      id,
      kind: "boss_raid",
      title: "CYBER BOSS RAID",
      triggeredBy: params.user,
      giftName,
      instruction: "Komen di chat untuk serang Boss!",
      bossHp: maxHp,
      bossMaxHp: maxHp,
      winner: null,
      expiresAt: now + 22_000
    };
  }

  if (/disco|confetti|panda|music|musik|party|gg/i.test(giftName)) {
    return {
      id,
      kind: "dance_fever",
      title: "CYBER DANCE FEVER",
      triggeredBy: params.user,
      giftName,
      instruction: "Spam komen & tap layar buat naikkan combo!",
      score: giftCount,
      expiresAt: now + 15_000
    };
  }

  if (
    coins >= 10 ||
    /topi|cap|glasses|kacamata|mic|parfum|perfume|kopi|coffee|heart|hati|cinta/i.test(giftName)
  ) {
    return {
      id,
      kind: "truth_roast",
      title: "TRUTH OR ROAST",
      triggeredBy: params.user,
      giftName,
      instruction: `Nika kena tantangan ${giftName} dari @${params.user}!`,
      expiresAt: now + 18_000
    };
  }

  const secretNumber = Math.floor(Math.random() * 10) + 1;
  return {
    id,
    kind: "tebak_angka",
    title: "TEBAK ANGKA 1-10",
    triggeredBy: params.user,
    giftName,
    instruction: "Tulis angka 1-10 di chat sekarang!",
    secretNumber,
    winner: null,
    expiresAt: now + 22_000
  };
}
