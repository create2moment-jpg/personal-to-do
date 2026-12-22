import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { copyItems } from "./boardCopy";
import { group, groupOf, groupsOf, ungroup, withGroups } from "./boardGroups";
import { applyStep, diffStep } from "./boardHistory";

const it0 = (id: string, extra: Partial<BoardItem> = {}): BoardItem => ({ id, kind: "sticky", x: 0, y: 0, w: 100, h: 60, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
const ids = (...v: string[]) => new Set(v);
const items = [it0("a", { style: { size: "l" } }), it0("b"), it0("c"), it0("l", { kind: "connector", from_id: "a", to_id: "b" })];

describe("board groups", () => {
  it("groups items, not the arrows on them, and takes them apart again; undo is exact", () => {
    const g = group(items, ids("a", "b", "l"))!;
    expect(g.map((i) => !!groupOf(i))).toEqual([true, true, false, false]);
    expect(withGroups(["a"], g)).toEqual(ids("a", "b"));
    expect(withGroups(["c"], g)).toEqual(ids("c"));
    expect(g[0]!.style.size).toBe("l");
    expect(group(g, ids("a", "b"))).toBeNull(); // already one
    expect(group(items, ids("a"))).toBeNull();
    const step = diffStep(items, g)!;
    expect(applyStep(g, step, "undo").items).toEqual(items);
    expect(JSON.parse(JSON.stringify(ungroup(g, ids("b"))))).toEqual(JSON.parse(JSON.stringify(items)));
    expect(ungroup(items, ids("a"))).toBeNull();
  });
  it("makes one larger group of a group and another item", () => {
    const g = group(group(items, ids("a", "b"))!, ids("a", "b", "c"))!;
    expect(new Set(g.slice(0, 3).map(groupOf)).size).toBe(1);
    expect(groupsOf(ids("a"), g)[0]).toHaveLength(3);
  });
  it("copies are a group of their own; one item left alone is no group", () => {
    const g = group(items, ids("a", "b"))!;
    const both = copyItems(g.slice(0, 2), g, 0, 0).items;
    expect(groupOf(both[0]!)).toBe(groupOf(both[1]!));
    expect(groupOf(both[0]!)).not.toBe(groupOf(g[0]!));
    expect(groupOf(copyItems([g[0]!], g, 0, 0).items[0]!)).toBeNull();
    expect(groupsOf(ids("a"), g.slice(0, 1))).toEqual([]);
  });
});
