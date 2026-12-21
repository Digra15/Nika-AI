import fs from "fs";
import http from "http";
import path from "path";

export interface OverlayStateSnapshot {
  avatarState: string;
  emotion: string;
  mood: string;
  affection: number;
  happiness: number;
  energy: number;
  trust: number;
  mouthVolume: number;
  mouthMetrics?: { volume: number; aa: number; ih: number; ou: number; ee: number; oh: number };
  activeTool: string | null;
  cameraActive: boolean;
  gestureSignal: { type: string; seq: number } | null;
  transformSignal?: { type: string; seq: number; label?: string } | null;
  liveStatus: { connected: boolean; username: string | null; viewerCount: number };
  saweriaToast: { donator: string; formattedAmount: string; message: string } | null;
  saweriaLeaderboard: Array<{ donator: string; formattedTotal: string; count: number }>;
  giftMiniGame?: unknown;
  liveSpotlight?: unknown;
  mvpUser?: { user: string; score: number } | null;
  sfxEvent?: { kind: string; seq: number } | null;
  liveSubMode?: "solo" | "pk" | "cohost";
  pkOpponent?: string;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".vrm": "model/gltf-binary",
  ".glb": "model/gltf-binary",
  ".woff2": "font/woff2"
};

export class OverlayServer {
  private readonly port: number;
  private readonly distDir: string;
  private readonly devUrl: string | null;
  private server: http.Server | null = null;
  private readonly clients = new Set<http.ServerResponse>();
  private latestState: OverlayStateSnapshot = {
    avatarState: "idle",
    emotion: "neutral",
    mood: "cheerful",
    affection: 75,
    happiness: 80,
    energy: 82,
    trust: 78,
    mouthVolume: 0,
    activeTool: null,
    cameraActive: false,
    gestureSignal: null,
    liveStatus: { connected: false, username: null, viewerCount: 0 },
    saweriaToast: null,
    saweriaLeaderboard: []
  };

  constructor(options: { port?: number; distDir: string; devUrl?: string | null }) {
    this.port = options.port ?? 3950;
    this.distDir = options.distDir;
    this.devUrl = options.devUrl ?? null;
  }

  getUrl(): string {
    return `http://localhost:${this.port}/overlay`;
  }

  publishState(partial: Partial<OverlayStateSnapshot>): void {
    this.latestState = { ...this.latestState, ...partial };
    if (this.clients.size === 0) return;
    const payload = `data: ${JSON.stringify(this.latestState)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  start(): Promise<void> {
    if (this.server) return Promise.resolve();
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${this.port}`);

        if (reqUrl.pathname === "/events") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
            "Access-Control-Allow-Origin": "*"
          });
          res.write(`data: ${JSON.stringify(this.latestState)}\n\n`);
          this.clients.add(res);
          req.on("close", () => {
            this.clients.delete(res);
          });
          return;
        }

        if (reqUrl.pathname === "/overlay" || reqUrl.pathname === "/overlay.html") {
          if (this.devUrl) {
            res.writeHead(302, { Location: `${this.devUrl.replace(/\/+$/, "")}/?overlay=1` });
            res.end();
            return;
          }
          res.writeHead(302, { Location: "/?overlay=1" });
          res.end();
          return;
        }

        const relPath = reqUrl.pathname === "/" ? "index.html" : reqUrl.pathname.replace(/^\/+/, "");
        const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
        let fullPath = path.join(this.distDir, safePath);
        if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
          fullPath = path.join(this.distDir, "index.html");
        }
        if (!fs.existsSync(fullPath)) {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end("Overlay assets not built");
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        const headers: Record<string, string> = {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
          "Access-Control-Allow-Origin": "*"
        };
        if (ext === ".html") {
          headers["Cache-Control"] = "no-store";
        }
        res.writeHead(200, headers);
        fs.createReadStream(fullPath).pipe(res);
      });

      srv.on("error", () => {
        // Keep app running even if port 3950 is already occupied
        resolve();
      });

      srv.listen(this.port, () => {
        this.server = srv;
        resolve();
      });
    });
  }

  stop(): void {
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }
}
