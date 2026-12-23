import { describe, expect, it } from "vitest";
import { reservedReason, SMALL_COMBO } from "./layoutKeys";
import { readBox, sameTarget, targetHere } from "./smallWindow";

describe("the small window", () => {
  it("remembers a sensible size and place, and falls back on anything else", () => {
    expect(readBox('{"width":500,"height":600,"x":10,"y":-20}')).toEqual({ width: 500, height: 600, x: 10, y: -20 });
    for (const raw of [null, "", "nonsense", "null"]) expect(readBox(raw)).toEqual({ width: 400, height: 440 });
    expect(readBox('{"width":3,"height":"tall"}')).toEqual({ width: 400, height: 440, x: undefined, y: undefined });
  });
  it("means the open note on a note's page and the Scratchpad elsewhere", () => {
    const id = "0123456789abcdef0123456789abcdef";
    expect(targetHere(`#/notes/${id}`)).toEqual({ kind: "note", id });
    for (const hash of ["", "#/today", "#/notes", "#/notes/graph", "#/notes/open-points", "#/vault"]) expect(targetHere(hash)).toEqual({ kind: "scratch" });
    expect(sameTarget({ kind: "note", id }, { kind: "note", id: "other" })).toBe(false);
    expect(sameTarget({ kind: "scratch" }, { kind: "scratch" })).toBe(true);
  });
  it("keeps its key from being given to a layout", () => {
    expect(reservedReason(SMALL_COMBO)).toBe("it opens the small window");
  });
});
