import type { EventEmitter } from "node:events";
import { ControlEvent, TikTokLiveConnection, WebcastEvent } from "tiktok-live-connector";

type LiveConnection = TikTokLiveConnection & EventEmitter;
import {
  ZytheraLiveHostService,
  type IdleHostTurn,
  type LiveEvent
} from "./ZytheraLiveHostService.js";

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
      const text = String(data?.comment ?? "").trim();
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
      this.pushEvent({
        type: "gift",
        user: extractUser(data),
        giftName: String(data?.giftDetails?.giftName || data?.giftName || "Gift"),
        giftCount: Number(data?.repeatCount || 1),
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

  consumeNextTurnPrompt(now = Date.now()): { prompt: string; event: LiveEvent } | null {
    // Drain up to 4 gifts and aggregate by user+gift so gift storms don't block chat
    const gifts: LiveEvent[] = [];
    for (let i = 0; i < 4; i++) {
      const g = this.host.nextEventOfType("gift", true);
      if (!g) break;
      gifts.push(g);
    }

    // Always grab up to 2 recent/priority comments so chat is read even when gifts are crowded
    const comments: LiveEvent[] = [];
    for (let i = 0; i < 2; i++) {
      const c = this.host.nextEventOfType("comment", true);
      if (!c) break;
      if (c.text) comments.push(c);
    }

    // Discard like spam
    while (this.host.nextEventOfType("like") !== null) {
      // drained
    }

    if (gifts.length > 0 || comments.length > 0) {
      this.emitStatus();
      const parts: string[] = [];

      if (gifts.length > 0) {
        const giftMap = new Map<string, { user: string; giftName: string; count: number }>();
        for (const g of gifts) {
          const giftName = g.giftName ?? "Gift";
          const key = `${g.user}::${giftName}`;
          const prev = giftMap.get(key);
          const add = g.giftCount ?? 1;
          if (prev) prev.count += add;
          else giftMap.set(key, { user: g.user, giftName, count: add });
        }
        const giftList = Array.from(giftMap.values())
          .map((x) => `@${x.user} (${x.giftName} x${x.count})`)
          .join(", ");
        parts.push(`Gift masuk: ${giftList}`);
      }

      if (comments.length > 0) {
        const commentList = comments
          .map((c) => `@${c.user}: "${c.text}"`)
          .join(" | ");
        parts.push(`Komentar penonton: ${commentList}`);
      }

      const instruction =
        gifts.length > 0 && comments.length > 0
          ? "Apresiasi pemberi gift dengan antusias lalu langsung jawab/tanggapi komentar penonton di atas secara hidup, akrab, dan singkat (maksimal 2-3 kalimat)."
          : gifts.length > 0
            ? "Ucapkan terima kasih ke semua pemberi gift di atas dengan antusias dan singkat, lalu pancing penonton lain untuk ikut komen atau tanya di chat."
            : "Jawab/tanggapi komentar penonton di atas secara langsung, hidup, ramah, dan singkat (1-2 kalimat) seperti host live yang seru.";

      return {
        event: comments[0] ?? gifts[0],
        prompt: `[TikTok Live]\n${parts.join("\n")}\n${instruction}`
      };
    }

    const follow = this.host.nextEventOfType("follow");
    if (follow) {
      this.emitStatus();
      return {
        event: follow,
        prompt: `[TikTok Live] @${follow.user} baru saja follow! Sapa dan ucapkan terima kasih dengan ceria dan singkat.`
      };
    }

    const join = this.host.nextEventOfType("join", true);
    if (join) {
      this.emitStatus();
      if (now - this.lastJoinGreetAt >= 20_000) {
        this.lastJoinGreetAt = now;
        return {
          event: join,
          prompt: `[TikTok Live] @${join.user} baru bergabung ke live! Sapa ramah dan ajak ngobrol di kolom komentar.`
        };
      }
    }

    return null;
  }
}
