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

  it("deduplicates repeated gift packets and checks nested giftDetails.giftType", () => {
    const svc = new TikTokLiveConnectorService() as any;
    const base = { msgId: "12345", giftDetails: { giftType: 1 }, repeatEnd: false };
    expect(svc.shouldAcceptGift(base, "raka", "Rose", 1, 1000)).toBe(false);
    expect(svc.shouldAcceptGift({ ...base, repeatEnd: true, repeatCount: 5 }, "raka", "Rose", 5, 1100)).toBe(true);
    expect(svc.shouldAcceptGift({ ...base, repeatEnd: true, repeatCount: 5 }, "raka", "Rose", 5, 1200)).toBe(false);
    // Fallback signature dedupe within 3s window
    expect(svc.shouldAcceptGift({}, "ani", "TikTok", 1, 2000)).toBe(true);
    expect(svc.shouldAcceptGift({}, "ani", "TikTok", 1, 3500)).toBe(false);
    expect(svc.shouldAcceptGift({}, "ani", "TikTok", 1, 6000)).toBe(true);
  });

  it("throttles tap-tap/like mentions to once every 3 minutes", () => {
    const svc = new TikTokLiveConnectorService();
    const base = 1_000_000;
    svc.host.enqueueEvent({ type: "like", user: "tapper1", likeCount: 25, timestamp: base });
    svc.host.enqueueEvent({ type: "comment", user: "budi", text: "halo 1", timestamp: base + 1 });
    const first = svc.consumeNextTurnPrompt(base + 10);
    expect(first?.prompt).toContain("makasih udah tap-tap layar");

    // 30s later: should NOT mention tap-tap again
    svc.host.enqueueEvent({ type: "like", user: "tapper2", likeCount: 50, timestamp: base + 30_000 });
    svc.host.enqueueEvent({ type: "comment", user: "ani", text: "halo 2", timestamp: base + 30_001 });
    const second = svc.consumeNextTurnPrompt(base + 30_010);
    expect(second?.prompt).not.toContain("tap-tap");

    // After 3 minutes: allowed once again
    svc.host.enqueueEvent({ type: "comment", user: "cici", text: "halo 3", timestamp: base + 181_000 });
    const third = svc.consumeNextTurnPrompt(base + 181_010);
    expect(third?.prompt).toContain("makasih udah tap-tap layar");

    // Standalone like-only spam 30s later must NOT trigger a turn
    svc.host.enqueueEvent({ type: "like", user: "tapper3", likeCount: 100, timestamp: base + 211_000 });
    expect(svc.consumeNextTurnPrompt(base + 211_010)).toBeNull();
  });

  it("escalates gift combo reactions and prioritizes combo/major gifts ahead of comments", () => {
    const svc = new TikTokLiveConnectorService() as any;

    // Combo x10 Rose (10 coins) cuts ahead of queued comment with ERROR POPUP 10 KOIN!
    svc.pendingGiftSummary.set("raka::Rose", { user: "raka", giftName: "Rose", count: 10, diamondCount: 1 });
    svc.host.enqueueEvent({ type: "comment", user: "budi", text: "halo nika", timestamp: 100 });
    const comboTurn = svc.consumeNextTurnPrompt(200);
    expect(comboTurn?.event.type).toBe("gift");
    expect(comboTurn?.prompt).toContain("ERROR POPUP 10 KOIN!");

    // Major gift cuts ahead of queued comment
    svc.pendingGiftSummary.set("sultan::Galaxy", { user: "sultan", giftName: "Galaxy", count: 1, diamondCount: 1000 });
    const majorTurn = svc.consumeNextTurnPrompt(300);
    expect(majorTurn?.event.type).toBe("gift");
    expect(majorTurn?.prompt).toContain("LEGENDARY 1000+ KOIN!");

    // Drain previous comment, then small gift x1 gets green glitch angry cue
    svc.consumeNextTurnPrompt(400);
    svc.pendingGiftSummary.set("ani::Rose", { user: "ani", giftName: "Rose", count: 1, diamondCount: 1 });
    const smallTurn = svc.consumeNextTurnPrompt(500);
    expect(smallTurn?.event.type).toBe("gift");
    expect(smallTurn?.prompt).toContain("GREEN GLITCH 1 KOIN");
  });
});
