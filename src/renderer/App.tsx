import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  Mic,
  MicOff,
  MessageCircle,
  Minimize2,
  Monitor,
  Pin,
  Shrink,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  X
} from "lucide-react";
import type {
  AIModelInfo,
  AppSettings,
  AvatarActivityState,
  ChatMessage,
  LiveChatFeedItem,
  LiveSpotlightCard,
  EmotionType,
  GiftMiniGameState,
  ListeningMode,
  NikaMindState,
  VoiceSidecarStatus
} from "../shared/types/index";
import { AudioPipeline } from "./audio/AudioPipeline";
import { MEME_SFX_LIST, playMemeSfx, resolveMemeSfxForGift, type MemeSfxKind } from "./audio/memeSfx";
import { resolveGiftMiniGame } from "./live/giftMiniGame";
import {
  resolveGiftReaction,
  type AvatarGestureType,
  type AvatarTransformType
} from "./avatar/AvatarController";
import type { NikaGiftPropType } from "./avatar/NikaGiftProps3D";
import { AvatarScene } from "./avatar/AvatarScene";
import { NikaBootScreen } from "./components/NikaBootScreen";
import { SettingsModal } from "./components/SettingsModal";
import { VisionPipeline } from "./vision/VisionPipeline";
import { getDefaultPersonaConfig } from "../shared/personaPresets";
import type { SystemReadiness } from "../shared/types/index";

export default function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [models, setModels] = useState<AIModelInfo[]>([]);
  const [routerOnline, setRouterOnline] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceSidecarStatus>({
    connected: false,
    vadReady: false,
    sttReady: false,
    ttsReady: false,
    activeTtsEngines: []
  });

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [subtitleText, setSubtitleText] = useState("");
  const [subtitleStartedAt, setSubtitleStartedAt] = useState(0);
  const [subtitleDurationMs, setSubtitleDurationMs] = useState(0);
  const [liveSpotlight, setLiveSpotlight] = useState<LiveSpotlightCard | null>(null);
  const [mvpUser, setMvpUser] = useState<{ user: string; score: number } | null>(null);
  const [sfxEvent, setSfxEvent] = useState<{ kind: MemeSfxKind; seq: number } | null>(null);
  const [liveSubMode, setLiveSubMode] = useState<"solo" | "pk" | "cohost">("solo");
  const [pkOpponent, setPkOpponent] = useState("");
  const mvpScoresRef = useRef<Map<string, number>>(new Map());
  const [liveChatFeed, setLiveChatFeed] = useState<LiveChatFeedItem[]>([]);
  const [giftMiniGame, setGiftMiniGame] = useState<GiftMiniGameState | null>(null);
  const [partialTranscript, setPartialTranscript] = useState("");
  const [inputText, setInputText] = useState("");

  const [vadActive, setVadActive] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [lastSpeaker, setLastSpeaker] = useState<string | null>(null);
  const [lastVoiceEmotion, setLastVoiceEmotion] = useState<string | null>(null);
  const [gestureSignal, setGestureSignal] = useState<{
    type: AvatarGestureType;
    seq: number;
  } | null>(null);
  const [transformSignal, setTransformSignal] = useState<{
    type: AvatarTransformType;
    prop?: NikaGiftPropType;
    seq: number;
    label?: string;
  } | null>(null);
  const [activePlan, setActivePlan] = useState<{
    goal: string;
    doneCount: number;
    totalCount: number;
  } | null>(null);
  const [emotion, setEmotion] = useState<EmotionType>("neutral");
  const [mind, setMind] = useState<NikaMindState>({
    mood: "cheerful",
    happiness: 70,
    affection: 55,
    energy: 75,
    trust: 60,
    interactionCount: 0,
    lastInteractionAt: Date.now()
  });
  const [avatarBase64, setAvatarBase64] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showStageDemo, setShowStageDemo] = useState(false);
  const [petMode, setPetMode] = useState(false);
  const [cleanStreamHud, setCleanStreamHud] = useState(false);
  const [liveHudStatus, setLiveHudStatus] = useState<{
    connected: boolean;
    username: string | null;
    viewerCount: number;
  }>({ connected: false, username: null, viewerCount: 0 });
  const [saweriaLeaderboard, setSaweriaLeaderboard] = useState<
    Array<{ donator: string; formattedTotal: string; count: number }>
  >([]);
  const [saweriaToast, setSaweriaToast] = useState<{
    donator: string;
    formattedAmount: string;
    message: string;
  } | null>(null);
  const saweriaQueueRef = useRef(0);
  const [virtualCamActive, setVirtualCamActive] = useState(false);
  const [avatarStyle, setAvatarStyle] = useState<"wireframe" | "anime">(() => {
    const saved = localStorage.getItem("nika_app_avatar_style");
    return saved === "anime" ? "anime" : "wireframe";
  });
  const [avatarGender, setAvatarGender] = useState<"female" | "male">(() => {
    const saved = localStorage.getItem("nika_app_avatar_gender");
    return saved === "male" ? "male" : "female";
  });
  const [petChatOpen, setPetChatOpen] = useState(false);
  const [pttActive, setPttActive] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [liveScreenActive, setLiveScreenActive] = useState(false);
  const visionPipelineRef = useRef<VisionPipeline | null>(null);
  const cameraPreviewRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraBusyRef = useRef(false);
  const [nativeCameraActive, setNativeCameraActive] = useState(false);
  const nativeCameraImgRef = useRef<HTMLImageElement | null>(null);
  const nativeCameraActiveRef = useRef(false);
  const [booting, setBooting] = useState(() => Boolean(typeof window !== "undefined" && window.nikaAPI));
  const [readiness, setReadiness] = useState<SystemReadiness | null>(null);
  const [allowBootSkip, setAllowBootSkip] = useState(false);

  const activeRequestIdRef = useRef<string | null>(null);
  const isGeneratingRef = useRef(false);
  isGeneratingRef.current = isGenerating;
  const isSpeakingRef = useRef(false);
  isSpeakingRef.current = isSpeaking;
  const emotionRef = useRef<EmotionType>("neutral");
  emotionRef.current = emotion;
  const ttsAbortRef = useRef<AbortController | null>(null);
  const ttsQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingTtsCountRef = useRef(0);
  const geminiSubTurnRef = useRef<string | null>(null);
  const settingsRef = useRef<AppSettings | null>(null);
  settingsRef.current = settings;
  const chatEndRef = useRef<HTMLDivElement>(null);
  const modelsCountRef = useRef(0);
  modelsCountRef.current = models.length;

  useEffect(() => {
    document.body.classList.toggle("pet-mode", petMode);
    return () => document.body.classList.remove("pet-mode");
  }, [petMode]);

  useEffect(() => window.nikaAPI.onPetModeChange(setPetMode), []);

  const enqueueSentenceTTS = useCallback((sentence: string, language?: string) => {
    const clean = sentence.trim();
    if (!clean || !/[\p{L}\p{N}]/u.test(clean)) return;

    // Sync inline vocal tags directly to Nika's 3D facial expression
    const lowerTag = clean.toLowerCase();
    if (/\[(whispers?|bisik|berbisik)\]/.test(lowerTag)) {
      setEmotion("shy");
    } else if (/\[(laughs?|giggles?|chuckles?)\]/.test(lowerTag)) {
      setEmotion("laugh");
    } else if (/\[(mischievously|mischievous|playful|usil|tengil|happy|senang|ceria)\]/.test(lowerTag)) {
      setEmotion("happy");
    } else if (/\[(angry|marah|kesal)\]/.test(lowerTag)) {
      setEmotion("angry");
    } else if (/\[(sad|sedih)\]/.test(lowerTag)) {
      setEmotion("sad");
    }

    const voiceCfg = settingsRef.current?.voice;
    const langHint =
      language ?? (settingsRef.current?.ui.language === "id" ? "id" : undefined);

    if (voiceCfg && audioPipelineRef.current) {
      if (!ttsAbortRef.current || ttsAbortRef.current.signal.aborted) {
        ttsAbortRef.current = new AbortController();
      }
      const signal = ttsAbortRef.current.signal;
      const pipeline = audioPipelineRef.current;
      const shouldStreamImmediately = pendingTtsCountRef.current === 0;
      // Stream the first sentence chunk-by-chunk immediately; prefetch subsequent ones in parallel
      const fetchPromise = shouldStreamImmediately
        ? null
        : pipeline.fetchSpeechBuffer({
            text: clean,
            config: voiceCfg,
            language: langHint,
            signal
          });

      pendingTtsCountRef.current += 1;
      ttsQueueRef.current = ttsQueueRef.current
        .then(async () => {
          if (!activeRequestIdRef.current || signal.aborted) return;
          if (shouldStreamImmediately) {
            const spokenSub = clean.replace(/\[[^\]]+\]/g, " ").replace(/\s+/g, " ").trim();
            const estMs = Math.max(1100, spokenSub.split(/\s+/).length * 340);
            await pipeline.streamSpeech({
              text: clean,
              config: voiceCfg,
              language: langHint,
              emotion: emotionRef.current,
              signal,
              hasMoreQueued: () => pendingTtsCountRef.current > 1,
              onAudioStart: (delayMs) => {
                if (!spokenSub || signal.aborted) return;
                setSubtitleText(spokenSub);
                setSubtitleStartedAt(Date.now() + delayMs);
                setSubtitleDurationMs(estMs);
              },
              onDurationUpdate: (totalDurationMs) => {
                if (!spokenSub || signal.aborted) return;
                if (totalDurationMs > 300) {
                  setSubtitleDurationMs(Math.max(totalDurationMs, estMs * 0.6));
                }
              }
            });
            return;
          }

          const fetched = await fetchPromise;
          if (!fetched || !activeRequestIdRef.current || signal.aborted) return;
          const spokenSub = clean.replace(/\[[^\]]+\]/g, " ").replace(/\s+/g, " ").trim();
          const totalSamples = fetched.chunks.reduce((acc, ch) => acc + ch.length, 0);
          const durMs = Math.max(1100, Math.round((totalSamples / Math.max(8000, fetched.sampleRate)) * 1000));
          if (spokenSub) {
            setSubtitleText(spokenSub);
            setSubtitleStartedAt(Date.now());
            setSubtitleDurationMs(durMs);
          }
          await pipeline.playSpeechBuffer(fetched, {
            text: clean,
            config: voiceCfg,
            emotion: emotionRef.current,
            signal,
            hasMoreQueued: () => pendingTtsCountRef.current > 1
          });
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          console.error("TTS stream error:", err);
        })
        .finally(() => {
          pendingTtsCountRef.current = Math.max(0, pendingTtsCountRef.current - 1);
          if (pendingTtsCountRef.current === 0) {
            liveCooldownUntilRef.current = Date.now() + 120;
            if (liveConnectedRef.current) {
              scheduleLiveTurnRef.current?.(120);
            }
          }
        });
      return;
    }

    pendingTtsCountRef.current += 1;
    ttsQueueRef.current = ttsQueueRef.current
      .then(async () => {
        if (!activeRequestIdRef.current) return;
        const { audioBase64 } = await window.nikaAPI.synthesizeSpeech({
          text: clean,
          language: langHint
        });
        const spokenSub = clean.replace(/\[[^\]]+\]/g, " ").replace(/\s+/g, " ").trim();
        if (spokenSub) {
          const estMs = Math.max(1400, spokenSub.split(/\s+/).length * 360);
          setSubtitleText(spokenSub);
          setSubtitleStartedAt(Date.now());
          setSubtitleDurationMs(estMs);
        }
        await audioPipelineRef.current?.enqueueWavBase64(audioBase64);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        console.error("TTS stream error:", err);
      })
      .finally(() => {
        pendingTtsCountRef.current = Math.max(0, pendingTtsCountRef.current - 1);
        if (pendingTtsCountRef.current === 0) {
          liveCooldownUntilRef.current = Date.now() + 120;
          if (liveConnectedRef.current) {
            scheduleLiveTurnRef.current?.(120);
          }
        }
      });
  }, []);

  const sendPromptToNika = useCallback(
    async (
      text: string,
      opts?: {
        isVoiceInput?: boolean;
        isLiveTurn?: boolean;
        confidence?: number;
        voiceEmotion?: string;
        speakerLabel?: string;
      }
    ) => {
      const clean = text.trim();
      if (!clean) return;

      const requestId = `req-${Date.now()}`;
      activeRequestIdRef.current = requestId;
      ttsAbortRef.current?.abort();
      ttsAbortRef.current = new AbortController();
      isGeneratingRef.current = true;
      setIsGenerating(true);
      setEmotion("neutral");
      setStreamingText("");
      setMessages((prev) => [
        ...prev,
        { id: requestId, role: "user", content: clean, timestamp: Date.now() }
      ]);

      try {
        await window.nikaAPI.sendChatMessage({
          text: clean,
          requestId,
          isVoiceInput: opts?.isVoiceInput,
          isLiveTurn: opts?.isLiveTurn,
          confidence: opts?.confidence,
          voiceEmotion: opts?.voiceEmotion,
          speakerLabel: opts?.speakerLabel
        });
      } catch (err) {
      console.error("Chat error:", err);
      isGeneratingRef.current = false;
      setIsGenerating(false);
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: "assistant",
          content: `[Error] ${err instanceof Error ? err.message : String(err)}`,
          timestamp: Date.now()
        }
      ]);
    }
  }, []);

  const liveConnectedRef = useRef(false);
  const liveTurnPendingRef = useRef(false);
  const liveCooldownUntilRef = useRef(0);
  const liveTurnTimerRef = useRef<number | null>(null);
  const scheduleLiveTurnRef = useRef<((delayMs?: number) => void) | null>(null);

  const triggerNextLiveTurn = useCallback(async () => {
    const hasPendingSaweria = saweriaQueueRef.current > 0;
    if (
      (!liveConnectedRef.current && !hasPendingSaweria) ||
      isGeneratingRef.current ||
      isSpeakingRef.current ||
      pendingTtsCountRef.current > 0 ||
      liveTurnPendingRef.current
    ) {
      return;
    }
    const waitMs = liveCooldownUntilRef.current - Date.now();
    if (waitMs > 0) {
      scheduleLiveTurnRef.current?.(waitMs);
      return;
    }
    liveTurnPendingRef.current = true;
    try {
      // Prioritize Saweria donations first so every saweran gets read & thanked
      const sawerTurn = await window.nikaAPI?.consumeSaweriaTurn?.();
      if (
        sawerTurn?.prompt &&
        !isGeneratingRef.current &&
        !isSpeakingRef.current &&
        pendingTtsCountRef.current === 0
      ) {
        if (sawerTurn.safetyTrigger && sawerTurn.safetyTrigger !== "safe") {
          setEmotion("angry");
        }
        isGeneratingRef.current = true;
        await sendPromptToNika(sawerTurn.prompt, { isLiveTurn: true });
        return;
      }

      if (!liveConnectedRef.current) return;
      const turn = await window.nikaAPI?.consumeTikTokLiveTurn?.();
      if (
        turn?.prompt &&
        !isGeneratingRef.current &&
        !isSpeakingRef.current &&
        pendingTtsCountRef.current === 0
      ) {
        if (turn.safetyTrigger && turn.safetyTrigger !== "safe") {
          setEmotion("angry");
        } else if (turn.event?.type === "comment") {
          setLiveSpotlight({
            kind: "comment",
            user: turn.event.user,
            avatarUrl: turn.event.avatarUrl,
            text: turn.event.text,
            seq: Date.now()
          });
        } else if (turn.event?.type === "like" && turn.event.totalLikes) {
          setEmotion("laugh");
          setGestureSignal({ type: "dance", seq: Date.now() });
          setLiveSpotlight({
            kind: "like_milestone",
            user: turn.event.user,
            totalLikes: turn.event.totalLikes,
            seq: Date.now()
          });
        }
        isGeneratingRef.current = true;
        await sendPromptToNika(turn.prompt, { isLiveTurn: true });
      }
    } finally {
      liveTurnPendingRef.current = false;
    }
  }, [sendPromptToNika]);

  const scheduleLiveTurn = useCallback(
    (delayMs = 50) => {
      // Do not reset an already-pending timer; crowded streams would starve forever
      if (liveTurnTimerRef.current !== null) {
        return;
      }
      liveTurnTimerRef.current = window.setTimeout(() => {
        liveTurnTimerRef.current = null;
        void triggerNextLiveTurn();
      }, delayMs);
    },
    [triggerNextLiveTurn]
  );
  scheduleLiveTurnRef.current = scheduleLiveTurn;

  useEffect(() => {
    void window.nikaAPI?.getTikTokLiveStatus?.().then((status) => {
      liveConnectedRef.current = Boolean(status?.connected);
      setLiveHudStatus({
        connected: Boolean(status?.connected),
        username: status?.username ?? null,
        viewerCount: status?.viewerCount ?? 0
      });
      if (status?.connected && (status.queueSize ?? 0) > 0) {
        scheduleLiveTurn(40);
      }
    });
    const offStatus = window.nikaAPI?.onTikTokLiveStatus?.((status) => {
      liveConnectedRef.current = Boolean(status?.connected);
      setLiveHudStatus({
        connected: Boolean(status?.connected),
        username: status?.username ?? null,
        viewerCount: status?.viewerCount ?? 0
      });
      if (status?.connected && (status.queueSize ?? 0) > 0) {
        scheduleLiveTurn(40);
      }
    });
    const offIdle = window.nikaAPI?.onTikTokLiveIdleTurn?.((turn) => {
      if (
        isGeneratingRef.current ||
        isSpeakingRef.current ||
        pendingTtsCountRef.current > 0
      ) {
        return;
      }
      isGeneratingRef.current = true;
      void sendPromptToNika(turn.prompt, { isLiveTurn: true });
    });
    const offLiveEv = window.nikaAPI?.onTikTokLiveEvent?.((ev) => {
      if (ev.type === "comment" && ev.text) {
        setLiveChatFeed((prev) => [
          ...prev.slice(-5),
          {
            id: `lc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: "comment",
            user: ev.user,
            avatarUrl: ev.avatarUrl,
            text: ev.text!,
            timestamp: ev.timestamp
          }
        ]);
        if (ev.user && ev.user.toLowerCase() !== "penonton") {
          const nextScore = (mvpScoresRef.current.get(ev.user) ?? 0) + 1;
          mvpScoresRef.current.set(ev.user, nextScore);
          setMvpUser((prev) => (!prev || nextScore >= prev.score ? { user: ev.user, score: nextScore } : prev));
        }
        setGiftMiniGame((prev) => {
          if (!prev || prev.expiresAt <= Date.now()) return null;
          if (prev.kind === "tebak_angka" && !prev.winner && prev.secretNumber) {
            const match = ev.text!.match(/\b(10|[1-9])\b/);
            if (match && Number(match[1]) === prev.secretNumber) {
              return { ...prev, winner: ev.user, expiresAt: Date.now() + 6000 };
            }
          } else if (prev.kind === "boss_raid" && !prev.winner) {
            const nextHp = Math.max(0, (prev.bossHp ?? 100) - 15);
            return nextHp <= 0
              ? { ...prev, bossHp: 0, winner: ev.user, expiresAt: Date.now() + 6000 }
              : { ...prev, bossHp: nextHp };
          } else if (prev.kind === "dance_fever") {
            return { ...prev, score: (prev.score ?? 0) + 1 };
          }
          return prev;
        });
      } else if (ev.type === "gift") {
        const isMaleRobot = localStorage.getItem("nika_app_avatar_gender") === "male";
        const reaction = resolveGiftReaction(ev.giftName, ev.giftCount ?? 1, ev.diamondCount ?? 0, isMaleRobot);
        setEmotion(reaction.emotion);
        setGestureSignal({ type: reaction.gesture, seq: Date.now() });
        const sfxKind = resolveMemeSfxForGift(reaction.gesture, reaction.transform);
        playMemeSfx(sfxKind);
        setSfxEvent({ kind: sfxKind, seq: Date.now() });
        if (ev.user && ev.user.toLowerCase() !== "penonton") {
          const nextScore = (mvpScoresRef.current.get(ev.user) ?? 0) + 5 * Math.max(1, ev.giftCount ?? 1);
          mvpScoresRef.current.set(ev.user, nextScore);
          setMvpUser((prev) => (!prev || nextScore >= prev.score ? { user: ev.user, score: nextScore } : prev));
        }
        if (reaction.transform !== "none" || reaction.prop !== "none") {
          setTransformSignal({
            type: reaction.transform,
            prop: reaction.prop,
            seq: Date.now(),
            label: reaction.label
          });
        }
        setLiveSpotlight({
          kind: "gift",
          user: ev.user,
          avatarUrl: ev.avatarUrl,
          giftName: ev.giftName,
          giftCount: ev.giftCount,
          seq: Date.now()
        });
        setGiftMiniGame((prev) => {
          if (prev && prev.expiresAt > Date.now() && prev.kind === "boss_raid" && !prev.winner) {
            const dmg = 50 * Math.max(1, ev.giftCount ?? 1);
            const nextHp = Math.max(0, (prev.bossHp ?? 100) - dmg);
            return nextHp <= 0
              ? { ...prev, bossHp: 0, winner: ev.user, expiresAt: Date.now() + 6000 }
              : { ...prev, bossHp: nextHp };
          }
          const mg = resolveGiftMiniGame({
            user: ev.user,
            giftName: ev.giftName,
            giftCount: ev.giftCount,
            diamondCount: ev.diamondCount
          });
          if (mg.kind === "dance_fever") {
            setGestureSignal({ type: "dance", seq: Date.now() });
          }
          return mg;
        });
        setLiveChatFeed((prev) => [
          ...prev.slice(-5),
          {
            id: `lg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: "gift",
            user: ev.user,
            avatarUrl: ev.avatarUrl,
            text: `kirim ${ev.giftName ?? "Gift"} x${ev.giftCount ?? 1}`,
            timestamp: ev.timestamp
          }
        ]);
      } else if (ev.type === "join" && ev.user.toLowerCase() !== "penonton") {
        setLiveSpotlight((prev) =>
          prev && (prev.kind === "gift" || prev.kind === "like_milestone")
            ? prev
            : {
                kind: "join",
                user: ev.user,
                avatarUrl: ev.avatarUrl,
                text: "Baru gabung di live Nika!",
                seq: Date.now()
              }
        );
        setLiveChatFeed((prev) => [
          ...prev.slice(-5),
          {
            id: `lj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: "join",
            user: ev.user,
            avatarUrl: ev.avatarUrl,
            text: "baru gabung",
            timestamp: ev.timestamp
          }
        ]);
        if (
          liveConnectedRef.current &&
          !isGeneratingRef.current &&
          !isSpeakingRef.current &&
          pendingTtsCountRef.current === 0
        ) {
          scheduleLiveTurn(60);
        }
      } else if (ev.type === "follow") {
        setEmotion("happy");
        setGestureSignal({ type: "wave", seq: Date.now() });
      } else if (ev.type === "like" && ev.totalLikes) {
        setEmotion("laugh");
        setGestureSignal({ type: "dance", seq: Date.now() });
        setLiveSpotlight({
          kind: "like_milestone",
          user: ev.user,
          totalLikes: ev.totalLikes,
          seq: Date.now()
        });
        scheduleLiveTurn(100);
      }
      if (ev.type !== "like") {
        scheduleLiveTurn(100);
      }
    });
    let toastTimer: number | null = null;
    void window.nikaAPI?.getSaweriaStatus?.().then((st) => {
      if (!st) return;
      saweriaQueueRef.current = st.queueSize ?? 0;
      setSaweriaLeaderboard(st.leaderboard ?? []);
      if (st.queueSize > 0) scheduleLiveTurn(80);
    });
    const offSawerStatus = window.nikaAPI?.onSaweriaStatus?.((st) => {
      saweriaQueueRef.current = st.queueSize ?? 0;
      setSaweriaLeaderboard(st.leaderboard ?? []);
    });
    void window.nikaAPI?.getVirtualCamStatus?.().then((st) => {
      if (st) setVirtualCamActive(Boolean(st.running));
    });
    const offVcamStatus = window.nikaAPI?.onVirtualCamStatus?.((st) => {
      setVirtualCamActive(Boolean(st.running));
    });
    const offSawerDonation = window.nikaAPI?.onSaweriaDonation?.((donation) => {
      saweriaQueueRef.current += 1;
      setSaweriaToast({
        donator: donation.donator,
        formattedAmount: donation.formattedAmount,
        message: donation.message
      });
      if (toastTimer !== null) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => setSaweriaToast(null), 6500);
      setEmotion(donation.amount >= 50_000 ? "excited" : "love");
      setGestureSignal({
        type: donation.amount >= 50_000 ? "celebrate" : "heart_pose",
        seq: Date.now()
      });
      scheduleLiveTurn(80);
    });

    return () => {
      if (liveTurnTimerRef.current !== null) {
        window.clearTimeout(liveTurnTimerRef.current);
        liveTurnTimerRef.current = null;
      }
      if (toastTimer !== null) window.clearTimeout(toastTimer);
      offStatus?.();
      offIdle?.();
      offLiveEv?.();
      offSawerStatus?.();
      offSawerDonation?.();
      offVcamStatus?.();
    };
  }, [sendPromptToNika, scheduleLiveTurn]);

  useEffect(() => {
    if (
      !isGenerating &&
      !isSpeaking &&
      pendingTtsCountRef.current === 0 &&
      (liveConnectedRef.current || saweriaQueueRef.current > 0)
    ) {
      scheduleLiveTurn(120);
    }
  }, [isGenerating, isSpeaking, scheduleLiveTurn]);

  const audioPipelineRef = useRef<AudioPipeline | null>(null);
  if (!audioPipelineRef.current) {
    audioPipelineRef.current = new AudioPipeline({
      onVadChange: (active) => {
        setVadActive(active);
        if (!active) {
          setPartialTranscript("");
        }
      },
      onPartialTranscript: (ev) => setPartialTranscript(ev.text),
      onFinalTranscript: (ev) => {
        setPartialTranscript("");
        if (ev.speaker?.label) setLastSpeaker(ev.speaker.label);
        if (ev.voiceEmotion?.emotion) setLastVoiceEmotion(ev.voiceEmotion.emotion);
        void sendPromptToNika(ev.text, {
          isVoiceInput: true,
          confidence: ev.confidence,
          voiceEmotion: ev.voiceEmotion?.emotion,
          speakerLabel: ev.speaker?.label
        });
      },
      onInterrupt: () => {
        activeRequestIdRef.current = null;
        ttsAbortRef.current?.abort();
        ttsAbortRef.current = null;
        void window.nikaAPI.abortChat();
        setIsGenerating(false);
        setEmotion("neutral");
      },
      onSpeakingChange: (speaking) => setIsSpeaking(speaking),
      onSocketStatus: (connected) => {
        setWsConnected(connected);
        setVoiceStatus((prev) => ({ ...prev, connected }));
      },
      onMicStatus: (active, error) => {
        setMicActive(active);
        setMicError(error ?? null);
      }
    });
  }

  const refreshRouterAndModels = useCallback(async () => {
    const ok = await window.nikaAPI.checkRouterHealth();
    setRouterOnline(ok);
    if (ok) {
      const discovered = await window.nikaAPI.listModels().catch(() => []);
      setModels(discovered);
      return { online: true, models: discovered };
    }
    return { online: false, models: [] as AIModelInfo[] };
  }, []);

  useEffect(() => {
    let mounted = true;
    const init = async () => {
      if (!window.nikaAPI) return;
      const cfg = await window.nikaAPI.getSettings();
      if (!mounted) return;
      setSettings(cfg);

      const memSnap = await window.nikaAPI.getMemorySnapshot().catch(() => null);
      if (mounted && memSnap) setMind(memSnap.mind);

      const ok = await window.nikaAPI.checkRouterHealth();
      if (mounted) setRouterOnline(ok);
      if (ok) {
        const discovered = await window.nikaAPI.listModels().catch(() => []);
        if (mounted) setModels(discovered);
      }

      const vHealth = await window.nikaAPI.checkVoiceHealth();
      if (mounted) setVoiceStatus(vHealth);

      await audioPipelineRef.current?.start(cfg.voice).catch((err) => {
        console.warn("Microphone or voice sidecar not ready yet:", err);
      });
    };
    void init();

    let pollTimer: number | null = null;
    const pollHealth = async () => {
      if (!mounted || !window.nikaAPI) return;
      const [rOk, vHealth] = await Promise.all([
        window.nikaAPI.checkRouterHealth(),
        window.nikaAPI.checkVoiceHealth()
      ]);
      if (!mounted) return;
      setRouterOnline(rOk);
      setVoiceStatus(vHealth);
      if (vHealth.vadReady && vHealth.sttReady && !audioPipelineRef.current?.isSocketOpen()) {
        const currentSettings = await window.nikaAPI.getSettings();
        void audioPipelineRef.current?.ensureActive(currentSettings.voice).catch(() => {});
      }
      if (rOk && modelsCountRef.current === 0) {
        const discovered = await window.nikaAPI.listModels().catch(() => []);
        if (mounted && discovered.length > 0) {
          setModels(discovered);
        }
      }
      if (mounted) {
        pollTimer = window.setTimeout(() => void pollHealth(), 15000);
      }
    };
    pollTimer = window.setTimeout(() => void pollHealth(), 5000);

    const unsubStream = window.nikaAPI
      ? window.nikaAPI.onChatStream((ev) => {
          if (ev.requestId !== activeRequestIdRef.current) return;
          if (ev.type === "token") {
            setStreamingText((prev) => prev + ev.delta);
          } else if (ev.type === "transcript_corrected") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === ev.requestId ? { ...m, content: ev.correctedText } : m
              )
            );
          } else if (ev.type === "emotion") {
            setEmotion(ev.emotion);
          } else if (ev.type === "mind") {
            setMind(ev.mind);
          } else if (ev.type === "gesture") {
            setGestureSignal({
              type: ev.gesture as AvatarGestureType,
              seq: Date.now()
            });
          } else if (ev.type === "plan") {
            setActivePlan(ev.plan);
          } else if (ev.type === "tool") {
            setActiveTool(ev.tool.status === "running" ? ev.tool.name : null);
          } else if (ev.type === "sentence") {
            enqueueSentenceTTS(ev.sentence);
          } else if (ev.type === "audio") {
            const spokenSub = (ev.text ?? "").replace(/\[[^\]]+\]/g, " ").replace(/\s+/g, " ").trim();
            const chunkReqId = ev.requestId;
            pendingTtsCountRef.current += 1;
            ttsQueueRef.current = ttsQueueRef.current
              .then(async () => {
                if (spokenSub) {
                  const estMs = Math.max(1400, spokenSub.split(/\s+/).length * 360);
                  setSubtitleText(spokenSub);
                  setSubtitleDurationMs(estMs);
                  if (geminiSubTurnRef.current !== chunkReqId) {
                    geminiSubTurnRef.current = chunkReqId;
                    setSubtitleStartedAt(Date.now());
                  }
                }
                await audioPipelineRef.current?.enqueueWavBase64(ev.audioBase64);
              })
              .catch((err) => console.error("Gemini Live audio error:", err))
              .finally(() => {
                pendingTtsCountRef.current = Math.max(0, pendingTtsCountRef.current - 1);
                if (pendingTtsCountRef.current === 0) {
                  liveCooldownUntilRef.current = Date.now() + 120;
                  if (liveConnectedRef.current) {
                    scheduleLiveTurnRef.current?.(120);
                  }
                }
              });
          } else if (ev.type === "done") {
            if (geminiSubTurnRef.current === ev.requestId) {
              const finalSub = (ev.message?.content ?? "")
                .replace(/\[[^\]]+\]/g, " ")
                .replace(/\s+/g, " ")
                .trim();
              if (finalSub && finalSub !== "...") {
                setSubtitleText(finalSub);
                setSubtitleDurationMs(Math.max(1400, finalSub.split(/\s+/).length * 360));
              }
            }
            setIsGenerating(false);
            setActiveTool(null);
            setStreamingText("");
            setMessages((prev) => [...prev, ev.message]);
          }
        })
      : () => {};

    return () => {
      mounted = false;
      if (pollTimer !== null) clearTimeout(pollTimer);
      unsubStream();
      audioPipelineRef.current?.dispose();
      visionPipelineRef.current?.dispose();
    };
  }, [enqueueSentenceTTS]);

  useEffect(() => {
    if (!booting || !window.nikaAPI?.checkSystemReadiness) return;
    let active = true;
    const skipTimer = window.setTimeout(() => {
      if (active) setAllowBootSkip(true);
    }, 6500);

    const check = async () => {
      if (!active || !window.nikaAPI?.checkSystemReadiness) return;
      const status = await window.nikaAPI.checkSystemReadiness().catch(() => null);
      if (!active || !status) return;
      setReadiness(status);
      const allReady =
        status.configReady &&
        status.memoryReady &&
        status.toolsCount > 0 &&
        status.voice.vadReady &&
        status.voice.sttReady &&
        status.voice.ttsReady &&
        status.routerOnline;
      if (allReady) {
        window.setTimeout(() => {
          if (active) setBooting(false);
        }, 350);
        return;
      }
      window.setTimeout(() => void check(), 900);
    };

    void check();
    return () => {
      active = false;
      clearTimeout(skipTimer);
    };
  }, [booting]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamingText]);

  useEffect(() => {
    if (emotion === "neutral" || isGenerating || isSpeaking) return;
    const timer = window.setTimeout(() => {
      setEmotion("neutral");
    }, 1800);
    return () => clearTimeout(timer);
  }, [emotion, isGenerating, isSpeaking]);

  const avatarState: AvatarActivityState = useMemo(() => {
    if (isSpeaking) return emotion === "laugh" ? "laughing" : "talking";
    if (isGenerating) return "thinking";
    if (vadActive) return "listening";
    return "idle";
  }, [isSpeaking, isGenerating, vadActive, emotion]);

  useEffect(() => {
    if (isSpeaking || isGenerating || !subtitleText) return;
    const timer = window.setTimeout(() => setSubtitleText(""), 2800);
    return () => window.clearTimeout(timer);
  }, [isSpeaking, isGenerating, subtitleText]);

  useEffect(() => {
    if (!liveSpotlight) return;
    const timer = window.setTimeout(() => setLiveSpotlight(null), 5500);
    return () => window.clearTimeout(timer);
  }, [liveSpotlight]);

  useEffect(() => {
    if (!transformSignal || (transformSignal.type === "none" && (!transformSignal.prop || transformSignal.prop === "none"))) {
      return;
    }
    const timer = window.setTimeout(() => setTransformSignal(null), 18_000);
    return () => window.clearTimeout(timer);
  }, [transformSignal]);

  useEffect(() => {
    if (!giftMiniGame) return;
    const wait = Math.max(200, giftMiniGame.expiresAt - Date.now());
    const timer = window.setTimeout(() => setGiftMiniGame(null), wait);
    return () => window.clearTimeout(timer);
  }, [giftMiniGame]);

  useEffect(() => {
    window.nikaAPI?.publishOverlayState?.({
      avatarState,
      emotion,
      mood: mind.mood,
      affection: mind.affection,
      happiness: mind.happiness,
      energy: mind.energy,
      trust: mind.trust,
      activeTool,
      cameraActive,
      gestureSignal,
      transformSignal,
      liveStatus: liveHudStatus,
      saweriaToast,
      saweriaLeaderboard,
      subtitleText,
      subtitleStartedAt,
      subtitleDurationMs,
      liveSpotlight,
      mvpUser,
      sfxEvent,
      liveSubMode,
      pkOpponent,
      liveChatFeed,
      giftMiniGame,
      mouthVolume: isSpeaking ? audioPipelineRef.current?.getMouthMetrics().volume ?? 0 : 0,
      mouthMetrics: isSpeaking
        ? audioPipelineRef.current?.getMouthMetrics()
        : { volume: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }
    });
  }, [
    avatarState,
    emotion,
    mind,
    activeTool,
    cameraActive,
    gestureSignal,
    transformSignal,
    liveHudStatus,
    saweriaToast,
    saweriaLeaderboard,
    subtitleText,
    subtitleStartedAt,
    subtitleDurationMs,
    liveSpotlight,
    mvpUser,
    sfxEvent,
    liveSubMode,
    pkOpponent,
    liveChatFeed,
    giftMiniGame,
    isSpeaking
  ]);

  useEffect(() => {
    if (!isSpeaking) return;
    const timer = window.setInterval(() => {
      const m = audioPipelineRef.current?.getMouthMetrics();
      window.nikaAPI?.publishOverlayState?.({
        mouthVolume: m?.volume ?? 0,
        mouthMetrics: m ?? { volume: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }
      });
    }, 50);
    return () => window.clearInterval(timer);
  }, [isSpeaking]);

  useEffect(() => {
    const offFrame = window.nikaAPI?.onNativeCameraFrame?.((b64) => {
      if (nativeCameraActiveRef.current && nativeCameraImgRef.current) {
        nativeCameraImgRef.current.src = `data:image/jpeg;base64,${b64}`;
      }
    });
    const offErr = window.nikaAPI?.onNativeCameraError?.((reason) => {
      nativeCameraActiveRef.current = false;
      setNativeCameraActive(false);
      setCameraActive(false);
      setCameraError(reason);
    });
    return () => {
      offFrame?.();
      offErr?.();
    };
  }, []);

  const startNativeCameraFallback = async (): Promise<boolean> => {
    if (!window.nikaAPI?.startNativeCamera) return false;
    try {
      let deviceName: string | undefined;
      const targetId = settingsRef.current?.ui.cameraDeviceId;
      if (targetId && targetId !== "default" && navigator.mediaDevices?.enumerateDevices) {
        const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        deviceName = devs.find((d) => d.kind === "videoinput" && d.deviceId === targetId)?.label || undefined;
      }
      nativeCameraActiveRef.current = true;
      setNativeCameraActive(true);
      await window.nikaAPI.startNativeCamera({
        deviceName,
        resolution: settingsRef.current?.ui.cameraResolution ?? "1280x720"
      });
      setCameraActive(true);
      setCameraError(null);
      return true;
    } catch (err) {
      nativeCameraActiveRef.current = false;
      setNativeCameraActive(false);
      const msg = err instanceof Error ? err.message : String(err);
      setCameraActive(false);
      setCameraError(msg);
      return false;
    }
  };

  const toggleCamera = async () => {
    if (cameraBusyRef.current) return;
    cameraBusyRef.current = true;
    try {
      if (cameraActive) {
        visionPipelineRef.current?.stopCamera();
        cameraStreamRef.current = null;
        if (nativeCameraActiveRef.current) {
          nativeCameraActiveRef.current = false;
          setNativeCameraActive(false);
          await window.nikaAPI?.stopNativeCamera?.();
        }
        setCameraActive(false);
        setCameraError(null);
        await window.nikaAPI?.setLiveVision?.({ camera: false });
        return;
      }
      setCameraError(null);
      const backend = settingsRef.current?.ui.cameraBackend ?? "ffmpeg-dshow";
      if (backend === "ffmpeg-dshow" && Boolean(window.nikaAPI?.startNativeCamera)) {
        await startNativeCameraFallback();
        return;
      }
      if (!visionPipelineRef.current) {
        visionPipelineRef.current = new VisionPipeline();
      }
      const startedAt = Date.now();
      try {
        const stream = await visionPipelineRef.current.startCamera({
          deviceId: settingsRef.current?.ui.cameraDeviceId,
          resolution: settingsRef.current?.ui.cameraResolution ?? "1280x720",
          onFrame: (b64) => {
            void window.nikaAPI?.updateCameraFrame?.(b64);
          },
          onStreamReady: (restartedStream) => {
            cameraStreamRef.current = restartedStream;
            setCameraActive(true);
            setCameraError(null);
            window.setTimeout(() => {
              if (cameraPreviewRef.current && cameraStreamRef.current) {
                cameraPreviewRef.current.srcObject = cameraStreamRef.current;
                void cameraPreviewRef.current.play().catch(() => {});
              }
            }, 60);
          },
          onTrackEnded: (reason) => {
            cameraStreamRef.current = null;
            // If Chromium's getUserMedia dropped the webcam shortly after start, switch to ffmpeg DirectShow
            if (
              backend === "auto" &&
              Date.now() - startedAt < 5000 &&
              Boolean(window.nikaAPI?.startNativeCamera)
            ) {
              void startNativeCameraFallback();
              return;
            }
            setCameraActive(false);
            setCameraError(reason);
            void window.nikaAPI?.setLiveVision?.({ camera: false });
          }
        });
        cameraStreamRef.current = stream;
        setCameraActive(true);
        await window.nikaAPI?.setLiveVision?.({ camera: true });
        window.setTimeout(() => {
          if (cameraPreviewRef.current && cameraStreamRef.current) {
            cameraPreviewRef.current.srcObject = cameraStreamRef.current;
            void cameraPreviewRef.current.play().catch(() => {});
          }
        }, 60);
      } catch (err) {
        // Fallback immediately to ffmpeg DirectShow when Electron getUserMedia fails
        const ok = backend === "auto" ? await startNativeCameraFallback() : false;
        if (!ok) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("Camera error:", err);
          setCameraActive(false);
          setCameraError(msg);
        }
      }
    } finally {
      cameraBusyRef.current = false;
    }
  };

  const toggleLiveScreen = async () => {
    const next = !liveScreenActive;
    setLiveScreenActive(next);
    await window.nikaAPI?.setLiveVision?.({ screen: next });
  };

  const handleModelSwitch = async (modelId: string) => {
    if (!settings) return;
    const updated = await window.nikaAPI.updateSettings({
      ai: { ...settings.ai, model: modelId }
    });
    setSettings(updated);
  };

  const handleModeSwitch = async (mode: ListeningMode) => {
    if (!settings) return;
    const updated = await window.nikaAPI.updateSettings({
      voice: { ...settings.voice, listeningMode: mode }
    });
    setSettings(updated);
    audioPipelineRef.current?.updateConfig(updated.voice);
    if (mode !== "muted") {
      await audioPipelineRef.current?.ensureActive(updated.voice).catch(() => {});
    }
  };

  const handleInterrupt = async () => {
    activeRequestIdRef.current = null;
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    audioPipelineRef.current?.stopPlayback();
    await window.nikaAPI.abortChat();
    setIsGenerating(false);
    setEmotion("neutral");
  };

  const handlePickAvatar = async () => {
    const picked = await window.nikaAPI.pickAvatarFile();
    if (picked) {
      setAvatarBase64(picked.base64);
    }
  };

  const handleSaveSettings = async (updated: AppSettings) => {
    const saved = await window.nikaAPI.updateSettings(updated);
    setSettings(saved);
    audioPipelineRef.current?.updateConfig(saved.voice);
    if (saved.voice.inputDeviceId !== settings?.voice.inputDeviceId) {
      await audioPipelineRef.current?.restartMicrophone(saved.voice.inputDeviceId);
    }
    await refreshRouterAndModels();
  };

  const handleTestAndLoadModels = async (aiConfig: AppSettings["ai"]) => {
    if (!settings) {
      return { online: false, models: [], error: "Settings not loaded" };
    }
    const saved = await window.nikaAPI.updateSettings({ ai: aiConfig });
    setSettings(saved);
    try {
      const ok = await window.nikaAPI.checkRouterHealth();
      setRouterOnline(ok);
      if (!ok) {
        return { online: false, models: [], error: `Cannot reach ${aiConfig.baseUrl}/models (check 9Router & API key)` };
      }
      const discovered = await window.nikaAPI.listModels();
      setModels(discovered);
      return { online: true, models: discovered };
    } catch (err) {
      return {
        online: false,
        models: [],
        error: err instanceof Error ? err.message : String(err)
      };
    }
  };

  return (
    <div className={`nika-shell${petMode ? " pet-mode" : ""}${petChatOpen ? " pet-chat-open" : ""}`}>
      <header className="nika-topbar">
        <div className="nika-brand">
          <span className="nika-logo-dot" />
          <span>NIKA</span>
          <span className="nika-brand-sub">Autonomous AI Companion</span>
        </div>

        <div className="nika-topbar-actions">
          <span className="nika-pill">
            <span className={`nika-status-dot ${routerOnline ? "ok" : "warn"}`} />
            9Router {routerOnline ? "Online" : "Offline"}
          </span>

          <span className="nika-pill">
            <span
              className={`nika-status-dot ${
                voiceStatus.sttReady && voiceStatus.vadReady && wsConnected ? "ok" : "pulse"
              }`}
            />
            {voiceStatus.sttReady && voiceStatus.vadReady
              ? wsConnected
                ? voiceStatus.activeTtsEngines.join("/") || "Voice Ready"
                : "Connecting..."
              : "Voice Booting..."}
          </span>

          <select
            className="nika-select"
            value={settings?.ai.model ?? "auto"}
            onChange={(e) => void handleModelSwitch(e.target.value)}
            title="Switch 9Router Model Live"
          >
            <option value="auto">Model: Auto</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>

          <button className="nika-btn" onClick={() => void handlePickAvatar()}>
            <Upload size={14} /> Load VRM/GLB
          </button>

          <button
            className={`nika-btn ${settings?.ui.alwaysOnTop ? "active" : ""}`}
            onClick={async () => {
              const next = await window.nikaAPI.toggleAlwaysOnTop();
              if (settings) {
                setSettings({ ...settings, ui: { ...settings.ui, alwaysOnTop: next } });
              }
            }}
            title="Toggle Always on Top"
          >
            <Pin size={14} />
          </button>

          <button
            className="nika-btn"
            onClick={async () => {
              if (window.nikaAPI) {
                const latest = await window.nikaAPI.getSettings();
                setSettings(latest);
              } else if (!settings) {
                setSettings({
                  ai: {
                    baseUrl: "http://127.0.0.1:20128/v1",
                    apiKey: "9router-local-key",
                    model: "auto",
                    temperature: 0.7,
                    maxTokens: 1024,
                    reasoningEffort: "medium",
                    systemPrompt: ""
                  },
                  persona: getDefaultPersonaConfig(),
                  voice: {
                    host: "127.0.0.1",
                    port: 20135,
                    sttEngine: "faster-whisper",
                    sttModel: "sherpa-zipformer-id-en",
                    sttLanguage: "id",
                    ttsEngine: "auto",
                    ttsVoiceId: "id_ID-news_tts-medium",
                    ttsVoiceEn: "af_heart",
                    ttsSpeed: 1,
                    sentencePauseMs: 480,
                    breathAudioEnabled: true,
                    breathVolume: 0.1,
                    bargeInEnabled: true,
                    ownerOnlyMode: false,
                    vadThreshold: 0.45,
                    vadMinSilenceMs: 420,
                    listeningMode: "auto",
                    wakeWord: "nika",
                    inputDeviceId: "default",
                    outputDeviceId: "default"
                  },
                  ui: { alwaysOnTop: false, avatarPath: "", language: "id" }
                });
              }
              setShowSettings(true);
            }}
          >
            <Settings size={14} /> Settings
          </button>
        </div>

        <div className="pet-window-controls">
          <button
            className="nika-btn pet-chat-toggle"
            onClick={() => setPetChatOpen((open) => !open)}
            title={petChatOpen ? "Hide conversation" : "Chat with NIKA"}
            aria-label={petChatOpen ? "Hide conversation" : "Chat with NIKA"}
          >
            <MessageCircle size={15} />
          </button>
          <button
            className="nika-btn pet-mode-toggle"
            onClick={async () => {
              const next = !petMode;
              await window.nikaAPI.setPetMode(next);
              setPetMode(next);
              if (!next) setPetChatOpen(false);
            }}
            title={petMode ? "Return to full NIKA window" : "Switch to Desktop Pet"}
            aria-label={petMode ? "Return to full NIKA window" : "Switch to Desktop Pet"}
          >
            {petMode ? <Minimize2 size={15} /> : <Shrink size={15} />}
          </button>
          <button
            className="nika-btn pet-hide-button"
            onClick={() => void window.nikaAPI.hideWindow()}
            title="Hide NIKA to the system tray"
            aria-label="Hide NIKA to the system tray"
          >
            <X size={15} />
          </button>
        </div>
      </header>

      <main className="nika-main">
        <section className="nika-stage">
          <div className="nika-hud-top-left">
            <span className="nika-pill cyan">
              <span
                className={`nika-hud-dot ${
                  avatarState === "talking"
                    ? "talking"
                    : avatarState === "thinking"
                      ? "thinking"
                      : avatarState === "listening"
                        ? "listening"
                        : "idle"
                }`}
              />
              {avatarState === "talking"
                ? "SPEAKING"
                : avatarState === "thinking"
                  ? "THINKING"
                  : avatarState === "listening"
                    ? "LISTENING"
                    : "STANDBY"}
            </span>

            {!cleanStreamHud && (
              <>
                <span
                  className="nika-pill"
                  style={{
                    borderColor:
                      emotion === "happy" || emotion === "excited" || emotion === "laugh"
                        ? "rgba(250, 204, 21, 0.45)"
                        : emotion === "love" || emotion === "shy"
                          ? "rgba(244, 114, 182, 0.5)"
                          : emotion === "angry"
                            ? "rgba(248, 113, 113, 0.5)"
                            : emotion === "sad"
                              ? "rgba(96, 165, 250, 0.5)"
                              : "rgba(167, 139, 250, 0.35)"
                  }}
                >
                  {emotion === "happy"
                    ? "😊"
                    : emotion === "excited"
                      ? "✨"
                      : emotion === "laugh"
                        ? "😄"
                        : emotion === "love"
                          ? "💖"
                          : emotion === "thinking"
                            ? "🤔"
                            : emotion === "surprised"
                              ? "😮"
                              : emotion === "sad"
                                ? "🥺"
                                : emotion === "angry"
                                  ? "😤"
                                  : emotion === "shy"
                                    ? "😳"
                                    : emotion === "smug"
                                      ? "😏"
                                      : emotion === "sleepy"
                                        ? "😴"
                                        : emotion === "confused"
                                          ? "😵"
                                          : "🟣"}{" "}
                  {emotion}
                </span>

                <span
                  className="nika-pill"
                  title={`Mood: ${mind.mood} | Happiness ${mind.happiness}% | Energy ${mind.energy}% | Trust ${mind.trust}%`}
                >
                  <span>{mind.mood}</span>
                  <span className="nika-affection-track">
                    <span
                      className="nika-affection-fill"
                      style={{ width: `${Math.max(0, Math.min(100, mind.affection))}%` }}
                    />
                  </span>
                  <span>❤️ {mind.affection}%</span>
                </span>
              </>
            )}

            {liveHudStatus.connected && (
              <span className="nika-pill live">
                <span className="nika-hud-dot live" />
                LIVE {liveHudStatus.username ? `@${liveHudStatus.username}` : ""} · 👥{" "}
                {liveHudStatus.viewerCount}
              </span>
            )}

            {!cleanStreamHud && !liveHudStatus.connected && (
              <button
                type="button"
                className="nika-pill bio"
                title="Web, Kontak & Saweran: https://zythera.web.id (Klik untuk salin)"
                onClick={() => void navigator.clipboard?.writeText("https://zythera.web.id")}
              >
                🔗 zythera.web.id
              </button>
            )}

            {!cleanStreamHud && lastSpeaker && (
              <span className="nika-pill">
                {lastSpeaker}
                {lastVoiceEmotion && lastVoiceEmotion !== "neutral"
                  ? ` · ${lastVoiceEmotion}`
                  : ""}
              </span>
            )}
            {!cleanStreamHud && activePlan && (
              <span className="nika-pill" title={activePlan.goal}>
                Plan: {activePlan.doneCount}/{activePlan.totalCount}
              </span>
            )}
            {!cleanStreamHud && activeTool && (
              <span className="nika-pill cyan">Agent: {activeTool}</span>
            )}

            <button
              type="button"
              className="nika-hud-toggle"
              style={{ width: "auto", padding: "0 8px", fontSize: 11, fontWeight: 700 }}
              title={avatarStyle === "wireframe" ? "Ganti ke Avatar 2D" : "Ganti ke Avatar 3D"}
              onClick={() =>
                setAvatarStyle((prev) => {
                  const next = prev === "wireframe" ? "anime" : "wireframe";
                  localStorage.setItem("nika_app_avatar_style", next);
                  return next;
                })
              }
            >
              {avatarStyle === "wireframe" ? "3D" : "2D"}
            </button>
            {avatarStyle === "wireframe" && (
              <button
                type="button"
                className="nika-hud-toggle"
                style={{ width: "auto", padding: "0 8px", fontSize: 11, fontWeight: 700 }}
                title={avatarGender === "male" ? "Ganti ke Avatar Cewek (Nika)" : "Ganti ke Avatar Cowok"}
                onClick={() =>
                  setAvatarGender((prev) => {
                    const next = prev === "male" ? "female" : "male";
                    localStorage.setItem("nika_app_avatar_gender", next);
                    return next;
                  })
                }
              >
                {avatarGender === "male" ? "♂" : "♀"}
              </button>
            )}
            <button
              type="button"
              className="nika-hud-toggle"
              title={cleanStreamHud ? "Tampilkan semua status HUD" : "Mode Clean Stream (HUD Minimal)"}
              onClick={() => setCleanStreamHud((v) => !v)}
            >
              {cleanStreamHud ? "◉" : "◎"}
            </button>
          </div>

          {saweriaToast && (
            <div className="nika-saweria-toast">
              <div style={{ fontSize: 12, fontWeight: 700, color: "#fde68a" }}>
                💖 {liveHudStatus.connected ? "Apresiasi" : "SAWERIA"} · {saweriaToast.donator} ·{" "}
                {saweriaToast.formattedAmount}
              </div>
              {saweriaToast.message && (
                <div style={{ fontSize: 12.5, marginTop: 3, color: "#ffffff" }}>
                  “{saweriaToast.message}”
                </div>
              )}
            </div>
          )}

          {saweriaLeaderboard.length > 0 && !petMode && (
            <div className="nika-saweria-board">
              <div style={{ fontWeight: 700, color: "#fde68a", marginBottom: 5 }}>
                🏆 {liveHudStatus.connected ? "Top Support" : "Top Sawer"}
              </div>
              <div style={{ display: "grid", gap: 4 }}>
                {saweriaLeaderboard.slice(0, 3).map((entry, idx) => (
                  <div
                    key={entry.donator}
                    style={{ display: "flex", justifyContent: "space-between", gap: 6 }}
                  >
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {idx === 0 ? "🥇" : idx === 1 ? "🥈" : "🥉"} {entry.donator}
                    </span>
                    <span style={{ color: "#fcd34d", fontWeight: 600, flexShrink: 0 }}>
                      {entry.formattedTotal}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {audioPipelineRef.current && (
            <AvatarScene
              avatarBase64={avatarBase64}
              avatarState={avatarState}
              emotion={emotion}
              mood={mind.mood}
              gestureSignal={gestureSignal}
              transformSignal={transformSignal}
              activeTool={activeTool}
              cameraActive={cameraActive}
              petMode={petMode}
              virtualCamActive={virtualCamActive}
              subtitleText={subtitleText}
              subtitleStartedAt={subtitleStartedAt}
              subtitleDurationMs={subtitleDurationMs}
              liveSpotlight={liveSpotlight}
              mvpUser={mvpUser}
              avatarStyle={avatarStyle}
              avatarGender={avatarGender}
              audioPipeline={audioPipelineRef.current}
            />
          )}

          {partialTranscript && (
            <div className="nika-transcript-float">🎙️ {partialTranscript}</div>
          )}

          <div className="nika-voice-dock">
            <select
              className="nika-select"
              value={settings?.voice.listeningMode ?? "auto"}
              onChange={(e) => void handleModeSwitch(e.target.value as ListeningMode)}
            >
              <option value="auto">Auto Listening (VAD)</option>
              <option value="wake-word">Wake Word ({settings?.voice.wakeWord})</option>
              <option value="push-to-talk">Push-to-Talk</option>
              <option value="muted">Mic Muted</option>
            </select>

            {settings?.voice.listeningMode === "push-to-talk" ? (
              <button
                className={`nika-btn ${pttActive ? "active" : ""}`}
                onMouseDown={() => {
                  setPttActive(true);
                  audioPipelineRef.current?.setPushToTalk(true);
                  if (settings) {
                    void audioPipelineRef.current?.ensureActive(settings.voice).catch(() => {});
                  }
                }}
                onMouseUp={() => {
                  setPttActive(false);
                  audioPipelineRef.current?.setPushToTalk(false);
                }}
                onMouseLeave={() => {
                  setPttActive(false);
                  audioPipelineRef.current?.setPushToTalk(false);
                }}
              >
                <Mic size={14} /> Hold to Talk
              </button>
            ) : (
              <button
                className={`nika-btn ${
                  settings?.voice.listeningMode === "muted" || micError ? "danger" : "active"
                }`}
                title={micError ?? undefined}
                onClick={() => {
                  if (micError && settings) {
                    void audioPipelineRef.current?.ensureActive(settings.voice).catch(() => {});
                    return;
                  }
                  void handleModeSwitch(
                    settings?.voice.listeningMode === "muted" ? "auto" : "muted"
                  );
                }}
              >
                {settings?.voice.listeningMode === "muted" ? (
                  <>
                    <MicOff size={14} /> Muted
                  </>
                ) : micError ? (
                  <>
                    <MicOff size={14} /> Mic Error (Retry)
                  </>
                ) : (
                  <>
                    <Mic size={14} /> {vadActive ? "Listening..." : micActive ? "Mic Active" : "Mic Starting..."}
                  </>
                )}
              </button>
            )}

            {(isSpeaking || isGenerating) && (
              <button className="nika-btn danger" onClick={() => void handleInterrupt()}>
                <Square size={14} /> Stop / Interrupt
              </button>
            )}

            <button
              className={`nika-btn ${cameraError ? "danger" : cameraActive ? "active" : ""}`}
              onClick={() => void toggleCamera()}
              title={cameraError || "Aktifkan/Matikan Kamera (Live Vision)"}
            >
              {cameraActive ? <Camera size={14} /> : <CameraOff size={14} />}
              {cameraError ? "Cam Error" : cameraActive ? "Cam On" : "Cam"}
            </button>

            <button
              className={`nika-btn ${liveScreenActive ? "active" : ""}`}
              onClick={() => void toggleLiveScreen()}
              title="Pantau Layar Secara Real-Time"
            >
              <Monitor size={14} />
              {liveScreenActive ? "Screen Live" : "Screen"}
            </button>

            <button
              className={`nika-btn ${showStageDemo ? "active" : ""}`}
              onClick={() => setShowStageDemo((v) => !v)}
              title="Panel Demo Ekspresi, Pose & Gift Langsung di Layar"
            >
              <Sparkles size={14} />
              Demo
            </button>
          </div>

          {showStageDemo && (
            <div
              style={{
                position: "absolute",
                top: 14,
                right: 14,
                width: 240,
                maxHeight: "74%",
                overflowY: "auto",
                background: "rgba(15, 10, 28, 0.84)",
                backdropFilter: "blur(10px)",
                border: "1px solid rgba(168, 85, 247, 0.45)",
                borderRadius: 12,
                padding: 10,
                zIndex: 24,
                display: "flex",
                flexDirection: "column",
                gap: 8,
                boxShadow: "0 10px 28px rgba(0,0,0,0.5)"
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: "#e9d5ff" }}>
                  Stage Demo (Live)
                </span>
                <button
                  type="button"
                  className="nika-btn"
                  style={{ fontSize: 10.5, padding: "2px 7px" }}
                  onClick={() => {
                    setEmotion("neutral");
                    setGestureSignal({ type: "none", seq: Date.now() });
                  }}
                >
                  Reset
                </button>
              </div>
              <div style={{ fontSize: 10.5, color: "#94a3b8" }}>Mode Live (PK / Co-Host):</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
                {(
                  [
                    ["solo", "Solo"],
                    ["pk", "⚔️ PK"],
                    ["cohost", "🎙️ Co-Host"]
                  ] as Array<["solo" | "pk" | "cohost", string]>
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    className={`nika-btn ${liveSubMode === m ? "active" : ""}`}
                    style={{
                      fontSize: 10.5,
                      padding: "3px 7px",
                      borderColor:
                        liveSubMode === m ? (m === "pk" ? "#fb7185" : m === "cohost" ? "#38bdf8" : "#a855f7") : undefined
                    }}
                    onClick={() => setLiveSubMode(m)}
                  >
                    {label}
                  </button>
                ))}
                {liveSubMode !== "solo" && (
                  <input
                    type="text"
                    className="nika-input"
                    placeholder={liveSubMode === "pk" ? "Nama lawan PK" : "Nama co-host"}
                    value={pkOpponent}
                    onChange={(e) => setPkOpponent(e.target.value)}
                    style={{ fontSize: 10.5, padding: "3px 6px", maxWidth: 120 }}
                  />
                )}
              </div>
              {liveSubMode === "pk" && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                  <button
                    type="button"
                    className="nika-btn"
                    style={{ fontSize: 10.5, padding: "3px 7px", borderColor: "#f59e0b" }}
                    onClick={() => {
                      setEmotion("excited");
                      setGestureSignal({ type: "cheer", seq: Date.now() });
                      playMemeSfx("telolet");
                      setSfxEvent({ kind: "telolet", seq: Date.now() });
                      void sendPromptToNika(
                        `[PK BATTLE] Ajak penonton gas tap-tap layar dan kirim gift sekarang biar kita menang PK${pkOpponent ? ` lawan ${pkOpponent}` : ""}!`,
                        { isLiveTurn: true }
                      );
                    }}
                  >
                    🔥 Hype PK
                  </button>
                  <button
                    type="button"
                    className="nika-btn"
                    style={{ fontSize: 10.5, padding: "3px 7px", borderColor: "#22c55e" }}
                    onClick={() => {
                      setEmotion("laugh");
                      setGestureSignal({ type: "celebrate", seq: Date.now() });
                      setTransformSignal({ type: "rainbow_party", prop: "crown", seq: Date.now(), label: "MENANG PK!" });
                      playMemeSfx("jedag_jedug");
                      setSfxEvent({ kind: "jedag_jedug", seq: Date.now() });
                      void sendPromptToNika(
                        `[MENANG PK] Kita barusan menang PK${pkOpponent ? ` lawan ${pkOpponent}` : ""}! Rayakan heboh, ucapin makasih buat semua penonton & tim yang udah bantu!`,
                        { isLiveTurn: true }
                      );
                    }}
                  >
                    🏆 Menang PK
                  </button>
                  <button
                    type="button"
                    className="nika-btn"
                    style={{ fontSize: 10.5, padding: "3px 7px", borderColor: "#fb7185" }}
                    onClick={() => {
                      setEmotion("sad");
                      setGestureSignal({ type: "dramatic_gasp", seq: Date.now() });
                      playMemeSfx("sad_trombone");
                      setSfxEvent({ kind: "sad_trombone", seq: Date.now() });
                      void sendPromptToNika(
                        `[KALAH PK] Yah kita baru kalah PK${pkOpponent ? ` lawan ${pkOpponent}` : ""}! Reaksi dramatis lucu, jangan marah, ajak penonton balas dendam di ronde berikutnya!`,
                        { isLiveTurn: true }
                      );
                    }}
                  >
                    😭 Kalah PK
                  </button>
                </div>
              )}
              <div style={{ fontSize: 10.5, color: "#94a3b8" }}>Gift / Transform / Troll Trigger:</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {[
                  { label: "Rose", giftName: "Rose" },
                  { label: "Galaxy", giftName: "Galaxy" },
                  { label: "Crown", giftName: "Crown" },
                  { label: "Ice", giftName: "Ice" },
                  { label: "Devil", giftName: "Devil" },
                  { label: "Bonk Troll", giftName: "Bonk" },
                  { label: "Shock", giftName: "Zap" },
                  { label: "Party", giftName: "Party" }
                ].map((g) => (
                  <button
                    key={g.label}
                    type="button"
                    className="nika-btn active"
                    style={{ fontSize: 10.5, padding: "3px 7px" }}
                    onClick={() => {
                      const r = resolveGiftReaction(g.giftName, 1, 100, avatarGender === "male");
                      setEmotion(r.emotion);
                      setGestureSignal({ type: r.gesture, seq: Date.now() });
                      if (r.transform !== "none" || r.prop !== "none") {
                        setTransformSignal({
                          type: r.transform,
                          prop: r.prop,
                          seq: Date.now(),
                          label: r.label
                        });
                      }
                      const sfxKind = resolveMemeSfxForGift(r.gesture, r.transform);
                      playMemeSfx(sfxKind);
                      setSfxEvent({ kind: sfxKind, seq: Date.now() });
                    }}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
              <div style={{ fontSize: 10.5, color: "#94a3b8" }}>SFX Meme Indo & Tes HUD:</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {MEME_SFX_LIST.map((s) => (
                  <button
                    key={s.kind}
                    type="button"
                    className="nika-btn"
                    style={{ fontSize: 10.5, padding: "3px 7px" }}
                    onClick={() => {
                      playMemeSfx(s.kind);
                      setSfxEvent({ kind: s.kind, seq: Date.now() });
                    }}
                  >
                    🔊 {s.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="nika-btn"
                  style={{ fontSize: 10.5, padding: "3px 7px", borderColor: "#c084fc" }}
                  onClick={() =>
                    setLiveSpotlight({
                      kind: "comment",
                      user: "penonton_tes",
                      text: "Halo Nika! Cek khodam dong 😆",
                      seq: Date.now()
                    })
                  }
                >
                  Tes DISAPA
                </button>
                <button
                  type="button"
                  className="nika-btn"
                  style={{ fontSize: 10.5, padding: "3px 7px", borderColor: "#fbbf24" }}
                  onClick={() => setMvpUser({ user: "sultan_tes", score: 50 })}
                >
                  Tes MVP
                </button>
              </div>
              <div style={{ fontSize: 10.5, color: "#94a3b8" }}>Pose Acting:</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {(
                  [
                    "browsing_holo",
                    "wave",
                    "heart_pose",
                    "celebrate",
                    "dance",
                    "clap",
                    "peace_sign",
                    "salute",
                    "shy_fidget",
                    "shock_jump",
                    "dramatic_gasp",
                    "bow"
                  ] as AvatarGestureType[]
                ).map((pose) => (
                  <button
                    key={pose}
                    type="button"
                    className="nika-btn"
                    style={{ fontSize: 10.5, padding: "3px 7px" }}
                    onClick={() => setGestureSignal({ type: pose, seq: Date.now() })}
                  >
                    {pose}
                  </button>
                ))}
              </div>
              <div style={{ fontSize: 10.5, color: "#94a3b8" }}>Ekspresi:</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {(
                  [
                    "neutral",
                    "happy",
                    "laugh",
                    "excited",
                    "love",
                    "shy",
                    "smug",
                    "thinking",
                    "surprised",
                    "confused",
                    "sleepy",
                    "sad",
                    "angry"
                  ] as EmotionType[]
                ).map((emo) => (
                  <button
                    key={emo}
                    type="button"
                    className={`nika-btn ${emotion === emo ? "active" : ""}`}
                    style={{ fontSize: 10.5, padding: "3px 7px" }}
                    onClick={() => setEmotion(emo)}
                  >
                    {emo}
                  </button>
                ))}
              </div>
            </div>
          )}

          {cameraError && (
            <div
              onClick={() => setCameraError(null)}
              title="Klik untuk tutup"
              style={{
                position: "absolute",
                bottom: 72,
                left: "50%",
                transform: "translateX(-50%)",
                background: "rgba(185, 28, 28, 0.92)",
                color: "#fff",
                padding: "6px 12px",
                borderRadius: 8,
                fontSize: 12,
                zIndex: 20,
                cursor: "pointer",
                maxWidth: 420,
                textAlign: "center",
                boxShadow: "0 4px 16px rgba(0,0,0,0.45)"
              }}
            >
              Kamera mati: {cameraError}
            </div>
          )}

          {cameraActive && nativeCameraActive ? (
            <img
              ref={nativeCameraImgRef}
              alt="Camera Preview"
              style={{
                position: "absolute",
                bottom: 18,
                left: 18,
                width: 128,
                height: 96,
                objectFit: "cover",
                borderRadius: 10,
                border: "1px solid rgba(56, 189, 248, 0.45)",
                boxShadow: "0 8px 24px rgba(0, 0, 0, 0.5)",
                zIndex: 12,
                transform: "scaleX(-1)"
              }}
            />
          ) : (
            cameraActive && (
              <video
                ref={cameraPreviewRef}
                autoPlay
                muted
                playsInline
                style={{
                  position: "absolute",
                  bottom: 18,
                  left: 18,
                  width: 128,
                  height: 96,
                  objectFit: "cover",
                  borderRadius: 10,
                  border: "1px solid rgba(56, 189, 248, 0.45)",
                  boxShadow: "0 8px 24px rgba(0, 0, 0, 0.5)",
                  zIndex: 12,
                  transform: "scaleX(-1)"
                }}
              />
            )
          )}
        </section>

        <aside className="nika-sidebar">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "12px 14px",
              borderBottom: "1px solid var(--border-glow)"
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 600, color: "#67e8f9" }}>
              <Volume2 size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
              Conversation
            </span>
            <button
              className="nika-btn"
              onClick={async () => {
                await window.nikaAPI.clearHistory();
                setMessages([]);
              }}
              title="Clear Chat History"
            >
              <Trash2 size={13} />
            </button>
          </div>

          <div className="nika-chat-list">
            {messages.length === 0 && !streamingText && (
              <div style={{ color: "var(--text-muted)", fontSize: 12, textAlign: "center", marginTop: 24 }}>
                Speak to NIKA in Indonesian or English, or type below.
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`nika-msg ${m.role}`}>
                {m.content}
              </div>
            ))}
            {streamingText && <div className="nika-msg assistant">{streamingText}</div>}
            <div ref={chatEndRef} />
          </div>

          <form
            className="nika-input-bar"
            onSubmit={(e) => {
              e.preventDefault();
              if (!inputText.trim()) return;
              const text = inputText;
              setInputText("");
              void sendPromptToNika(text);
            }}
          >
            <input
              className="nika-input"
              placeholder="Type a message to NIKA..."
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
            />
            <button className="nika-btn active" type="submit">
              <Send size={14} />
            </button>
          </form>
        </aside>
      </main>

      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          models={models}
          onClose={() => setShowSettings(false)}
          onLiveUpdate={handleSaveSettings}
          onTestAndLoadModels={handleTestAndLoadModels}
          onMindChange={setMind}
          onRunLivePrompt={(prompt) => {
            setShowSettings(false);
            void sendPromptToNika(prompt);
          }}
          onPreviewAvatar={(opts) => {
            if (opts.giftName) {
              const reaction = resolveGiftReaction(opts.giftName, opts.giftCount ?? 1, 100, avatarGender === "male");
              setEmotion(reaction.emotion);
              setGestureSignal({ type: reaction.gesture, seq: Date.now() });
              if (reaction.transform !== "none" || reaction.prop !== "none") {
                setTransformSignal({
                  type: reaction.transform,
                  prop: reaction.prop,
                  seq: Date.now(),
                  label: reaction.label
                });
              }
              const sfxKind = resolveMemeSfxForGift(reaction.gesture, reaction.transform);
              playMemeSfx(sfxKind);
              setSfxEvent({ kind: sfxKind, seq: Date.now() });
              return;
            }
            if (opts.emotion) setEmotion(opts.emotion);
            if (opts.gesture) setGestureSignal({ type: opts.gesture, seq: Date.now() });
          }}
        />
      )}

      {booting && (
        <NikaBootScreen
          readiness={readiness}
          allowSkip={allowBootSkip}
          onContinue={() => setBooting(false)}
        />
      )}
    </div>
  );
}
