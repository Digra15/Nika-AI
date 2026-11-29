import type { AIConfig } from "../../shared/types/index.js";
import type { ToolRegistry } from "../ai/tool-calling/ToolRegistry.js";
import type { AgentBrowserService } from "../browser/AgentBrowserService.js";
import type { DesktopControlService } from "./DesktopControlService.js";

export function registerDesktopTools(params: {
  registry: ToolRegistry;
  desktop: DesktopControlService;
  browserService: AgentBrowserService;
  captureScreenSummary: (question?: string, aiConfig?: AIConfig) => Promise<Record<string, unknown>>;
  captureCameraSummary: (question?: string, aiConfig?: AIConfig) => Promise<Record<string, unknown>>;
  getAIConfig: () => AIConfig;
}): void {
  const { registry, desktop, browserService, captureScreenSummary, captureCameraSummary, getAIConfig } = params;

  /** 1. computer-use */
  registry.register(
    {
      type: "function",
      function: {
        name: "computer_use",
        description:
          "Mengoperasikan desktop Windows seperti manusia (Windows Computer-Use Agent): buka aplikasi (open_app, mis. 'chrome'), lihat elemen UI yang bisa diklik beserta koordinatnya (list_ui_elements), klik tombol/tautan/video/kolom pencarian berdasarkan teks (click_element atau click_button), gerakkan kursor & klik mouse secara halus (mouse_move, mouse_click), scroll halaman atas/bawah/kiri/kanan (mouse_scroll), drag mouse (mouse_drag), ketik keyboard per karakter (type_text), tekan tombol/shortcut (key_press, hotkey mis. 'ctrl+l', 'alt+tab'), jeda tunggu (wait, ms), cek jendela aktif (active_window), atau navigasi URL di tab aktif (open_url).",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: [
                "open_app",
                "list_ui_elements",
                "click_element",
                "click_button",
                "mouse_move",
                "mouse_click",
                "mouse_scroll",
                "mouse_drag",
                "type_text",
                "key_press",
                "hotkey",
                "wait",
                "open_url",
                "active_window"
              ]
            },
            target: {
              type: "string",
              description: "Nama aplikasi, teks tombol/tautan/video/kolom, URL, teks ketikan, atau hotkey (mis. 'ctrl+l', 'space')."
            },
            x: { type: "number" },
            y: { type: "number" },
            toX: { type: "number", description: "Koordinat X tujuan untuk mouse_drag." },
            toY: { type: "number", description: "Koordinat Y tujuan untuk mouse_drag." },
            direction: { type: "string", enum: ["up", "down", "left", "right"], description: "Arah scroll untuk mouse_scroll." },
            amount: { type: "number", description: "Jumlah langkah scroll (1-20) atau durasi wait (ms)." },
            button: { type: "string", enum: ["left", "right", "double"] },
            newTab: { type: "boolean", description: "Khusus open_url: true untuk buka tab baru, default false (pakai tab aktif)." }
          },
          required: ["action"]
        }
      }
    },
    async (args) => {
      return desktop.computerAction({
        action: args.action as
          | "open_app"
          | "open_url"
          | "click_button"
          | "click_element"
          | "list_ui_elements"
          | "active_window"
          | "mouse_click"
          | "mouse_move"
          | "mouse_scroll"
          | "mouse_drag"
          | "type_text"
          | "key_press"
          | "hotkey"
          | "wait",
        target: args.target !== undefined ? String(args.target) : undefined,
        x: args.x !== undefined ? Number(args.x) : undefined,
        y: args.y !== undefined ? Number(args.y) : undefined,
        toX: args.toX !== undefined ? Number(args.toX) : undefined,
        toY: args.toY !== undefined ? Number(args.toY) : undefined,
        direction: args.direction as "up" | "down" | "left" | "right" | undefined,
        amount: args.amount !== undefined ? Number(args.amount) : undefined,
        button: (args.button as "left" | "right" | "double") || "left",
        newTab: args.newTab !== undefined ? Boolean(args.newTab) : undefined
      });
    }
  );

  /** 2. playwright (multi-step website automation) */
  registry.register(
    {
      type: "function",
      function: {
        name: "playwright_automate",
        description:
          "Menjalankan otomatisasi website multi-langkah ala Playwright (open, fill, click, press, wait, eval, snapshot, get_text) secara berurutan.",
        parameters: {
          type: "object",
          properties: {
            steps: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  action: {
                    type: "string",
                    enum: ["open", "click", "fill", "press", "wait", "eval", "snapshot", "get_text"]
                  },
                  target: { type: "string" },
                  value: { type: "string" }
                },
                required: ["action"]
              }
            }
          },
          required: ["steps"]
        }
      }
    },
    async (args) => {
      const steps = Array.isArray(args.steps)
        ? (args.steps as Array<{
            action: "open" | "click" | "fill" | "press" | "wait" | "eval" | "snapshot" | "get_text";
            target?: string;
            value?: string;
          }>)
        : [];
      return browserService.runAutomation(steps);
    }
  );

  /** 3. file-manager */
  registry.register(
    {
      type: "function",
      function: {
        name: "file_list",
        description: "Melihat daftar file dan folder pada direktori tertentu (file-manager).",
        parameters: {
          type: "object",
          properties: {
            dirPath: { type: "string", description: "Path folder (kosongkan untuk folder proyek)." }
          }
        }
      }
    },
    async (args) => desktop.listFiles(args.dirPath ? String(args.dirPath) : undefined)
  );

  registry.register(
    {
      type: "function",
      function: {
        name: "file_read",
        description: "Membaca isi file teks (file-manager).",
        parameters: {
          type: "object",
          properties: {
            filePath: { type: "string" }
          },
          required: ["filePath"]
        }
      }
    },
    async (args) => desktop.readFileSafe(String(args.filePath ?? ""))
  );

  registry.register(
    {
      type: "function",
      function: {
        name: "file_write",
        description: "Menulis atau membuat file teks baru (file-manager).",
        parameters: {
          type: "object",
          properties: {
            filePath: { type: "string" },
            content: { type: "string" }
          },
          required: ["filePath", "content"]
        }
      }
    },
    async (args) => desktop.writeFileSafe(String(args.filePath ?? ""), String(args.content ?? ""))
  );

  registry.register(
    {
      type: "function",
      function: {
        name: "file_delete",
        description: "Menghapus file atau folder non-sistem (file-manager).",
        parameters: {
          type: "object",
          properties: {
            filePath: { type: "string" }
          },
          required: ["filePath"]
        }
      }
    },
    async (args) => desktop.deleteFileSafe(String(args.filePath ?? ""))
  );

  /** 4. terminal-executor */
  registry.register(
    {
      type: "function",
      function: {
        name: "terminal_run",
        description:
          "Menjalankan perintah terminal PowerShell (terminal-executor) dan mengembalikan exitCode, stdout, stderr.",
        parameters: {
          type: "object",
          properties: {
            command: { type: "string" },
            cwd: { type: "string" }
          },
          required: ["command"]
        }
      }
    },
    async (args) =>
      desktop.executeTerminal(
        String(args.command ?? ""),
        args.cwd ? String(args.cwd) : undefined
      )
  );

  /** 5. screen-understanding */
  registry.register(
    {
      type: "function",
      function: {
        name: "screen_understand",
        description:
          "Mengambil tangkapan layar desktop saat ini dan memahami apa yang sedang tampil di layar (jendela aktif, aplikasi terbuka, serta analisis visual layar).",
        parameters: {
          type: "object",
          properties: {
            question: {
              type: "string",
              description: "Pertanyaan spesifik tentang isi layar saat ini."
            }
          }
        }
      }
    },
    async (args) =>
      captureScreenSummary(
        args.question ? String(args.question) : undefined,
        getAIConfig()
      )
  );

  /** 6. camera-vision (real-time webcam) */
  registry.register(
    {
      type: "function",
      function: {
        name: "camera_see",
        description:
          "Melihat dunia luar / pengguna secara langsung melalui webcam yang aktif dan menjelaskan apa yang terlihat di depan kamera.",
        parameters: {
          type: "object",
          properties: {
            question: {
              type: "string",
              description: "Pertanyaan spesifik tentang apa yang terlihat di kamera."
            }
          }
        }
      }
    },
    async (args) =>
      captureCameraSummary(
        args.question ? String(args.question) : undefined,
        getAIConfig()
      )
  );
}
