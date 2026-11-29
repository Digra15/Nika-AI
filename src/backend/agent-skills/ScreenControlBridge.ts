import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import fs from "fs";
import path from "path";
import { Logger } from "../core/logging/Logger.js";

export interface ScreenControlConfig {
  projectRoot: string;
  port?: number;
}

export class ScreenControlBridge {
  private readonly logger = new Logger("ScreenControlBridge");
  private readonly projectRoot: string;
  private readonly serverDir: string;
  private readonly baseUrl: string;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private startingPromise: Promise<void> | null = null;

  constructor(config: ScreenControlConfig) {
    this.projectRoot = config.projectRoot;
    this.serverDir = path.join(config.projectRoot, "screen-control");
    this.baseUrl = `http://127.0.0.1:${config.port ?? 8745}`;
  }

  private resolvePython(): string {
    const venvPy = path.join(this.projectRoot, "voice-engine", ".venv", "Scripts", "python.exe");
    if (fs.existsSync(venvPy)) return venvPy;
    return "python";
  }

  readToken(): string {
    const tokenPath = path.join(this.serverDir, ".token");
    if (!fs.existsSync(tokenPath)) {
      throw new Error("screen-control .token belum tersedia. Pastikan server.py berjalan.");
    }
    return fs.readFileSync(tokenPath, "utf-8").trim();
  }

  async ensureRunning(): Promise<void> {
    if (await this.isHealthy()) return;
    if (this.startingPromise) return this.startingPromise;

    this.startingPromise = this.startInternal().finally(() => {
      this.startingPromise = null;
    });
    return this.startingPromise;
  }

  private async isHealthy(): Promise<boolean> {
    try {
      const token = this.readToken();
      const res = await fetch(`${this.baseUrl}/api/capabilities`, {
        headers: { "X-Auth-Token": token },
        signal: AbortSignal.timeout(1500)
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private async startInternal(): Promise<void> {
    const scriptPath = path.join(this.serverDir, "server.py");
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`screen-control/server.py tidak ditemukan di ${scriptPath}`);
    }

    const pythonCmd = this.resolvePython();
    this.logger.info(`Starting screen-control server via ${pythonCmd}`);
    const child = spawn(pythonCmd, [scriptPath], {
      cwd: this.serverDir,
      windowsHide: true,
      env: { ...process.env, PYTHONUNBUFFERED: "1" }
    });
    this.proc = child;

    child.stderr.on("data", (d: Buffer) => {
      const msg = d.toString("utf8").trim();
      if (msg) this.logger.debug(`[server.py] ${msg}`);
    });
    child.on("close", () => {
      if (this.proc === child) this.proc = null;
    });

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (await this.isHealthy()) {
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error("Timeout menunggu screen-control server siap di port 8745.");
  }

  async requestJson<T = unknown>(
    endpoint: string,
    opts?: { method?: "GET" | "POST"; body?: Record<string, unknown> }
  ): Promise<T> {
    await this.ensureRunning();
    const method = opts?.method ?? "GET";
    const makeCall = async (): Promise<Response> => {
      const token = this.readToken();
      return fetch(`${this.baseUrl}${endpoint}`, {
        method,
        headers: {
          "X-Auth-Token": token,
          ...(method === "POST" ? { "Content-Type": "application/json" } : {})
        },
        ...(opts?.body ? { body: JSON.stringify(opts.body) } : {}),
        signal: AbortSignal.timeout(15000)
      });
    };

    let res = await makeCall();
    if (res.status === 401) {
      // Re-read token in case server restarted
      res = await makeCall();
    }
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text };
    }
    if (!res.ok) {
      throw new Error(`screen-control HTTP ${res.status}: ${typeof parsed === "string" ? parsed : JSON.stringify(parsed)}`);
    }
    return parsed as T;
  }

  async fetchFrameBase64(scale = 0.5): Promise<string> {
    await this.ensureRunning();
    const token = this.readToken();
    const res = await fetch(`${this.baseUrl}/api/vision/frame?scale=${scale}`, {
      headers: { "X-Auth-Token": token },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) {
      throw new Error(`screen-control frame HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.toString("base64");
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }
}
