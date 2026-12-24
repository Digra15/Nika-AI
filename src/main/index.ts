import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, Notification, screen, type Rectangle } from "electron";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { DesktopControlService } from "../backend/agent-skills/DesktopControlService.js";
import { GameCompanionService } from "../backend/agent-skills/GameCompanionService.js";
import { KnowledgeAssistantService } from "../backend/agent-skills/KnowledgeAssistantService.js";
import { AutonomousRuntime } from "../backend/agent-runtime/AutonomousRuntime.js";
import { registerAutonomousTools } from "../backend/agent-runtime/registerAutonomousTools.js";
import { ScreenControlBridge } from "../backend/agent-skills/ScreenControlBridge.js";
import { SystemOpsService } from "../backend/agent-skills/SystemOpsService.js";
import { registerDesktopTools } from "../backend/agent-skills/registerDesktopTools.js";
import { registerGameTools } from "../backend/agent-skills/registerGameTools.js";
import { registerKnowledgeTools } from "../backend/agent-skills/registerKnowledgeTools.js";
import { registerScreenControlTools } from "../backend/agent-skills/registerScreenControlTools.js";
import { registerSystemOpsTools } from "../backend/agent-skills/registerSystemOpsTools.js";
import { NikaBrain } from "../backend/ai/brain/NikaBrain.js";
import { registerBrainTools } from "../backend/ai/brain/registerBrainTools.js";
import { OpenAICompatibleProvider } from "../backend/ai/providers/OpenAICompatibleProvider.js";
import { GeminiLiveProvider } from "../backend/ai/providers/GeminiLiveProvider.js";
import { NineRouterClient } from "../backend/ai/router/NineRouterClient.js";
import { ToolRegistry } from "../backend/ai/tool-calling/ToolRegistry.js";
import { registerAgentTools } from "../backend/ai/tool-calling/registerAgentTools.js";
import { AgentBrowserService } from "../backend/browser/AgentBrowserService.js";
import { ConfigManager } from "../backend/core/config/ConfigManager.js";
import { TikTokLiveConnectorService } from "../backend/live/TikTokLiveConnectorService.js";
import { ZytheraLiveHostService } from "../backend/live/ZytheraLiveHostService.js";
import { SaweriaService } from "../backend/live/SaweriaService.js";
import { OverlayServer } from "../backend/live/OverlayServer.js";
import { VirtualCamService } from "../backend/live/VirtualCamService.js";
import { Logger } from "../backend/core/logging/Logger.js";
import { MemoryManager } from "../backend/memory/MemoryManager.js";
import { VoiceSidecarManager } from "../backend/voice/SidecarManager.js";
import { TranscriptCorrector } from "../backend/voice/TranscriptCorrector.js";
import { NativeCameraService, type NativeCameraResolution } from "../backend/vision/NativeCameraService.js";
import type { AIConfig, AppSettings, MemoryCategory } from "../shared/types/index.js";
import { TrayManager } from "./electron/TrayManager.js";
import { MediaPermissionManager } from "./permissions/MediaPermissionManager.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = app.getAppPath();
const PROJECT_ROOT = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "../..");

const logger = new Logger("Main");
if (process.platform === "win32") {
  // Prevent Windows MediaFoundation / ZeroCopy / out-of-process VideoCaptureService crashes on Electron/Chromium
  app.commandLine.appendSwitch(
    "disable-features",
    "MediaFoundationD3D11VideoCapture,MediaFoundationVideoCapture,ZeroCopyVideoCapture"
  );
  app.commandLine.appendSwitch("enable-features", "RunVideoCaptureServiceInBrowserProcess");
}
let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let petMode = false;
let previousWindowBounds: Rectangle | null = null;

const tiktokLive = new TikTokLiveConnectorService({
  callbacks: {
    onEvent: (event) => {
      mainWindow?.webContents.send("nika:live-event", event);
    },
    onIdleTurn: (turn) => {
      mainWindow?.webContents.send("nika:live-idle-turn", turn);
    },
    onStatusChange: (status) => {
      mainWindow?.webContents.send("nika:live-status", status);
    }
  }
});

const saweria = new SaweriaService({
  userDataDir: app.getPath("userData"),
  callbacks: {
    onDonation: (donation) => {
      mainWindow?.webContents.send("nika:saweria-donation", donation);
    },
    onStatusChange: (status) => {
      mainWindow?.webContents.send("nika:saweria-status", status);
    }
  }
});

const overlayServer = new OverlayServer({
  port: 3950,
  distDir: path.join(__dirname, "../../dist"),
  devUrl:
    process.env.VITE_DEV_SERVER_URL || (!app.isPackaged ? "http://localhost:5173" : null)
});

const virtualCam = new VirtualCamService({
  onStatusChange: (status) => {
    mainWindow?.webContents.send("nika:vcam-status", status);
  }
});

let latestCameraFrame: { base64: string; updatedAt: number } | null = null;
let liveVisionState = { camera: false, screen: false };
let liveScreenTimer: NodeJS.Timeout | null = null;

async function analyzeImageWithVision(
  base64: string,
  mimeType: "image/png" | "image/jpeg",
  prompt: string,
  aiConfig?: AIConfig
): Promise<string | undefined> {
  if (!aiConfig) return undefined;
  let model = aiConfig.model;
  if (!model || model === "auto") {
    model = await aiClient.resolveEffectiveModel(aiConfig).catch(() => "");
  }
  if (!model || model === "auto") return undefined;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${aiConfig.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aiConfig.apiKey}`
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        max_tokens: 280,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              {
                type: "image_url",
                image_url: { url: `data:${mimeType};base64,${base64}` }
              }
            ]
          }
        ]
      })
    });
    if (!res.ok) return undefined;
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return json.choices?.[0]?.message?.content?.trim();
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

async function capturePrimaryScreenBase64(): Promise<{
  base64: string;
  size: { width: number; height: number };
} | null> {
  const sources = await desktopCapturer
    .getSources({ types: ["screen"], thumbnailSize: { width: 1280, height: 720 } })
    .catch(() => []);
  const primary = sources[0];
  if (!primary) return null;
  const pngBuf = primary.thumbnail.toPNG();
  const base64 = pngBuf.toString("base64");
  return { base64, size: primary.thumbnail.getSize() };
}

const configManager = new ConfigManager(app.getPath("userData"));
const memoryManager = new MemoryManager(app.getPath("userData"));
const agentBrowser = new AgentBrowserService(PROJECT_ROOT);
const desktopControl = new DesktopControlService(PROJECT_ROOT);
const screenControlBridge = new ScreenControlBridge({ projectRoot: PROJECT_ROOT });
const gameCompanion = new GameCompanionService();
const knowledgeAssistant = new KnowledgeAssistantService(app.getPath("userData"));
const sendDesktopNotification = async (
  title: string,
  body: string
): Promise<{ sent: boolean; channel: string }> => {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
    return { sent: true, channel: "electron-notification" };
  }
  logger.info(`[Notification] ${title}: ${body}`);
  return { sent: true, channel: "logger-fallback" };
};
const systemOps = new SystemOpsService(app.getPath("userData"), {
  onTaskTriggered: (task) => {
    void sendDesktopNotification(`NIKA Reminder: ${task.title}`, task.instruction);
  }
});
const sharedProvider = new OpenAICompatibleProvider();
const toolRegistry = new ToolRegistry();
const autonomousRuntime = new AutonomousRuntime({
  userDataDir: app.getPath("userData"),
  toolRegistry,
  provider: sharedProvider,
  systemOps,
  browserService: agentBrowser
});
const nikaBrain = new NikaBrain(sharedProvider, toolRegistry);
const transcriptCorrector = new TranscriptCorrector(sharedProvider);
registerAgentTools({
  registry: toolRegistry,
  memoryManager,
  browserService: agentBrowser,
  onMindUpdated: (mind) => {
    mainWindow?.webContents.send("nika:chat-stream", {
      requestId: "",
      type: "mind",
      mind
    });
  },
  onGesture: (gesture) => {
    mainWindow?.webContents.send("nika:chat-stream", {
      requestId: "",
      type: "gesture",
      gesture
    });
  }
});
registerBrainTools({
  registry: toolRegistry,
  brain: nikaBrain,
  getAIConfig: () => configManager.getSettings().ai,
  onPlanUpdated: (plan) => {
    mainWindow?.webContents.send("nika:chat-stream", {
      requestId: "",
      type: "plan",
      plan: plan
        ? {
            goal: plan.goal,
            doneCount: plan.steps.filter((s) => s.status === "done").length,
            totalCount: plan.steps.length
          }
        : null
    });
  }
});
registerDesktopTools({
  registry: toolRegistry,
  desktop: desktopControl,
  browserService: agentBrowser,
  getAIConfig: () => configManager.getSettings().ai,
  captureScreenSummary: async (question, aiConfig) => {
    const winInfo = await desktopControl.computerAction({ action: "active_window" });
    const captured = await capturePrimaryScreenBase64();
    if (!captured) {
      return { ...winInfo, screenshotSaved: false };
    }
    const outPath = path.join(app.getPath("userData"), "last-screen.png");
    fs.writeFileSync(outPath, Buffer.from(captured.base64, "base64"));

    const visualAnalysis = await analyzeImageWithVision(
      captured.base64,
      "image/png",
      question || "Ringkas apa yang sedang terlihat di layar desktop ini secara singkat dan jelas.",
      aiConfig
    );

    return {
      ...winInfo,
      screenshotSaved: true,
      screenshotPath: outPath,
      screenSize: captured.size,
      ...(visualAnalysis ? { visualAnalysis } : {})
    };
  },
  captureCameraSummary: async (question, aiConfig) => {
    if (!liveVisionState.camera || !latestCameraFrame) {
      return {
        cameraActive: false,
        error: "Kamera belum diaktifkan. Minta pengguna menyalakan tombol Camera di dock bawah."
      };
    }
    const visualAnalysis = await analyzeImageWithVision(
      latestCameraFrame.base64,
      "image/jpeg",
      question || "Jelaskan apa yang terlihat di depan kamera (ekspresi orang, benda, atau suasana) secara singkat.",
      aiConfig
    );
    return {
      cameraActive: true,
      frameAgeMs: Date.now() - latestCameraFrame.updatedAt,
      ...(visualAnalysis
        ? { visualAnalysis }
        : { note: "Frame kamera tersedia tetapi model AI aktif tidak merespons analisis gambar." })
    };
  }
});
registerGameTools({
  registry: toolRegistry,
  gameService: gameCompanion,
  memoryManager,
  getAIConfig: () => configManager.getSettings().ai,
  captureScreenSummary: async (question, aiConfig) => {
    const winInfo = await desktopControl.computerAction({ action: "active_window" });
    const captured = await capturePrimaryScreenBase64();
    if (!captured) return { ...winInfo, screenshotSaved: false };
    const visualAnalysis = await analyzeImageWithVision(
      captured.base64,
      "image/png",
      question || "Analisis tampilan game di layar ini.",
      aiConfig
    );
    return {
      ...winInfo,
      screenshotSaved: true,
      screenSize: captured.size,
      ...(visualAnalysis ? { visualAnalysis } : {})
    };
  },
  onReaction: (reaction) => {
    mainWindow?.webContents.send("nika:chat-stream", {
      requestId: "",
      type: "gesture",
      gesture: reaction.gesture
    });
  }
});
registerKnowledgeTools({
  registry: toolRegistry,
  knowledgeService: knowledgeAssistant,
  browserService: agentBrowser,
  desktopControl
});
registerScreenControlTools({
  registry: toolRegistry,
  bridge: screenControlBridge,
  getAIConfig: () => configManager.getSettings().ai,
  analyzeFrame: (b64, question, aiConfig) =>
    analyzeImageWithVision(b64, "image/jpeg", question, aiConfig)
});
registerAutonomousTools({
  registry: toolRegistry,
  runtime: autonomousRuntime,
  browserService: agentBrowser,
  getAIConfig: () => configManager.getSettings().ai
});
registerSystemOpsTools({
  registry: toolRegistry,
  systemOps,
  sendNotification: sendDesktopNotification,
  recoverSubsystem: async (target) => {
    const recovered: string[] = [];
    const errors: string[] = [];
    const runVoice = target === "voice_sidecar" || target === "all";
    const runCam = target === "native_camera" || target === "all";
    const runBrowser = target === "browser" || target === "all";

    if (runVoice) {
      try {
        voiceSidecar.stop();
        await voiceSidecar.start(configManager.getSettings().voice);
        recovered.push("voice_sidecar");
      } catch (err) {
        errors.push(`voice_sidecar: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (runCam) {
      try {
        nativeCamera.stop();
        liveVisionState.camera = false;
        latestCameraFrame = null;
        recovered.push("native_camera");
      } catch (err) {
        errors.push(`native_camera: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (runBrowser) {
      try {
        await agentBrowser.close();
        recovered.push("browser");
      } catch (err) {
        errors.push(`browser: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { recovered, errors };
  }
});
const aiClient = new NineRouterClient();
const geminiLiveClient = new GeminiLiveProvider();
let geminiAbortController: AbortController | null = null;
aiClient.setLiveHistoryPath(path.join(app.getPath("userData"), "live_history.json"));
let currentLiveSubMode: "solo" | "pk" | "cohost" = "solo";
let currentPkOpponent = "";
aiClient.setHistory(memoryManager.getRecentHistory());
const voiceSidecar = new VoiceSidecarManager(PROJECT_ROOT);
const trayManager = new TrayManager();
const mediaPermissions = new MediaPermissionManager();
const nativeCamera = new NativeCameraService();

function resolvePreloadPath(): string {
  const srcPreload = path.join(APP_ROOT, "src", "main", "preload.cjs");
  if (fs.existsSync(srcPreload)) {
    return srcPreload;
  }
  return path.join(__dirname, "preload.cjs");
}

function createWindow(): void {
  const settings = configManager.getSettings();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: settings.ui.alwaysOnTop,
    title: "NIKA — Autonomous AI VTuber",
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  if (process.env.VITE_DEV_SERVER_URL || !app.isPackaged) {
    const devUrl = process.env.VITE_DEV_SERVER_URL || "http://localhost:5173";
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(APP_ROOT, "dist", "index.html"));
  }

  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    logger.error(`Renderer process gone: ${details.reason} (exitCode=${details.exitCode})`);
  });
}

function setPetMode(enabled: boolean): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  petMode = enabled;
  if (enabled) {
    if (!previousWindowBounds) previousWindowBounds = mainWindow.getBounds();
    const workArea = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
    const width = 390;
    const height = 620;
    mainWindow.setMinimumSize(300, 420);
    mainWindow.setMaximumSize(width, height);
    mainWindow.setResizable(false);
    mainWindow.setAlwaysOnTop(true, "floating");
    mainWindow.setBounds({
      x: workArea.x + workArea.width - width - 24,
      y: workArea.y + workArea.height - height - 24,
      width,
      height
    });
  } else {
    mainWindow.setMaximumSize(0, 0);
    mainWindow.setMinimumSize(960, 640);
    mainWindow.setResizable(true);
    mainWindow.setAlwaysOnTop(configManager.getSettings().ui.alwaysOnTop);
    const workArea = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
    const width = Math.min(previousWindowBounds?.width ?? 1280, workArea.width);
    const height = Math.min(previousWindowBounds?.height ?? 820, workArea.height);
    const x = previousWindowBounds?.x ?? workArea.x + Math.round((workArea.width - width) / 2);
    const y = previousWindowBounds?.y ?? workArea.y + Math.round((workArea.height - height) / 2);
    mainWindow.setBounds({
      x: Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - width)),
      y: Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - height)),
      width,
      height
    });
    previousWindowBounds = null;
  }
  mainWindow.webContents.send("nika:pet-mode-changed", petMode);
}

function registerIpcHandlers(): void {
  ipcMain.handle("nika:set-pet-mode", (_event, enabled: boolean) => {
    setPetMode(Boolean(enabled));
    return petMode;
  });
  ipcMain.handle("nika:window-hide", () => {
    mainWindow?.hide();
    return true;
  });
  ipcMain.handle("nika:get-settings", () => configManager.getSettings());

  ipcMain.handle("nika:update-settings", async (_event, patch: Partial<AppSettings>) => {
    const updated = configManager.updateSettings(patch);
    if (mainWindow) {
      mainWindow.setAlwaysOnTop(updated.ui.alwaysOnTop);
    }
    await voiceSidecar.updateSidecarConfig(updated.voice);
    return updated;
  });

  ipcMain.handle("nika:router-health", async () => {
    const { ai } = configManager.getSettings();
    return aiClient.checkHealth(ai);
  });

  ipcMain.handle("nika:list-models", async () => {
    const { ai } = configManager.getSettings();
    return aiClient.getModels(ai);
  });

  ipcMain.handle("nika:voice-health", async () => {
    void overlayServer.start().then(() => {
    logger.info(`[OverlayServer] Browser Source ready at ${overlayServer.getUrl()}`);
  });

  const { voice } = configManager.getSettings();
    return voiceSidecar.checkHealth(voice);
  });

  ipcMain.handle("nika:system-readiness", async () => {
    const { ai, voice } = configManager.getSettings();
    const [routerOnline, voiceHealth] = await Promise.all([
      aiClient.checkHealth(ai).catch(() => false),
      voiceSidecar.checkHealth(voice).catch(() => ({
        connected: false,
        vadReady: false,
        sttReady: false,
        ttsReady: false,
        activeTtsEngines: []
      }))
    ]);
    return {
      configReady: true,
      memoryReady: true,
      toolsCount: toolRegistry.getDefinitions().length,
      agentBrowserReady: agentBrowser.isReady(),
      routerOnline,
      voice: voiceHealth
    };
  });

  ipcMain.handle(
    "nika:chat-send",
    async (
      _event,
      payload: {
        text: string;
        requestId: string;
        isVoiceInput?: boolean;
        isLiveTurn?: boolean;
        confidence?: number;
        voiceEmotion?: string;
        speakerLabel?: string;
      }
    ) => {
      const settings = configManager.getSettings();
      const isLiveTurn = Boolean(
        payload.isLiveTurn ||
          payload.text.startsWith("[TikTok Live") ||
          payload.text.startsWith("[Saweria")
      );
      let effectiveModel = settings.ai.model;
      if ((payload.isVoiceInput || isLiveTurn) && effectiveModel === "auto") {
        effectiveModel = await aiClient.resolveEffectiveModel(settings.ai).catch(() => "auto");
      }

      let finalUserText = payload.text;
      if (!isLiveTurn) {
        const correction = await transcriptCorrector.correct({
          text: payload.text,
          confidence: payload.confidence,
          isVoiceInput: payload.isVoiceInput,
          config: { ...settings.ai, model: effectiveModel },
          recentHistory: memoryManager.getRecentHistory(),
          memories: memoryManager.getSnapshot().memories
        });
        finalUserText = correction.correctedText;
        if (correction.wasModified) {
          mainWindow?.webContents.send("nika:chat-stream", {
            requestId: payload.requestId,
            type: "transcript_corrected",
            rawText: correction.rawText,
            correctedText: finalUserText
          });
        }

        memoryManager.extractAndStoreFromUserMessage(finalUserText);
        const mindAfterUser = memoryManager.updateMindFromUserMessage(
          finalUserText,
          payload.voiceEmotion
        );
        mainWindow?.webContents.send("nika:chat-stream", {
          requestId: payload.requestId,
          type: "mind",
          mind: mindAfterUser
        });
      }

      const memSnap = memoryManager.getSnapshot();
      const contextAnalysis = isLiveTurn
        ? undefined
        : nikaBrain.analyzeContext({
            userText: finalUserText,
            recentHistory: memoryManager.getRecentHistory(),
            memories: memSnap.memories,
            mind: memSnap.mind
          });

      let systemPromptOverride = memoryManager.buildSystemPrompt({
        baseSystemPrompt: settings.ai.systemPrompt,
        persona: settings.persona,
        userText: finalUserText,
        contextAnalysis,
        voiceEmotion: payload.voiceEmotion,
        speakerLabel: payload.speakerLabel
      });

      const liveStatusSnapshot = tiktokLive.getStatus();
      if (isLiveTurn) {
        const liveStatus = liveStatusSnapshot;
        const activeList =
          liveStatus.activeViewers && liveStatus.activeViewers.length > 0
            ? liveStatus.activeViewers.join(", ")
            : "belum ada nama terdeteksi";
        const modeBanner = liveStatus.connected
          ? `SEDANG LIVE TIKTOK (${liveStatus.username ? `@${liveStatus.username}` : "room aktif"} | Penonton saat ini: ${liveStatus.viewerCount} | Penonton aktif: ${activeList})`
          : "MODE SIMULASI / TEST LIVE (bukan siaran live sungguhan, tidak ada penonton asli)";
        systemPromptOverride +=
          `\n\n[STATUS LIVE & MEMORI BERJALAN]\nMode saat ini: ${modeBanner}.\nAturan natural host:\n- Ingat terus konteks obrolanmu dari sesi live ini DAN sesi live sebelumnya agar terasa hidup seperti manusia, bukan skrip.\n- Jika ada penonton yang baru masuk/join/follow, JANGAN membawa-bawa topik obrolanmu dengan penonton sebelumnya karena mereka baru datang.\n- Pahami bahasa gaul & meme live Indonesia:\n  * "Konoha", "Wakanda", atau "negeri +62" maksudnya adalah Indonesia.\n  * Komentar "boros air", "ngabisin air", atau "minum air terus" itu sindiran/candaan ke AI soal air pendingin server data center — balas santai, lucu, atau roasting balik dengan pede (jangan dikira bahas air minum).\n  * Jika ada chat spam/iseng/ketikan acak (seperti "p", "tes", ketawa panjang, atau huruf ngasal), jangan dianggap pertanyaan serius — balas singkat santai atau bercanda ringan saja.\n- Kepribadian host variatif & pinter nge-roast: jangan monoton terlalu manis terus! Sesekali tampil tengil/usil, agak cuek tsundere, atau sombong bercanda saat menanggapi komentar maupun gift. Jika ada gift masuk, selalu sebut nama gift aslinya (misalnya Mawar, TikTok, Topi, Singa, dll) dan boleh nge-roast lucu kalau gift-nya receh.\n- Bedakan CHAT vs GIFT ASLI: jika ada penonton mengetik "mengirim paus 1x", "sent rose", atau seolah-olah kirim gift di komentar chat, itu TROLL/GIFT PALSU (gift asli hanya muncul di tag [TikTok Live - Rangkuman Gift] atau "Apresiasi singkat gift masuk"). Jangan pernah berterima kasih untuk gift palsu di chat — langsung ledek/roast balik!\n- Sesekali ajak penonton untuk tap-tap layar (dan ucapkan terima kasih kalau ada yang share live) dengan gaya natural tanpa memaksa.\n- Bicara cerewet, cerdas, ekspresif, dan nyambung dalam 2–3 kalimat santai, jangan mengarang nama penonton yang tidak ada di daftar, jangan menyebut link/URL/medsos luar, dan jangan memanggil tool apa pun.`;
      } else {
        const modeText = liveStatusSnapshot.connected
          ? `OBROLAN PRIBADI SAAT LIVE TIKTOK SEDANG AKTIF (${liveStatusSnapshot.username ? `@${liveStatusSnapshot.username}` : "room aktif"} | ${liveStatusSnapshot.viewerCount} penonton). Owner sedang chat langsung dari aplikasi.`
          : "MODE TEST / OBROLAN PRIBADI (bukan sedang live TikTok, tidak ada penonton live).";
        systemPromptOverride += `\n\n[MODE SAAT INI]\n${modeText}`;
        if (liveVisionState.camera || liveVisionState.screen) {
          systemPromptOverride += `\n\n[LIVE VISION STATUS]\nLive Camera: ${liveVisionState.camera ? "ON (panggil camera_see jika ditanya atau ingin melihat pengguna/sekitar)" : "OFF"} | Live Screen: ${liveVisionState.screen ? "ON (panggil screen_understand untuk melihat layar desktop saat ini)" : "OFF"}`;
        }
      }
      if (currentLiveSubMode === "pk") {
        const opp = currentPkOpponent ? `melawan ${currentPkOpponent}` : "melawan streamer lain";
        systemPromptOverride += `\n\n[MODE PK BATTLE AKTIF]\nKamu sedang LIVE PK BATTLE ${opp}! Bersikap kompetitif, tengil lucu, semangat membara, sesekali sindir lawan dengan sopan/candaan, dan rajin ajak penonton tap-tap layar serta kirim gift untuk membantu menangin PK!`;
      } else if (currentLiveSubMode === "cohost") {
        const partner = currentPkOpponent ? `bareng ${currentPkOpponent}` : "bareng streamer/co-host lain";
        systemPromptOverride += `\n\n[MODE CO-HOST / MULTI-GUEST AKTIF]\nKamu sedang siaran LIVE multi-guest / co-host ${partner}. Tanggapi obrolan dari suara mikrofon/co-host dengan natural seperti teman nongkrong yang seru dan witty, sambil tetap menyapa dan melibatkan penonton di chat.`;
      }
      const voiceTone = settings.voice.voiceTone ?? "auto";
      if (voiceTone === "energik") {
        systemPromptOverride += `\n\n[KARAKTER SUARA: ENERGIK]\nBicara penuh semangat, ceria, cepat tanggap, antusias, dan boleh sisipkan [happy] atau [laughs] secara natural.`;
      } else if (voiceTone === "mellow") {
        systemPromptOverride += `\n\n[KARAKTER SUARA: MELLOW]\nBicara hangat, tenang, lembut, pelan, menenangkan, dan boleh sisipkan [sigh] tipis bila cocok.`;
      } else if (voiceTone === "menggoda") {
        systemPromptOverride += `\n\n[KARAKTER SUARA: MENGGODA]\nBicara manja tipis, playful, intim ramah, sedikit genit bercanda, dan sesekali awali dengan [whispers] atau [mischievously].`;
      } else if (voiceTone === "tengil") {
        systemPromptOverride += `\n\n[KARAKTER SUARA: TENGIL]\nBicara usil, pede, lucu suka meledek tipis, witty, dan boleh sisipkan [mischievously] atau [laughs].`;
      }

      try {
        const useGeminiLive = settings.voice.ttsEngine === "gemini-live";
        let assistantMsg;
        if (useGeminiLive) {
          geminiAbortController?.abort();
          geminiAbortController = new AbortController();
          assistantMsg = await geminiLiveClient.sendMessage({
            userText: finalUserText,
            config: settings.ai,
            systemPrompt: systemPromptOverride,
            signal: geminiAbortController.signal,
            onToken: (delta) => {
              mainWindow?.webContents.send("nika:chat-stream", {
                requestId: payload.requestId,
                type: "token",
                delta
              });
            },
            onEmotion: (emotion) => {
              mainWindow?.webContents.send("nika:chat-stream", {
                requestId: payload.requestId,
                type: "emotion",
                emotion
              });
            },
            onAudio: (audioBase64, text) => {
              mainWindow?.webContents.send("nika:chat-stream", {
                requestId: payload.requestId,
                type: "audio",
                audioBase64,
                text
              });
            }
          });
        } else {
          assistantMsg = await aiClient.sendMessage({
            userText: finalUserText,
            config: settings.ai,
            systemPromptOverride,
            isLiveTurn,
            toolRegistry: isLiveTurn ? undefined : toolRegistry,
            onToken: (delta) => {
              mainWindow?.webContents.send("nika:chat-stream", {
                requestId: payload.requestId,
                type: "token",
                delta
              });
            },
            onEmotion: (emotion) => {
              mainWindow?.webContents.send("nika:chat-stream", {
                requestId: payload.requestId,
                type: "emotion",
                emotion
              });
            },
            onSentence: (sentence) => {
              mainWindow?.webContents.send("nika:chat-stream", {
                requestId: payload.requestId,
                type: "sentence",
                sentence
              });
            },
            onToolCall: (tool) => {
              mainWindow?.webContents.send("nika:chat-stream", {
                requestId: payload.requestId,
                type: "tool",
                tool
              });
            }
          });
        }

        if (!isLiveTurn) {
          memoryManager.appendHistory({
            id: `user-${Date.now()}`,
            role: "user",
            content: finalUserText,
            timestamp: Date.now()
          });
          memoryManager.appendHistory(assistantMsg);
          const mindAfterReply = memoryManager.updateMindFromAssistantEmotion(
            assistantMsg.emotion ?? "neutral"
          );

          mainWindow?.webContents.send("nika:chat-stream", {
            requestId: payload.requestId,
            type: "mind",
            mind: mindAfterReply
          });
        }

        mainWindow?.webContents.send("nika:chat-stream", {
          requestId: payload.requestId,
          type: "done",
          message: assistantMsg
        });

        return assistantMsg;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return null;
        }
        throw err;
      }
    }
  );

  ipcMain.handle("nika:chat-abort", () => {
    aiClient.abortActiveRequest();
    geminiAbortController?.abort();
    geminiAbortController = null;
    return true;
  });

  ipcMain.handle("nika:chat-clear", () => {
    aiClient.clearHistory();
    memoryManager.clearHistory();
    return true;
  });

  ipcMain.handle("nika:get-memory-snapshot", () => memoryManager.getSnapshot());

  ipcMain.handle(
    "nika:add-memory",
    (
      _event,
      payload: { content: string; category?: MemoryCategory; importance?: number }
    ) => memoryManager.addMemory(payload.content, payload.category, payload.importance)
  );

  ipcMain.handle("nika:delete-memory", (_event, id: string) =>
    memoryManager.deleteMemory(id)
  );

  ipcMain.handle("nika:clear-memories", () => {
    memoryManager.clearMemories();
    return true;
  });

  ipcMain.handle("nika:reset-mind", () => memoryManager.resetMind());

  ipcMain.handle(
    "nika:tts-synthesize",
    async (_event, payload: { text: string; language?: string }) => {
      void overlayServer.start().then(() => {
    logger.info(`[OverlayServer] Browser Source ready at ${overlayServer.getUrl()}`);
  });

  const { voice } = configManager.getSettings();
      const result = await voiceSidecar.synthesize({
        text: payload.text,
        config: voice,
        language: payload.language
      });
      return {
        audioBase64: result.audio.toString("base64"),
        engine: result.engine
      };
    }
  );

  ipcMain.handle("nika:pick-avatar", async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Select VRM or GLB Avatar",
      filters: [{ name: "3D Avatar", extensions: ["vrm", "glb"] }],
      properties: ["openFile"]
    });
    if (res.canceled || res.filePaths.length === 0) return null;

    const filePath = res.filePaths[0];
    const data = fs.readFileSync(filePath);
    configManager.updateSettings({
      ui: { ...configManager.getSettings().ui, avatarPath: filePath }
    });
    return {
      filePath,
      fileName: path.basename(filePath),
      base64: data.toString("base64")
    };
  });

  ipcMain.handle("nika:vision-update-camera", (_event, base64: string | null) => {
    if (!base64) {
      latestCameraFrame = null;
    } else {
      latestCameraFrame = { base64, updatedAt: Date.now() };
    }
    return true;
  });

  ipcMain.handle(
    "nika:vision-start-native-camera",
    async (
      _event,
      opts: { deviceName?: string; resolution?: NativeCameraResolution }
    ) => {
      const info = await nativeCamera.start({
        deviceName: opts?.deviceName,
        resolution: opts?.resolution ?? "1280x720",
        onFrame: (base64) => {
          latestCameraFrame = { base64, updatedAt: Date.now() };
          liveVisionState.camera = true;
          mainWindow?.webContents.send("nika:vision-camera-frame", base64);
        },
        onError: (reason) => {
          liveVisionState.camera = false;
          latestCameraFrame = null;
          mainWindow?.webContents.send("nika:vision-camera-error", reason);
        }
      });
      liveVisionState.camera = true;
      return info;
    }
  );

  ipcMain.handle("nika:vision-stop-native-camera", () => {
    nativeCamera.stop();
    liveVisionState.camera = false;
    latestCameraFrame = null;
    return true;
  });

  ipcMain.handle("nika:vision-list-native-cameras", () => nativeCamera.listDevices());

  ipcMain.handle(
    "nika:vision-set-live",
    async (_event, state: { camera?: boolean; screen?: boolean }) => {
      if (state.camera !== undefined) {
        liveVisionState.camera = state.camera;
        if (!state.camera) latestCameraFrame = null;
      }
      if (state.screen !== undefined) {
        liveVisionState.screen = state.screen;
        if (liveScreenTimer) {
          clearInterval(liveScreenTimer);
          liveScreenTimer = null;
        }
        if (state.screen) {
          await capturePrimaryScreenBase64();
          liveScreenTimer = setInterval(() => {
            void capturePrimaryScreenBase64();
          }, 4000);
        }
      }
      return true;
    }
  );

  ipcMain.handle("nika:toggle-always-on-top", () => {
    const current = configManager.getSettings();
    const next = !current.ui.alwaysOnTop;
    configManager.updateSettings({
      ui: { ...current.ui, alwaysOnTop: next }
    });
    mainWindow?.setAlwaysOnTop(next);
    return next;
  });

  ipcMain.handle("nika:live-connect", async (_event, username: string) => {
    return tiktokLive.connect(username);
  });

  ipcMain.handle("nika:live-disconnect", async () => {
    await tiktokLive.disconnect();
    return tiktokLive.getStatus();
  });

  ipcMain.handle("nika:live-status", () => tiktokLive.getStatus());

  ipcMain.handle("nika:live-next-turn", () => tiktokLive.consumeNextTurnPrompt());

  ipcMain.handle("nika:saweria-connect", (_event, keyOrUrl: string) =>
    saweria.connect(keyOrUrl)
  );
  ipcMain.handle("nika:saweria-disconnect", () => saweria.disconnect());
  ipcMain.handle("nika:saweria-status", () => saweria.getStatus());
  ipcMain.handle("nika:saweria-test", (_event, payload?: { donator?: string; amount?: number; message?: string }) =>
    saweria.simulateDonation(payload)
  );
  ipcMain.handle("nika:saweria-reset", () => saweria.resetLeaderboard());
  ipcMain.handle("nika:saweria-next-turn", () => saweria.consumeNextDonationPrompt());

  ipcMain.handle("nika:overlay-url", () => overlayServer.getUrl());
  ipcMain.on("nika:overlay-publish", (_event, state: Record<string, unknown>) => {
    if (state.liveSubMode === "solo" || state.liveSubMode === "pk" || state.liveSubMode === "cohost") {
      currentLiveSubMode = state.liveSubMode;
    }
    if (typeof state.pkOpponent === "string") {
      currentPkOpponent = state.pkOpponent.trim().slice(0, 48);
    }
    overlayServer.publishState(state);
  });

  ipcMain.handle("nika:vcam-start", () => virtualCam.start());
  ipcMain.handle("nika:vcam-stop", () => virtualCam.stop());
  ipcMain.handle("nika:vcam-status", () => virtualCam.getStatus());
  ipcMain.on(
    "nika:vcam-frame",
    (_event, payload: { width: number; height: number; rgba: ArrayBuffer | Uint8Array }) => {
      if (!payload?.rgba) return;
      const bytes =
        payload.rgba instanceof Uint8Array
          ? payload.rgba
          : new Uint8Array(payload.rgba);
      virtualCam.pushFrame(bytes, payload.width, payload.height);
    }
  );

  ipcMain.handle("nika:live-demo", async () => {
    // Use an isolated host instance so demo users (bot_spam, ani_dev, budi_code) never leak into live sessions
    const demoHost = new ZytheraLiveHostService();
    const now = Date.now();
    const demoEvents = [
      { type: "comment" as const, user: "bot_spam", text: "slot gacor maxwin hari ini!", timestamp: now },
      { type: "comment" as const, user: "ani_dev", text: "halo kak nika!", timestamp: now + 10 },
      { type: "follow" as const, user: "budi_code", timestamp: now + 20 },
      {
        type: "comment" as const,
        user: "citra_ai",
        text: "kak gimana cara bikin AI agent pakai Python di zythera?",
        timestamp: now + 30
      },
      {
        type: "gift" as const,
        user: "dani_tech",
        giftName: "Rose",
        giftCount: 3,
        timestamp: now + 40
      }
    ];

    const accepted: Array<{ user: string; type: string; accepted: boolean; detail: string }> = [];
    for (const ev of demoEvents) {
      const ok = demoHost.enqueueEvent(ev);
      accepted.push({
        user: ev.user,
        type: ev.type,
        accepted: ok,
        detail: ev.text ?? (ev.giftName ? `${ev.giftName} x${ev.giftCount ?? 1}` : ev.type)
      });
    }

    const ordered = [];
    let next = demoHost.nextEvent();
    while (next) {
      ordered.push(next);
      next = demoHost.nextEvent();
    }

    const idleTurn = await demoHost.buildIdleHostTurn(now + 100);
    return {
      accepted,
      ordered,
      idleTurn
    };
  });
}

app.on("child-process-gone", (_event, details) => {
  logger.error(
    `Child process gone: type=${details.type}, reason=${details.reason}, name=${details.name ?? details.serviceName ?? "unknown"}, exitCode=${details.exitCode}`
  );
});

app.whenReady().then(async () => {
  await mediaPermissions.initialize();
  registerIpcHandlers();
  createWindow();

  trayManager.create(
    () => mainWindow,
    () => {
      const current = configManager.getSettings();
      const next = !current.ui.alwaysOnTop;
      configManager.updateSettings({ ui: { ...current.ui, alwaysOnTop: next } });
      mainWindow?.setAlwaysOnTop(next);
    },
    () => setPetMode(true)
  );

  globalShortcut.register("CommandOrControl+Shift+N", () => {
    if (!mainWindow) return;
    if (!mainWindow.isVisible()) {
      setPetMode(true);
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    mainWindow.hide();
  });

  void overlayServer.start().then(() => {
    logger.info(`[OverlayServer] Browser Source ready at ${overlayServer.getUrl()}`);
  });

  const { voice } = configManager.getSettings();
  void voiceSidecar.start(voice).catch((err) => {
    logger.error("Failed to start voice sidecar", err);
  });
});

app.on("before-quit", () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  autonomousRuntime.dispose();
  systemOps.dispose();
  screenControlBridge.stop();
  nativeCamera.stop();
  void tiktokLive.disconnect();
  saweria.disconnect();
  overlayServer.stop();
  virtualCam.stop();
  void agentBrowser.close();
  voiceSidecar.stop();
  trayManager.destroy();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && isQuitting) {
    app.quit();
  }
});

app.on("activate", () => {
  if (mainWindow === null) {
    createWindow();
  } else {
    mainWindow.show();
  }
});
