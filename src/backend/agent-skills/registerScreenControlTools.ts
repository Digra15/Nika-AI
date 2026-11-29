import type { AIConfig } from "../../shared/types/index.js";
import type { ToolRegistry } from "../ai/tool-calling/ToolRegistry.js";
import type { ScreenControlBridge } from "./ScreenControlBridge.js";

export function registerScreenControlTools(params: {
  registry: ToolRegistry;
  bridge: ScreenControlBridge;
  getAIConfig: () => AIConfig;
  analyzeFrame: (base64Jpeg: string, question: string, aiConfig?: AIConfig) => Promise<string | undefined>;
}): void {
  const { registry, bridge, getAIConfig, analyzeFrame } = params;

  registry.register(
    {
      type: "function",
      function: {
        name: "screen_control",
        description:
          "Skill computer-use-for-all-agents (http://127.0.0.1:8745): loop perceive -> act -> verify dengan expect_hwnd focus-guard. Mendukung capabilities, windows (daftar hwnd/rect/title), focus_window, wait_window, launch, mouse (click/move/scroll/drag), key (type/press/hotkey), vision_frame (analisis layar cepat ~40ms), ocr, dan release_all.",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: [
                "capabilities",
                "windows",
                "focus_window",
                "wait_window",
                "close_window",
                "launch",
                "mouse_click",
                "mouse_move",
                "mouse_scroll",
                "mouse_drag",
                "key_type",
                "key_press",
                "hotkey",
                "vision_frame",
                "ocr",
                "release_all"
              ]
            },
            hwnd: { type: "number", description: "Target window handle (expect_hwnd / focus / close)." },
            expect_title: { type: "string", description: "Judul jendela untuk wait_window atau close_window." },
            app: { type: "string", description: "Nama aplikasi untuk launch (mis. chrome, notepad)." },
            url: { type: "string", description: "URL untuk launch." },
            x: { type: "number" },
            y: { type: "number" },
            toX: { type: "number" },
            toY: { type: "number" },
            button: { type: "string", enum: ["left", "right", "middle"] },
            clicks: { type: "number", description: "Untuk mouse_scroll (negatif = scroll bawah, positif = atas)." },
            text: { type: "string", description: "Teks untuk key_type." },
            key: { type: "string", description: "Tombol untuk key_press (mis. enter, tab, esc)." },
            keys: {
              type: "array",
              items: { type: "string" },
              description: "Kombinasi tombol untuk hotkey (mis. ['ctrl', 'l'])."
            },
            question: { type: "string", description: "Pertanyaan analisis visual untuk vision_frame." },
            region: {
              type: "array",
              items: { type: "number" },
              description: "Region [x, y, w, h] untuk ocr."
            }
          },
          required: ["action"]
        }
      }
    },
    async (args) => {
      const action = String(args.action ?? "");
      switch (action) {
        case "capabilities":
          return bridge.requestJson("/api/capabilities");
        case "windows":
          return bridge.requestJson("/api/windows");
        case "focus_window":
          return bridge.requestJson("/api/window", {
            method: "POST",
            body: { action: "focus", hwnd: Number(args.hwnd) }
          });
        case "wait_window":
          return bridge.requestJson(
            `/api/window/wait?title=${encodeURIComponent(String(args.expect_title ?? args.app ?? ""))}&timeout=10`
          );
        case "close_window":
          return bridge.requestJson("/api/window", {
            method: "POST",
            body: {
              action: "close",
              hwnd: Number(args.hwnd),
              expect_title: String(args.expect_title ?? "")
            }
          });
        case "launch":
          return bridge.requestJson("/api/launch", {
            method: "POST",
            body: args.app
              ? { app: String(args.app) }
              : args.url
                ? { url: String(args.url) }
                : { file: String(args.text ?? "") }
          });
        case "mouse_click":
          return bridge.requestJson("/api/mouse", {
            method: "POST",
            body: {
              action: "click",
              x: Number(args.x ?? 0),
              y: Number(args.y ?? 0),
              button: (args.button as string) || "left",
              ...(args.hwnd !== undefined ? { expect_hwnd: Number(args.hwnd) } : {})
            }
          });
        case "mouse_move":
          return bridge.requestJson("/api/mouse", {
            method: "POST",
            body: {
              action: "move",
              x: Number(args.x ?? 0),
              y: Number(args.y ?? 0)
            }
          });
        case "mouse_scroll":
          return bridge.requestJson("/api/mouse", {
            method: "POST",
            body: {
              action: "scroll",
              clicks: Number(args.clicks ?? -3),
              ...(args.x !== undefined ? { x: Number(args.x) } : {}),
              ...(args.y !== undefined ? { y: Number(args.y) } : {}),
              ...(args.hwnd !== undefined ? { expect_hwnd: Number(args.hwnd) } : {})
            }
          });
        case "mouse_drag":
          return bridge.requestJson("/api/mouse", {
            method: "POST",
            body: {
              action: "drag",
              x: Number(args.x ?? 0),
              y: Number(args.y ?? 0),
              to_x: Number(args.toX ?? 0),
              to_y: Number(args.toY ?? 0),
              ...(args.hwnd !== undefined ? { expect_hwnd: Number(args.hwnd) } : {})
            }
          });
        case "key_type":
          return bridge.requestJson("/api/key", {
            method: "POST",
            body: {
              action: "type",
              text: String(args.text ?? ""),
              ...(args.hwnd !== undefined ? { expect_hwnd: Number(args.hwnd) } : {})
            }
          });
        case "key_press":
          return bridge.requestJson("/api/key", {
            method: "POST",
            body: {
              action: "press",
              key: String(args.key ?? "enter"),
              ...(args.hwnd !== undefined ? { expect_hwnd: Number(args.hwnd) } : {})
            }
          });
        case "hotkey":
          return bridge.requestJson("/api/key", {
            method: "POST",
            body: {
              action: "hotkey",
              keys: Array.isArray(args.keys) ? args.keys.map(String) : ["ctrl", "l"],
              ...(args.hwnd !== undefined ? { expect_hwnd: Number(args.hwnd) } : {})
            }
          });
        case "vision_frame": {
          const b64 = await bridge.fetchFrameBase64(0.5);
          const analysis = await analyzeFrame(
            b64,
            String(args.question ?? "Jelaskan tampilan layar saat ini serta posisi tombol/input yang terlihat."),
            getAIConfig()
          );
          return {
            captured: true,
            ...(analysis ? { visualAnalysis: analysis } : {})
          };
        }
        case "ocr":
          return bridge.requestJson("/api/ocr", {
            method: "POST",
            body: Array.isArray(args.region) ? { region: args.region.map(Number) } : {}
          });
        case "release_all":
          return bridge.requestJson("/api/release_all", { method: "POST", body: {} });
        default:
          return { error: `Aksi screen_control tidak dikenal: ${action}` };
      }
    }
  );
}
