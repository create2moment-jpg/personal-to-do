import { describe, expect, it } from "vitest";
import type { BoardItem } from "../../../lib/board";
import { canTurn, leftOutText, makeDraft, noteRequest, refreshDraft, tasksRequest, undoneText } from "./model";

const item = (id: string, kind: BoardItem["kind"], text: string, x = 0, y = 0, extra: Partial<BoardItem> = {}): BoardItem => ({
  id, kind, text, x, y, w: 180, h: 100, z: 1, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, updated_at: `rev-${id}`, ...extra,
});
const items = [
  item("f", "frame", "Trip", 0, 0, { w: 900, h: 500 }),
  item("b", "sticky", "Pack\nboots and a map", 300, 25),
  item("a", "sticky", "Book a room", 20, 30),
  item("p", "image", "x.png", 20, 200),
  item("e", "sticky", " ", 300, 200),
  item("out", "text", "Elsewhere", 2000, 0),
];
const draft = (...ids: string[]) => makeDraft(items, new Set(ids), {}, "Plans", 30);

describe("turn into", () => {
  it("a frame gives its stickies in reading order, 30 minutes each, and its name", () => {
    const d = draft("f");
    expect(d.rows.map((r) => [r.title, r.time, r.day])).toEqual([["Book a room", "30m", ""], ["Pack", "30m", ""]]);
    expect([d.name, d.frameId, d.silent]).toEqual(["Trip", "f", { image: 1, drawing: 0 }]);
    expect(noteRequest(d, false)).toEqual({ body: { frame_id: "f", title: "Trip", project_id: null, allow_locked: false } });
  });
  it("sends what the person changed, and the revision that was shown", () => {
    const d = draft("a", "b");
    d.rows[0] = { ...d.rows[0]!, title: " Book  two rooms ", day: "2026-03-02", time: "1h 30m" };
    d.rows[1] = { ...d.rows[1]!, on: false };
    expect(tasksRequest(d, true)).toEqual({ body: { items: [{ id: "a", base: "rev-a", title: "Book two rooms", day: "2026-03-02", minutes: 90 }], project_id: null, allow_locked: true } });
    expect(tasksRequest({ ...d, kind: "project" }, false)).toMatchObject({ body: { new_project: "Plans" } });
  });
  it("files the tasks under an epic or story that exists, or a new one", () => {
    const d = draft("a");
    expect(tasksRequest({ ...d, under: "found", parent: { id: "e1", kind: "epic", path: "P › E" } }, false)).toMatchObject({ body: { parent_id: "e1" } });
    expect(tasksRequest({ ...d, under: "new", newKind: "story", newTitle: " Packing " }, false)).toMatchObject({ body: { new_parent: { kind: "story", title: "Packing" } } });
    expect(tasksRequest({ ...d, under: "found" }, false)).toHaveProperty("problem");
    expect(tasksRequest({ ...d, under: "new" }, false)).toHaveProperty("problem");
    const said = tasksRequest({ ...d, parent: { id: "e1", kind: "epic", path: "E" } }, false);
    expect("body" in said && said.body.parent_id).toBeFalsy(); // chosen, then set back to "No"
  });
  it("says what is wrong instead of dropping it", () => {
    const d = draft("a");
    expect(tasksRequest({ ...d, rows: [{ ...d.rows[0]!, time: "soon" }] }, false)).toHaveProperty("problem");
    expect(tasksRequest({ ...d, rows: [{ ...d.rows[0]!, title: " " }] }, false)).toHaveProperty("problem");
    expect(tasksRequest({ ...d, rows: [{ ...d.rows[0]!, on: false }] }, false)).toHaveProperty("problem");
    expect(tasksRequest({ ...d, kind: "project", name: "" }, false)).toHaveProperty("problem");
  });
  it("items that changed meanwhile show their new words; a title that was written stays", () => {
    const old = draft("a", "b");
    old.rows[0] = { ...old.rows[0]!, title: "My title" };
    const now = makeDraft(items.map((i) => ({ ...i, text: `New ${i.id}`, updated_at: "later" })), new Set(["a", "b"]), {}, "Plans", 30);
    expect(refreshDraft(old, now).rows.map((r) => [r.title, r.base])).toEqual([["My title", "later"], ["New b", "later"]]);
  });
  it("offers nothing where there are no words", () => {
    expect(canTurn(items, new Set(["e", "p"]), {})).toBe(false);
    expect(canTurn(items, new Set(["f"]), {})).toBe(true);
  });
});

it("messages say what was left out and what stays", () => {
  expect(leftOutText({ image: 2, drawing: 1, arrow: 0 })).toBe("2 pictures and 1 drawing have no words, so they are not in the note.");
  expect(leftOutText({ image: 0 })).toBe("");
  expect(undoneText({ undone: 1, kept: [{ title: "X", reason: "it was changed since" }] })).toEqual({ title: "Taken back, except 1 thing", description: "“X” stays: it was changed since." });
});
