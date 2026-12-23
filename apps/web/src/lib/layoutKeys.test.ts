import { describe, expect, it } from "vitest";
import { comboLabel, comboOf, reservedReason, SHARE_COMBO, shortcutProblem, shortcutsOf } from "./layoutKeys";

const layouts = Array.from({ length: 11 }, (_, i) => ({ id: `l${i}`, name: `Layout ${i}` }));
const press = (code: string, mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>>, graph = false) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods, getModifierState: () => graph });

describe("layout shortcuts", () => {
  it("names a press by the physical key", () => {
    expect(comboOf(press("Digit1", { altKey: true, shiftKey: true }))).toBe("Alt+Shift+Digit1");
    expect(comboOf(press("ShiftLeft", { altKey: true, shiftKey: true }))).toBeNull();
    expect(comboOf(press("Digit7", { ctrlKey: true, altKey: true }, true))).toBeNull(); // AltGr types a character
    expect(comboLabel("Ctrl+Alt+KeyW")).toBe("Ctrl Alt W");
  });
  it("gives the first nine Alt+Shift+place; a chosen or removed one counts instead", () => {
    const keys = shortcutsOf(layouts, { l1: { key: "" }, l2: { key: "Alt+Shift+Digit1" }, l10: { key: "Ctrl+Alt+KeyW" } });
    expect(keys.has("l0")).toBe(false); // its default was given to l2
    expect(keys.has("l1")).toBe(false);
    expect(keys.get("l2")).toBe("Alt+Shift+Digit1");
    expect(keys.get("l8")).toBe("Alt+Shift+Digit9");
    expect(keys.has("l9")).toBe(false);
    expect(keys.get("l10")).toBe("Ctrl+Alt+KeyW");
  });
  it("says what is taken", () => {
    for (let i = 1; i <= 9; i++) expect(reservedReason(`Alt+Shift+Digit${i}`)).toBeNull();
    expect(reservedReason("Ctrl+Alt+Digit1")).toMatch(/app/);
    expect(reservedReason("Ctrl+Shift+KeyT")).toMatch(/browser/);
    expect(reservedReason("Ctrl+Alt+KeyT")).toMatch(/desktop/);
    expect(reservedReason("Alt+Digit1")).toMatch(/two of/);
    expect(reservedReason("Meta+Alt+KeyW")).toMatch(/Super/);
    expect(reservedReason(SHARE_COMBO)).toMatch(/Share view/);
    expect(shortcutProblem("Alt+Shift+Digit3", "l0", layouts, undefined)).toBe("Alt Shift 3 is the shortcut of “Layout 2”. Change or remove it there first.");
    expect(shortcutProblem("Alt+Shift+Digit1", "l0", layouts, undefined)).toBeNull(); // its own
  });
});
