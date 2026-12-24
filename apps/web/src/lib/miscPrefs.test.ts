import { describe, expect, it } from "vitest";
import { DEFAULT_MISC, MISC_KEYS, parseMisc, serializeMisc } from "./miscPrefs";

const from = (m: Record<string, string>) => (k: string) => m[k] ?? null;

describe("misc preferences", () => {
  it("defaults when nothing is stored", () => {
    expect(parseMisc(from({}))).toEqual(DEFAULT_MISC);
    expect(serializeMisc(DEFAULT_MISC)).toEqual({ gettingStarted: null, minimap: null, spread: null, smart: null, beside: null, voiceShowFirst: null, voiceButton: null });
  });
  it("reads the keys the views write", () => {
    expect(parseMisc(from({ [MISC_KEYS.gettingStarted]: "1", [MISC_KEYS.minimap]: "0", [MISC_KEYS.spread]: "off", [MISC_KEYS.beside]: "note-1" }))).toEqual({ gettingStarted: false, minimap: false, smart: false, spread: false, beside: "note-1", voiceShowFirst: false, voiceButton: true });
  });
  it("drops a remembered note id that is not an id", () => {
    expect(parseMisc(from({ [MISC_KEYS.beside]: "<script>" })).beside).toBeNull();
    expect(serializeMisc({ ...DEFAULT_MISC, beside: "a b" }).beside).toBeNull();
  });
  it("round-trips", () => {
    const m = { gettingStarted: false, minimap: false, smart: true, spread: true, beside: "abc-123", voiceShowFirst: true, voiceButton: false };
    const raw = serializeMisc(m);
    expect(parseMisc((k) => (Object.values(MISC_KEYS).includes(k as never) ? (raw[(Object.keys(MISC_KEYS) as (keyof typeof MISC_KEYS)[]).find((n) => MISC_KEYS[n] === k)!] ?? null) : null))).toEqual(m);
  });
});
