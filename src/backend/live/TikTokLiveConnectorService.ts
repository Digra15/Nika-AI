import type { EventEmitter } from "node:events";
import { ControlEvent, TikTokLiveConnection, WebcastEvent } from "tiktok-live-connector";

type LiveConnection = TikTokLiveConnection & EventEmitter;
import {
  ZytheraLiveHostService,
  type IdleHostTurn,
  type LiveEvent
} from "./ZytheraLiveHostService.js";
import { classifyLiveSafety, type SafetyCategory } from "./LiveModeration.js";

export interface TikTokLiveStatus {
  connected: boolean;
  username: string | null;
  roomId: string | null;
  viewerCount: number;
  queueSize: number;
  activeViewers?: string[];
  lastError: string | null;
}

const COMMENT_STYLES = [
  "Gaya: tengil dan usil, ledek atau roast komentarnya dengan lucu tapi tetap asik.",
  "Gaya: agak cuek dan jual mahal kayak tsundere, tanggapi singkat seolah nggak terlalu peduli tapi nyambung.",
  "Gaya: agak sombong dan sok keren secara bercanda, balas dengan percaya diri tinggi.",
  "Gaya: santai dan ceplas-ceplos kayak teman nongkrong, tanggapan pendek aja.",
  "Gaya: ekspresif ringan dan suka nyindir manis, celetuk natural tanpa basa-basi.",
  "Gaya: ramah tapi hemat kata, langsung jawab inti atau balik nge-roast tipis."
];

const FOLLOW_STYLES = [
  "Ucapkan makasih hangat dalam 1 kalimat pendek yang beda dari biasanya.",
  "Sambut santai kayak teman baru nongkrong dalam 1 kalimat singkat.",
  "Sambut agak sombong bercanda biar dia betah di room Nika dalam 1 kalimat pendek.",
  "Celetuk terima kasih yang akrab dan natural dalam 1 kalimat pendek."
];

const GIFT_STYLES = [
  "Sebutkan nama gift aslinya! Kalau gift-nya kecil/receh (misalnya Mawar/TikTok 1 koin), roast ringan dengan gaya tengil atau sok jual mahal (tapi tetap lucu).",
  "Sebutkan nama gift aslinya! Sok sombong bercanda pas nerima gift-nya dan godain pengirimnya dalam 1 kalimat pendek.",
  "Sebutkan nama gift aslinya! Tanggapi gift dengan gaya agak cuek tsundere tapi sebenernya seneng dalam 1 kalimat pendek.",
  "Sebutkan nama gift aslinya! Kalau gift-nya mahal/gede langsung kagum heboh, kalau receh cukup sindir manis dalam 1 kalimat pendek.",
  "Sebutkan nama gift aslinya! Respon spontan yang akrab dan sedikit tengil untuk apresiasi gift ini dalam 1 kalimat pendek."
];

const JOIN_STYLES = [
  "Sapa santai yang baru mampir dalam 1 kalimat pendek.",
  "Sambut hangat biar betah nongkrong dalam 1 kalimat singkat.",
  "Lempar sapaan akrab yang beda dari biasanya dalam 1 kalimat pendek.",
  "Sapa ringan dan tanya kabarnya tipis-tipis dalam 1 kalimat pendek.",
  "Ajak gabung ngobrol santai dalam 1 kalimat pendek aja."
];

export interface TikTokLiveConnectorCallbacks {
  onEvent?: (event: LiveEvent) => void;
  onIdleTurn?: (turn: IdleHostTurn) => void;
  onStatusChange?: (status: TikTokLiveStatus) => void;
}

export interface TikTokLiveConnectorOptions {
  idleMs?: number;
  pollIntervalMs?: number;
  host?: ZytheraLiveHostService;
  callbacks?: TikTokLiveConnectorCallbacks;
}

function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, "");
}

function extractUser(data: any): string {
  return String(
    data?.user?.nickname ||
      data?.user?.uniqueId ||
      data?.nickname ||
      data?.uniqueId ||
      "penonton"
  ).trim();
}

function extractAvatarUrl(data: any): string | undefined {
  const url =
    data?.user?.profilePictureUrl ||
    data?.profilePictureUrl ||
    data?.user?.avatarThumb?.urlList?.[0] ||
    data?.avatarThumb?.urlList?.[0] ||
    data?.user?.profilePicture?.url?.[0];
  return typeof url === "string" && url.startsWith("http") ? url : undefined;
}

export class TikTokLiveConnectorService {
  readonly host: ZytheraLiveHostService;
  private readonly callbacks: TikTokLiveConnectorCallbacks;
  private readonly idleMs: number;
  private readonly pollIntervalMs: number;

  private connection: LiveConnection | null = null;
  private connected = false;
  private username: string | null = null;
  private roomId: string | null = null;
  private viewerCount = 0;
  private lastError: string | null = null;
  private lastActivityAt = 0;
  private lastJoinGreetAt = 0;
  private hostTurnCount = 0;
  private totalLikes = 0;
  private pendingLikeMilestone = 0;
  private recentUsers: string[] = [];
  private recentSnippets: string[] = [];
  private readonly usedCommentStyles = new Set<number>();
  private readonly usedFollowStyles = new Set<number>();
  private readonly usedGiftStyles = new Set<number>();
  private readonly usedJoinStyles = new Set<number>();
  private pendingGiftSummary = new Map<
    string,
    { user: string; giftName: string; count: number; diamondCount: number }
  >();
  private seenGiftKeys = new Map<string, number>();
  private lastGiftEvent: LiveEvent | null = null;
  private pendingJoins: string[] = [];
  private pendingSharers: string[] = [];
  private lastShareMentionAt = 0;
  private pendingLikers = new Map<string, { user: string; count: number }>();
  private lastLikeMentionAt = 0;
  private readonly likeMentionCooldownMs = 180_000; // 3 menit sekali untuk tap-tap/like
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private idleInFlight = false;

  constructor(options: TikTokLiveConnectorOptions = {}) {
    this.host = options.host ?? new ZytheraLiveHostService();
    this.callbacks = options.callbacks ?? {};
    this.idleMs = options.idleMs ?? 12_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000;
  }

  private pickFreshStyle(pool: string[], used: Set<number>): string {
    if (used.size >= pool.length) used.clear();
    const available: number[] = [];
    for (let i = 0; i < pool.length; i += 1) {
      if (!used.has(i)) available.push(i);
    }
    const idx = available[Math.floor(Math.random() * available.length)] ?? 0;
    used.add(idx);
    return pool[idx];
  }

  getStatus(): TikTokLiveStatus {
    return {
      connected: this.connected,
      username: this.username,
      roomId: this.roomId,
      viewerCount: this.viewerCount,
      queueSize: this.host.getQueueSize(),
      activeViewers: this.host.getActiveViewers(20, Date.now(), 120_000),
      lastError: this.lastError
    };
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange?.(this.getStatus());
  }

  private pushEvent(event: LiveEvent): void {
    const accepted = this.host.enqueueEvent(event);
    if (!accepted) return;
    if (event.type === "join" && event.user && event.user.toLowerCase() !== "penonton") {
      const cleanUser = event.user.trim();
      if (cleanUser && !this.pendingJoins.includes(cleanUser)) {
        this.pendingJoins.push(cleanUser);
        if (this.pendingJoins.length > 6) {
          this.pendingJoins = this.pendingJoins.slice(-6);
        }
      }
    }
    this.lastActivityAt = event.timestamp;
    this.callbacks.onEvent?.(event);
    this.emitStatus();
  }

  private startIdleLoop(): void {
    this.stopIdleLoop();
    this.lastActivityAt = Date.now();
    this.idleTimer = setInterval(() => {
      if (!this.connected || this.idleInFlight) return;
      if (this.host.getQueueSize() > 0 || this.pendingJoins.length > 0) return;
      if (Date.now() - this.lastActivityAt < this.idleMs) return;

      this.idleInFlight = true;
      this.host
        .buildIdleHostTurn(Date.now(), { maxViewerAgeMs: 120_000 })
        .then((turn) => {
          if (!this.connected) return;
          this.lastActivityAt = Date.now();
          this.callbacks.onIdleTurn?.(turn);
        })
        .catch(() => {
          // Keep live loop alive even if idle generation fails once
        })
        .finally(() => {
          this.idleInFlight = false;
        });
    }, this.pollIntervalMs);
  }

  private stopIdleLoop(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
  }

  async connect(rawUsername: string): Promise<TikTokLiveStatus> {
    const clean = normalizeUsername(rawUsername);
    if (!clean) {
      throw new Error("Username TikTok tidak boleh kosong.");
    }

    await this.disconnect();
    this.host.clearSession();
    this.pendingGiftSummary.clear();
    this.seenGiftKeys.clear();
    this.lastGiftEvent = null;
    this.totalLikes = 0;
    this.pendingLikeMilestone = 0;
    this.pendingLikers.clear();
    this.lastLikeMentionAt = 0;
    this.recentUsers = [];
    this.recentSnippets = [];
    this.usedCommentStyles.clear();
    this.usedFollowStyles.clear();
    this.usedGiftStyles.clear();
    this.usedJoinStyles.clear();

    this.username = clean;
    this.lastError = null;
    const conn = new TikTokLiveConnection(clean, {
      processInitialData: true,
      enableExtendedGiftInfo: true
    }) as LiveConnection;
    this.connection = conn;

    conn.on(ControlEvent.CONNECTED, (state: any) => {
      this.connected = true;
      this.roomId = state?.roomId ? String(state.roomId) : this.roomId;
      this.lastError = null;
      this.startIdleLoop();
      this.emitStatus();
    });

    conn.on(ControlEvent.DISCONNECTED, () => {
      this.connected = false;
      this.stopIdleLoop();
      this.emitStatus();
    });

    conn.on(ControlEvent.ERROR, (err: any) => {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emitStatus();
    });

    conn.on(WebcastEvent.CHAT, (data: any) => {
      const text = String(data?.comment ?? data?.content ?? data?.text ?? "").trim();
      if (!text) return;
      this.pushEvent({
        type: "comment",
        user: extractUser(data),
        avatarUrl: extractAvatarUrl(data),
        text,
        timestamp: Date.now()
      });
    });

    conn.on(WebcastEvent.GIFT, (data: any) => {
      const user = extractUser(data);
      const giftName = String(
        data?.giftDetails?.giftName ||
          data?.gift?.name ||
          data?.giftName ||
          data?.extendedGiftInfo?.name ||
          "Gift"
      );
      const giftCount = Number(data?.repeatCount || 1);
      if (!this.shouldAcceptGift(data, user, giftName, giftCount)) return;
      const diamondCount = Number(
        data?.giftDetails?.diamondCount ??
          data?.diamondCount ??
          data?.gift?.diamondCount ??
          data?.extendedGiftInfo?.diamondCount ??
          0
      );
      const key = `${user}::${giftName}`;
      const prev = this.pendingGiftSummary.get(key);
      if (prev) {
        prev.count += giftCount;
        if (diamondCount > prev.diamondCount) prev.diamondCount = diamondCount;
      } else {
        this.pendingGiftSummary.set(key, { user, giftName, count: giftCount, diamondCount });
      }
      const gEv: LiveEvent = {
        type: "gift",
        user,
        avatarUrl: extractAvatarUrl(data),
        giftName,
        giftCount,
        diamondCount,
        timestamp: Date.now()
      };
      this.lastGiftEvent = gEv;
      this.pushEvent(gEv);
    });

    conn.on(WebcastEvent.FOLLOW, (data: any) => {
      this.pushEvent({
        type: "follow",
        user: extractUser(data),
        avatarUrl: extractAvatarUrl(data),
        timestamp: Date.now()
      });
    });

    conn.on(WebcastEvent.SHARE, (data: any) => {
      const sharer = extractUser(data);
      const now = Date.now();
      if (sharer && sharer.toLowerCase() !== "penonton") {
        this.host.registerViewer(sharer, now);
        if (!this.pendingSharers.includes(sharer)) {
          this.pendingSharers.push(sharer);
          if (this.pendingSharers.length > 10) {
            this.pendingSharers = this.pendingSharers.slice(-10);
          }
        }
      }
      this.lastActivityAt = now;
      this.emitStatus();
    });

    conn.on(WebcastEvent.MEMBER, (data: any) => {
      this.pushEvent({
        type: "join",
        user: extractUser(data),
        avatarUrl: extractAvatarUrl(data),
        timestamp: Date.now()
      });
    });

    conn.on(WebcastEvent.LIKE, (data: any) => {
      const likeCount = Math.max(1, Number(data?.likeCount || 1));
      const liker = extractUser(data);
      const reportedTotal = Number(data?.totalLikeCount || 0);
      const prevTotal = this.totalLikes;
      this.totalLikes = reportedTotal > prevTotal ? reportedTotal : prevTotal + likeCount;
      const prevBucket = Math.floor(prevTotal / 500);
      const nextBucket = Math.floor(this.totalLikes / 500);
      const milestone = nextBucket > prevBucket && nextBucket > 0 ? nextBucket * 500 : undefined;
      if (milestone) {
        this.pendingLikeMilestone = milestone;
      }
      this.recordLiker(liker, likeCount);
      this.pushEvent({
        type: "like",
        user: liker,
        likeCount,
        totalLikes: milestone,
        timestamp: Date.now()
      });
    });

    conn.on(WebcastEvent.ROOM_USER, (data: any) => {
      const count = Number(data?.viewerCount);
      const rosterSources = [
        ...(Array.isArray(data?.ranksList) ? data.ranksList : []),
        ...(Array.isArray(data?.topViewers) ? data.topViewers : [])
      ];
      const names = rosterSources.map((entry) => extractUser(entry)).filter(Boolean);
      const effectiveCount = Number.isFinite(count) && count >= 0 ? count : this.viewerCount;
      this.host.syncRealtimeViewers(names, effectiveCount, Date.now());
      if (Number.isFinite(count) && count >= 0) {
        this.viewerCount = count;
        this.emitStatus();
      }
    });

    conn.on(WebcastEvent.STREAM_END, () => {
      this.connected = false;
      this.stopIdleLoop();
      this.emitStatus();
    });

    try {
      const state: any = await conn.connect();
      this.connected = true;
      this.roomId = state?.roomId ? String(state.roomId) : this.roomId;
      this.startIdleLoop();
      this.emitStatus();
      // Immediately let Nika know she just went LIVE so she opens naturally
      setTimeout(() => {
        if (!this.connected || this.hostTurnCount > 0) return;
        this.lastActivityAt = Date.now();
        this.callbacks.onIdleTurn?.({
          kind: "qa_prompt",
          prompt: `[Live Baru Dimulai] Kamu baru saja terhubung ke siaran langsung TikTok @${this.username}. Sapa pembukaan yang santai, hangat, dan natural dalam 1 kalimat pendek (jangan bahas coding/AI dan jangan mengarang nama penonton).`
        });
      }, 400);
      return this.getStatus();
    } catch (err) {
      this.connected = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      this.stopIdleLoop();
      this.emitStatus();
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this.stopIdleLoop();
    const conn = this.connection;
    this.connection = null;
    this.connected = false;
    this.roomId = null;
    this.viewerCount = 0;

    if (conn) {
      try {
        conn.removeAllListeners();
        await conn.disconnect();
      } catch {
        // Ignore teardown errors when already disconnected
      }
    }
    this.emitStatus();
  }

  private shouldAcceptGift(
    data: any,
    user: string,
    giftName: string,
    giftCount: number,
    now = Date.now()
  ): boolean {
    const giftType = Number(
      data?.giftType ??
        data?.giftDetails?.giftType ??
        data?.gift?.giftType ??
        data?.extendedGiftInfo?.type ??
        0
    );
    // Wait for final streak count on repeatable gifts
    if (giftType === 1 && !data?.repeatEnd) return false;

    const msgId = String(data?.msgId ?? data?.common?.msgId ?? "").trim();
    const groupId = String(data?.groupId ?? "").trim();
    const key = msgId
      ? `msg:${msgId}`
      : groupId
        ? `grp:${user}::${giftName}::${groupId}::${giftCount}`
        : `sig:${user}::${giftName}::${giftCount}`;
    const ttlMs = msgId || groupId ? 60_000 : 3_000;

    for (const [k, exp] of this.seenGiftKeys) {
      if (exp <= now) this.seenGiftKeys.delete(k);
    }
    if (this.seenGiftKeys.has(key)) return false;

    if (this.seenGiftKeys.size >= 200) {
      const oldest = this.seenGiftKeys.keys().next().value;
      if (oldest) this.seenGiftKeys.delete(oldest);
    }
    this.seenGiftKeys.set(key, now + ttlMs);
    return true;
  }

  private recordLiker(user?: string, count = 1): void {
    const clean = (user ?? "").trim();
    if (!clean || clean.toLowerCase() === "penonton") return;
    const prev = this.pendingLikers.get(clean);
    if (prev) {
      prev.count += count;
      return;
    }
    if (this.pendingLikers.size >= 15) {
      const oldest = this.pendingLikers.keys().next().value;
      if (oldest) this.pendingLikers.delete(oldest);
    }
    this.pendingLikers.set(clean, { user: clean, count });
  }

  private flushTopLikers(max = 3): string[] {
    if (this.pendingLikers.size === 0) return [];
    const top = Array.from(this.pendingLikers.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, max)
      .map((entry) => entry.user);
    this.pendingLikers.clear();
    return top;
  }

  nextEvent(): LiveEvent | null {
    const event = this.host.nextEvent();
    this.emitStatus();
    return event;
  }

  consumeNextTurnPrompt(now = Date.now()): {
    prompt: string;
    event: LiveEvent;
    safetyTrigger?: SafetyCategory;
  } | null {
    // Drain gift & like events into summary buffer so gifts trigger pose + smartly woven shoutouts
    let lastGiftEv: LiveEvent | null = null;
    while (true) {
      const g = this.host.nextEventOfType("gift", true);
      if (!g) break;
      lastGiftEv = g;
    }
    if (!lastGiftEv && this.lastGiftEvent) {
      lastGiftEv = this.lastGiftEvent;
    }
    while (true) {
      const likeEv = this.host.nextEventOfType("like");
      if (!likeEv) break;
      this.recordLiker(likeEv.user, likeEv.likeCount ?? 1);
    }

    const excludeSet = new Set(this.recentUsers.slice(-3));
    const comments = this.host.pickMixedComments(1, excludeSet);

    const vibe = this.pickFreshStyle(COMMENT_STYLES, this.usedCommentStyles);
    const activeViewers = this.host.getActiveViewers(10, now, 120_000);
    const rosterLine =
      activeViewers.length > 0
        ? `\nDaftar penonton aktif: ${activeViewers.join(", ")}. Jangan mengarang nama penonton di luar daftar ini.`
        : `\nJangan mengarang atau menebak nama penonton yang tidak tertulis di event.`;

    const flushGiftSummary = (): string => {
      if (this.pendingGiftSummary.size === 0) return "";
      const list = Array.from(this.pendingGiftSummary.values())
        .slice(0, 5)
        .map((x) => {
          const totalCoins = x.diamondCount > 0 ? x.diamondCount * x.count : 0;
          const coinTag = totalCoins > 0 ? `, ~${totalCoins} koin` : "";
          return `@${x.user} (gift: ${x.giftName} x${x.count}${coinTag})`;
        })
        .join(", ");
      this.pendingGiftSummary.clear();
      return list;
    };

    const rememberTurn = (users: string[], snippet: string) => {
      for (const u of users) {
        if (u) this.recentUsers.push(u);
      }
      if (this.recentUsers.length > 8) {
        this.recentUsers = this.recentUsers.slice(-8);
      }
      if (snippet) {
        this.recentSnippets.push(snippet);
        if (this.recentSnippets.length > 3) {
          this.recentSnippets = this.recentSnippets.slice(-3);
        }
      }
    };

    const contextHint =
      this.recentSnippets.length > 0
        ? `\nKonteks obrolan barusan (pakai gaya kalimat berbeda, jangan ulangi kata-kata yang sama): ${this.recentSnippets.slice(-2).join(" | ")}`
        : "";

    // Collect any pending joined viewers without dropping them on cooldown
    const drainPendingJoins = (max = 4): string[] => {
      while (true) {
        const j = this.host.nextEventOfType("join", false);
        if (!j) break;
        const u = j.user?.trim();
        if (u && u.toLowerCase() !== "penonton" && !this.pendingJoins.includes(u)) {
          this.pendingJoins.push(u);
        }
      }
      if (this.pendingJoins.length === 0) return [];
      const picked = this.pendingJoins.slice(0, max);
      this.pendingJoins = this.pendingJoins.slice(max);
      return picked;
    };

    const maybeFollow = Math.random() < 0.35 ? this.host.nextEventOfType("follow") : null;

    const getGiftTier = (giftName = "", count = 1, diamondCount = 0): "small" | "combo" | "major" => {
      const totalCoins = Math.max(0, diamondCount) * Math.max(1, count);
      const isNamedBig = /galaxy|universe|planet|rocket|roket|castle|yacht|spaceship|crown|mahkota|lion|singa|dragon|naga|whale|paus|trophy|piala/i.test(
        giftName
      );
      if (isNamedBig || totalCoins >= 50 || count >= 20) return "major";
      if (count >= 10 || totalCoins >= 10) return "combo";
      return "small";
    };

    const getTopPendingGift = () => {
      if (this.pendingGiftSummary.size === 0) return null;
      let best: { user: string; giftName: string; count: number; diamondCount: number; tier: "small" | "combo" | "major" } | null = null;
      const rank = { small: 0, combo: 1, major: 2 };
      for (const entry of this.pendingGiftSummary.values()) {
        const tier = getGiftTier(entry.giftName, entry.count, entry.diamondCount);
        if (!best || rank[tier] > rank[best.tier] || (rank[tier] === rank[best.tier] && entry.count * Math.max(1, entry.diamondCount) > best.count * Math.max(1, best.diamondCount))) {
          best = { ...entry, tier };
        }
      }
      return best;
    };

    const buildGiftTurn = () => {
      const topGift = getTopPendingGift();
      const summary = flushGiftSummary();
      if (!summary) return null;
      const tier = topGift?.tier ?? getGiftTier(lastGiftEv?.giftName, lastGiftEv?.giftCount ?? 1, lastGiftEv?.diamondCount ?? 0);
      const gName = topGift?.giftName ?? lastGiftEv?.giftName ?? "Gift";
      const gUser = topGift?.user ?? lastGiftEv?.user ?? "penonton";
      const gCount = topGift?.count ?? lastGiftEv?.giftCount ?? 1;
      const gCoins = (topGift?.diamondCount ?? lastGiftEv?.diamondCount ?? 0) * Math.max(1, gCount);
      this.lastGiftEvent = null;
      this.lastActivityAt = now;
      this.hostTurnCount += 1;
      this.emitStatus();
      const giftStyle = this.pickFreshStyle(GIFT_STYLES, this.usedGiftStyles);
      let tierHint = "";
      if (gCoins >= 1000) {
        tierHint = `\n[LEGENDARY 1000+ KOIN!]: Transformasi cinematic eksklusif aktif! Awali dengan [surprised] atau [happy], puji @${gUser} setinggi langit sebagai legenda room!`;
      } else if (gCoins >= 999) {
        tierHint = `\n[SHUTDOWN 999 KOIN!]: Pura-pura menghapus seluruh sistem dan mau mati lampu! Awali dengan [surprised], panik lucu ke @${gUser}!`;
      } else if (gCoins >= 500) {
        tierHint = `\n[FINAL BOSS 500 KOIN!]: Kamu baru saja berubah jadi FINAL BOSS! Awali dengan [angry], bicara gagah epik menantang semua penonton berkat @${gUser}!`;
      } else if (gCoins >= 150) {
        tierHint = `\n[PORTAL 150 KOIN!]: Kamu tersedot portal ke dimensi lain gara-gara @${gUser}! Awali dengan [surprised], teriak lucu sambil melambai!`;
      } else if (gCoins >= 100) {
        tierHint = `\n[KEBAKARAN 100 KOIN!]: Layar kebakaran! Pura-pura nyiram ember air virtual dan panik lucu ke @${gUser}.`;
      } else if (gCoins >= 99) {
        tierHint = `\n[SYSTEM CRASH 99 KOIN!]: Pura-pura pingsan sebentar lalu bangun dengan kepribadian berbeda/aneh gara-gara @${gUser}.`;
      } else if (gCoins >= 50) {
        tierHint = `\n[KESETRUM 50 KOIN!]: Kamu kesetrum! Bicara patah-patah ala robot dan kaget lucu ke @${gUser}.`;
      } else if (gCoins >= 30) {
        tierHint = `\n[LAYAR TERBALIK 30 KOIN!]: Layar dan badanmu terbalik 180 derajat! Tetap ngobrol santai sambil heran lucu ke @${gUser}.`;
      } else if (gCoins >= 25) {
        tierHint = `\n[BLUE SCREEN 25 KOIN!]: Awali dengan [sad], pura-pura nangis lebay karena merasa baru saja di-hack @${gUser}!`;
      } else if (gCoins >= 20) {
        tierHint = `\n[RED GLITCH 20 KOIN!]: Awali dengan [angry], keluarkan palu virtual dan pura-pura memukul layar ke arah @${gUser}!`;
      } else if (gCoins >= 10) {
        tierHint = `\n[ERROR POPUP 10 KOIN!]: Awali dengan [surprised], pura-pura panik mau meng-uninstall dirimu sendiri karena @${gUser}!`;
      } else if (tier === "combo") {
        tierHint = `\n[REAKSI COMBO HEBOH x${gCount}!]: Awali dengan [surprised] atau [laugh]! @${gUser} barusan spam combo ${gName} x${gCount}! Kaget heboh dan apresiasi dengan gaya seru & akrab.`;
      } else {
        tierHint = `\n[GREEN GLITCH 1 KOIN - MARAH!]: Awali dengan [angry]! Mendadak marah lucu & ngejar kursor karena gift (${gName} x${gCount}) dari @${gUser} terlalu kecil!`;
      }
      let miniGameHint = "";
      if (/tomato|tomat|egg|telur|hammer|palu|sandal|slipper|bomb|bom|punch|tinju|glove|snowball|chili|cabe|lemon|pie|cake|kue|donat|poop|toilet|cactus|ice|es\b|snow|salju/i.test(gName)) {
        miniGameHint = "\n[GIFTER TROLL!] Penonton barusan ngerjain/lempar Nika pakai gift ini! Bereaksilah spontan kayak beneran kena lempar/dipukul/kepedesan/kedinginan, lalu roast balik pengirimnya dengan gaya tengil atau kesal lucu.";
      } else if (/ghost|hantu|skull|tengkorak|spider|laba|scream|kaget|shock|thunder|petir/i.test(gName)) {
        miniGameHint = "\n[GIFTER TROLL!] Nika barusan kaget setengah mati gara-gara gift horor/kejutan ini! Teriak kaget singkat dan sindir pengirimnya.";
      } else if (/galaxy|universe|planet|rocket|roket|castle|yacht|spaceship/i.test(gName)) {
        miniGameHint = "\n[TRANSFORMATION TRIGGER: GALAXY COSMIC!] Nika baru saja berubah ke mode Galaxy Cosmic! Pamerkan perubahan wujudmu dan puji pengirimnya dengan heboh.";
      } else if (gCoins >= 50 || /crown|mahkota|lion|singa|trophy|piala|gold|emas|star|bintang/i.test(gName)) {
        miniGameHint = "\n[TRANSFORMATION TRIGGER: CYBER GOLD!] Nika baru saja berubah ke mode Cyber Gold (Super Emas)! Bereaksilah sombong bercanda dan kagum ke pengirimnya.";
      } else if (/dragon|naga|devil|iblis|demon|fire|api/i.test(gName)) {
        miniGameHint = "\n[TRANSFORMATION TRIGGER: DEVIL RAGE!] Nika berubah ke mode Devil Merah menyala! Bereaksilah galak-keren dan sindir chat.";
      } else if (/disco|confetti|panda|music|musik|party|gg|dj|dance/i.test(gName)) {
        miniGameHint = "\n[TRANSFORMATION TRIGGER: RAINBOW PARTY!] Nika masuk mode Rainbow Party & lagi joget di layar! Ajak penonton ikut ramein.";
      }
      rememberTurn([gUser], `gift ${summary}`);
      return {
        event: {
          type: "gift" as const,
          user: gUser,
          avatarUrl: lastGiftEv?.avatarUrl,
          giftName: gName,
          giftCount: gCount,
          diamondCount: topGift?.diamondCount ?? lastGiftEv?.diamondCount ?? 0,
          timestamp: now
        },
        prompt: `[TikTok Live - Rangkuman Gift]\nGift masuk: ${summary}.${tierHint}${miniGameHint}\n${giftStyle}${contextHint}`
      };
    };

    // High-tier gifts (combo x10+ or big gifts >= 50 coins) cut ahead of comments immediately!
    const topPendingGift = getTopPendingGift();
    if (topPendingGift && (topPendingGift.tier === "major" || topPendingGift.tier === "combo")) {
      const priorityTurn = buildGiftTurn();
      if (priorityTurn) return priorityTurn;
    }

    if (comments.length > 0) {
      this.lastActivityAt = now;
      this.hostTurnCount += 1;
      this.emitStatus();

      const unsafeComment = comments.find((c) => !classifyLiveSafety(c.text).safe);
      if (unsafeComment) {
        const safety = classifyLiveSafety(unsafeComment.text);
        if (safety.category === "privacy") {
          return {
            event: unsafeComment,
            safetyTrigger: "privacy",
            prompt: `[TikTok Live - Jaga Privasi]\nPenonton @${unsafeComment.user} menanyakan/membahas hal privasi pribadi. Awali dengan [angry]. Tolak dengan tegas dan marah ringan, tegaskan bahwa data pribadi Master maupun Nika tidak boleh dibahas di live, tanpa menyebutkan data sensitif apa pun.`
          };
        }
        return {
          event: unsafeComment,
          safetyTrigger: safety.category,
          prompt: `[TikTok Live - Peringatan Topik Sensitif (${safety.category.toUpperCase()})]\nPenonton @${unsafeComment.user} membahas topik sensitif (${safety.reason ?? "SARA/politik/pornografi"}). Awali dengan [angry]. Tegur dengan tegas karena tidak pantas dibahas di live Nika, JANGAN ulangi kata vulgar/sensitifnya, lalu alihkan suasana ke topik positif.`
        };
      }

      const commentList = comments.map((c) => `@${c.user}: "${c.text}"`).join(" | ");
      const viewerMem = this.host.getViewerMemoryNote(comments[0].user);
      const memNote = viewerMem ? `\n${viewerMem}` : "";
      rememberTurn(
        comments.map((c) => c.user),
        `${comments[0].user}: ${comments[0].text ?? ""}`
      );

      // Always acknowledge pending gifts & newly joined viewers alongside comments
      const giftNote =
        this.pendingGiftSummary.size > 0
          ? `\nApresiasi singkat gift masuk: ${flushGiftSummary()}`
          : "";
      const joinedAlong = drainPendingJoins(3);
      const socialParts: string[] = [];
      if (maybeFollow) socialParts.push(`@${maybeFollow.user} baru follow!`);
      if (joinedAlong.length > 0) {
        this.lastJoinGreetAt = now;
        socialParts.push(`${joinedAlong.map((u) => `@${u}`).join(", ")} baru gabung, sapa singkat!`);
      }
      if (this.pendingSharers.length > 0) {
        const sharers = this.pendingSharers.splice(0, 2);
        this.lastShareMentionAt = now;
        socialParts.push(`${sharers.map((u) => `@${u}`).join(", ")} makasih udah share live-nya!`);
      }
      if (this.pendingLikers.size > 0 && now - this.lastLikeMentionAt >= this.likeMentionCooldownMs) {
        const likers = this.flushTopLikers(2);
        if (likers.length > 0) {
          this.lastLikeMentionAt = now;
          socialParts.push(`${likers.map((u) => `@${u}`).join(", ")} makasih udah tap-tap layar!`);
        }
      }
      const socialNote = socialParts.length > 0 ? `\nSapaan tambahan: ${socialParts.join(" | ")}` : "";

      const isFakeGiftTroll = comments.some((c) =>
        /\b(?:mengirim(?:kan)?|kirim|sent|gifted|ngirim)\b.*\b(?:paus|whale|singa|lion|mawar|rose|universe|tiktok|topi|cap|mahkota|crown|dragon|naga|roket|rocket|koin|coin|gift|\d+\s*x|x\s*\d+)\b/i.test(
          c.text ?? ""
        )
      );
      const trollWarning = isFakeGiftTroll
        ? `\n[PERINGATAN ANTI-TROLL: Komentar di atas HANYA chat teks biasa, BUKAN gift beneran! Jangan berterima kasih seolah dapat gift — langsung sindir atau roast lucu karena ketahuan nipu/halu kirim gift palsu.]`
        : "";

      // Interactive viewer engagement triggers (sapa aku, bisikin, roast aku, puji aku, cek khodam, rating nama)
      const joinedCommentText = comments.map((c) => c.text ?? "").join(" ").toLowerCase();
      let specialCue = "";
      if (/\b(?:bisikin|bisik|spill|rahasia)\b/.test(joinedCommentText)) {
        specialCue = `\n[MODE BISIK]: Awali kalimat dengan [whispers] dan jawab seolah lagi membisikkan rahasia seru ke penonton.`;
      } else if (/\b(?:roast(?:ing)?\s*aku|roast\s*dong|ledek\s*aku)\b/.test(joinedCommentText)) {
        specialCue = `\n[MODE ROAST]: Awali dengan [mischievously], roast komentar atau username-nya dengan lucu/tengil (tanpa kasar/SARA) lalu boleh sisipkan [laughs].`;
      } else if (/\b(?:puji\s*aku|gombalin|gombal|rayu\s*aku)\b/.test(joinedCommentText)) {
        specialCue = `\n[MODE GOMBAL]: Awali dengan [whispers] atau [shy], kasih pujian/gombalan manis tipis yang bikin penonton senyum.`;
      } else if (/\b(?:cek\s*khodam|khodam)\b/.test(joinedCommentText)) {
        specialCue = `\n[SEGMEN CEK KHODAM]: Awali dengan [mischievously], tebak khodam random yang kocak & receh khas Indonesia buat @${comments[0].user} (misalnya kompor gas, sendok bengkok, kipas angin muter).`;
      } else if (/\b(?:rat(?:e|ing)\s*nama|nilai\s*nama)\b/.test(joinedCommentText)) {
        specialCue = `\n[SEGMEN RATING NAMA]: Kasih nilai 1-10 untuk nama @${comments[0].user} disertai komentar lucu/tengil singkat.`;
      } else if (/\b(?:sapa\s*aku|sapa\s*dong|absen)\b/.test(joinedCommentText)) {
        specialCue = `\n[PRIORITAS SAPA]: Awali dengan [happy], sapa hangat @${comments[0].user} secara akrab biar merasa spesial!`;
      }

      return {
        event: comments[0],
        prompt: `[Chat Live - Komentar Teks Biasa (BUKAN Gift)] ${commentList}${memNote}${giftNote}${socialNote}${trollWarning}${specialCue}${rosterLine}${contextHint}\n${vibe} Jawab singkat dan natural (1-2 kalimat utuh, selalu selesaikan kalimat sampai tanda titik/tanya/seru, jangan terpotong).`
      };
    }

    const follow = maybeFollow ?? this.host.nextEventOfType("follow");
    if (follow) {
      this.lastActivityAt = now;
      this.hostTurnCount += 1;
      this.emitStatus();
      rememberTurn([follow.user], `follow @${follow.user}`);
      const followStyle = this.pickFreshStyle(FOLLOW_STYLES, this.usedFollowStyles);
      const giftNote =
        this.pendingGiftSummary.size > 0 ? ` Sekalian makasih singkat untuk gift: ${flushGiftSummary()}.` : "";
      return {
        event: follow,
        prompt: `[Event Live] @${follow.user} baru follow (belum tahu obrolan sebelumnya). ${followStyle}${giftNote}${rosterLine}`
      };
    }

    if (this.pendingGiftSummary.size > 0 || lastGiftEv) {
      const giftTurn = buildGiftTurn();
      if (giftTurn) return giftTurn;
    }

    if (
      this.pendingLikeMilestone > 0 &&
      now - this.lastLikeMentionAt >= this.likeMentionCooldownMs
    ) {
      const milestone = this.pendingLikeMilestone;
      this.pendingLikeMilestone = 0;
      this.lastActivityAt = now;
      this.lastLikeMentionAt = now;
      this.hostTurnCount += 1;
      const topLikers = this.flushTopLikers(3);
      const likerNote =
        topLikers.length > 0
          ? ` Sebut dan makasih khusus ke ${topLikers.map((u) => `@${u}`).join(", ")} yang rajin tap-tap!`
          : "";
      this.emitStatus();
      rememberTurn(topLikers, `milestone ${milestone} likes`);
      return {
        event: { type: "like", user: topLikers[0] ?? "penonton", totalLikes: milestone, timestamp: now },
        prompt: `[TikTok Live - Milestone Like]\nTap-tap layar baru saja tembus ${milestone.toLocaleString("id-ID")} likes!${likerNote} Ucapkan makasih super semangat dalam 1 kalimat pendek dan bilang Nika joget sebentar buat ngerayain.`
      };
    }

    if (this.pendingSharers.length > 0 && now - this.lastShareMentionAt >= 2_500) {
      const sharers = this.pendingSharers.splice(0, 3);
      this.lastActivityAt = now;
      this.lastShareMentionAt = now;
      this.hostTurnCount += 1;
      this.emitStatus();
      const shareList = sharers.map((u) => `@${u}`).join(", ");
      rememberTurn(sharers, `share ${shareList}`);
      return {
        event: { type: "follow", user: sharers[0], timestamp: now },
        prompt: `[TikTok Live - Apresiasi Share] ${shareList} baru saja share live ini! Sebut nama mereka, ucapkan makasih hangat, dan ajak penonton lain ikut tap-tap layar biar makin rame (1 kalimat pendek).${rosterLine}`
      };
    }

    // Sync any remaining join events from queue into pendingJoins so none are dropped
    while (true) {
      const j = this.host.nextEventOfType("join", false);
      if (!j) break;
      const u = j.user?.trim();
      if (u && u.toLowerCase() !== "penonton" && !this.pendingJoins.includes(u)) {
        this.pendingJoins.push(u);
      }
    }
    if (this.pendingJoins.length > 0 && now - this.lastJoinGreetAt >= 2_500) {
      this.lastActivityAt = now;
      this.lastJoinGreetAt = now;
      this.hostTurnCount += 1;
      const joinedUsers = drainPendingJoins(4);
      this.emitStatus();
      const joinList = joinedUsers.map((u) => `@${u}`).join(", ");
      const joinStyle = this.pickFreshStyle(JOIN_STYLES, this.usedJoinStyles);
      rememberTurn(joinedUsers, `join ${joinList}`);
      return {
        event: { type: "join", user: joinedUsers[0], timestamp: now },
        prompt: `[Penonton Baru Masuk] ${joinList} baru saja masuk ke room (mereka BELUM mendengar obrolanmu sebelumnya dengan penonton lain, jadi sapa segar tanpa membawa-bawa topik barusan). ${joinStyle}${rosterLine}`
      };
    }

    if (
      this.pendingLikers.size > 0 &&
      now - this.lastLikeMentionAt >= this.likeMentionCooldownMs
    ) {
      const topLikers = this.flushTopLikers(3);
      if (topLikers.length > 0) {
        this.lastActivityAt = now;
        this.lastLikeMentionAt = now;
        this.hostTurnCount += 1;
        this.emitStatus();
        const likerList = topLikers.map((u) => `@${u}`).join(", ");
        rememberTurn(topLikers, `like ${likerList}`);
        return {
          event: { type: "like", user: topLikers[0], timestamp: now },
          prompt: `[TikTok Live - Apresiasi Tap-Tap Layar] ${likerList} barusan bantu tap-tap layar/like! Sebut nama mereka dan ucapkan makasih singkat dengan gaya santai/akrab (1 kalimat pendek).${rosterLine}`
        };
      }
    }

    return null;
  }
}
