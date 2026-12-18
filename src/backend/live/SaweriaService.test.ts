import { describe, expect, it } from "vitest";
import { extractSaweriaStreamKey, formatRupiah, SaweriaService } from "./SaweriaService.js";

describe("SaweriaService", () => {
  it("extracts streamKey from overlay URL or raw key", () => {
    expect(
      extractSaweriaStreamKey("https://saweria.co/widgets/alert?streamKey=abc123xyz")
    ).toBe("abc123xyz");
    expect(extractSaweriaStreamKey("streamKey=raw999")).toBe("raw999");
    expect(extractSaweriaStreamKey("  mykey42  ")).toBe("mykey42");
  });

  it("updates leaderboard, deduplicates payloads, and formats Nika TTS prompt", () => {
    const donations: string[] = [];
    const svc = new SaweriaService({
      callbacks: {
        onDonation: (d) => donations.push(d.donator)
      }
    });

    const payload = JSON.stringify({
      data: [
        {
          id: "d-1",
          donator_name: "Budi",
          amount_raw: 50000,
          message: "Gas terus Nika!"
        },
        {
          id: "d-2",
          donator_name: "Ani",
          amount_raw: 100000,
          message: "Buat beli kopi"
        }
      ]
    });

    expect(svc.handleRawPayload(payload)).toHaveLength(2);
    // Duplicate payload IDs are ignored
    expect(svc.handleRawPayload(payload)).toHaveLength(0);
    expect(donations).toEqual(["Budi", "Ani"]);

    const board = svc.getLeaderboard(5);
    expect(board[0].donator).toBe("Ani");
    expect(board[0].totalAmount).toBe(100000);
    expect(board[1].donator).toBe("Budi");

    const turn = svc.consumeNextDonationPrompt();
    expect(turn?.donation.donator).toBe("Budi");
    expect(turn?.prompt).toContain("Budi");
    expect(turn?.prompt).toContain(formatRupiah(50000));
    expect(turn?.prompt).toContain("Gas terus Nika!");
  });
});
