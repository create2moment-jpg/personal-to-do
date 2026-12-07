import { describe, expect, it } from "vitest";
import { cutTitle, titleLength, wellFormed } from "./titleFit";

describe("titles are counted and cut by character", () => {
  it("counts an emoji as one, like the server", () => {
    expect(titleLength("a🙂b")).toBe(3);
    expect("a🙂b".length).toBe(4);
  });
  it("never leaves half an emoji at the cut (cycle 8, m8-2)", () => {
    const title = "x".repeat(298) + "🙂🙂"; // 300 characters, 302 UTF-16 units
    expect(cutTitle(title)).toBe(title); // fits: not cut at all
    const cut = cutTitle(title + "more");
    expect(titleLength(cut)).toBeLessThanOrEqual(300);
    expect(cut).toBe(wellFormed(cut)); // no lone surrogate
    expect(cut.endsWith("🙂")).toBe(true);
    const odd = cutTitle("x".repeat(299) + "🙂🙂");
    expect(odd).toBe(wellFormed(odd));
    expect(titleLength(odd)).toBe(300);
  });
  it("does not cut a family emoji or a flag in two", () => {
    const family = "👨‍👩‍👧";
    const cut = cutTitle("x".repeat(298) + family, 300);
    expect(cut === "x".repeat(298) || cut === "x".repeat(298) + family).toBe(true);
    expect(cutTitle("ab🇸🇪", 3)).toBe("ab");
  });
  it("replaces a lone surrogate, which the server cannot store", () => {
    expect(wellFormed("a\ud83db")).toBe("a�b");
    expect(wellFormed("a\ude00")).toBe("a�");
    expect(wellFormed("ok 🙂")).toBe("ok 🙂");
  });
});
