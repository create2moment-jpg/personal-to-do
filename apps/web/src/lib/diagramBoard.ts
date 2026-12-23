/** A drawing made from words as items of a board (no React): placing it, finding it again, and changing it after its text.
 *  The items are ordinary shapes and arrows in one group. Each says which drawing it belongs to (`style.draw`), a box also the
 *  name the text gives it (`style.drawName`), and the first few boxes keep the whole text (`style.drawSrc`). The last two are
 *  words of the board: the server encrypts them on a locked one. */
import { moreShapeOf } from "./boardShapes";
import { type Box, type BoardItem, bounds, isBox, isPinned, newId } from "./board";
import { growToFit } from "./boardText";
import { groupOf } from "./boardGroups";
import { arrange, type Layout, type Rect, sizeBoxes } from "./diagramLayout";
import { type Diagram, type DiagramEdge, type DiagramNode, MAX_SOURCE, nameKey, type NodeShape, parseDiagram, removeBoxes, writeDiagram } from "./diagramText";

export const DRAW_COLORS: Record<NodeShape, string> = { rect: "blue", diamond: "yellow", ellipse: "green" };
/** How many boxes keep the text, so that it survives when one of them is deleted. */
const COPIES = 3;

export interface DrawingRef {
  id: string;
  group: string | null;
}
const drawOf = (i: BoardItem) => (typeof i.style.draw === "string" && i.style.draw ? i.style.draw : null);
/** A value still sealed (`enc1:`) on a board that is read is no name and no text: it counts as missing. */
const textOfStyle = (i: BoardItem, key: "drawName" | "drawSrc") => {
  const v = i.style[key];
  return typeof v === "string" && !v.startsWith("enc1:") ? v : null;
};

/** The one drawing the selected items belong to, or null. */
export function drawingOf(items: BoardItem[], sel: ReadonlySet<string>): DrawingRef | null {
  let found: DrawingRef | null = null;
  for (const i of items) {
    const id = sel.has(i.id) && isBox(i) ? drawOf(i) : null;
    if (!id) continue;
    const here = { id, group: groupOf(i) };
    if (found && (found.id !== here.id || found.group !== here.group)) return null;
    found = here;
  }
  return found;
}

/** The boxes of a drawing and every arrow between them. A copy of a drawing is in a group of its own, so it is another one. */
export function drawingParts(items: BoardItem[], ref: DrawingRef): { boxes: BoardItem[]; arrows: BoardItem[] } {
  const boxes = items.filter((i) => isBox(i) && drawOf(i) === ref.id && groupOf(i) === ref.group);
  const ids = new Set(boxes.map((b) => b.id));
  return { boxes, arrows: items.filter((i) => i.kind === "connector" && ids.has(i.from_id ?? "") && ids.has(i.to_id ?? "")) };
}

const shapeOf = (i: BoardItem): NodeShape => (i.style.shape === "diamond" || i.style.shape === "ellipse" ? i.style.shape : "rect");

/** The boxes and arrows as they are, as a drawing: names as the text gave them, else the words in the box. */
function asDrawing(boxes: BoardItem[], arrows: BoardItem[]) {
  const nodes = new Map<string, DiagramNode>();
  const keyOf = new Map<string, string>();
  for (const b of boxes) {
    const name = (textOfStyle(b, "drawName") ?? b.text).replace(/\s+/g, " ").trim();
    if (!name) continue;
    keyOf.set(b.id, nameKey(name));
    nodes.set(nameKey(name), { key: nameKey(name), name, shape: shapeOf(b) });
  }
  const edges = arrows.flatMap((c) => {
    const from = keyOf.get(c.from_id!);
    const to = keyOf.get(c.to_id!);
    return from && to && from !== to ? [{ from, to, label: c.text, dashed: c.style.line === "dashed", head: c.style.end !== "none", own: drawOf(c) !== null }] : [];
  });
  return { nodes, edges };
}

/** The text of a drawing: the one that was kept, brought in line with the board. What was deleted by hand (here or in another
 *  window) is taken out of it, so it does not come back; what is there and not named is added, so it is not marked to go.
 *  Without a kept text it is written from the items. */
export function drawingSource(items: BoardItem[], ref: DrawingRef): string {
  const { boxes, arrows } = drawingParts(items, ref);
  const here = asDrawing(boxes, arrows);
  const plain = (e: DiagramEdge & { own?: boolean }): DiagramEdge => ({ from: e.from, to: e.to, label: e.label, dashed: e.dashed, head: e.head });
  const kept = [...boxes].sort((a, b) => (a.id < b.id ? -1 : 1)).map((b) => textOfStyle(b, "drawSrc")).find((t) => t !== null);
  if (kept === undefined) return writeDiagram({ nodes: [...here.nodes.values()], edges: here.edges.map(plain), direction: null });
  const text = parseDiagram(kept);
  // a box is still there when a name or the words of one say so
  const words = new Set([...here.nodes.keys(), ...boxes.map((b) => nameKey(b.text))]);
  const nodes = text.nodes.filter((n) => words.has(n.key));
  const named = new Set(text.nodes.map((n) => n.key));
  const extra = boxes.flatMap((b) => {
    const name = textOfStyle(b, "drawName");
    const node = name === null || named.has(nameKey(name)) || named.has(nameKey(b.text)) ? undefined : here.nodes.get(nameKey(name));
    return node ? [node] : [];
  });
  const there = new Set([...nodes, ...extra].map((n) => n.key));
  const joined = new Set(here.edges.map((e) => edgeId(e.from, e.to)));
  const byWords = new Map(boxes.map((b) => [b.id, nameKey(b.text)]));
  for (const c of arrows) joined.add(edgeId(byWords.get(c.from_id!)!, byWords.get(c.to_id!)!));
  const gone = new Set(text.nodes.filter((n) => !words.has(n.key)).map((n) => n.key));
  const cut = new Set(text.edges.filter((e) => there.has(e.from) && there.has(e.to) && !joined.has(edgeId(e.from, e.to))).map((e) => edgeId(e.from, e.to)));
  // only the lines that name what is gone are touched; what is new is added at the end
  const left = gone.size || cut.size ? removeBoxes(kept, gone, cut) : kept;
  if (!extra.length) return left;
  const fresh = new Set(extra.map((n) => n.key));
  const more = here.edges.filter((e) => e.own && there.has(e.from) && there.has(e.to) && (fresh.has(e.from) || fresh.has(e.to))).map(plain);
  const used = new Set(more.flatMap((e) => [e.from, e.to]));
  const added = writeDiagram({ nodes: [...nodes.filter((n) => used.has(n.key)), ...extra], edges: more, direction: null });
  return `${left.replace(/\n+$/, "")}\n${added}`;
}

export interface Plan {
  /** All items of the board as they would be. */
  items: BoardItem[];
  /** The drawing's boxes, new and kept (they are selected after placing). */
  ids: string[];
  added: BoardItem[];
  removed: BoardItem[];
  /** Kept items whose words or shape change. */
  changed: BoardItem[];
  /** Kept boxes. */
  kept: number;
  /** Where the drawing is, for bringing it into view. */
  box: Box;
}

const edgeId = (from: string, to: string) => `${from}\u0000${to}`;
const arrowItem = (e: DiagramEdge, from: string, to: string, draw: string, z: number): BoardItem => ({
  id: newId(), kind: "connector", x: 0, y: 0, w: 0, h: 0, z, text: e.label, color: null,
  style: { end: e.head ? "arrow" : "none", fit: 1, draw, ...(e.dashed && { line: "dashed" as const }) },
  ref_type: null, ref_id: null, from_id: from, to_id: to,
});
/** A plain box whose words say what it is gets that shape. */
const wordShape = (name: string) => (/\b(database|db)\b/i.test(name) ? "cylinder" as const : /\bcloud\b/i.test(name) ? "cloud" as const : null);
const boxItem = (n: DiagramNode, at: Rect, draw: string, group: string | null, z: number): BoardItem => ({
  id: newId(), kind: "shape", ...at, z, text: n.name, color: DRAW_COLORS[n.shape],
  style: { shape: (n.shape === "rect" && wordShape(n.name)) || n.shape, draw, drawName: n.name, ...(group && { group }) },
  ref_type: null, ref_id: null, from_id: null, to_id: null,
});

/** The boxes with the text kept on the first of them (and on no other). */
function keepSource(boxes: BoardItem[], source: string): BoardItem[] {
  const src = source.slice(0, MAX_SOURCE);
  return boxes.map((b, n) => {
    const now = textOfStyle(b, "drawSrc");
    if (n < COPIES ? now === src : now === null) return b;
    const { drawSrc: _old, ...style } = b.style;
    return { ...b, style: n < COPIES ? { ...style, drawSrc: src } : style };
  });
}

/** A new drawing with its top left corner at `at`. */
export function newDrawing(diagram: Diagram, source: string, items: BoardItem[], at: { x: number; y: number }, layout: Layout = arrange(diagram)): Plan {
  const draw = newId();
  const group = diagram.nodes.length > 1 ? newId() : null;
  let z = Math.max(0, ...items.map((i) => i.z)) + 1;
  const byKey = new Map<string, BoardItem>();
  const boxes = keepSource(
    diagram.nodes.map((n) => {
      const p = layout.boxes.get(n.key)!;
      return boxItem(n, { x: Math.round(at.x + p.x), y: Math.round(at.y + p.y), w: p.w, h: p.h }, draw, group, z++);
    }),
    source,
  );
  diagram.nodes.forEach((n, i) => byKey.set(n.key, boxes[i]!));
  const arrows = diagram.edges.map((e) => arrowItem(e, byKey.get(e.from)!.id, byKey.get(e.to)!.id, draw, z++));
  const added = [...boxes, ...arrows];
  return { items: [...items, ...added], ids: boxes.map((b) => b.id), added, removed: [], changed: [], kept: 0, box: { x: at.x, y: at.y, w: layout.w, h: layout.h } };
}

const GAP = 24;
const meets = (a: Box, b: Box, by = GAP) => a.x < b.x + b.w + by && b.x < a.x + a.w + by && a.y < b.y + b.h + by && b.y < a.y + a.h + by;

/** A rename, only when it is plain: exactly one name went and exactly one came, at the same position in the order of the
 *  text and joined as the old one was (perhaps by more). The box keeps its place, words, comments and arrows. In every other case nothing is guessed. */
function renamed(before: Diagram, after: Diagram, match: Map<string, BoardItem>, free: BoardItem[]) {
  const now = new Set(after.nodes.map((n) => n.key));
  const was = new Set(before.nodes.map((n) => n.key));
  const gone = before.nodes.filter((n) => !now.has(n.key));
  const came = after.nodes.filter((n) => !was.has(n.key));
  if (gone.length !== 1 || came.length !== 1 || match.has(came[0]!.key)) return;
  const [o, n] = [gone[0]!.key, came[0]!.key];
  const box = free.find((b) => nameKey(textOfStyle(b, "drawName") ?? "") === o);
  const joins = (d: Diagram, key: string) => d.edges.flatMap((e) => (e.from === key ? [`>${e.to}`] : e.to === key ? [`<${e.from}`] : []));
  const old = joins(before, o);
  const next = new Set(joins(after, n));
  const same = before.nodes.indexOf(gone[0]!) === after.nodes.indexOf(came[0]!) && old.every((j) => next.has(j));
  if (box && same) match.set(n, box);
}

/** The drawing changed after its new text. Boxes are matched by name: what was moved stays where it is, words written into a
 *  box stay, new boxes stand beside their neighbour and what the text no longer has goes (pinned items stay). */
export function changedDrawing(diagram: Diagram, source: string, items: BoardItem[], ref: DrawingRef, seen: string = drawingSource(items, ref)): Plan {
  // what the person was shown: only that can be taken away by their text. What came meanwhile stays.
  const before = parseDiagram(seen);
  const oldNodes = new Map(before.nodes.map((n) => [n.key, n]));
  const oldEdges = new Map(before.edges.map((e) => [edgeId(e.from, e.to), e]));
  const { boxes, arrows } = drawingParts(items, ref);

  // ---- which box is which: by the name the text gave it, then by the words in it
  const match = new Map<string, BoardItem>();
  const taken = new Set<string>();
  const wanted = new Set(diagram.nodes.map((n) => n.key));
  for (const by of [(b: BoardItem) => textOfStyle(b, "drawName"), (b: BoardItem) => b.text]) {
    for (const b of boxes) {
      const words = by(b);
      const key = words ? nameKey(words) : "";
      if (!taken.has(b.id) && wanted.has(key) && !match.has(key)) {
        match.set(key, b);
        taken.add(b.id);
      }
    }
  }
  renamed(before, diagram, match, boxes.filter((b) => !taken.has(b.id)));
  for (const b of match.values()) taken.add(b.id);
  // a box whose name the text no longer has goes (not a second box of a name it has); one that never had a name from the
  // text is not the drawing's to remove
  const goes = boxes.filter((b) => {
    const name = textOfStyle(b, "drawName");
    return !taken.has(b.id) && name !== null && oldNodes.has(nameKey(name)) && !wanted.has(nameKey(name)) && !isPinned(b);
  });
  const gone = new Set(goes.map((b) => b.id));

  // (never folded here: what is there stays, and a new box goes beside its neighbour)
  const direction = diagram.direction ?? (before.nodes.length ? arrange(before).direction : null);
  const sizes = sizeBoxes(diagram.nodes);
  const layout = arrange({ ...diagram, direction }, sizes, false);
  const flat = layout.direction === "LR";

  // ---- kept boxes: the same place, the new words unless the owner wrote their own
  const changed: BoardItem[] = [];
  const next = new Map<string, BoardItem>();
  for (const n of diagram.nodes) {
    const b = match.get(n.key);
    if (!b) continue;
    const was = oldNodes.get(nameKey(textOfStyle(b, "drawName") ?? b.text));
    const untouched = textOfStyle(b, "drawName") !== null && b.text === textOfStyle(b, "drawName");
    const text = untouched ? n.name : b.text;
    // a shape the text form has no word for (database, cloud…) is left as it is
    const own = moreShapeOf(b) !== null;
    const shape = !own && was && shapeOf(b) === was.shape ? n.shape : shapeOf(b);
    let out: BoardItem = { ...b, text, style: { ...b.style, drawName: n.name } };
    if (shape !== shapeOf(b)) {
      out.style.shape = shape;
      if (b.color === DRAW_COLORS[shapeOf(b)]) out.color = DRAW_COLORS[shape];
    }
    if (!isPinned(b) && (text !== b.text || shape !== shapeOf(b))) {
      // bigger when the new words need it, around the same middle
      const w = Math.max(b.w, shape !== shapeOf(b) ? sizes.get(n.key)!.w : 0);
      const h = growToFit({ ...out, w })?.h ?? (shape !== shapeOf(b) ? Math.max(b.h, sizes.get(n.key)!.h) : b.h);
      out = { ...out, w, h, x: Math.round(b.x - (w - b.w) / 2), y: Math.round(b.y - (h - b.h) / 2) };
    }
    if (text !== b.text || shape !== shapeOf(b)) changed.push(out);
    next.set(n.key, out);
  }

  // ---- new boxes: where the layout has them as seen from a neighbour that is already there
  let z = Math.max(0, ...items.map((i) => i.z)) + 1;
  const solid: Box[] = [...items.filter((i) => isBox(i) && i.kind !== "frame" && !gone.has(i.id) && !taken.has(i.id)), ...next.values()];
  const waiting = diagram.nodes.filter((n) => !match.has(n.key));
  const added: BoardItem[] = [];
  const made = new Map<string, BoardItem>();
  while (waiting.length) {
    let pick = 0;
    let near: string | undefined;
    for (let i = 0; i < waiting.length && !near; i++) {
      const k = waiting[i]!.key;
      const link = diagram.edges.find((e) => e.to === k && next.has(e.from)) ?? diagram.edges.find((e) => e.from === k && next.has(e.to));
      if (link) [pick, near] = [i, link.to === k ? link.from : link.to];
    }
    const n = waiting.splice(pick, 1)[0]!;
    const p = layout.boxes.get(n.key)!;
    let at: Rect;
    if (near) {
      const a = next.get(near)!;
      const q = layout.boxes.get(near)!;
      at = { x: a.x + a.w / 2 + (p.x + p.w / 2 - q.x - q.w / 2) - p.w / 2, y: a.y + a.h / 2 + (p.y + p.h / 2 - q.y - q.h / 2) - p.h / 2, w: p.w, h: p.h };
    } else {
      const all = bounds([...next.values()]) ?? bounds(boxes) ?? { x: 0, y: 0, w: 0, h: 0 };
      at = flat ? { x: all.x, y: all.y + all.h + 2 * GAP, w: p.w, h: p.h } : { x: all.x + all.w + 2 * GAP, y: all.y, w: p.w, h: p.h };
    }
    // taken: step aside, to one side and then the other
    const step = (flat ? at.h : at.w) + GAP + 8;
    const from = flat ? at.y : at.x;
    for (let i = 1; i < 200 && solid.some((s) => meets(at, s, GAP - 8)); i++) {
      const moved = from + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * step;
      at = flat ? { ...at, y: moved } : { ...at, x: moved };
    }
    const item = boxItem(n, { x: Math.round(at.x), y: Math.round(at.y), w: at.w, h: at.h }, ref.id, ref.group, z++);
    solid.push(item);
    next.set(n.key, item);
    made.set(n.key, item);
    added.push(item);
  }

  // ---- arrows
  const keyOf = new Map([...match].map(([k, b]) => [b.id, k]));
  const wantedEdges = new Map(diagram.edges.map((e) => [edgeId(e.from, e.to), e]));
  const there = new Set<string>();
  const rewritten = new Map<string, BoardItem>();
  const removed: BoardItem[] = [...goes];
  for (const c of items) {
    if (c.kind !== "connector") continue;
    if (gone.has(c.from_id ?? "") || gone.has(c.to_id ?? "")) removed.push(c);
  }
  for (const c of arrows) {
    if (removed.includes(c)) continue;
    const from = keyOf.get(c.from_id!);
    const to = keyOf.get(c.to_id!);
    if (from === undefined || to === undefined) continue;
    const id = edgeId(from, to);
    // the names these two had in the old text (a box can have been found again by its words)
    const oldId = edgeId(nameKey(textOfStyle(match.get(from)!, "drawName") ?? ""), nameKey(textOfStyle(match.get(to)!, "drawName") ?? ""));
    const was = oldEdges.get(oldId);
    const e = wantedEdges.get(id);
    if (!e) {
      // gone from the text; an arrow the owner drew or moved there stays
      if (was && drawOf(c) === ref.id) removed.push(c);
      continue;
    }
    there.add(id);
    if (drawOf(c) !== ref.id || !was) continue;
    let out = c;
    if (c.text === was.label && e.label !== was.label) out = { ...out, text: e.label };
    if (e.dashed !== was.dashed) out = { ...out, style: { ...out.style, line: e.dashed ? "dashed" : undefined } };
    if (e.head !== was.head) out = { ...out, style: { ...out.style, end: e.head ? "arrow" : "none" } };
    if (out !== c) {
      rewritten.set(c.id, out);
      changed.push(out);
    }
  }
  for (const [id, e] of wantedEdges) if (!there.has(id)) added.push(arrowItem(e, next.get(e.from)!.id, next.get(e.to)!.id, ref.id, z++));

  // ---- put together: the text on the first boxes of the drawing
  const mine = diagram.nodes.map((n) => next.get(n.key)!);
  const others = boxes.filter((b) => !taken.has(b.id) && !gone.has(b.id));
  const final = new Map(keepSource([...mine, ...others], source).map((b) => [b.id, b]));
  const goneIds = new Set([...removed.map((i) => i.id), ...items.filter((i) => i.kind === "comment" && gone.has(i.to_id ?? "")).map((i) => i.id)]);
  const newIds = new Set(added.map((i) => i.id));
  const out = [
    ...items.filter((i) => !goneIds.has(i.id)).map((i) => final.get(i.id) ?? rewritten.get(i.id) ?? i),
    ...added.map((i) => final.get(i.id) ?? i),
  ];
  return {
    items: out,
    ids: [...final.keys()],
    added: out.filter((i) => newIds.has(i.id)),
    removed,
    changed: changed.map((i) => final.get(i.id) ?? i),
    kept: match.size,
    box: bounds([...final.values()]) ?? { x: 0, y: 0, w: 0, h: 0 },
  };
}

/** The boxes a change would remove that hold more than the text: own words, comments or votes. */
export function lostByRemoving(plan: Plan, items: BoardItem[]): { name: string; what: string }[] {
  return plan.removed.filter(isBox).flatMap((b) => {
    const what = [
      textOfStyle(b, "drawName") !== b.text && "your own words",
      items.some((i) => i.kind === "comment" && i.to_id === b.id) && "comments",
      !!b.style.votes && "votes",
    ].filter(Boolean);
    return what.length ? [{ name: b.text, what: what.join(" and ") }] : [];
  });
}

/** A free place for something w × h, in the part of the board that is seen if it has one, else beside what is there. */
export function freePlace(items: BoardItem[], view: Box, w: number, h: number): { x: number; y: number } {
  const solid = items.filter(isBox);
  const free = (x: number, y: number) => !solid.some((s) => meets({ x, y, w, h }, s, 40));
  const round = (v: number) => Math.round(v / 10) * 10;
  const mid = { x: round(view.x + (view.w - w) / 2), y: round(view.y + (view.h - h) / 2) };
  if (free(mid.x, mid.y)) return mid;
  const step = Math.max(40, round(Math.max(view.w, view.h) / 30));
  const spots: { x: number; y: number; d: number }[] = [];
  for (let x = round(view.x + 20); x + w <= view.x + view.w - 20; x += step)
    for (let y = round(view.y + 20); y + h <= view.y + view.h - 20; y += step) spots.push({ x, y, d: Math.hypot(x - mid.x, y - mid.y) });
  spots.sort((a, b) => a.d - b.d);
  const spot = spots.find((s) => free(s.x, s.y));
  if (spot) return { x: spot.x, y: spot.y };
  // nothing free in sight: right of or below everything, whichever is nearer
  const all = bounds(solid)!;
  const right = { x: round(all.x + all.w + 100), y: round(Math.max(all.y, Math.min(mid.y, all.y + all.h - h))) };
  const under = { x: round(Math.max(all.x, Math.min(mid.x, all.x + all.w - w))), y: round(all.y + all.h + 100) };
  const far = (p: { x: number; y: number }) => Math.hypot(p.x - mid.x, p.y - mid.y);
  return far(right) <= far(under) ? right : under;
}
