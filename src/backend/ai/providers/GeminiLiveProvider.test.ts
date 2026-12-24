import { describe, expect, it } from "vitest";
import { maskApiKey, normalizeGeminiKeys, pcm16ToWavBase64 } from "./GeminiLiveProvider.js";

describe("GeminiLiveProvider helpers", () => {
  it("deduplicates and trims multiple Gemini API keys plus env fallback", () => {
    expect(normalizeGeminiKeys([" AIzaKeyOne ", "AIzaKeyTwo", "AIzaKeyOne", ""], "AIzaKeyThree")).toEqual([
      "AIzaKeyOne",
      "AIzaKeyTwo",
      "AIzaKeyThree"
    ]);
  });

  it("masks API keys safely for UI and logs", () => {
    expect(maskApiKey("AIzaSyABCDEF1234")).toBe("AIza...1234");
    expect(maskApiKey("short")).toBe("****");
  });

  it("wraps raw 16-bit PCM buffers into a valid RIFF WAVE base64 payload", () => {
    const pcm = Buffer.alloc(480); // 10ms @ 24kHz mono 16-bit
    const b64 = pcm16ToWavBase64([pcm], 24_000);
    const wav = Buffer.from(b64, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.readUInt32LE(24)).toBe(24_000);
    expect(wav.length).toBe(44 + 480);
  });
});
