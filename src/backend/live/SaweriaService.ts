import fs from "fs";
import path from "path";
import {
  censorUnsafeMessage,
  classifyLiveSafety,
  type SafetyCategory
} from "./LiveModeration.js";

export interface SaweriaDonation {
  id: string;
  donator: string;
  amount: number;
  formattedAmount: string;
  message: string;
  timestamp: number;
}

export interface SaweriaLeaderboardEntry {
  donator: string;
  totalAmount: number;
  formattedTotal: string;
  count: number;
  lastMessage: string;
  lastAt: number;
}

export interface SaweriaStatus {
  connected: boolean;
  connecting: boolean;
  streamKeyMasked: string | null;
  queueSize: number;
  totalReceived: number;
  lastError: string | null;
  leaderboard: SaweriaLeaderboardEntry[];
}

export interface SaweriaServiceCallbacks {
  onDonation?: (donation: SaweriaDonation) => void;
  onStatusChange?: (status: SaweriaStatus) => void;
}

export function formatRupiah(amount: number): string {
  const safe = Math.max(0, Math.round(amount));
  return `Rp ${safe.toLocaleString("id-ID")}`;
}

export function extractSaweriaStreamKey(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return "";
  try {
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      const url = new URL(trimmed);
      const fromQuery = url.searchParams.get("streamKey") || url.searchParams.get("key") || "";
      if (fromQuery.trim()) return fromQuery.trim();
    }
  } catch {
    // Fall through to raw key
  }
  return trimmed.replace(/^streamKey=/i, "").trim();
}

export class SaweriaService {
  private readonly storePath: string | null;
  private readonly callbacks: SaweriaServiceCallbacks;
  private ws: WebSocket | null = null;
  private streamKey: string | null = null;
  private connected = false;
  private connecting = false;
  private lastError: string | null = null;
  private manualDisconnect = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;

  private readonly pendingQueue: SaweriaDonation[] = [];
  private readonly seenIds = new Set<string>();
  private readonly leaderboardMap = new Map<string, SaweriaLeaderboardEntry>();
  private totalReceived = 0;

  constructor(options: { userDataDir?: string; callbacks?: SaweriaServiceCallbacks } = {}) {
    this.callbacks = options.callbacks ?? {};
    this.storePath = options.userDataDir
      ? path.join(options.userDataDir, "saweria-leaderboard.json")
      : null;
    this.loadLeaderboard();
  }

  private loadLeaderboard(): void {
    if (!this.storePath || !fs.existsSync(this.storePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as {
        entries?: SaweriaLeaderboardEntry[];
        totalReceived?: number;
      };
      if (Array.isArray(raw.entries)) {
        for (const entry of raw.entries) {
          if (entry?.donator) {
            this.leaderboardMap.set(entry.donator.toLowerCase(), entry);
          }
        }
      }
      if (typeof raw.totalReceived === "number") {
        this.totalReceived = raw.totalReceived;
      }
    } catch {
      // Ignore corrupt store
    }
  }

  private saveLeaderboard(): void {
    if (!this.storePath) return;
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      fs.writeFileSync(
        this.storePath,
        JSON.stringify(
          {
            totalReceived: this.totalReceived,
            entries: this.getLeaderboard(50)
          },
          null,
          2
        ),
        "utf8"
      );
    } catch {
      // Ignore disk write failure
    }
  }

  getLeaderboard(limit = 5): SaweriaLeaderboardEntry[] {
    return Array.from(this.leaderboardMap.values())
      .sort((a, b) => b.totalAmount - a.totalAmount || b.lastAt - a.lastAt)
      .slice(0, limit);
  }

  getStatus(): SaweriaStatus {
    const masked = this.streamKey
      ? this.streamKey.length > 6
        ? `${this.streamKey.slice(0, 3)}***${this.streamKey.slice(-3)}`
        : "***"
      : null;
    return {
      connected: this.connected,
      connecting: this.connecting,
      streamKeyMasked: masked,
      queueSize: this.pendingQueue.length,
      totalReceived: this.totalReceived,
      lastError: this.lastError,
      leaderboard: this.getLeaderboard(5)
    };
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange?.(this.getStatus());
  }

  connect(rawKeyOrUrl: string): SaweriaStatus {
    const key = extractSaweriaStreamKey(rawKeyOrUrl);
    if (!key) {
      throw new Error("Stream Key atau URL Overlay Saweria tidak boleh kosong.");
    }

    this.disconnect();
    this.streamKey = key;
    this.manualDisconnect = false;
    this.lastError = null;
    this.reconnectAttempts = 0;
    this.openSocket();
    return this.getStatus();
  }

  private openSocket(): void {
    if (!this.streamKey || this.manualDisconnect) return;
    const WS = globalThis.WebSocket;
    if (!WS) {
      this.lastError = "WebSocket tidak tersedia di runtime ini.";
      this.emitStatus();
      return;
    }

    this.connecting = true;
    this.emitStatus();

    const url = `wss://events.saweria.co/stream?streamKey=${encodeURIComponent(this.streamKey)}`;
    const ws = new WS(url);
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this.connecting = false;
      this.lastError = null;
      this.reconnectAttempts = 0;
      this.emitStatus();
    });

    ws.addEventListener("message", (event: MessageEvent) => {
      if (this.ws !== ws) return;
      const text = typeof event.data === "string" ? event.data : "";
      if (!text) return;
      this.handleRawPayload(text);
    });

    ws.addEventListener("error", () => {
      if (this.ws !== ws) return;
      this.lastError = "Gagal terhubung ke stream Saweria (cek Stream Key).";
      this.emitStatus();
    });

    ws.addEventListener("close", () => {
      if (this.ws !== ws) return;
      this.connected = false;
      this.connecting = false;
      this.ws = null;
      this.emitStatus();
      if (!this.manualDisconnect && this.streamKey) {
        const delayMs = Math.min(30_000, 2000 * Math.pow(2, this.reconnectAttempts));
        this.reconnectAttempts += 1;
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.openSocket();
        }, delayMs);
      }
    });
  }

  disconnect(): SaweriaStatus {
    this.manualDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore close error
      }
    }
    this.connected = false;
    this.connecting = false;
    this.emitStatus();
    return this.getStatus();
  }

  handleRawPayload(rawText: string): SaweriaDonation[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return [];
    }

    const items: Record<string, unknown>[] = [];
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === "object") items.push(item as Record<string, unknown>);
      }
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.data)) {
        for (const item of obj.data) {
          if (item && typeof item === "object") items.push(item as Record<string, unknown>);
        }
      } else if (obj.data && typeof obj.data === "object") {
        items.push(obj.data as Record<string, unknown>);
      } else {
        items.push(obj);
      }
    }

    const recorded: SaweriaDonation[] = [];
    for (const item of items) {
      const amount = Number(
        item.amount_raw ?? item.amount ?? item.nominal ?? item.total ?? 0
      );
      const donator = String(
        item.donator_name ?? item.donator ?? item.sender ?? item.name ?? ""
      ).trim();
      if (!donator || !Number.isFinite(amount) || amount <= 0) continue;

      const id = String(
        item.id ?? `${donator}:${amount}:${item.created_at ?? item.timestamp ?? Date.now()}`
      );
      if (this.seenIds.has(id)) continue;
      this.seenIds.add(id);
      if (this.seenIds.size > 250) {
        const first = this.seenIds.values().next().value;
        if (first) this.seenIds.delete(first);
      }

      const message = String(item.message ?? item.note ?? item.text ?? "").trim();
      const donation = this.recordDonation({
        id,
        donator,
        amount,
        formattedAmount:
          typeof item.amount_formatted === "string" && item.amount_formatted.trim()
            ? item.amount_formatted.trim()
            : formatRupiah(amount),
        message,
        timestamp: Date.now()
      });
      recorded.push(donation);
    }
    return recorded;
  }

  recordDonation(donation: SaweriaDonation): SaweriaDonation {
    const safety = classifyLiveSafety(donation.message);
    const safeDisplayMessage = safety.safe
      ? donation.message
      : censorUnsafeMessage(donation.message);
    const storedDonation: SaweriaDonation = {
      ...donation,
      message: safeDisplayMessage
    };

    this.totalReceived += 1;
    const key = donation.donator.toLowerCase();
    const prev = this.leaderboardMap.get(key);
    const nextTotal = (prev?.totalAmount ?? 0) + donation.amount;
    this.leaderboardMap.set(key, {
      donator: donation.donator,
      totalAmount: nextTotal,
      formattedTotal: formatRupiah(nextTotal),
      count: (prev?.count ?? 0) + 1,
      lastMessage: safeDisplayMessage || prev?.lastMessage || "",
      lastAt: donation.timestamp
    });

    if (this.pendingQueue.length >= 30) {
      this.pendingQueue.shift();
    }
    this.pendingQueue.push({
      ...storedDonation,
      ...(safety.safe ? {} : { message: `[UNSAFE:${safety.category}]` })
    });
    this.saveLeaderboard();
    this.callbacks.onDonation?.(storedDonation);
    this.emitStatus();
    return storedDonation;
  }

  simulateDonation(params?: {
    donator?: string;
    amount?: number;
    message?: string;
  }): SaweriaDonation {
    const donator = params?.donator?.trim() || "Sultan Zythera";
    const amount = Number.isFinite(params?.amount) && (params?.amount ?? 0) > 0
      ? Number(params?.amount)
      : 25_000;
    const message = params?.message?.trim() || "Semangat live-nya Nika, keren banget!";
    return this.recordDonation({
      id: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      donator,
      amount,
      formattedAmount: formatRupiah(amount),
      message,
      timestamp: Date.now()
    });
  }

  resetLeaderboard(): SaweriaStatus {
    this.leaderboardMap.clear();
    this.totalReceived = 0;
    this.pendingQueue.length = 0;
    this.saveLeaderboard();
    this.emitStatus();
    return this.getStatus();
  }

  consumeNextDonationPrompt(): {
    prompt: string;
    donation: SaweriaDonation;
    safetyTrigger?: SafetyCategory;
  } | null {
    const donation = this.pendingQueue.shift();
    if (!donation) return null;
    this.emitStatus();

    const unsafeMatch = donation.message.match(/^\[UNSAFE:([a-z]+)\]$/);
    if (unsafeMatch) {
      const category = unsafeMatch[1] as SafetyCategory;
      return {
        donation: { ...donation, message: censorUnsafeMessage(donation.message) },
        safetyTrigger: category,
        prompt: `[Saweria Masuk - Konten Sensitif/Privasi (${category.toUpperCase()})] ${donation.donator} mengirim saweran sebesar ${donation.formattedAmount}, tetapi pesannya melanggar aturan (SARA/politik/pornografi/privasi). Awali dengan [angry]. Ucapkan terima kasih atas sawerannya tapi tegur dengan tegas bahwa pesannya tidak bisa dibacakan demi menjaga privasi & kenyamanan live.`
      };
    }

    const msgPart = donation.message
      ? ` dengan pesan: "${donation.message}"`
      : " tanpa pesan tambahan";

    return {
      donation,
      prompt: `[Saweria Masuk!] ${donation.donator} baru saja mengirim saweran sebesar ${donation.formattedAmount}${msgPart}. Bacakan nama penyawer, sebut nominalnya, bacakan pesannya kalau ada, dan ucapkan terima kasih dengan antusias & hangat (1-3 kalimat)!`
    };
  }
}
