import { describe, expect, it } from "vitest";
import { contrastRatio, mixHex, safeAccent } from "./contrast";
import { DEFAULTS, displayBasePx, sanitizeAppearance, START_VIEWS } from "./theme";

describe("sanitizeAppearance", () => {
  it("returns the defaults for garbage", () => {
    for (const bad of [null, undefined, 5, "x", [], { theme: 3 }, { accent: {} }]) {
      expect(sanitizeAppearance(bad)).toEqual(DEFAULTS);
    }
  });
  it("keeps valid values and drops unknown ones field by field", () => {
    const a = sanitizeAppearance({ theme: "dark", accent: "pink", font: "serif", radius: "round", motion: "reduced", sidebar: "hover", dock: "hidden", sidebarWidth: "wide", navCounts: false, translucent: false, startView: "week", fontSize: 16 });
    expect(a).toMatchObject({ theme: "dark", accent: "pink", font: "serif", radius: "round", motion: "reduced", sidebar: "hover", dock: "hidden", sidebarWidth: "wide", navCounts: false, translucent: false, startView: "week", fontSize: 16 });
    const b = sanitizeAppearance({ theme: "neon", accent: "plaid", font: "comic", radius: 3, motion: "x", sidebar: "left", dock: "no", sidebarWidth: "huge", startView: "nowhere", fontSize: 99 });
    expect(b).toEqual(DEFAULTS);
  });
  it("only accepts built start views: built ones, not Settings", () => {
    expect(START_VIEWS.some((v) => v.id === "settings")).toBe(false);
    expect(sanitizeAppearance({ startView: "settings" }).startView).toBe("today");
    expect(sanitizeAppearance({ startView: "notes" }).startView).toBe("notes");
  });
  it("only accepts a 6-digit custom colour", () => {
    expect(sanitizeAppearance({ customAccent: "#FF8800" }).customAccent).toBe("#ff8800");
    expect(sanitizeAppearance({ customAccent: "red" }).customAccent).toBe(DEFAULTS.customAccent);
    expect(sanitizeAppearance({ customAccent: "#fff" }).customAccent).toBe(DEFAULTS.customAccent);
  });
  it("keeps older stored shapes working", () => {
    expect(sanitizeAppearance({ decorations: false }).decor).toBe("off");
    expect(sanitizeAppearance({ theme: "light", accent: "teal", density: "compact" })).toMatchObject({ theme: "light", accent: "teal", density: "compact", sidebar: "always", dock: "shown" });
  });
  it("font size 0 or out of range means auto", () => {
    expect(sanitizeAppearance({ fontSize: 0 }).fontSize).toBe(0);
    expect(sanitizeAppearance({ fontSize: 8 }).fontSize).toBe(0);
    expect(sanitizeAppearance({ fontSize: "16" }).fontSize).toBe(0);
    expect(sanitizeAppearance({ fontSize: 14.4 }).fontSize).toBe(14);
  });
});

describe("safeAccent", () => {
  const picks = ["#ff0000", "#ffff00", "#00ffff", "#ffffff", "#000000", "#000080", "#22c55e", "#f59e0b", "#123456", "#bada55"];
  it("white text on the accent is at least 4.5:1, in light and dark", () => {
    for (const p of picks) {
      for (const dark of [false, true]) {
        const { accent } = safeAccent(p, dark);
        expect(contrastRatio("#ffffff", accent), `${p} ${dark ? "dark" : "light"} -> ${accent}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it("in dark mode the accent is visible on the dark surface (3:1) when both limits can be met", () => {
    for (const p of ["#000080", "#123456", "#ff0000", "#22c55e"]) {
      const { accent } = safeAccent(p, true);
      expect(contrastRatio(accent, "#161618"), p).toBeGreaterThanOrEqual(3);
    }
  });
  it("leaves an already-safe colour alone and rejects junk", () => {
    expect(safeAccent("#1e7d4a", false).accent).toBe("#1e7d4a");
    expect(safeAccent("nope", false).accent).toBe("#5b5bd6");
  });
  it("mixHex mixes", () => {
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
  });
});

describe("displayBasePx", () => {
  it("matches the CSS display sizes", () => {
    expect(displayBasePx("compact", 1000)).toBe(13);
    expect(displayBasePx("xl", 1000)).toBe(18);
    expect(displayBasePx("auto", 1440)).toBe(14);
    expect(displayBasePx("auto", 2300)).toBe(14);
    expect(displayBasePx("auto", 2560)).toBe(16);
    expect(displayBasePx("auto", 3200)).toBe(18);
    expect(displayBasePx("auto", 3840)).toBe(20);
  });
});
