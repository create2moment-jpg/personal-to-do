import { describe, expect, it } from "vitest";
import type { BoardItem, ItemKind } from "./board";
import { copyItems } from "./boardCopy";
import { applyStep, diffStep } from "./boardHistory";
import { clearSteps, giveNext, moveShow, moveStep, notYet, propose, sequence, type ShowMove, slidePlan, stepOf, toggleAlways, toggleTogether, unitsOf } from "./boardSteps";

const item = (id: string, x: number, y: number, extra: Partial<BoardItem> = {}): BoardItem => ({
  id, kind: "sticky" as ItemKind, x, y, w: 100, h: 80, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra,
});
const frame = (id = "f", x = 0, y = 0) => item(id, x, y, { kind: "frame", w: 1000, h: 600, z: 0 });
const arrow = (id: string, from: string, to: string, style: BoardItem["style"] = {}) => item(id, 0, 0, { kind: "connector", from_id: from, to_id: to, style });
/** The order as it would be shown: "a b+c d". */
const order = (items: BoardItem[], f = "f") => sequence(unitsOf(items, f)).map((s) => s.flatMap((u) => u.ids).join("+")).join(" ");
const stepped = (items: BoardItem[], steps: Record<string, unknown>) => items.map((i) => (i.id in steps ? { ...i, style: { ...i.style, step: steps[i.id] } } : i));

const grid = [frame(), item("c", 50, 300), item("b", 400, 60), item("a", 50, 50), item("d", 400, 310), item("out", 3000, 0)];

describe("the proposed order", () => {
  it("is reading order: rows from the top, each from the left; only what is on the frame", () => {
    expect(order(propose(grid, "f")!)).toBe("a b c d");
    expect(stepOf(propose(grid, "f")!.find((i) => i.id === "out")!)).toBeNull();
  });
  it("follows the arrows, and an arrow comes with the item it leads to", () => {
    const items = [frame(), item("start", 50, 50), item("end", 250, 50), item("mid", 700, 50), item("note", 50, 400), arrow("1", "start", "mid"), arrow("2", "mid", "end")];
    const p = propose(items, "f")!;
    expect(order(p)).toBe("start mid end note");
    const plan = slidePlan(p, "f");
    expect([plan.at.get("1"), plan.at.get("2"), plan.count]).toEqual([2, 3, 4]);
    expect(stepOf(p.find((i) => i.id === "1")!)).toBeNull(); // derived, never stored
  });
  it("finishes a branch before the next one, and gets through a circle", () => {
    const items = [frame(), item("root", 50, 50), item("l", 50, 200), item("r", 400, 200), item("ll", 50, 400), arrow("1", "root", "l"), arrow("2", "root", "r"), arrow("3", "l", "ll")];
    expect(order(propose(items, "f")!)).toBe("root l ll r");
    const circle = [frame(), item("a", 50, 50), item("b", 300, 50), arrow("1", "a", "b"), arrow("2", "b", "a")];
    expect(order(propose(circle, "f")!)).toBe("a b");
  });
  it("brings a group as one and leaves pinned items always there", () => {
    const items = [frame(), item("title", 20, 10, { style: { pinned: true } }), item("a", 50, 100, { style: { group: "g" } }), item("b", 600, 400, { style: { group: "g" } }), item("c", 300, 100)];
    const p = propose(items, "f")!;
    expect(order(p)).toBe("a+b c");
    expect(stepOf(p.find((i) => i.id === "title")!)).toBeNull();
  });
  it("is nothing for an empty frame", () => expect(propose([frame()], "f")).toBeNull());
});

describe("changing the order", () => {
  const base = propose(grid, "f")!;
  it("clicks give the next number", () => {
    let items = giveNext(base, "f", "d", null)!;
    expect(order(items)).toBe("d a b c");
    items = giveNext(items, "f", "c", "d")!;
    expect(order(items)).toBe("d c a b");
    expect(giveNext(items, "f", "d", null)).toBeNull();
    expect(giveNext(items, "f", "c", "c")).toBeNull();
  });
  it("joins with the one before and parts again", () => {
    const joined = toggleTogether(base, "f", "b")!;
    expect(order(joined)).toBe("a+b c d");
    expect(order(toggleTogether(joined, "f", "b")!)).toBe("a b c d");
    expect(toggleTogether(base, "f", "a")).toBeNull();
  });
  it("takes out and puts back as the last one", () => {
    const out = toggleAlways(base, "f", "b")!;
    expect(order(out)).toBe("a c d");
    expect(slidePlan(out, "f").at.has("b")).toBe(false);
    expect(order(toggleAlways(out, "f", "b")!)).toBe("a c d b");
  });
  it("moves earlier and later", () => {
    expect(order(moveStep(base, "f", "c", -1)!)).toBe("a c b d");
    expect(order(moveStep(base, "f", "c", 1)!)).toBe("a b d c");
    expect(moveStep(base, "f", "a", -1)).toBeNull();
    expect(moveStep(base, "f", "d", 1)).toBeNull();
    const joined = toggleTogether(base, "f", "b")!;
    expect(order(moveStep(joined, "f", "b", -1)!)).toBe("b a c d");
    expect(order(moveStep(joined, "f", "b", 1)!)).toBe("a b c d");
  });
  it("stops showing one by one; new items are always there", () => {
    expect(clearSteps(base, "f")!.every((i) => i.style.step === undefined)).toBe(true);
    expect(clearSteps(grid, "f")).toBeNull();
    const more = [...base, item("new", 700, 300)];
    expect(slidePlan(more, "f").at.has("new")).toBe(false);
  });
  it("changes only what it has to, and one undo takes it back exactly", () => {
    const next = moveStep(base, "f", "c", -1)!;
    const step = diffStep(base, next)!;
    expect(Object.keys(step.after).sort()).toEqual(["b", "c"]);
    expect(applyStep(next, step, "undo").items).toEqual(base);
  });
});

describe("what is shown", () => {
  const two = [frame(), frame("g", 2000, 0), item("a", 50, 50), item("b", 400, 50), item("x", 2050, 50), item("y", 2400, 50), arrow("1", "a", "b"), arrow("2", "x", "y")];
  const items = propose(propose(two, "f")!, "g")!;
  const hidden = (slide: number, step: number) => [...notYet(items, ["f", "g"], slide, step).hidden].sort().join(" ");
  it("hides what has not come, on this slide and the ones after it", () => {
    expect(hidden(0, 0)).toBe("1 2 a b x y");
    expect(hidden(0, 1)).toBe("1 2 b x y");
    expect(hidden(0, 2)).toBe("2 x y");
    expect(hidden(1, 0)).toBe("2 x y");
    expect(hidden(1, 2)).toBe("");
    expect([...notYet(items, ["f", "g"], 0, 2).fresh].sort()).toEqual(["1", "b"]);
  });
  it("shows a slide without steps as before", () => expect(notYet(two, ["f", "g"], 0, 0).hidden.size).toBe(0));
  it("goes forwards and backwards", () => {
    const counts = [2, 0, 1];
    const run = (from: [number, number], ...moves: ShowMove[]) => moves.reduce((p, m) => moveShow(p, counts, m), { slide: from[0], step: from[1] });
    expect(run([0, 0], "next")).toEqual({ slide: 0, step: 1 });
    expect(run([0, 2], "next")).toEqual({ slide: 1, step: 0 });
    expect(run([1, 0], "back")).toEqual({ slide: 0, step: 2 }); // complete
    expect(run([0, 1], "back")).toEqual({ slide: 0, step: 0 });
    expect(run([0, 0], "back")).toEqual({ slide: 0, step: 0 });
    expect(run([2, 1], "next")).toEqual({ slide: 2, step: 1 });
    expect(run([0, 0], "nextSlide")).toEqual({ slide: 1, step: 0 });
    expect(run([2, 0], "nextSlide")).toEqual({ slide: 2, step: 1 });
    expect(run([2, 1], "prevSlide", "prevSlide")).toEqual({ slide: 0, step: 2 });
    expect(run([1, 0], "end")).toEqual({ slide: 2, step: 1 });
    expect(run([2, 1], "home")).toEqual({ slide: 0, step: 0 });
    expect(run([9, 9], "back")).toEqual({ slide: 2, step: 0 }); // slides or steps were removed meanwhile
  });
});

describe("copies, groups and broken values", () => {
  const items = propose(grid, "f")!;
  it("copies the steps with the frame, not without it", () => {
    const all = copyItems(items, items, 2000, 0).items;
    expect(all.filter((i) => stepOf(i)).length).toBe(4);
    const some = copyItems(items.filter((i) => i.id === "a" || i.id === "b"), items, 20, 20).items;
    expect(some.map((i) => i.style.step)).toEqual([undefined, undefined]);
  });
  it("takes the earliest step of a group put together afterwards", () => {
    const grouped = items.map((i) => (i.id === "b" || i.id === "d" ? { ...i, style: { ...i.style, group: "g" } } : i));
    const plan = slidePlan(grouped, "f");
    expect([plan.at.get("b"), plan.at.get("d"), plan.count]).toEqual([2, 2, 3]);
  });
  it("reads odd values as always there, and gaps as one click", () => {
    const odd = stepped(grid, { a: "2", b: -1, c: Number.NaN, d: 1.5, out: null });
    expect(slidePlan(odd, "f").count).toBe(0);
    expect(order(stepped(grid, { a: 7, b: 90, c: 7, d: {} }))).toBe("a+c b");
    expect(() => slidePlan([...grid, arrow("z", "nothing", "gone"), item("loose", 0, 0, { kind: "connector", style: { fromAt: "x", step: 2 } as never })], "f")).not.toThrow();
    expect(slidePlan(grid, null).count).toBe(0);
    expect(slidePlan(grid, "missing").count).toBe(0);
  });
  it("gives an arrow on no item a step of its own, and one with a loose end its item's", () => {
    const loose = item("l", 0, 0, { kind: "connector", style: { fromAt: [100, 100], toAt: [200, 200] } });
    const half = item("h", 0, 0, { kind: "connector", from_id: "a", style: { toAt: [200, 200] } });
    const p = propose([frame(), item("a", 50, 300), loose, half], "f")!;
    const plan = slidePlan(p, "f");
    expect([plan.at.get("l"), plan.at.get("a"), plan.at.get("h")]).toEqual([1, 2, 2]);
  });
  it("shows a placed drawing box by box, a group made by hand as one", () => {
    const drawn = (id: string, x: number, draw?: string) => item(id, x, 50, { style: { group: "g", ...(draw && { draw }) } });
    expect(order(propose([frame(), drawn("a", 50, "d"), drawn("b", 300, "d"), arrow("1", "a", "b")], "f")!)).toBe("a b");
    expect(order(propose([frame(), drawn("a", 50, "d"), drawn("t", 300)], "f")!)).toBe("a+t");
  });
  it("puts an item of nested frames on the smaller one", () => {
    const nested = [frame(), item("in", 10, 10, { kind: "frame", w: 300, h: 300 }), item("a", 20, 20), item("b", 600, 20)];
    expect(order(propose(nested, "in")!, "in")).toBe("a");
    expect(order(propose(nested, "f")!)).toBe("b");
  });
});

describe("moving past skipped slides", () => {
  const counts = [0, 1, 0, 2];
  const skip = [true, false, true, false];
  it("goes over them both ways, to the first and last that are shown", () => {
    expect(moveShow({ slide: 1, step: 1 }, counts, "next", skip)).toEqual({ slide: 3, step: 0 });
    expect(moveShow({ slide: 3, step: 0 }, counts, "back", skip)).toEqual({ slide: 1, step: 1 });
    expect(moveShow({ slide: 1, step: 0 }, counts, "back", skip)).toEqual({ slide: 1, step: 0 });
    expect(moveShow({ slide: 3, step: 2 }, counts, "home", skip)).toEqual({ slide: 1, step: 0 });
    expect(moveShow({ slide: 1, step: 0 }, counts, "end", skip)).toEqual({ slide: 3, step: 2 });
  });
  it("goes on from a skipped one that was opened", () => {
    expect(moveShow({ slide: 2, step: 0 }, counts, "next", skip)).toEqual({ slide: 3, step: 0 });
    expect(moveShow({ slide: 2, step: 0 }, counts, "back", skip)).toEqual({ slide: 1, step: 1 });
  });
});
