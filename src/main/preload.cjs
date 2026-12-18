const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("nikaAPI", {
  getSettings: () => ipcRenderer.invoke("nika:get-settings"),
  updateSettings: (patch) => ipcRenderer.invoke("nika:update-settings", patch),
  checkRouterHealth: () => ipcRenderer.invoke("nika:router-health"),
  listModels: () => ipcRenderer.invoke("nika:list-models"),
  checkVoiceHealth: () => ipcRenderer.invoke("nika:voice-health"),
  checkSystemReadiness: () => ipcRenderer.invoke("nika:system-readiness"),
  sendChatMessage: (payload) => ipcRenderer.invoke("nika:chat-send", payload),
  abortChat: () => ipcRenderer.invoke("nika:chat-abort"),
  clearHistory: () => ipcRenderer.invoke("nika:chat-clear"),
  getMemorySnapshot: () => ipcRenderer.invoke("nika:get-memory-snapshot"),
  addMemory: (payload) => ipcRenderer.invoke("nika:add-memory", payload),
  deleteMemory: (id) => ipcRenderer.invoke("nika:delete-memory", id),
  clearMemories: () => ipcRenderer.invoke("nika:clear-memories"),
  resetMind: () => ipcRenderer.invoke("nika:reset-mind"),
  synthesizeSpeech: (payload) => ipcRenderer.invoke("nika:tts-synthesize", payload),
  pickAvatarFile: () => ipcRenderer.invoke("nika:pick-avatar"),
  toggleAlwaysOnTop: () => ipcRenderer.invoke("nika:toggle-always-on-top"),
  setPetMode: (enabled) => ipcRenderer.invoke("nika:set-pet-mode", enabled),
  hideWindow: () => ipcRenderer.invoke("nika:window-hide"),
  onPetModeChange: (callback) => {
    const listener = (_event, enabled) => callback(Boolean(enabled));
    ipcRenderer.on("nika:pet-mode-changed", listener);
    return () => ipcRenderer.removeListener("nika:pet-mode-changed", listener);
  },
  updateCameraFrame: (base64) => ipcRenderer.invoke("nika:vision-update-camera", base64),
  setLiveVision: (state) => ipcRenderer.invoke("nika:vision-set-live", state),
  startNativeCamera: (opts) => ipcRenderer.invoke("nika:vision-start-native-camera", opts),
  stopNativeCamera: () => ipcRenderer.invoke("nika:vision-stop-native-camera"),
  listNativeCameras: () => ipcRenderer.invoke("nika:vision-list-native-cameras"),
  onNativeCameraFrame: (callback) => {
    const listener = (_event, base64) => callback(base64);
    ipcRenderer.on("nika:vision-camera-frame", listener);
    return () => ipcRenderer.removeListener("nika:vision-camera-frame", listener);
  },
  onNativeCameraError: (callback) => {
    const listener = (_event, reason) => callback(reason);
    ipcRenderer.on("nika:vision-camera-error", listener);
    return () => ipcRenderer.removeListener("nika:vision-camera-error", listener);
  },
  onChatStream: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("nika:chat-stream", listener);
    return () => ipcRenderer.removeListener("nika:chat-stream", listener);
  },
  connectTikTokLive: (username) => ipcRenderer.invoke("nika:live-connect", username),
  disconnectTikTokLive: () => ipcRenderer.invoke("nika:live-disconnect"),
  getTikTokLiveStatus: () => ipcRenderer.invoke("nika:live-status"),
  consumeTikTokLiveTurn: () => ipcRenderer.invoke("nika:live-next-turn"),
  runTikTokLiveDemo: () => ipcRenderer.invoke("nika:live-demo"),
  onTikTokLiveStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("nika:live-status", listener);
    return () => ipcRenderer.removeListener("nika:live-status", listener);
  },
  onTikTokLiveEvent: (callback) => {
    const listener = (_event, ev) => callback(ev);
    ipcRenderer.on("nika:live-event", listener);
    return () => ipcRenderer.removeListener("nika:live-event", listener);
  },
  onTikTokLiveIdleTurn: (callback) => {
    const listener = (_event, turn) => callback(turn);
    ipcRenderer.on("nika:live-idle-turn", listener);
    return () => ipcRenderer.removeListener("nika:live-idle-turn", listener);
  },
  connectSaweria: (keyOrUrl) => ipcRenderer.invoke("nika:saweria-connect", keyOrUrl),
  disconnectSaweria: () => ipcRenderer.invoke("nika:saweria-disconnect"),
  getSaweriaStatus: () => ipcRenderer.invoke("nika:saweria-status"),
  testSaweriaDonation: (payload) => ipcRenderer.invoke("nika:saweria-test", payload),
  resetSaweriaLeaderboard: () => ipcRenderer.invoke("nika:saweria-reset"),
  consumeSaweriaTurn: () => ipcRenderer.invoke("nika:saweria-next-turn"),
  onSaweriaStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("nika:saweria-status", listener);
    return () => ipcRenderer.removeListener("nika:saweria-status", listener);
  },
  onSaweriaDonation: (callback) => {
    const listener = (_event, donation) => callback(donation);
    ipcRenderer.on("nika:saweria-donation", listener);
    return () => ipcRenderer.removeListener("nika:saweria-donation", listener);
  },
  getOverlayUrl: () => ipcRenderer.invoke("nika:overlay-url"),
  publishOverlayState: (state) => ipcRenderer.send("nika:overlay-publish", state),
  startVirtualCam: () => ipcRenderer.invoke("nika:vcam-start"),
  stopVirtualCam: () => ipcRenderer.invoke("nika:vcam-stop"),
  getVirtualCamStatus: () => ipcRenderer.invoke("nika:vcam-status"),
  pushVirtualCamFrame: (width, height, rgba) =>
    ipcRenderer.send("nika:vcam-frame", { width, height, rgba }),
  onVirtualCamStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("nika:vcam-status", listener);
    return () => ipcRenderer.removeListener("nika:vcam-status", listener);
  }
});
