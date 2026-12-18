import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import fs from "fs";
import path from "path";

export interface VirtualCamStatus {
  running: boolean;
  receiverConnected: boolean;
  binaryAvailable: boolean;
  framesSent: number;
  note: string;
  lastError: string | null;
}

export class VirtualCamService {
  private readonly binaryPath: string;
  private readonly pythonExePath: string;
  private readonly pythonWorkerPath: string;
  private readonly onStatusChange?: (status: VirtualCamStatus) => void;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private receiverConnected = false;
  private framesSent = 0;
  private note = "inactive";
  private lastError: string | null = null;
  private backpressure = false;
  private stdoutBuffer = "";

  constructor(options: {
    binaryPath?: string;
    pythonExePath?: string;
    pythonWorkerPath?: string;
    onStatusChange?: (status: VirtualCamStatus) => void;
  } = {}) {
    this.binaryPath =
      options.binaryPath ??
      path.join(process.cwd(), "virtual-cam", "target", "release", "nika-virtual-cam.exe");
    this.pythonExePath =
      options.pythonExePath ??
      path.join(process.cwd(), "voice-engine", ".venv", "Scripts", "python.exe");
    this.pythonWorkerPath =
      options.pythonWorkerPath ??
      path.join(process.cwd(), "voice-engine", "unity_cam_worker.py");
    this.onStatusChange = options.onStatusChange;
  }

  private resolveCommand(): { cmd: string; args: string[] } | null {
    if (fs.existsSync(this.binaryPath)) {
      return { cmd: this.binaryPath, args: [] };
    }
    if (fs.existsSync(this.pythonWorkerPath)) {
      const py = fs.existsSync(this.pythonExePath) ? this.pythonExePath : "python";
      return { cmd: py, args: [this.pythonWorkerPath] };
    }
    return null;
  }

  getStatus(): VirtualCamStatus {
    return {
      running: Boolean(this.proc && !this.proc.killed),
      receiverConnected: this.receiverConnected,
      binaryAvailable: this.resolveCommand() !== null,
      framesSent: this.framesSent,
      note: this.note,
      lastError: this.lastError
    };
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getStatus());
  }

  start(): VirtualCamStatus {
    if (this.proc && !this.proc.killed) {
      return this.getStatus();
    }
    const resolved = this.resolveCommand();
    if (!resolved) {
      this.lastError = "Sender Virtual Camera (Rust/Python) tidak ditemukan.";
      this.emitStatus();
      throw new Error(this.lastError);
    }

    this.lastError = null;
    this.receiverConnected = false;
    this.framesSent = 0;
    this.note = "starting";
    this.backpressure = false;
    this.stdoutBuffer = "";

    const child = spawn(resolved.cmd, resolved.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });
    this.proc = child;

    child.stdout.on("data", (chunk: Buffer) => {
      this.stdoutBuffer += chunk.toString("utf8");
      const lines = this.stdoutBuffer.split(/\r?\n/);
      this.stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        try {
          const parsed = JSON.parse(trimmed) as { connected?: boolean; note?: string };
          if (typeof parsed.connected === "boolean") {
            this.receiverConnected = parsed.connected;
          }
          if (typeof parsed.note === "string") {
            this.note = parsed.note;
          }
          this.emitStatus();
        } catch {
          // Ignore malformed status line
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8").trim();
      if (msg) {
        this.lastError = msg;
        this.emitStatus();
      }
    });

    child.stdin.on("drain", () => {
      this.backpressure = false;
    });

    child.on("exit", () => {
      if (this.proc === child) {
        this.proc = null;
        this.receiverConnected = false;
        this.note = "stopped";
        this.emitStatus();
      }
    });

    this.emitStatus();
    return this.getStatus();
  }

  pushFrame(rgbaBuffer: Uint8Array, width: number, height: number): boolean {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable || this.backpressure) {
      return false;
    }
    const expected = width * height * 4;
    if (width <= 0 || height <= 0 || rgbaBuffer.byteLength < expected) {
      return false;
    }

    const header = Buffer.allocUnsafe(8);
    header.writeUInt32LE(width, 0);
    header.writeUInt32LE(height, 4);
    const payload = Buffer.from(
      rgbaBuffer.buffer,
      rgbaBuffer.byteOffset,
      expected
    );

    const ok = this.proc.stdin.write(Buffer.concat([header, payload]));
    if (!ok) {
      this.backpressure = true;
    }
    this.framesSent += 1;
    return true;
  }

  stop(): VirtualCamStatus {
    const child = this.proc;
    this.proc = null;
    this.receiverConnected = false;
    this.note = "stopped";
    if (child && !child.killed) {
      try {
        child.stdin.end();
        child.kill();
      } catch {
        // Ignore teardown error
      }
    }
    this.emitStatus();
    return this.getStatus();
  }
}
