/// <reference types="vite/client" />

import type {
  AIModelInfo,
  AppSettings,
  ChatMessage,
  EmotionType,
  MemoryCategory,
  MemoryItem,
  MemorySnapshot,
  NikaMindState,
  SystemReadiness,
  VoiceSidecarStatus
} from "../../shared/types/index";

export type ChatStreamEvent =
  | { requestId: string; type: "token"; delta: string }
  | { requestId: string; type: "emotion"; emotion: EmotionType }
  | {
      requestId: string;
      type: "transcript_corrected";
      rawText: string;
      correctedText: string;
    }
  | { requestId: string; type: "sentence"; sentence: string }
  | { requestId: string; type: "audio"; audioBase64: string; text?: string }
  | { requestId: string; type: "mind"; mind: NikaMindState }
  | { requestId: string; type: "gesture"; gesture: string }
  | {
      requestId: string;
      type: "plan";
      plan: { goal: string; doneCount: number; totalCount: number } | null;
    }
  | { requestId: string; type: "tool"; tool: { name: string; status: "running" | "done" } }
  | { requestId: string; type: "done"; message: ChatMessage };

export interface TikTokLiveStatusDTO {
  connected: boolean;
  username: string | null;
  roomId: string | null;
  viewerCount: number;
  queueSize: number;
  lastError: string | null;
}

export interface TikTokLiveEventDTO {
  type: "gift" | "comment" | "follow" | "join" | "like";
  user: string;
  avatarUrl?: string;
  text?: string;
  giftName?: string;
  giftCount?: number;
  diamondCount?: number;
  likeCount?: number;
  totalLikes?: number;
  timestamp: number;
}

export interface TikTokLiveDemoResult {
  accepted: Array<{ user: string; type: string; accepted: boolean; detail: string }>;
  ordered: TikTokLiveEventDTO[];
  idleTurn: {
    kind: "repo_teardown" | "greet_viewers" | "qa_prompt" | "zythera_topic";
    prompt: string;
    repo?: { fullName: string; language: string; stars: number; url: string };
    viewers?: string[];
  };
}

export interface SaweriaDonationDTO {
  id: string;
  donator: string;
  amount: number;
  formattedAmount: string;
  message: string;
  timestamp: number;
}

export interface SaweriaLeaderboardEntryDTO {
  donator: string;
  totalAmount: number;
  formattedTotal: string;
  count: number;
  lastMessage: string;
  lastAt: number;
}

export interface SaweriaStatusDTO {
  connected: boolean;
  connecting: boolean;
  streamKeyMasked: string | null;
  queueSize: number;
  totalReceived: number;
  lastError: string | null;
  leaderboard: SaweriaLeaderboardEntryDTO[];
}

export interface VirtualCamStatusDTO {
  running: boolean;
  receiverConnected: boolean;
  binaryAvailable: boolean;
  framesSent: number;
  note: string;
  lastError: string | null;
}

export interface NikaAPI {
  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  checkRouterHealth: () => Promise<boolean>;
  listModels: () => Promise<AIModelInfo[]>;
  checkVoiceHealth: () => Promise<VoiceSidecarStatus>;
  checkSystemReadiness: () => Promise<SystemReadiness>;
  sendChatMessage: (payload: {
    text: string;
    requestId: string;
    isVoiceInput?: boolean;
    isLiveTurn?: boolean;
    confidence?: number;
    voiceEmotion?: string;
    speakerLabel?: string;
  }) => Promise<ChatMessage | null>;
  abortChat: () => Promise<boolean>;
  clearHistory: () => Promise<boolean>;
  getMemorySnapshot: () => Promise<MemorySnapshot>;
  addMemory: (payload: {
    content: string;
    category?: MemoryCategory;
    importance?: number;
  }) => Promise<MemoryItem | null>;
  deleteMemory: (id: string) => Promise<boolean>;
  clearMemories: () => Promise<boolean>;
  resetMind: () => Promise<NikaMindState>;
  synthesizeSpeech: (payload: {
    text: string;
    language?: string;
  }) => Promise<{ audioBase64: string; engine: string }>;
  pickAvatarFile: () => Promise<{
    filePath: string;
    fileName: string;
    base64: string;
  } | null>;
  toggleAlwaysOnTop: () => Promise<boolean>;
  setPetMode: (enabled: boolean) => Promise<boolean>;
  hideWindow: () => Promise<boolean>;
  onPetModeChange: (cb: (enabled: boolean) => void) => () => void;
  updateCameraFrame: (base64: string | null) => Promise<boolean>;
  setLiveVision: (state: { camera?: boolean; screen?: boolean }) => Promise<boolean>;
  startNativeCamera: (opts?: {
    deviceName?: string;
    resolution?: "auto" | "320x240" | "640x360" | "640x480" | "1280x720";
  }) => Promise<{ deviceName: string; size: string; fps: number }>;
  stopNativeCamera: () => Promise<boolean>;
  listNativeCameras: () => Promise<string[]>;
  onNativeCameraFrame: (cb: (base64: string) => void) => () => void;
  onNativeCameraError: (cb: (reason: string) => void) => () => void;
  onChatStream: (cb: (event: ChatStreamEvent) => void) => () => void;
  connectTikTokLive: (username: string) => Promise<TikTokLiveStatusDTO>;
  disconnectTikTokLive: () => Promise<TikTokLiveStatusDTO>;
  getTikTokLiveStatus: () => Promise<TikTokLiveStatusDTO>;
  consumeTikTokLiveTurn: () => Promise<{ prompt: string; event: TikTokLiveEventDTO; safetyTrigger?: string } | null>;
  runTikTokLiveDemo: () => Promise<TikTokLiveDemoResult>;
  onTikTokLiveStatus: (cb: (status: TikTokLiveStatusDTO) => void) => () => void;
  onTikTokLiveEvent: (cb: (event: TikTokLiveEventDTO) => void) => () => void;
  onTikTokLiveIdleTurn: (cb: (turn: TikTokLiveDemoResult["idleTurn"]) => void) => () => void;
  connectSaweria: (keyOrUrl: string) => Promise<SaweriaStatusDTO>;
  disconnectSaweria: () => Promise<SaweriaStatusDTO>;
  getSaweriaStatus: () => Promise<SaweriaStatusDTO>;
  testSaweriaDonation: (payload?: { donator?: string; amount?: number; message?: string }) => Promise<SaweriaDonationDTO>;
  resetSaweriaLeaderboard: () => Promise<SaweriaStatusDTO>;
  consumeSaweriaTurn: () => Promise<{ prompt: string; donation: SaweriaDonationDTO; safetyTrigger?: string } | null>;
  onSaweriaStatus: (cb: (status: SaweriaStatusDTO) => void) => () => void;
  onSaweriaDonation: (cb: (donation: SaweriaDonationDTO) => void) => () => void;
  getOverlayUrl: () => Promise<string>;
  publishOverlayState: (state: Record<string, unknown>) => void;
  startVirtualCam: () => Promise<VirtualCamStatusDTO>;
  stopVirtualCam: () => Promise<VirtualCamStatusDTO>;
  getVirtualCamStatus: () => Promise<VirtualCamStatusDTO>;
  pushVirtualCamFrame: (width: number, height: number, rgba: ArrayBuffer) => void;
  onVirtualCamStatus: (cb: (status: VirtualCamStatusDTO) => void) => () => void;
}

declare global {
  interface Window {
    nikaAPI: NikaAPI;
  }
}
