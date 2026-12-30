import { describe, expect, it } from "vitest";
import type { Homes, NoteArea } from "./noteHomes";
import { dropAt, folderPlaces, inside, isThere, levelsLeft, nudge, planFolders, sameNameIn, splitLevels, whyNotInto, whyNotMerge, zoneAt } from "./noteTree";

const area = (id: string, parent_id: string | null, position: number, name = id): NoteArea => ({ id, name, parent_id, position, created_at: "", updated_at: "", count: 0 });
// a > a1 > a2 ; b ; c > c1 > c2 > c3
const areas = [area("a", null, 1), area("b", null, 2), area("c", null, 3), area("a1", "a", 1), area("a2", "a1", 1), area("c1", "c", 1), area("c2", "c1", 1), area("c3", "c2", 1), area("b1", "b", 1, "A1")];
const get = (id: string) => areas.find((a) => a.id === id)!;

describe("reshaping the folders", () => {
  it("refuses a folder in itself and one that would be too deep, its own sub-folders counted", () => {
    expect([...inside(areas, "a")]).toEqual(["a", "a1", "a2"]);
    expect(whyNotInto(areas, "a", "a")).toContain("itself");
    expect(whyNotInto(areas, "a", "a2")).toContain("own sub-folders");
    expect(whyNotInto(areas, "a", "b")).toBeNull(); // 1 + 3 levels
    expect(whyNotInto(areas, "a", "b1")).toBe("Too deep: it brings 2 levels of sub-folders, and folders can be 4 deep");
    expect(whyNotInto(areas, "b1", "c3")).toBe("Too deep: folders can be 4 levels deep");
    expect(whyNotInto(areas, "c", null)).toBeNull();
  });
  it("a merge needs one level less, because the folder itself goes", () => {
    expect(whyNotMerge(areas, "a", "b1")).toBeNull();
    expect(whyNotMerge(areas, "a", "c2")).toContain("Too deep");
    expect(whyNotMerge(areas, "a", "a1")).toContain("itself");
    expect(whyNotMerge(areas, "a1", "a")).toBeNull();
  });
  it("finds the same name, in any case, only side by side", () => {
    expect(sameNameIn(areas, "a1", "b")?.id).toBe("b1");
    expect(sameNameIn(areas, "a1", "a")).toBeUndefined();
  });
  it("knows the part of the row", () => {
    expect([2, 15, 28].map((y) => zoneAt(y, 30))).toEqual(["before", "inside", "after"]);
  });
  it("turns a row and its part into a place", () => {
    expect(dropAt(areas, "c", get("a"), "before", false)).toMatchObject({ parent_id: null, before: "a", refused: null, still: false });
    expect(dropAt(areas, "c", get("a"), "after", false)).toMatchObject({ parent_id: null, before: "b" });
    expect(dropAt(areas, "b", get("a"), "after", true)).toMatchObject({ parent_id: "a", before: "a1" }); // open: before its first sub-folder
    expect(dropAt(areas, "b", get("c"), "after", false)).toMatchObject({ parent_id: null, before: null, still: false });
    expect(dropAt(areas, "a", get("b"), "inside", false)).toMatchObject({ parent_id: "b", before: null, refused: null });
    expect(dropAt(areas, "a", get("c1"), "inside", false).refused).toContain("Too deep");
  });
  it("knows when nothing would change", () => {
    expect(dropAt(areas, "b", get("a"), "after", false).still).toBe(true);
    expect(dropAt(areas, "b", get("b"), "before", false).still).toBe(true);
    expect(dropAt(areas, "b", get("b"), "after", false).still).toBe(true);
    expect(isThere(areas, "c", { parent_id: null, before: null })).toBe(true);
    expect(isThere(areas, "a", { parent_id: null, before: null })).toBe(false);
  });
  it("moves one step up or down, and stops at the ends", () => {
    expect(nudge(areas, "a", -1)).toBeNull();
    expect(nudge(areas, "b", -1)).toEqual({ parent_id: null, before: "a" });
    expect(nudge(areas, "a", 1)).toEqual({ parent_id: null, before: "c" });
    expect(nudge(areas, "b", 1)).toEqual({ parent_id: null, before: null });
    expect(nudge(areas, "c", 1)).toBeNull();
  });
  it("offers every folder but itself and what is in it", () => {
    const homes = { homes: [], projects: [], views: [], areas } as unknown as Homes;
    expect(folderPlaces(homes, "c", true).map((d) => d.id)).toEqual(["home:area", "area:a", "area:a1", "area:a2", "area:b", "area:b1"]);
    expect(folderPlaces(homes, "c", false)[0]!.id).toBe("area:a");
  });
});

describe("several new folders at once", () => {
  it("splits at a slash with a space beside it, and leaves a slash inside a name alone", () => {
    expect(splitLevels("GT / V5 release / Data quality check")).toEqual(["GT", "V5 release", "Data quality check"]);
    expect(splitLevels("GT /")).toEqual(["GT", ""]);
    expect(splitLevels("GT/ V5")).toEqual(["GT", "V5"]);
    expect(splitLevels("A/B tests / Results")).toEqual(["A/B tests", "Results"]);
    expect(splitLevels("A/B tests")).toEqual(["A/B tests"]);
  });
  it("counts how many levels still fit", () => {
    expect([levelsLeft(areas, null), levelsLeft(areas, "a"), levelsLeft(areas, "c3")]).toEqual([4, 3, 0]);
  });
  const summary = (parent: string | null, names: string[]) => planFolders(areas, parent, names).map((l) => [l.name, l.there?.id ?? null]);
  it("uses a level that is there already, whatever the case and the spaces", () => {
    expect(summary(null, ["  A ", "a1", "new one"])).toEqual([["a", "a"], ["a1", "a1"], ["new one", null]]);
    expect(summary("b", ["a1"])).toEqual([["A1", "b1"]]);
  });
  it("finds nothing below a new level, and leaves empty names out", () => {
    expect(summary(null, ["x", "a", ""])).toEqual([["x", null], ["a", null]]);
    expect(summary("a", ["b"])).toEqual([["b", null]]);
    expect(summary(null, ["", "  Two   words "])).toEqual([["Two words", null]]);
  });
});
