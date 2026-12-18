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
    while (true) {
      const ev = this.nextEvent();
      if (!ev) return null;
      if (ev.type === "like") continue;

      if (ev.type === "join") {
        // In crowded streams, greet joins at most once every 20s so comments/gifts are never starved
        if (now - this.lastJoinGreetAt < 20_000) {
          continue;
        }
        this.lastJoinGreetAt = now;
        return {
          event: ev,
          prompt: `[TikTok Live] @${ev.user} baru bergabung ke live! Sapa dengan ramah dan singkat.`
        };
      }

      if (ev.type === "gift") {
        const count = ev.giftCount ?? 1;
        const giftName = ev.giftName ?? "Gift";
        return {
          event: ev,
          prompt: `[TikTok Live] Penonton @${ev.user} mengirim gift ${giftName} x${count}! Ucapkan terima kasih dengan antusias dan singkat (1-2 kalimat) sebagai host live.`
        };
      }
      if (ev.type === "comment" && ev.text) {
        return {
          event: ev,
          prompt: `[TikTok Live] Penonton @${ev.user} berkomentar: "${ev.text}". Jawab komentar ini secara langsung, ramah, dan singkat (1-2 kalimat) sebagai host live.`
        };
      }
      if (ev.type === "follow") {
        return {
          event: ev,
          prompt: `[TikTok Live] @${ev.user} baru saja follow! Sapa dan ucapkan terima kasih dengan singkat.`
        };
      }
    }
  }
}
