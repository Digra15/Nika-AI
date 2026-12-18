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
  lastError: string | null;
}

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
  private lastVibeIdx = -1;
  private recentUsers: string[] = [];
  private recentSnippets: string[] = [];
  private pendingGiftSummary = new Map<string, { user: string; giftName: string; count: number }>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private idleInFlight = false;

  constructor(options: TikTokLiveConnectorOptions = {}) {
    this.host = options.host ?? new ZytheraLiveHostService();
    this.callbacks = options.callbacks ?? {};
    this.idleMs = options.idleMs ?? 25_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 5_000;
  }

  getStatus(): TikTokLiveStatus {
    return {
      connected: this.connected,
      username: this.username,
      roomId: this.roomId,
      viewerCount: this.viewerCount,
      queueSize: this.host.getQueueSize(),
      lastError: this.lastError
    };
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange?.(this.getStatus());
  }

  private pushEvent(event: LiveEvent): void {
    const accepted = this.host.enqueueEvent(event);
    if (!accepted) return;
    this.lastActivityAt = event.timestamp;
    this.callbacks.onEvent?.(event);
    this.emitStatus();
  }

  private startIdleLoop(): void {
    this.stopIdleLoop();
    this.lastActivityAt = Date.now();
    this.idleTimer = setInterval(() => {
      if (!this.connected || this.idleInFlight) return;
      if (this.host.getQueueSize() > 0) return;
      if (Date.now() - this.lastActivityAt < this.idleMs) return;

      this.idleInFlight = true;
      this.host
        .buildIdleHostTurn()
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
        text,
        timestamp: Date.now()
      });
    });

    conn.on(WebcastEvent.GIFT, (data: any) => {
      // Wait for final streak count on repeatable gifts
      if (data?.giftType === 1 && !data?.repeatEnd) return;
      const user = extractUser(data);
      const giftName = String(data?.giftDetails?.giftName || data?.giftName || "Gift");
      const giftCount = Number(data?.repeatCount || 1);
      const key = `${user}::${giftName}`;
      const prev = this.pendingGiftSummary.get(key);
      if (prev) prev.count += giftCount;
      else this.pendingGiftSummary.set(key, { user, giftName, count: giftCount });
      this.pushEvent({
        type: "gift",
        user,
        giftName,
        giftCount,
        timestamp: Date.now()
      });
    });

    conn.on(WebcastEvent.FOLLOW, (data: any) => {
      this.pushEvent({
        type: "follow",
        user: extractUser(data),
        timestamp: Date.now()
      });
    });

    conn.on(WebcastEvent.MEMBER, (data: any) => {
      this.pushEvent({
        type: "join",
        user: extractUser(data),
        timestamp: Date.now()
      });
    });

    conn.on(WebcastEvent.LIKE, (data: any) => {
      this.pushEvent({
        type: "like",
        user: extractUser(data),
        timestamp: Date.now()
      });
    });

    conn.on(WebcastEvent.ROOM_USER, (data: any) => {
      const count = Number(data?.viewerCount);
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
    while (this.host.nextEventOfType("like") !== null) {
      // drained
    }

    const excludeSet = new Set(this.recentUsers.slice(-3));
    const comments = this.host.pickMixedComments(2, excludeSet);

    const hostVibes = [
      "Gaya: witty & playful, kasih candaan ringan lalu lempar pertanyaan balik ke chat.",
      "Gaya: penasaran & interaktif, ajak penonton polling cepat atau adu pendapat di komentar.",
      "Gaya: hangat & inklusif, panggil nama penontonnya dengan akrab biar yang baru gabung ikut nimbrung.",
      "Gaya: cerdas tapi santai, kasih insight atau reaksi tajam yang memancing diskusi seru.",
      "Gaya: energik kayak VTuber pro, ekspresif dan spontan menanggapi suasana live.",
      "Gaya: natural & nyambung, kaitkan komentar sekarang dengan obrolan sebelumnya biar terasa ngalir."
    ];
    let vibeIdx = Math.floor(Math.random() * hostVibes.length);
    if (vibeIdx === this.lastVibeIdx) {
      vibeIdx = (vibeIdx + 1) % hostVibes.length;
    }
    this.lastVibeIdx = vibeIdx;
    const vibe = hostVibes[vibeIdx];

    const flushGiftSummary = (): string => {
      if (this.pendingGiftSummary.size === 0) return "";
      const list = Array.from(this.pendingGiftSummary.values())
        .slice(0, 5)
        .map((x) => `@${x.user} (${x.giftName} x${x.count})`)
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
        ? `\nKonteks obrolan barusan: ${this.recentSnippets.slice(-2).join(" | ")}`
        : "";

    // Sprinkle a follow or join occasionally even when comments exist so everyone feels noticed
    const maybeFollow = Math.random() < 0.28 ? this.host.nextEventOfType("follow") : null;
    const maybeJoin =
      !maybeFollow && now - this.lastJoinGreetAt >= 20_000 && Math.random() < 0.25
        ? this.host.nextEventOfType("join", true)
        : null;
    if (maybeJoin) this.lastJoinGreetAt = now;

    if (comments.length > 0) {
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
      rememberTurn(
        comments.map((c) => c.user),
        `${comments[0].user}: ${comments[0].text ?? ""}`
      );

      const shouldIncludeGifts =
        this.pendingGiftSummary.size >= 3 ||
        (this.pendingGiftSummary.size > 0 && Math.random() < 0.35);
      const giftNote = shouldIncludeGifts
        ? `\nApresiasi singkat gift masuk: ${flushGiftSummary()}`
        : "";
      const socialNote = maybeFollow
        ? `\nSapaan tambahan: @${maybeFollow.user} baru follow!`
        : maybeJoin
          ? `\nSapaan tambahan: @${maybeJoin.user} baru gabung!`
          : "";

      return {
        event: comments[0],
        prompt: `[TikTok Live - Smart Host]\nKomentar terpilih: ${commentList}${giftNote}${socialNote}${contextHint}\n${vibe}\nRespon secara alami, spontan, dan singkat (1-3 kalimat) tanpa terdengar seperti template.`
      };
    }

    const follow = maybeFollow ?? this.host.nextEventOfType("follow");
    if (follow) {
      this.hostTurnCount += 1;
      this.emitStatus();
      rememberTurn([follow.user], `follow @${follow.user}`);
      const giftNote =
        this.pendingGiftSummary.size > 0 ? ` Sekalian ucapkan makasih singkat untuk gift: ${flushGiftSummary()}.` : "";
      return {
        event: follow,
        prompt: `[TikTok Live - Smart Host] @${follow.user} baru saja follow! Sapa dengan ceria, lempar pertanyaan ringan ke chat, dan jaga suasana tetap hidup.${giftNote}${contextHint}\n${vibe}`
      };
    }

    if (this.pendingGiftSummary.size > 0 || lastGiftEv) {
      const summary = flushGiftSummary();
      if (summary) {
        this.hostTurnCount += 1;
        this.emitStatus();
        return {
          event: lastGiftEv ?? { type: "gift", user: "penonton", timestamp: now },
          prompt: `[TikTok Live - Rangkuman Gift]\nGift yang baru masuk: ${summary}.${contextHint}\n${vibe}\nUcapkan terima kasih secara rangkuman yang seru & hangat, boleh selipkan info singkat kalau link web/kontak/saweran ada di bio zythera.web.id, lalu lempar satu topik/pertanyaan seru ke penonton!`
        };
      }
    }

    const join = maybeJoin ?? this.host.nextEventOfType("join", true);
    if (join) {
      this.emitStatus();
      if (now - this.lastJoinGreetAt >= 20_000) {
        this.lastJoinGreetAt = now;
        this.hostTurnCount += 1;
        rememberTurn([join.user], `join @${join.user}`);
        return {
          event: join,
          prompt: `[TikTok Live - Smart Host] @${join.user} baru bergabung ke live! Sapa ramah dan lempar pertanyaan pemancing obrolan.${contextHint}\n${vibe}`
        };
      }
    }

    return null;
  }
}
