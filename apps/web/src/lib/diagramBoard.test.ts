import { describe, expect, it } from "vitest";
import { type BoardItem, isBox } from "./board";
import { fitRoutes } from "./boardFit";
import { copyItems, forClipboard, withArrowsBetween } from "./boardCopy";
import { changedDrawing, drawingOf, lostByRemoving, drawingParts, drawingSource, freePlace, newDrawing, type Plan } from "./diagramBoard";
import { MAX_BOXES, parseDiagram } from "./diagramText";

const make = (source: string, items: BoardItem[] = []) => newDrawing(parseDiagram(source), source, items, { x: 0, y: 0 });
const change = (p: { items: BoardItem[]; ids: string[] }, source: string): Plan => changedDrawing(parseDiagram(source), source, p.items, drawingOf(p.items, new Set(p.ids))!);
const box = (items: BoardItem[], text: string) => items.find((i) => isBox(i) && i.text === text)!;
const arrows = (items: BoardItem[]) => {
  const by = new Map(items.map((i) => [i.id, i.text]));
  return items.filter((i) => i.kind === "connector").map((c) => `${by.get(c.from_id!)}>${by.get(c.to_id!)}${c.text ? `:${c.text}` : ""}`).sort();
};
const edit = (items: BoardItem[], text: string, patch: Partial<BoardItem>) => items.map((i) => (i.text === text ? { ...i, ...patch } : i));
const FLOW = "Order -> Check?\nCheck? -> Ship: yes\nCheck? -> Tell customer: no";

describe("a drawing on a board", () => {
  it("is ordinary shapes and fitted arrows in one group, with the text kept", () => {
    const p = make(FLOW);
    expect(p.added).toHaveLength(7);
    expect(new Set(p.items.filter(isBox).map((i) => i.style.group)).size).toBe(1);
    expect(box(p.items, "Check?").style.shape).toBe("diamond");
    expect(p.items.filter((i) => i.kind === "connector").every((c) => c.style.fit === 1)).toBe(true);
    expect(drawingSource(p.items, drawingOf(p.items, new Set(p.ids))!)).toBe(FLOW);
    expect(p.items.filter((i) => i.style.drawSrc)).toHaveLength(3);
  });
  it("is found again with its text also when the boxes that keep it are gone", () => {
    const p = make(FLOW);
    const left = p.items.filter((i) => !i.style.drawSrc);
    const text = drawingSource(left, drawingOf(left, new Set(p.ids))!);
    expect(parseDiagram(text).nodes.map((n) => n.name)).toEqual(["Tell customer"]);
  });
  it("keeps what was moved and what was written; new boxes stand beside their neighbour, removed ones go", () => {
    const p = make(FLOW);
    let items = edit(p.items, "Ship", { x: 900, y: 500, text: "Ship it today" });
    items = edit(items, "Order", { x: -300, y: -40 });
    const next = change({ items, ids: p.ids }, "Order -> Check?\nCheck? -> Ship: always\nShip -> Invoice");
    expect(box(next.items, "Ship it today")).toMatchObject({ x: 900, y: 500, style: { drawName: "Ship" } });
    expect(box(next.items, "Order")).toMatchObject({ x: -300, y: -40 });
    expect(box(next.items, "Tell customer")).toBeUndefined();
    expect(arrows(next.items)).toEqual(["Check?>Ship it today:always", "Order>Check?", "Ship it today>Invoice"]);
    const invoice = box(next.items, "Invoice");
    expect(Math.abs(invoice.x - 900)).toBeLessThan(400);
    expect(invoice.y).toBeGreaterThan(500);
    expect(invoice.style.group).toBe(box(next.items, "Order").style.group);
    expect(next.removed.map((i) => i.text).sort()).toEqual(["Tell customer", "no"]);
    expect(next.added.filter(isBox).map((i) => i.text)).toEqual(["Invoice"]);
    expect(next.kept).toBe(3);
    // the same text again changes nothing
    const again = change(next, "Order -> Check?\nCheck? -> Ship: always\nShip -> Invoice");
    expect(again.items).toEqual(next.items);
    expect([again.added, again.removed, again.changed]).toEqual([[], [], []]);
  });
  it("leaves alone what the owner added: an arrow, a label, a sticky in the group, a pinned box", () => {
    const p = make(FLOW);
    let items = p.items.map((i) => (i.kind === "connector" && i.text === "yes" ? { ...i, text: "sure" } : i));
    const own: BoardItem = { ...items.find((i) => i.kind === "connector" && !i.text)!, id: "mine", text: "back", style: {}, from_id: box(items, "Ship").id, to_id: box(items, "Order").id };
    const note: BoardItem = { ...box(items, "Order"), id: "note", kind: "sticky", text: "remember", x: 2000, style: { draw: undefined, group: box(items, "Order").style.group } };
    items = [...edit(items, "Tell customer", { style: { ...box(items, "Tell customer").style, pinned: true } }), own, note];
    const next = change({ items, ids: p.ids }, "Order -> Check?\nCheck? -> Ship: yes");
    expect(box(next.items, "Tell customer")).toBeDefined();
    expect(box(next.items, "remember")).toEqual(note);
    expect(arrows(next.items)).toContain("Ship>Order:back");
    expect(arrows(next.items)).toContain("Check?>Ship:sure");
  });
  it("sees a copy of a drawing as one of its own", () => {
    const p = make(FLOW);
    const chosen = withArrowsBetween(p.items.filter(isBox), p.items);
    const copy = copyItems(chosen, p.items, 1000, 0).items;
    const all = [...p.items, ...copy];
    const ref = drawingOf(all, new Set(copy.map((i) => i.id)))!;
    expect(drawingParts(all, ref).boxes).toHaveLength(4);
    const next = changedDrawing(parseDiagram("Order -> Check?"), "Order -> Check?", all, ref);
    expect(drawingParts(next.items, drawingOf(next.items, new Set(p.ids))!).boxes).toHaveLength(4);
    expect(drawingOf(all, new Set(all.map((i) => i.id)))).toBeNull();
  });
  it("finds a free place", () => {
    const view = { x: 0, y: 0, w: 1200, h: 800 };
    expect(freePlace([], view, 200, 100)).toEqual({ x: 500, y: 350 });
    const full = make("A -> B").items;
    const at = freePlace(full, view, 200, 100);
    expect(full.filter(isBox).some((b) => at.x < b.x + b.w && b.x < at.x + 200 && at.y < b.y + b.h && b.y < at.y + 100)).toBe(false);
    const wide = freePlace([{ ...full[0]!, x: -100, y: -100, w: 1500, h: 1000 }], view, 200, 100);
    expect(wide.x >= 1400 || wide.y >= 900).toBe(true);
  });
  it("random drawings: every arrow is there, and editing to another random text loses nothing", () => {
    let seed = 5;
    const r = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const text = () => {
      const n = 2 + Math.floor(r() * MAX_BOXES);
      return Array.from({ length: Math.floor(r() * n) + 1 }, () => `N${Math.floor(r() * n)} -> N${Math.floor(r() * n)}${r() < 0.2 ? ": yes" : ""}`).join("\n");
    };
    for (let round = 0; round < 25; round++) {
      const a = text();
      let p = make(a);
      const d = parseDiagram(a);
      expect(p.items.filter(isBox)).toHaveLength(d.nodes.length);
      expect(fitRoutes(new Map(p.items.map((i) => [i.id, i]))).size).toBe(d.edges.length);
      const b = text();
      const next = change(p, b);
      const e = parseDiagram(b);
      expect(next.items.filter(isBox).map((i) => i.text).sort()).toEqual(e.nodes.map((n) => n.name).sort());
      const names = new Map(e.nodes.map((n) => [n.key, n.name]));
      expect(arrows(next.items)).toEqual(e.edges.map((x) => `${names.get(x.from)}>${names.get(x.to)}${x.label ? `:${x.label}` : ""}`).sort());
    }
  });
  it("draws common flows without an arrow through a box", () => {
    const long = `${Array.from({ length: 39 }, (_, i) => `Step ${i} -> Step ${i + 1}`).join("\n")}\nStep 8 -> Step 3: again\nStep 30 -> Step 12: back`;
    for (const source of [
      "Fill in form -> Valid?\nValid? -> Approved?: yes\nValid? -> Ask again: no\nAsk again -> Fill in form\nApproved? -> Pay: yes\nApproved? -> Reject: no",
      long,
      "A -> B -> C -> D -> E\nE -> A",
      "Plan -> Build -> Test -> Ship -> Plan",
      `Team\n${["Product", "Sales", "Support", "Finance"].map((t) => `  ${t}\n    ${t} lead\n    ${t} intern`).join("\n")}`,
    ]) {
      for (const dir of ["TD", "LR"]) {
        const p = make(`${dir}\n${source}`);
        const boxes = p.items.filter(isBox);
        const routes = fitRoutes(new Map(p.items.map((i) => [i.id, i])));
        for (const c of p.items.filter((i) => i.kind === "connector")) {
          const pts = routes.get(c.id)!.points;
          const hit = boxes.filter((b) => b.id !== c.from_id && b.id !== c.to_id && pts.slice(1).some((q, i) => Math.min(pts[i]!.x, q.x) < b.x + b.w && Math.max(pts[i]!.x, q.x) > b.x && Math.min(pts[i]!.y, q.y) < b.y + b.h && Math.max(pts[i]!.y, q.y) > b.y));
          expect(hit.map((b) => b.text), `${dir} ${source.slice(0, 30)}: ${boxes.find((b) => b.id === c.from_id)!.text} -> ${boxes.find((b) => b.id === c.to_id)!.text}`).toEqual([]);
        }
      }
    }
  });
  it("sends the drawing's text only with a copy of all of it that stays on the board", () => {
    const p = make(FLOW);
    const one = [box(p.items, "Order")];
    const all = p.items.filter(isBox);
    const texts = (items: BoardItem[]) => items.filter((i) => i.style.drawSrc).length;
    expect(texts(copyItems(one, p.items, 10, 10).items)).toBe(0);
    expect(texts(forClipboard(one, p.items))).toBe(0);
    expect(texts(copyItems(forClipboard(one, p.items), [], 10, 10, false).items)).toBe(0);
    expect(texts(copyItems(all, p.items, 10, 10).items)).toBe(3);
    // off its board: no text, and no name the box does not show
    const own = edit(p.items, "Ship", { text: "Send it" });
    const away = copyItems(own.filter(isBox), [], 0, 0, false).items;
    expect(texts(away)).toBe(0);
    expect(JSON.stringify(away)).not.toContain("Ship");
    expect(parseDiagram(drawingSource(away, drawingOf(away, new Set(away.map((i) => i.id)))!)).nodes).toHaveLength(4);
  });
  it("never removes a copy: it is another drawing, and a second box of a name is not a removed one", () => {
    const p = make(FLOW);
    const copy = copyItems([box(p.items, "Order")], p.items, 500, 0).items;
    expect(copy[0]!.style.draw).not.toBe(box(p.items, "Order").style.draw);
    const twin: BoardItem = { ...box(p.items, "Order"), id: "twin", x: 900 };
    const next = change({ items: [...p.items, ...copy, twin], ids: p.ids }, FLOW);
    expect(next.removed).toEqual([]);
    expect(next.items.some((i) => i.id === "twin" || i.id === copy[0]!.id)).toBe(true);
  });
  it("counts a sealed value on an open board as missing", () => {
    const p = make(FLOW);
    const sealed = p.items.map((i) => (i.style.drawSrc ? { ...i, style: { ...i.style, drawSrc: "enc1:AAAA" } } : i));
    expect(drawingSource(sealed, drawingOf(sealed, new Set(p.ids))!)).not.toContain("enc1:");
  });
  it("keeps a renamed box, with its place, own words, comments and arrows", () => {
    const p = make(FLOW);
    const comment: BoardItem = { ...box(p.items, "Order"), id: "why", kind: "comment", text: "why?", style: {}, to_id: box(p.items, "Ship").id };
    const items = [...edit(p.items, "Ship", { x: 700, y: 700 }), comment];
    const ship = box(items, "Ship").id;
    const next = change({ items, ids: p.ids }, FLOW.replace("Ship", "Send"));
    expect(box(next.items, "Send")).toMatchObject({ id: ship, x: 700, y: 700 });
    expect(next.removed).toEqual([]);
    expect(next.items).toContainEqual(comment);
    expect(arrows(next.items.filter((i) => i.kind !== "comment"))).toEqual(["Check?>Send:yes", "Check?>Tell customer:no", "Order>Check?"]);
    const own = change({ items: edit(items, "Ship", { text: "Ship by van" }), ids: p.ids }, FLOW.replace("Ship", "Send"));
    expect(box(own.items, "Ship by van")).toMatchObject({ id: ship, style: { drawName: "Send" } });
  });
  it("does not bring back what was deleted by hand, and names what is there", () => {
    const p = make(FLOW);
    const ref = drawingOf(p.items, new Set(p.ids))!;
    const gone = box(p.items, "Ship").id;
    const left = p.items.filter((i) => i.id !== gone && i.to_id !== gone);
    const text = drawingSource(left, ref);
    expect(text).not.toContain("Ship");
    const next = changedDrawing(parseDiagram(text), text, left, ref);
    expect([next.added, next.removed]).toEqual([[], []]);
    // a box another window added, under a text that does not know it yet
    const more = change(p, `${FLOW}\nShip -> Invoice`);
    const stale = more.items.map((i) => (i.style.drawSrc ? { ...i, style: { ...i.style, drawSrc: FLOW } } : i));
    expect(drawingSource(stale, ref)).toContain("Ship -> Invoice");
  });
  it("keeps remarks and unknown lines when a box was deleted by hand", () => {
    const source = "%% who does what\nOrder -> Check?\nCheck? -> Ship: yes\nShip ->\nCheck? -> Tell customer: no";
    const p = make(source);
    const gone = box(p.items, "Ship").id;
    const left = p.items.filter((i) => i.id !== gone && i.to_id !== gone);
    expect(drawingSource(left, drawingOf(left, new Set(p.ids))!)).toBe("%% who does what\nOrder -> Check?\nShip ->\nCheck? -> Tell customer: no");
  });
  it("guesses no rename unless exactly one name went and one came in its place, and says what would be lost", () => {
    const p = make(FLOW);
    const items = edit(p.items, "Ship", { text: "Ship by van" });
    const ship = box(items, "Ship by van").id;
    const two = change({ items, ids: p.ids }, FLOW.replace("Ship", "Send").replace("Tell customer", "Ring"));
    expect(two.removed.filter(isBox).map((i) => i.id)).toContain(ship);
    expect(lostByRemoving(two, items)).toEqual([{ name: "Ship by van", what: "your own words" }]);
    const elsewhere = change({ items, ids: p.ids }, "Order -> Check?\nCheck? -> Tell customer: no\nTell customer -> Archive");
    expect(elsewhere.removed.filter(isBox).map((i) => i.id)).toEqual([ship]);
    const more = change({ items, ids: p.ids }, `${FLOW.replace("Ship", "Send")}\nSend -> Order`);
    expect(box(more.items, "Ship by van").id).toBe(ship);
  });
  it("keeps what came from elsewhere while the text was open", () => {
    const p = make(FLOW);
    const theirs = change(p, `${FLOW}\nShip -> Invoice`);
    const ref = drawingOf(p.items, new Set(p.ids))!;
    const mine = `${FLOW}\nOrder -> Mine`;
    const next = changedDrawing(parseDiagram(mine), mine, theirs.items, ref, FLOW);
    expect(next.removed).toEqual([]);
    expect(arrows(next.items)).toEqual(["Check?>Ship:yes", "Check?>Tell customer:no", "Order>Check?", "Order>Mine", "Ship>Invoice"]);
  });
  it("does not take a removed box and a new one at the end of the same list for a rename", () => {
    const p = make("Root\n  Old\n  B\n  C");
    const items = edit(p.items, "Old", { text: "Old, with my words" });
    const next = change({ items, ids: p.ids }, "Root\n  B\n  C\n  New");
    expect(next.removed.filter(isBox).map((i) => i.text)).toEqual(["Old, with my words"]);
    expect(next.added.filter(isBox).map((i) => i.text)).toEqual(["New"]);
  });
});

describe("boxes that say what they are", () => {
  it("a database and a cloud get their shape, and keep it when the text is applied again", () => {
    const p = make("App -> Orders database\nApp -> Cloud storage");
    expect(box(p.items, "Orders database").style.shape).toBe("cylinder");
    expect(box(p.items, "Cloud storage").style.shape).toBe("cloud");
    expect(box(p.items, "App").style.shape).toBe("rect");
    const own = edit(p.items, "App", { style: { ...box(p.items, "App").style, shape: "person" } });
    const next = change({ items: own, ids: p.ids }, "App -> Orders database\nApp -> Cloud storage\nApp -> Mail");
    expect(box(next.items, "App").style.shape).toBe("person");
    expect(box(next.items, "Orders database").style.shape).toBe("cylinder");
  });
});
