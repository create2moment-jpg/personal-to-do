import { describe, expect, it } from "vitest";
import { MAX_TEXT, addKanbanColumn, clampItem, parseDelimited, simplifyStroke, strokeToItem, clampView, clampPlace, refusedWhy, MAX_COORD, wrapText, textSpec, withFont, fontFamily, EXPORT_FONT, fitInBox, fitItemText, growToFit, textDir, ellipsize, formatTable, itemText, parseTable, resizeTable, resizedTable, tableFromPaste, isVotable, addMindNode, align, bounds, kanbanDrop, mindMapLayout, mindRoot, newKanban, stackColumn, commentAnchor, commentsOf, distribute, findItems, fitBox, openComments, place, slides, tidy, toSvg, totalVotes, union, visibleBox, voteResults, type BoardItem } from "./board";

const box = (id: string, x: number, y: number, w = 100, h = 80, style: BoardItem["style"] = {}): BoardItem => ({
  id, kind: "sticky", x, y, w, h, z: 0, text: id, color: null, style, ref_type: null, ref_id: null, from_id: null, to_id: null,
});

describe("board layout", () => {
  const items = [box("a", 0, 0), box("b", 150, 40, 60, 40), box("c", 400, 10, 100, 120)];

  it("aligns edges and centres within the selection", () => {
    expect(align(items, "left").map((p) => p.x)).toEqual([0, 0, 0]);
    expect(align(items, "right").map((p) => p.x)).toEqual([400, 440, 400]);
    expect(align(items, "top").map((p) => p.y)).toEqual([0, 0, 0]);
    expect(align(items, "bottom").map((p) => p.y)).toEqual([50, 90, 10]);
    expect(align(items, "vcenter").map((p) => p.y)).toEqual([25, 45, 5]);
  });

  it("distributes with equal gaps, ends stay put", () => {
    const pos = distribute(items, "x");
    const placed = place(items, pos);
    const [a, b, c] = ["a", "b", "c"].map((id) => placed.find((i) => i.id === id)!);
    expect(a!.x).toBe(0);
    expect(c!.x).toBe(400);
    expect(b!.x - (a!.x + a!.w)).toBe(c!.x - (b!.x + b!.w)); // gap 120
    expect(distribute(items.slice(0, 2), "x")).toEqual([]);
  });

  it("tidies into a grid in reading order", () => {
    const many = [box("d", 300, 300), box("a", 0, 0), box("c", 500, 5), box("b", 200, 2)];
    const placed = place(many, tidy(many));
    const at = (id: string) => placed.find((i) => i.id === id)!;
    expect([at("a").x, at("a").y]).toEqual([0, 0]);
    expect([at("b").x, at("b").y]).toEqual([120, 0]);
    expect(at("c").y).toBe(100);
    expect(at("d").y).toBe(100);
  });

  it("never moves pinned items", () => {
    const withPin = [...items, box("p", 900, 900, 50, 50, { pinned: true })];
    for (const pos of [align(withPin, "left"), tidy(withPin), distribute(withPin, "y")]) expect(pos.some((p) => p.id === "p")).toBe(false);
  });
});

describe("find, slides, fit (B-046, B-047)", () => {
  const mk = (id: string, kind: BoardItem["kind"], x: number, y: number, w: number, h: number, text = ""): BoardItem =>
    ({ id, kind, x, y, w, h, z: 0, text, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null }) as BoardItem;

  it("finds text and live card titles in reading order", () => {
    const items = [mk("b", "sticky", 300, 0, 100, 100, "Budget risk"), mk("a", "sticky", 0, 0, 100, 100, "risk register"), mk("c", "card", 0, 200, 100, 100), mk("d", "sticky", 0, 400, 100, 100, "other")];
    items[2]!.ref_type = "task";
    items[2]!.ref_id = "t1";
    const refs = { "task:t1": { title: "Review RISK log" } };
    expect(findItems(items, refs, " Risk ").map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(findItems(items, refs, "")).toEqual([]);
  });

  it("orders frames as slides by rows, then left to right", () => {
    const items = [mk("f3", "frame", 0, 520, 400, 300, "Three"), mk("f2", "frame", 450, 20, 400, 300, "Two"), mk("f1", "frame", 0, 0, 400, 300, "One"), mk("s", "sticky", 10, 10, 50, 50)];
    expect(slides(items).map((s) => s.title)).toEqual(["One", "Two", "Three"]);
    expect(slides([mk("s", "sticky", 10, 20, 50, 60)])).toEqual([{ x: 10, y: 20, w: 50, h: 60, title: "", id: null, skip: false }]);
    expect(slides([])).toEqual([]);
  });

  it("fits a box in the screen and crops the SVG to a frame", () => {
    const v = fitBox({ x: 100, y: 100, w: 400, h: 200 }, 1000, 600, 50);
    expect(v.zoom).toBe(2.25);
    expect(v.x + 300 * v.zoom).toBe(500); // the box centre lands on the screen centre
    expect(v.y + 200 * v.zoom).toBe(300);
    const svg = toSvg([mk("f", "frame", 0, 0, 400, 300, "One"), mk("i", "image", 10, 10, 50, 50, "abc.png")], {}, "B", { box: { x: 0, y: 0, w: 400, h: 300 }, images: { "abc.png": "data:image/png;base64,AA" } });
    expect(svg).toContain('viewBox="0 0 400 300"');
    expect(svg).toContain('<image href="data:image/png;base64,AA"');
    expect(visibleBox({ x: -200, y: -100, zoom: 2 }, 800, 600)).toEqual({ x: 100, y: 50, w: 400, h: 300 });
    expect(union({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: -5, w: 10, h: 10 })).toEqual({ x: 0, y: -5, w: 15, h: 15 });
  });
});

describe("comments and dot-voting", () => {
  const comment = (id: string, to: string | null, extra: Partial<BoardItem> = {}): BoardItem => ({ ...box(id, 5, 5, 24, 24), kind: "comment", to_id: to, ...extra });

  it("anchors a comment at the top-right corner of its item and stacks several", () => {
    const s = box("s", 100, 200, 180, 140);
    const c1 = comment("c1", "s");
    const c2 = comment("c2", "s");
    const all = [s, c1, c2];
    expect(commentAnchor(c1, all)).toEqual({ x: 100 + 180 - 12, y: 200 - 12 });
    expect(commentAnchor(c2, all)).toEqual({ x: 100 + 180 - 12 - 28, y: 200 - 12 });
    // it follows the item
    expect(commentAnchor(c1, [{ ...s, x: 300, y: 0 }, c1])).toEqual({ x: 300 + 180 - 12, y: -12 });
    // free comments (or ones whose item is gone) stay where they were dropped
    expect(commentAnchor(comment("f", null, { x: 7, y: 9 }), all)).toEqual({ x: 7, y: 9 });
    expect(commentAnchor(comment("g", "missing", { x: 1, y: 2 }), all)).toEqual({ x: 1, y: 2 });
  });

  it("counts open comments only", () => {
    const list = [box("s", 0, 0), comment("a", "s"), comment("b", "s", { style: { resolved: true } })];
    expect(openComments(list).map((c) => c.id)).toEqual(["a"]);
    expect(commentsOf(list)).toHaveLength(2);
  });

  it("ignores comments in bounds, layout, search, and SVG export", () => {
    const s = box("s", 0, 0, 100, 80);
    const c = comment("c", "s", { x: 5000, y: 5000, text: "secret review note" });
    expect(bounds([s, c])).toEqual({ x: 0, y: 0, w: 100, h: 80 });
    expect(align([s, box("t", 200, 50, 100, 80), c], "left").map((p) => p.id)).toEqual(["s", "t"]);
    expect(findItems([s, c], {}, "secret")).toEqual([]);
    const svg = toSvg([s, c], {}, "t");
    expect(svg).not.toContain("secret review note");
    expect(svg).toContain('viewBox="-40 -60 180 180"');
  });

  it("ranks voted items, most first, ties in reading order, top ten", () => {
    const v = (id: string, x: number, y: number, votes?: number, kind: BoardItem["kind"] = "sticky") => ({ ...box(id, x, y, 100, 80, votes === undefined ? {} : { votes }), kind });
    const items = [v("low", 0, 0, 1), v("tieB", 300, 0, 3), v("top", 0, 300, 5), v("tieA", 0, 0, 3), v("none", 9, 9), v("zero", 9, 9, 0), v("frame", 0, 0, 9, "frame")];
    const r = voteResults(items, {});
    expect(r.map((x) => x.item.id)).toEqual(["top", "tieA", "tieB", "low"]);
    expect(r.map((x) => x.votes)).toEqual([5, 3, 3, 1]);
    expect(r[0]!.label).toBe("top");
    expect(totalVotes(items)).toBe(12);
    const many = Array.from({ length: 15 }, (_, n) => v(`m${n}`, n, 0, n + 1));
    expect(voteResults(many, {})).toHaveLength(10);
    expect(voteResults(many, {})[0]!.votes).toBe(15);
  });

  it("labels cards with their live title", () => {
    const card: BoardItem = { ...box("k", 0, 0), kind: "card", ref_type: "task", ref_id: "t1", text: "", style: { votes: 2 } };
    expect(voteResults([card], { "task:t1": { title: "Ship it" } })[0]!.label).toBe("Ship it");
  });
});

const arrow = (from: string, to: string): BoardItem => ({ ...box(`${from}>${to}`, 0, 0, 0, 0), kind: "connector", from_id: from, to_id: to });
const at = (items: BoardItem[], pos: ReturnType<typeof mindMapLayout>) => Object.fromEntries(place(items, pos).filter((i) => i.kind !== "connector").map((i) => [i.id, [i.x, i.y]]));
const overlap = (a: BoardItem, b: BoardItem) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("mind map layout", () => {
  it("lays a chain out to the right of the root, level by level", () => {
    const items = [box("r", 0, 0), box("a", 500, 300), box("b", -90, 40), arrow("r", "a"), arrow("a", "b")];
    expect(at(items, mindMapLayout(items, "r"))).toEqual({ r: [0, 0], a: [180, 0], b: [360, 0] });
  });

  it("centres siblings on their parent, in their current top-to-bottom order", () => {
    const items = [box("r", 0, 100), box("c", 700, 300), box("a", 300, 0), box("b", 100, 100), arrow("r", "a"), arrow("r", "b"), arrow("r", "c")];
    // heights 80 + gaps 24 → 288 in total, centred on the root's middle (140): top at -4
    expect(at(items, mindMapLayout(items, "r"))).toEqual({ r: [0, 100], a: [180, -4], b: [180, 100], c: [180, 204] });
  });

  it("never overlaps uneven subtrees", () => {
    const items = [box("r", 0, 0), box("a", 0, 0), box("b", 0, 50), box("a1", 0, 0), box("a2", 0, 10), box("a3", 0, 20, 100, 200), box("b1", 0, 5), box("a3x", 0, 0), box("a3y", 0, 1), arrow("r", "a"), arrow("r", "b"), arrow("a", "a1"), arrow("a", "a2"), arrow("a", "a3"), arrow("b", "b1"), arrow("a3", "a3x"), arrow("a3", "a3y")];
    const laid = place(items, mindMapLayout(items, "r")).filter((i) => i.kind !== "connector");
    for (let n = 0; n < laid.length; n++) for (let m = n + 1; m < laid.length; m++) expect(overlap(laid[n]!, laid[m]!), `${laid[n]!.id} / ${laid[m]!.id}`).toBe(false);
    const b = laid.find((i) => i.id === "b")!;
    const b1 = laid.find((i) => i.id === "b1")!;
    expect(b1.y + b1.h / 2).toBe(b.y + b.h / 2);
  });

  it("is safe with cycles and joins: each box is placed once", () => {
    const items = [box("r", 0, 0), box("a", 0, 0), box("b", 0, 100), box("j", 0, 50), arrow("r", "a"), arrow("r", "b"), arrow("a", "j"), arrow("b", "j"), arrow("j", "r"), arrow("j", "a")];
    const pos = mindMapLayout(items, "r");
    expect(pos.map((p) => p.id).sort()).toEqual(["a", "b", "j"]);
    expect(mindRoot(items, "j")).toBe("r");
  });

  it("grows to both sides from a root with four or more children", () => {
    const kids = ["a", "b", "c", "d"].map((id, n) => box(id, 300, n * 100));
    const items = [box("r", 400, 0), ...kids, ...kids.map((k) => arrow("r", k.id))];
    const laid = Object.fromEntries(place(items, mindMapLayout(items, "r")).map((i) => [i.id, i]));
    expect(laid.a!.x).toBe(580);
    expect(laid.b!.x).toBe(400 - 80 - 100);
    expect(laid.c!.x).toBe(580);
    expect(laid.d!.x).toBe(220);
    expect(laid.a!.y + 40).toBeLessThan(laid.c!.y + 40);
    expect(laid.r!.x).toBe(400);
  });

  it("keeps pinned boxes where they are but lays their children out from them", () => {
    const items = [box("r", 0, 0), box("p", 900, 700, 100, 80, { pinned: true }), box("k", 0, 0), arrow("r", "p"), arrow("p", "k")];
    const pos = mindMapLayout(items, "r");
    expect(pos.map((x) => x.id)).toEqual(["k"]);
    expect(at(items, pos).k).toEqual([1080, 700]);
  });

  it("finds the root by walking arrows backwards", () => {
    const items = [box("r", 0, 0), box("a", 0, 0), box("b", 0, 0), arrow("r", "a"), arrow("a", "b")];
    expect(mindRoot(items, "b")).toBe("r");
    expect(mindRoot(items, "r")).toBe("r");
  });

  it("adds a child or a sibling and lays the tree out", () => {
    const items = [box("r", 0, 0), box("a", 300, 0), arrow("r", "a")];
    const c = addMindNode(items, "a", "child")!;
    const child = c.items.find((i) => i.id === c.id)!;
    expect(child).toMatchObject({ kind: "sticky", text: "", x: 360, w: 100, h: 80 });
    expect(c.items.some((i) => i.kind === "connector" && i.from_id === "a" && i.to_id === c.id)).toBe(true);
    const s = addMindNode(items, "a", "sibling")!;
    const sib = s.items.find((i) => i.id === s.id)!;
    expect(sib.x).toBe(180);
    expect(sib.y).toBeGreaterThan(s.items.find((i) => i.id === "a")!.y);
    expect(addMindNode(items, "r", "sibling")).toBeNull();
  });
});

describe("kanban", () => {
  const col = { ...box("col", 100, 100, 260, 520), kind: "frame" as const, style: { kanban: "g", col: 1 } };

  it("stacks cards top to bottom below the title, in y order, at the column's width", () => {
    const items = [col, box("b", 120, 300, 100, 80), box("a", 150, 200, 100, 50), box("out", 900, 200)];
    expect(stackColumn(col, items)).toEqual([
      { id: "a", x: 120, y: 148, w: 220 },
      { id: "b", x: 120, y: 210, w: 220 },
    ]);
  });

  it("skips pinned cards", () => {
    expect(stackColumn(col, [col, box("a", 150, 200, 100, 50, { pinned: true })])).toEqual([]);
  });

  it("re-stacks the column a card was dropped in and the one it left, but not a column that moved", () => {
    const other = { ...col, id: "other", x: 400, style: { kanban: "g", col: 2 } };
    const moved = box("m", 420, 150, 100, 80); // dropped in `other`, came from `col`
    const stay = box("s", 130, 400, 100, 80);
    const items = [col, other, moved, stay];
    const pos = kanbanDrop(items, new Map([["m", { x: 130, y: 150 }]]));
    expect(pos).toContainEqual({ id: "s", x: 120, y: 148, w: 220 });
    expect(pos).toContainEqual({ id: "m", x: 420, y: 148, w: 220 });
    expect(kanbanDrop(items, new Map([["m", { x: 130, y: 150 }], ["other", { x: 0, y: 0 }]])).map((p) => p.id)).toEqual(["s"]);
  });

  it("makes three columns and appends a fourth", () => {
    const cols = newKanban({ x: 500, y: 300 }, []);
    expect(cols.map((c) => c.text)).toEqual(["To do", "Doing", "Done"]);
    expect(cols.map((c) => c.x - cols[0]!.x)).toEqual([0, 280, 560]);
    expect(new Set(cols.map((c) => c.style.kanban)).size).toBe(1);
    const more = addKanbanColumn(cols, cols[0]!)!;
    expect(more).toMatchObject({ x: cols[2]!.x + 280, y: cols[0]!.y, w: 260, h: 520, text: "New column", style: { kanban: cols[0]!.style.kanban, col: 3 } });
    expect(addKanbanColumn(cols, box("x", 0, 0))).toBeNull();
    // over existing content: placed to the right of it, clear of everything
    const busy = [box("s", 450, 280, 160, 100), box("t", 900, -40, 100, 80)];
    const placed = newKanban({ x: 500, y: 300 }, busy);
    expect([placed[0]!.x, placed[0]!.y]).toEqual([1120, -40]);
  });
});

describe("tables (B-049)", () => {
  const table = (text: string, style: BoardItem["style"] = {}): BoardItem => ({ ...box("t", 10, 20, 300, 90, style), kind: "table", text });

  it("parses TSV, padding ragged rows, and formats it back without tabs or newlines in cells", () => {
    expect(parseTable("a\tb\tc\nd")).toEqual([["a", "b", "c"], ["d", "", ""]]);
    expect(parseTable("")).toEqual([[""]]);
    expect(formatTable([["a\tb", "c\nd"], ["", "e"]])).toBe("a b\tc d\n\te");
    expect(parseTable(formatTable([["x", ""], ["", "y"]]))).toEqual([["x", ""], ["", "y"]]);
  });

  it("recognises spreadsheet and Markdown tables on paste, and nothing else", () => {
    expect(tableFromPaste("Name\tQty\r\nBolts\t4\r\nNuts\t")?.rows).toEqual([["Name", "Qty"], ["Bolts", "4"], ["Nuts", ""]]);
    expect(tableFromPaste("| a | b |\n|---|:-:|\n| 1 | 2 |\n")?.rows).toEqual([["a", "b"], ["1", "2"]]);
    expect(tableFromPaste("- one\n- two")).toBeNull();
    expect(tableFromPaste("just one line")).toBeNull();
    expect(tableFromPaste("a\nb\nc")).toBeNull();
    expect(tableFromPaste("one column\ttab only at the end?")?.rows).toEqual([["one column", "tab only at the end?"]]);
    const wide = tableFromPaste(Array.from({ length: 60 }, () => Array.from({ length: 15 }, () => "x").join("\t")).join("\n"))!;
    expect([wide.rows.length, wide.rows[0]!.length, wide.cutRows, wide.cutCols]).toEqual([50, 12, 10, 3]);
  });

  it("reads Excel's quoting: line breaks and quotes inside cells", () => {
    const got = tableFromPaste('Name\tNotes\n"Ana"\t"line one\nline two"\nBen\t"He said ""hi"""')!;
    expect(got.rows).toEqual([["Name", "Notes"], ["Ana", "line one line two"], ["Ben", 'He said "hi"']]);
    expect(parseDelimited('a,"b,c",""\r\n"x""y",z', ",")).toEqual([["a", "b,c", ""], ['x"y', "z"]]);
    expect(parseDelimited('say "hi"\tb', "\t")).toEqual([['say "hi"', "b"]]); // a quote inside a word is text
    expect(tableFromPaste("| **wip** | `x` |\n|---|---|\n| a | b |")?.rows[0]).toEqual(["wip", "x"]);
  });

  it("thins pen strokes and clamps text to what the server accepts", () => {
    const spiral = Array.from({ length: 1200 }, (_, n) => ({ x: Math.cos(n / 20) * (n / 4), y: Math.sin(n / 20) * (n / 4) }));
    const slim = simplifyStroke(spiral);
    expect(slim.length).toBeLessThanOrEqual(400);
    expect(slim[0]).toEqual(spiral[0]);
    expect(slim[slim.length - 1]).toEqual(spiral[spiral.length - 1]);
    const line = Array.from({ length: 500 }, (_, n) => ({ x: n, y: 0 }));
    expect(simplifyStroke(line)).toHaveLength(2); // a straight line needs two points
    const big = { ...box("d", 0, 0), kind: "drawing" as const, text: strokeToItem(spiral).text };
    expect(big.text.length).toBeGreaterThan(MAX_TEXT);
    const fixed = clampItem(big);
    expect(fixed.cut).toBe(true);
    expect(fixed.item.text.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(fixed.item.text.split(" ").every((p) => /^-?[\d.]+,-?[\d.]+$/.test(p))).toBe(true);
    const note = clampItem({ ...box("s", 0, 0), text: "x".repeat(MAX_TEXT + 50) });
    expect([note.cut, note.item.text.length]).toEqual([true, MAX_TEXT]);
    expect(clampItem(box("ok", 0, 0)).cut).toBe(false);
    const table = clampItem({ ...box("t", 0, 0), kind: "table", text: Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => "y".repeat(200)).join("\t")).join("\n") });
    expect(table.item.text.length).toBeLessThanOrEqual(MAX_TEXT);
  });

  it("wraps export text inside the box instead of running past it", () => {
    const w = (s: string) => s.length * 7; // a fixed-width font
    expect(wrapText("Our deployment pipeline was much faster", 150, 14, 99, w)).toEqual(["Our deployment", "pipeline was much", "faster"]);
    expect(wrapText("Supercalifragilisticexpialidocious", 70, 14, 99, w).every((l) => w(l) <= 70)).toBe(true);
    const cut = wrapText("one two three four five six seven eight", 60, 14, 2, w);
    expect(cut).toHaveLength(2);
    expect(cut[1]!.endsWith("…")).toBe(true);
    expect(wrapText("a\n\nb", 100, 14, 9, w)).toEqual(["a", "", "b"]);
    const svg = toSvg([{ ...box("s1", 0, 0, 180, 100), text: "Our deployment pipeline was much faster this sprint thanks to caching of docker layers & more" }], {}, "t");
    expect(svg).not.toContain("thanks t<"); // not cut mid-word at 60 characters
    expect(svg).toContain("of docker layers"); // it shrinks to fit instead of cutting words off
    expect(toSvg([{ ...box("s2", 0, 0, 180, 100), text: "R &amp; D" }], {}, "t")).toContain("R &amp;amp; D"); // text is escaped
    expect(svg).toContain("clip-path");
  });

  it("adds and removes rows and columns within 1..limits", () => {
    const rows = [["a", "b"], ["c", "d"]];
    expect(resizeTable(rows, 1, 1)).toEqual([["a", "b", ""], ["c", "d", ""], ["", "", ""]]);
    expect(resizeTable(rows, -1, 0)).toEqual([["a", "b"]]);
    expect(resizeTable(rows, -1, -1, { r: 0, c: 0 })).toEqual([["d"]]);
    expect(resizeTable([["x"]], -3, -3)).toEqual([["x"]]);
    expect(resizeTable([["x"]], 100, 100)).toHaveLength(50);
    expect(resizeTable([["x"]], 100, 100)[0]).toHaveLength(12);
    expect(rows).toEqual([["a", "b"], ["c", "d"]]); // input untouched
  });

  it("keeps the box and column widths in step when rows or columns change", () => {
    const t = table("a\tb\nc\td", { colWidths: [1, 3] });
    const more = resizedTable(t, 1, 1);
    expect(more.text).toBe("a\tb\t\nc\td\t\n\t\t");
    expect(more.h).toBe(135);
    expect(more.w).toBe(450);
    expect(more.style.colWidths).toEqual([75, 225, 150]);
    const less = resizedTable(more, -1, -1);
    expect([less.w, less.h]).toEqual([300, 90]);
    expect(less.style.colWidths).toEqual([75, 225]);
  });

  it("is findable, votable and drawn as a grid with clipped cell text", () => {
    const t = table("Name\tRole\nZoltan\tPlumber", { header: true });
    expect(itemText(t, {})).toBe("Name Role Zoltan Plumber");
    expect(findItems([t], {}, "plumber").map((i) => i.id)).toEqual(["t"]);
    expect(isVotable(t)).toBe(true);
    const svg = toSvg([t], {}, "T");
    expect(svg).toContain(">Zoltan</text>");
    expect(svg).toContain(">Plumber</text>");
    expect(svg).toContain('font-weight="700"');
    expect(svg).toContain("clip-path");
    expect(toSvg([{ ...t, style: { header: false } }], {}, "T")).not.toContain('font-weight="700"');
    expect(toSvg([table("<b>\t&")], {}, "T")).toContain("&lt;b&gt;");
  });
});

describe("N7-2: nothing is placed beyond the server's limits", () => {
  it("clampView keeps the middle of the screen and the saved offset within the board's limits", () => {
    const ok = { x: 120, y: 120, zoom: 1 };
    expect(clampView(ok, 800, 600)).toBe(ok);
    const far = clampView({ x: 1_000_000, y: -5_000_000, zoom: 0.56 }, 1500, 900);
    expect(Math.abs(far.x)).toBeLessThanOrEqual(MAX_COORD);
    expect(Math.abs(far.y)).toBeLessThanOrEqual(MAX_COORD);
    expect(Math.abs((1500 / 2 - far.x) / far.zoom)).toBeLessThanOrEqual(MAX_COORD);
    expect(clampView({ x: NaN, y: Infinity, zoom: 0 }, 800, 600)).toEqual({ x: 0, y: 0, zoom: 1 });
  });
  it("clampPlace moves an item back onto the board and returns the same object when it is fine", () => {
    const fine = box("a", 10, 10);
    expect(clampPlace(fine)).toBe(fine);
    const out = clampPlace(box("b", -1_785_950, 2_000_000));
    expect(out.x).toBe(-MAX_COORD);
    expect(out.y).toBe(MAX_COORD);
    expect(out.text).toBe("b");
  });
  it("words the server's refusals for people", () => {
    expect(refusedWhy("x is out of range")).toMatch(/too far from the rest of the board/);
    expect(refusedWhy("something else")).toBe("something else");
  });
});

describe("fitting text into a box (B-051)", () => {
  // every character 7 px wide at 14 px, so widths scale with the size and the tests do not depend on a canvas
  const at = (size: number) => (t: string) => Array.from(t).length * size * 0.5;
  const fit = (text: string, w: number, h: number, base = 15, bold = false) => fitInBox(text, w, h, base, bold, 10, (size) => at(size));
  const LONG = "We should review the quarterly deployment pipeline results with the whole platform team before Friday and agree who owns the follow ups";

  it("keeps the chosen size when the text fits", () => {
    const f = fit("Short note", 156, 116);
    expect(f.size).toBe(15);
    expect(f.more).toBe(false);
  });
  it("shrinks until it fits, never below the minimum", () => {
    const f = fit(LONG, 156, 90);
    expect(f.size).toBeLessThan(15);
    expect(f.size).toBeGreaterThanOrEqual(10);
    expect(f.height).toBeLessThanOrEqual(90.5);
    expect(f.more).toBe(false);
    const bigger = fit(LONG, 156, 90, 15);
    expect(bigger.size).toBe(f.size); // the largest size that fits
  });
  it("reports more when even the smallest size does not fit, showing only whole lines", () => {
    const f = fit(LONG.repeat(6), 156, 60);
    expect(f.size).toBe(10);
    expect(f.more).toBe(true);
    expect(f.shown).toBe(Math.floor(60.5 / 13.5));
    expect(f.shown).toBeLessThan(f.lines.length);
  });
  it("breaks a long unbroken word, keeps blank lines, never splits an emoji", () => {
    const f = fit("x".repeat(200), 100, 400);
    expect(f.lines.length).toBeGreaterThan(1);
    expect(f.lines.every((l) => at(f.size)(l) <= 100)).toBe(true);
    expect(fit("a\n\nb", 100, 100).lines).toEqual(["a", "", "b"]);
    const e = fit("🎉".repeat(60), 60, 400, 15);
    for (const l of e.lines) expect(l.replace(/🎉/gu, "")).toBe("");
    expect(wrapText("👨‍👩‍👧".repeat(10), 20, 14, 99, (t) => Array.from(t).length)).toSatisfy((ls: string[]) => ls.every((l) => l.replace(/👨‍👩‍👧/gu, "") === ""));
  });
  it("tells right-to-left text and cuts with an ellipsis that fits", () => {
    expect(textDir("שלום עולם")).toBe("rtl");
    expect(textDir("مرحبا")).toBe("rtl");
    expect(textDir("  12 Hello")).toBe("ltr");
    expect(ellipsize("hello world again", 50, at(14))).toMatch(/…$/);
    expect(at(14)(ellipsize("hello world again", 50, at(14)))).toBeLessThanOrEqual(50);
  });
  it("gives diamonds and ellipses less room than rectangles, and caches by text, size and box", () => {
    const base = { kind: "shape" as const, w: 200, h: 140, text: LONG, style: {} as BoardItem["style"] };
    const rect = fitItemText({ ...base, style: { shape: "rect" } });
    const diamond = fitItemText({ ...base, style: { shape: "diamond" } });
    expect(diamond.size).toBeLessThanOrEqual(rect.size);
    expect(diamond.more || diamond.size < rect.size).toBe(true);
    expect(fitItemText({ ...base, style: { shape: "rect" } })).toBe(rect); // same object: cached
  });
  it("Grow to fit makes the box tall enough, and offers nothing when the text fits", () => {
    const sticky = { id: "a", kind: "sticky", x: 0, y: 0, w: 180, h: 60, z: 0, text: LONG, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, updated_at: "" } as unknown as BoardItem;
    const g = growToFit(sticky);
    expect(g).not.toBeNull();
    const grown = { ...sticky, h: g!.h };
    const f = fitItemText(grown);
    expect(f.more).toBe(false);
    expect(f.size).toBe(15);
    expect(growToFit(grown)).toBeNull();
    expect(growToFit({ ...sticky, text: "" })).toBeNull();
  });
  it("exports shrink and mark overflow with the same function", () => {
    const sticky = { id: "z", kind: "sticky", x: 0, y: 0, w: 180, h: 140, z: 0, text: LONG.repeat(8), color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, updated_at: "" } as unknown as BoardItem;
    const svg = toSvg([sticky], {}, "t");
    expect(svg).toContain("font-size=\"10\"");
    expect(svg).toContain("…");
  });
  it("keeps indentation and repeated spaces like the canvas (pre-wrap)", () => {
    const m = (t: string) => Array.from(t).length;
    expect(wrapText("Plan:\n    - one   two", 40, 14, 99, m)).toEqual(["Plan:", "    - one   two"]);
    expect(wrapText("aaaa bbbb cccc", 9, 14, 99, m)).toEqual(["aaaa bbbb", "cccc"]); // a break drops the hanging space
    expect(wrapText("   ", 10, 14, 99, m)).toEqual([""]);
  });
  it("measures size L as bold on every kind, as the CSS draws it", () => {
    const item = (kind: "text" | "sticky") => ({ kind, w: 200, h: 100, style: { size: "l" as const } });
    expect(textSpec(item("text")).bold).toBe(true);
    expect(textSpec(item("sticky")).bold).toBe(true);
    expect(textSpec({ kind: "text", w: 200, h: 100, style: {} }).bold).toBe(false);
  });
  it("the export is measured and drawn with the fonts an exported image has", () => {
    expect(withFont(EXPORT_FONT, () => fontFamily())).toBe(EXPORT_FONT);
    const svg = toSvg([{ ...box("s", 0, 0, 180, 100), text: "Hello" }], {}, "t");
    expect(svg).toContain('font-family="system-ui');
    expect(svg).not.toContain("Inter");
    expect(fontFamily()).not.toBe(EXPORT_FONT); // the override ends with the export
  });
  it("wraps a 12,000-character word quickly", () => {
    const t0 = performance.now();
    const lines = wrapText("x".repeat(12_000), 156, 15, 99999, (t) => t.length * 7);
    expect(lines.every((l) => l.length * 7 <= 156)).toBe(true);
    expect(lines.join("")).toBe("x".repeat(12_000));
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
