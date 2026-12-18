import { describe, expect, it } from "vitest";
import { TikTokLiveConnectorService } from "./TikTokLiveConnectorService.js";

describe("TikTokLiveConnectorService", () => {
  it("reports clean disconnected status by default", () => {
    const svc = new TikTokLiveConnectorService();
    expect(svc.getStatus()).toEqual({
      connected: false,
      username: null,
      roomId: null,
      viewerCount: 0,
      queueSize: 0,
      activeViewers: [],
      lastError: null
    });
  });

  it("rejects empty TikTok username", async () => {
    const svc = new TikTokLiveConnectorService();
    await expect(svc.connect("  @  ")).rejects.toThrow("Username TikTok tidak boleh kosong.");
  });

  it("delegates queued events to ZytheraLiveHostService", () => {
    const svc = new TikTokLiveConnectorService();
    svc.host.enqueueEvent({
      type: "comment",
      user: "raka",
      text: "kak apa itu AI agent?",
      timestamp: 100
    });
    expect(svc.getStatus().queueSize).toBe(1);
    expect(svc.nextEvent()?.user).toBe("raka");
    expect(svc.getStatus().queueSize).toBe(0);
  });

  it("skips like spam and formats comment/gift prompts in consumeNextTurnPrompt", () => {
    const svc = new TikTokLiveConnectorService();
    svc.host.enqueueEvent({ type: "like", user: "tapper", timestamp: 100 });
    svc.host.enqueueEvent({
      type: "comment",
      user: "ani",
      text: "halo nika!",
      timestamp: 110
    });
    const turn = svc.consumeNextTurnPrompt();
    expect(turn?.event.user).toBe("ani");
    expect(turn?.prompt).toContain("halo nika!");
    expect(svc.consumeNextTurnPrompt()).toBeNull();
  });

  it("prioritizes comments over gifts when both are in queue", () => {
    const svc = new TikTokLiveConnectorService();
    svc.host.enqueueEvent({ type: "gift", user: "sultan1", giftName: "Rose", giftCount: 3, timestamp: 100 });
    svc.host.enqueueEvent({ type: "gift", user: "sultan2", giftName: "TikTok", giftCount: 2, timestamp: 105 });
    svc.host.enqueueEvent({ type: "comment", user: "budi", text: "Nika lagi ngapain?", timestamp: 110 });

    const turn = svc.consumeNextTurnPrompt();
    expect(turn?.event.type).toBe("comment");
    expect(turn?.prompt).toContain("@budi: \"Nika lagi ngapain?\"");
  });

  it("avoids repeating the same commenter consecutively when other viewers are in queue", () => {
    const svc = new TikTokLiveConnectorService();
    svc.host.enqueueEvent({ type: "comment", user: "spammer", text: "halo 1", timestamp: 100 });
    svc.host.enqueueEvent({ type: "comment", user: "spammer", text: "halo 2", timestamp: 101 });
    svc.host.enqueueEvent({ type: "comment", user: "dewi", text: "semangat live nya!", timestamp: 102 });

    const first = svc.consumeNextTurnPrompt();
    const second = svc.consumeNextTurnPrompt();
    if (first?.event.user === "spammer") {
      expect(second?.event.user).toBe("dewi");
    } else {
      expect(first?.event.user).toBe("dewi");
    }
  });
});
