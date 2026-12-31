// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { adoptStandardLook, DEFAULTS, loadAppearance } from "./theme";

const KEY = "ppos.appearance";
const stored = () => JSON.parse(localStorage.getItem(KEY)!) as Record<string, unknown>;

describe("the standard look", () => {
  beforeEach(() => localStorage.clear());

  it("is Dusk for a new browser", () => {
    adoptStandardLook();
    expect(loadAppearance()).toMatchObject({ theme: "dark", dark: "dusk" });
  });

  it("replaces an older palette once, and only the look", () => {
    localStorage.setItem(KEY, JSON.stringify({ ...DEFAULTS, dark: "aubergine", accent: "violet", density: "compact", fontSize: 16 }));
    adoptStandardLook();
    expect(stored()).toMatchObject({ theme: "dark", dark: "dusk", accent: "indigo", density: "compact", fontSize: 16 });
    localStorage.setItem(KEY, JSON.stringify({ ...stored(), dark: "forest", theme: "light" })); // chosen afterwards
    adoptStandardLook();
    expect(stored()).toMatchObject({ theme: "light", dark: "forest" });
  });

  it("does not fail on damaged storage", () => {
    localStorage.setItem(KEY, "{");
    adoptStandardLook();
    expect(loadAppearance().dark).toBe("dusk");
  });
});
