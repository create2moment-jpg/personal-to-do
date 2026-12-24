import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { fillNewBoard } from "./boardRescue";

const item = (id: string, over: Partial<BoardItem> = {}): BoardItem => ({ id, kind: "sticky", x: 0, y: 0, w: 180, h: 140, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...over });
const arrow = (id: string, from: string, to: string, text = "") => item(id, { kind: "connector", from_id: from, to_id: to, text });

/** Takes what the server takes: nothing that hangs on an item that is not there. */
function server(refuse: (i: BoardItem) => boolean = () => false) {
  const there = new Map<string, BoardItem>();
  const send = async (upserts: Record<string, unknown>[]) => {
    const all = upserts as unknown as BoardItem[];
    const inThis = new Set(all.map((i) => i.id));
    const ok = all.filter((i) => !refuse(i) && [i.from_id, i.to_id].every((e) => !e || there.has(e) || inThis.has(e)));
    for (const i of ok) there.set(i.id, i);
    return { version: 1, revisions: Object.fromEntries(ok.map((i) => [i.id, "r"])), dropped: all.filter((i) => !ok.includes(i)).map((i) => i.id), rejected: [] };
  };
  return { there, send, texts: () => [...there.values()].map((i) => i.text) };
}

describe("filling a new board with what is left of a deleted one", () => {
  it("a whole board arrives as it was", async () => {
    const s = server();
    const r = await fillNewBoard([arrow("c", "a", "b", "label"), item("a"), item("b")], s.send);
    expect(r).toEqual({ onStickies: [], lost: [] });
    expect([...s.there.keys()].sort()).toEqual(["a", "b", "c"]);
  });

  it("the words of an arrow and a comment without their items come on stickies", async () => {
    const s = server();
    const r = await fillNewBoard([item("a"), arrow("c", "a", "missing", "why it goes there"), item("q", { kind: "comment", to_id: "missing", text: "a question" })], s.send);
    expect(r.onStickies.map((i) => i.id)).toEqual(["c", "q"]);
    expect(r.lost).toEqual([]);
    expect(s.texts()).toEqual(["a", "why it goes there", "a question"]);
    expect([...s.there.values()].every((i) => i.kind === "sticky")).toBe(true);
  });

  it("says what has no words, or whose words did not arrive", async () => {
    const s = server((i) => i.text === "bad");
    const r = await fillNewBoard([item("a"), arrow("c", "a", "missing"), item("b", { text: "bad" })], s.send);
    expect(r.lost.map((i) => i.id).sort()).toEqual(["b", "c"]);
  });

  it("a text that was too long, and speaker notes, are all there", async () => {
    const s = server((i) => i.text.length > 10_000 || i.kind === "frame");
    const long = "x".repeat(10_000) + "end";
    const r = await fillNewBoard([item("a", { text: long }), item("f", { kind: "frame", text: "Slide", style: { notes: "say this" } })], s.send);
    expect(r.lost).toEqual([]);
    expect(s.texts()).toEqual(["x".repeat(10_000), "end", "Slide\n\nsay this"]);
  });

  it("what hangs on an item of a later part is sent again", async () => {
    const s = server();
    const many = Array.from({ length: 499 }, (_, n) => item(`i${n}`));
    const r = await fillNewBoard([...many, arrow("first", "second", "i1", "on an arrow"), arrow("second", "i2", "i3")], s.send);
    expect(r).toEqual({ onStickies: [], lost: [] });
    expect(s.there.get("first")?.kind).toBe("connector");
  });
});
