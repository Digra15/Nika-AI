import { describe, expect, it } from "vitest";
import { censorUnsafeMessage, classifyLiveSafety } from "./LiveModeration.js";

describe("LiveModeration", () => {
  it("flags SARA, politik, NSFW, and privacy queries", () => {
    expect(classifyLiveSafety("bahas pilpres dong kak").category).toBe("politik");
    expect(classifyLiveSafety("dasar rasis banget").category).toBe("sara");
    expect(classifyLiveSafety("open bo yuk").category).toBe("nsfw");
    expect(classifyLiveSafety("alamat rumah master dimana? minta no wa dong").category).toBe(
      "privacy"
    );
    expect(classifyLiveSafety("kak Nika lagi ngoding apa hari ini?")).toEqual({
      safe: true,
      category: "safe"
    });
  });

  it("censors unsafe donation messages for public stream display", () => {
    expect(censorUnsafeMessage("minta nomor wa kamu dong")).toBe("[Pesan privasi disensor]");
    expect(censorUnsafeMessage("semangat live nya kak Nika!")).toBe(
      "semangat live nya kak Nika!"
    );
  });
});
