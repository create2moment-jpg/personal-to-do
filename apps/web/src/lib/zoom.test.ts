import { describe, expect, it } from "vitest";
import { clampZoom, stepZoom, zoomShortcut, ZOOM_STEPS } from "./zoom";

describe("clampZoom", () => {
  it("keeps the steps and snaps anything else to the nearest one", () => {
    for (const s of ZOOM_STEPS) expect(clampZoom(s)).toBe(s);
    expect(clampZoom(10)).toBe(80);
    expect(clampZoom(79)).toBe(80);
    expect(clampZoom(96)).toBe(100);
    expect(clampZoom(118)).toBe(125);
    expect(clampZoom(400)).toBe(150);
    expect(clampZoom(-5)).toBe(80);
  });
  it("falls back to 100 for junk", () => {
    expect(clampZoom(NaN)).toBe(100);
    expect(clampZoom("abc")).toBe(100);
    expect(clampZoom(undefined)).toBe(100);
    expect(clampZoom("125")).toBe(125);
  });
});

describe("stepZoom", () => {
  it("moves one step and stops at the ends", () => {
    expect(stepZoom(100, 1)).toBe(110);
    expect(stepZoom(110, 1)).toBe(125);
    expect(stepZoom(125, 1)).toBe(150);
    expect(stepZoom(150, 1)).toBe(150);
    expect(stepZoom(100, -1)).toBe(90);
    expect(stepZoom(80, -1)).toBe(80);
  });
});

describe("zoomShortcut", () => {
  const key = (code: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; altGr: boolean }> = {}) =>
    zoomShortcut({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, code, getModifierState: (k: string) => k === "AltGraph" && !!o.altGr, ...o });
  it("needs Ctrl or Cmd and Alt together", () => {
    expect(key("Equal", { ctrlKey: true, altKey: true })).toBe("in");
    expect(key("Minus", { metaKey: true, altKey: true })).toBe("out");
    expect(key("Digit0", { ctrlKey: true, altKey: true })).toBe("reset");
    expect(key("Equal", { ctrlKey: true })).toBeNull(); // the browser's own zoom
    expect(key("Equal", { altKey: true })).toBeNull();
    expect(key("KeyA", { ctrlKey: true, altKey: true })).toBeNull();
  });
  it("ignores AltGr", () => {
    expect(key("Digit0", { ctrlKey: true, altKey: true, altGr: true })).toBeNull();
  });
});
