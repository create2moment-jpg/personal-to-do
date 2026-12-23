/** Where the boxes of a drawing made from words go (no React): layers from the top or from the left, few crossings, one size
 *  per layer, equal gaps, a tree centred over its branches, a ring as a loop, separate parts side by side. The same input
 *  always gives the same picture. The arrows are fitted afterwards (boardFit). */
import { growToFit, textWidth } from "./boardText";
import type { Diagram, DiagramNode, Direction, NodeShape } from "./diagramText";

export interface Size {
  w: number;
  h: number;
}
export interface Rect extends Size {
  x: number;
  y: number;
}
export interface Layout {
  direction: Direction;
  boxes: Map<string, Rect>;
  w: number;
  h: number;
}

const WIDTHS = [160, 180, 200, 220, 240] as const;
const MIN_H: Record<NodeShape, number> = { rect: 60, ellipse: 72, diamond: 92 };

const itemOf = (n: DiagramNode, w: number, h: number) => ({ id: "m", kind: "shape" as const, x: 0, y: 0, w, h, z: 0, text: n.name, color: null, style: { shape: n.shape }, ref_type: null, ref_id: null, from_id: null, to_id: null });
/** The height at which the words show in full at their normal size. */
const heightFor = (n: DiagramNode, w: number) => growToFit(itemOf(n, w, MIN_H[n.shape]))?.h ?? MIN_H[n.shape];
/** The room for words in a box of this shape and width. */
const roomIn = (shape: NodeShape, w: number) => w * (shape === "ellipse" ? Math.SQRT1_2 : shape === "diamond" ? 0.5 : 1) - (shape === "rect" ? 19 : shape === "ellipse" ? 12 : 8);
const longestWord = (name: string) => Math.max(0, ...name.split(/\s+/).map((w) => textWidth(w, 15)));

/** A size for every box: one width for the whole drawing where the words allow it, as high as the words need. */
export function sizeBoxes(nodes: DiagramNode[]): Map<string, Size> {
  const rects = nodes.filter((n) => n.shape === "rect");
  const width = WIDTHS.find((w) => rects.every((n) => longestWord(n.name) <= roomIn("rect", w) && heightFor(n, w) <= 84)) ?? WIDTHS[WIDTHS.length - 1]!;
  const out = new Map<string, Size>();
  for (const n of nodes) {
    let w: number = width;
    // a diamond and an ellipse hold less: they grow wider before they grow tall
    if (n.shape !== "rect") while (w < 280 && (longestWord(n.name) > roomIn(n.shape, w) || heightFor(n, w) > MIN_H[n.shape])) w += 20;
    out.set(n.key, { w, h: Math.ceil(heightFor(n, w) / 2) * 2 });
  }
  return out;
}

// Everything below is written for a drawing that runs downwards: "main" is down, "cross" is sideways. One that runs to the
// right is the same with the two swapped.
interface Node {
  key: string;
  /** Cross size and main size. */
  w: number;
  h: number;
}
interface Edge {
  from: string;
  to: string;
}
interface Placed {
  key: string;
  /** Centre across, and where its layer starts. */
  c: number;
  m: number;
  w: number;
  h: number;
}
interface Gaps {
  cross: number;
  main: number;
}
/** A place that only holds a long arrow's way through a layer. */
const dummy = (key: string) => key.startsWith("\u0000");

/** Arrows turned round so that none runs in a circle (depth first, in the order of the text). */
function acyclic(nodes: Node[], edges: Edge[]): Edge[] {
  const next = new Map<string, number[]>(nodes.map((n) => [n.key, []]));
  const into = new Set(edges.map((e) => e.to));
  edges.forEach((e, i) => next.get(e.from)!.push(i));
  const state = new Map<string, 1 | 2>();
  const out = edges.map((e) => ({ ...e }));
  const visit = (key: string) => {
    state.set(key, 1);
    for (const i of next.get(key)!) {
      const t = edges[i]!.to;
      if (state.get(t) === 1) out[i] = { from: t, to: key };
      else if (!state.has(t)) visit(t);
    }
    state.set(key, 2);
  };
  for (const n of [...nodes.filter((n) => !into.has(n.key)), ...nodes]) if (!state.has(n.key)) visit(n.key);
  return out;
}

/** One size per layer. */
function levelSizes(layers: Node[][]) {
  for (const layer of layers) {
    const real = layer.filter((n) => !dummy(n.key));
    const w = Math.max(0, ...real.map((n) => n.w));
    const h = Math.max(0, ...real.map((n) => n.h));
    for (const n of real) Object.assign(n, { w, h });
  }
}

/** Each layer starts one gap after the one before it. */
function stack(layers: Node[][], centre: ReadonlyMap<string, number>, gap: number): Placed[] {
  let at = 0;
  return layers.flatMap((layer) => {
    const h = Math.max(0, ...layer.map((n) => n.h));
    const m = at;
    at += h + gap;
    return layer.filter((n) => !dummy(n.key)).map((n) => ({ key: n.key, c: centre.get(n.key)!, m, w: n.w, h: n.h }));
  });
}

/** A tree: every branch has room of its own and each box is centred over its branches. */
function tree(nodes: Node[], edges: Edge[], root: string, gap: Gaps): Placed[] {
  const byKey = new Map(nodes.map((n) => [n.key, { ...n }]));
  const kids = new Map<string, string[]>(nodes.map((n) => [n.key, []]));
  for (const e of edges) kids.get(e.from)!.push(e.to);
  const layers: Node[][] = [];
  const dig = (k: string, d: number) => {
    (layers[d] ??= []).push(byKey.get(k)!);
    for (const c of kids.get(k)!) dig(c, d + 1);
  };
  dig(root, 0);
  levelSizes(layers);
  const width = new Map<string, number>();
  const below = (k: string) => kids.get(k)!.reduce((sum, c) => sum + width.get(c)! + gap.cross, -gap.cross);
  const measure = (k: string) => {
    for (const c of kids.get(k)!) measure(c);
    width.set(k, Math.max(byKey.get(k)!.w, below(k)));
  };
  measure(root);
  const centre = new Map<string, number>();
  const placeAt = (k: string, left: number) => {
    const list = kids.get(k)!;
    let at = left + (width.get(k)! - below(k)) / 2;
    for (const c of list) {
      placeAt(c, at);
      at += width.get(c)! + gap.cross;
    }
    centre.set(k, list.length ? (centre.get(list[0]!)! + centre.get(list[list.length - 1]!)!) / 2 : left + width.get(k)! / 2);
  };
  placeAt(root, 0);
  return stack(layers, centre, gap.main);
}

/** A plain ring of arrows, drawn as a loop: out along one side and back along the other. */
function ring(order: Node[], gap: Gaps, first: 0 | 1): Placed[] {
  const w = Math.max(...order.map((n) => n.w));
  const h = Math.max(...order.map((n) => n.h));
  const n = order.length;
  const step = w + Math.max(96, gap.cross);
  const at = (i: number, track: number, row: number): Placed => ({ key: order[i]!.key, c: track * step, m: row * (h + gap.main), w, h });
  if (n === 2) return [at(0, 0, 0), at(1, 1, 1)];
  const top = n % 2; // an odd ring starts with one box alone at the top, between the two sides
  const half = (n - top) / 2;
  const out: Placed[] = top ? [at(0, 0.5, 0)] : [];
  for (let i = 0; i < half; i++) out.push(at(top + i, first, top + i));
  for (let i = 0; i < half; i++) out.push(at(top + half + i, 1 - first, top + half - 1 - i));
  return out;
}

/** The least moves that put the values in order with their gaps (pool adjacent violators, weighted). */
function spread(wish: number[], weight: number[], sep: number[]): number[] {
  const offset = [0];
  for (const s of sep) offset.push(offset[offset.length - 1]! + s);
  const blocks: { sum: number; weight: number; n: number }[] = [];
  wish.forEach((x, i) => {
    let b = { sum: (x - offset[i]!) * weight[i]!, weight: weight[i]!, n: 1 };
    while (blocks.length && blocks[blocks.length - 1]!.sum / blocks[blocks.length - 1]!.weight >= b.sum / b.weight) {
      const a = blocks.pop()!;
      b = { sum: a.sum + b.sum, weight: a.weight + b.weight, n: a.n + b.n };
    }
    blocks.push(b);
  });
  let i = 0;
  return blocks.flatMap((b) => Array.from({ length: b.n }, () => b.sum / b.weight + offset[i++]!));
}

/** Layers for any other graph. */
function layered(nodes: Node[], edges: Edge[], gap: Gaps): Placed[] {
  const down = acyclic(nodes, edges);
  const preds = new Map<string, string[]>(nodes.map((n) => [n.key, []]));
  const succs = new Map<string, string[]>(nodes.map((n) => [n.key, []]));
  for (const e of down) {
    succs.get(e.from)!.push(e.to);
    preds.get(e.to)!.push(e.from);
  }
  // the longest way from a start decides the layer
  const rank = new Map<string, number>();
  const rankOf = (k: string): number => {
    let r = rank.get(k);
    if (r === undefined) {
      r = Math.max(-1, ...preds.get(k)!.map(rankOf)) + 1;
      rank.set(k, r);
    }
    return r;
  };
  for (const n of nodes) rankOf(n.key);
  // a start stands right before what it leads to
  for (const n of nodes) if (!preds.get(n.key)!.length && succs.get(n.key)!.length) rank.set(n.key, Math.min(...succs.get(n.key)!.map((s) => rank.get(s)!)) - 1);

  // long arrows get a place in every layer they pass, so that nothing stands in their way
  const all = new Map<string, Node>(nodes.map((n) => [n.key, { ...n }]));
  const above = new Map<string, string[]>(nodes.map((n) => [n.key, []]));
  const below = new Map<string, string[]>(nodes.map((n) => [n.key, []]));
  const link = (a: string, b: string) => {
    below.get(a)!.push(b);
    above.get(b)!.push(a);
  };
  down.forEach((e, i) => {
    let prev = e.from;
    for (let r = rank.get(e.from)! + 1; r < rank.get(e.to)!; r++) {
      const key = `\u0000${i}:${r}`;
      all.set(key, { key, w: 0, h: 0 });
      rank.set(key, r);
      above.set(key, []);
      below.set(key, []);
      link(prev, key);
      prev = key;
    }
    link(prev, e.to);
  });

  // a first order by walking down from the starts, in the order of the text
  const layers: string[][] = Array.from({ length: Math.max(...rank.values()) + 1 }, () => []);
  const seen = new Set<string>();
  const walk = (k: string) => {
    if (seen.has(k)) return;
    seen.add(k);
    layers[rank.get(k)!]!.push(k);
    for (const s of below.get(k)!) walk(s);
  };
  for (const n of nodes) if (!above.get(n.key)!.length) walk(n.key);
  for (const k of all.keys()) walk(k);

  // then fewer crossings: every box towards the middle of its neighbours, and neighbours swapped while that helps
  const pos = new Map<string, number>();
  const number = () => layers.forEach((l) => l.forEach((k, i) => pos.set(k, i)));
  const crossed = (a: string, b: string, side: Map<string, string[]>) => {
    let n = 0;
    for (const x of side.get(a)!) for (const y of side.get(b)!) if (pos.get(x)! > pos.get(y)!) n++;
    return n;
  };
  const total = () => {
    let n = 0;
    for (const l of layers) for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) n += crossed(l[i]!, l[j]!, below);
    return n;
  };
  number();
  let best = layers.map((l) => [...l]);
  let least = total();
  for (let round = 0; round < 12 && least > 0; round++) {
    const side = round % 2 ? below : above;
    for (const layer of round % 2 ? [...layers].reverse() : layers) {
      const mid = new Map(layer.map((k) => [k, side.get(k)!.length ? side.get(k)!.reduce((s, x) => s + pos.get(x)!, 0) / side.get(k)!.length : pos.get(k)!]));
      layer.sort((a, b) => mid.get(a)! - mid.get(b)! || pos.get(a)! - pos.get(b)!);
      layer.forEach((k, i) => pos.set(k, i));
      for (let i = 0; i + 1 < layer.length; i++) {
        const [a, b] = [layer[i]!, layer[i + 1]!];
        if (crossed(a, b, above) + crossed(a, b, below) > crossed(b, a, above) + crossed(b, a, below)) {
          layer[i] = b;
          layer[i + 1] = a;
          pos.set(a, i + 1);
          pos.set(b, i);
        }
      }
    }
    const now = total();
    if (now < least) {
      least = now;
      best = layers.map((l) => [...l]);
    }
  }
  layers.splice(0, layers.length, ...best);

  const sized = layers.map((l) => l.map((k) => all.get(k)!));
  levelSizes(sized);
  const seps = layers.map((l) => l.slice(1).map((k, i) => (all.get(l[i]!)!.w + all.get(k)!.w) / 2 + (dummy(k) || dummy(l[i]!) ? gap.cross / 2 : gap.cross)));
  const centre = new Map<string, number>();
  layers.forEach((l, n) => spread(l.map(() => 0), l.map(() => 1), seps[n]!).forEach((c, i) => centre.set(l[i]!, c)));
  const settle = (side: Map<string, string[]>, order: number[]) => {
    for (const n of order) {
      const l = layers[n]!;
      const wish: number[] = [];
      const weight: number[] = [];
      for (const k of l) {
        const near = side.get(k)!;
        const at = near.map((x) => centre.get(x)!);
        // over the middle of the outermost neighbours; a long arrow stays straight before a box gives way
        wish.push(near.length ? (Math.min(...at) + Math.max(...at)) / 2 : centre.get(k)!);
        weight.push(!near.length ? 0.01 : dummy(k) && near.every(dummy) ? 8 : dummy(k) ? 3 : 1);
      }
      spread(wish, weight, seps[n]!).forEach((c, i) => centre.set(l[i]!, c));
    }
  };
  const top = layers.map((_, i) => i);
  for (let round = 0; round < 6; round++) {
    settle(above, top);
    settle(below, [...top].reverse());
  }
  settle(above, top.slice(1));
  // a box with several ways out stands in the middle over them
  settle(below, [...top].reverse().slice(1));
  return stack(sized, centre, gap.main);
}

/** The parts that arrows hold together, each in the order of the text. */
function parts(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] }[] {
  const up = new Map(nodes.map((n) => [n.key, n.key]));
  const find = (k: string): string => {
    const p = up.get(k)!;
    if (p === k) return k;
    const r = find(p);
    up.set(k, r);
    return r;
  };
  for (const e of edges) up.set(find(e.from), find(e.to));
  const out = new Map<string, { nodes: Node[]; edges: Edge[] }>();
  for (const n of nodes) {
    const r = find(n.key);
    if (!out.has(r)) out.set(r, { nodes: [], edges: [] });
    out.get(r)!.nodes.push(n);
  }
  for (const e of edges) out.get(find(e.from))!.edges.push(e);
  return [...out.values()];
}

/** One part, laid out the way its shape asks: a tree, a ring, or layers. */
function one({ nodes, edges }: { nodes: Node[]; edges: Edge[] }, gap: Gaps, direction: Direction): Placed[] {
  const into = new Map<string, number>(nodes.map((n) => [n.key, 0]));
  const next = new Map<string, string[]>(nodes.map((n) => [n.key, []]));
  for (const e of edges) {
    into.set(e.to, into.get(e.to)! + 1);
    next.get(e.from)!.push(e.to);
  }
  const roots = nodes.filter((n) => !into.get(n.key));
  if (edges.length === nodes.length - 1 && roots.length === 1 && [...into.values()].every((v) => v <= 1)) return tree(nodes, edges, roots[0]!.key, gap);
  if (nodes.length > 1 && edges.length === nodes.length && nodes.every((n) => into.get(n.key) === 1 && next.get(n.key)!.length === 1)) {
    const byKey = new Map(nodes.map((n) => [n.key, n]));
    const order = [nodes[0]!];
    while (order.length < nodes.length) order.push(byKey.get(next.get(order[order.length - 1]!.key)![0]!)!);
    return ring(order, gap, direction === "TD" ? 1 : 0);
  }
  return layered(nodes, edges, gap);
}

/** Lay out a drawing in one direction; the top left corner of what comes out is at 0, 0. */
export function layoutDiagram(d: Pick<Diagram, "nodes" | "edges">, sizes: ReadonlyMap<string, Size>, direction: Direction): Layout {
  const flat = direction === "LR";
  const nodes: Node[] = d.nodes.map((n) => {
    const s = sizes.get(n.key)!;
    return { key: n.key, w: flat ? s.h : s.w, h: flat ? s.w : s.h };
  });
  const labels = Math.ceil(Math.max(0, ...d.edges.map((e) => (e.label ? textWidth(e.label, 13) : 0))));
  const gap: Gaps = flat ? { cross: 28, main: Math.max(72, labels + 56) } : { cross: Math.max(36, Math.min(160, labels - 100)), main: labels ? 76 : 60 };

  const blocks = parts(nodes, d.edges).map((p) => {
    const placed = one(p, gap, direction);
    const left = Math.min(...placed.map((n) => n.c - n.w / 2));
    for (const n of placed) n.c -= left;
    return { placed, w: Math.max(...placed.map((n) => n.c + n.w / 2)), h: Math.max(...placed.map((n) => n.m + n.h)), single: p.nodes.length === 1 };
  });
  // parts side by side, in rows when they get too wide; boxes with no arrow come last, together
  const limit = Math.max(flat ? 800 : 1400, ...blocks.map((b) => b.w));
  const boxes = new Map<string, Rect>();
  let c = 0;
  let m = 0;
  let row = 0;
  let width = 0;
  let height = 0;
  let loose = false;
  for (const b of [...blocks.filter((b) => !b.single), ...blocks.filter((b) => b.single)]) {
    const space = b.single && loose ? gap.cross : gap.cross * 2;
    if (c > 0 && c + space + b.w > limit) {
      m += row + gap.main;
      c = 0;
      row = 0;
    } else if (c > 0) c += space;
    for (const n of b.placed) {
      const at = { x: Math.round(c + n.c - n.w / 2), y: Math.round(m + n.m), w: n.w, h: n.h };
      boxes.set(n.key, flat ? { x: at.y, y: at.x, w: at.h, h: at.w } : at);
    }
    c += b.w;
    row = Math.max(row, b.h);
    width = Math.max(width, c);
    height = Math.max(height, m + row);
    loose = b.single;
  }
  return { direction, boxes, w: Math.round(flat ? height : width), h: Math.round(flat ? width : height) };
}

// A long flow is a thin strip that nobody can read on a screen: it goes on in a further column.
/** Smaller drawings stay in one piece. */
const WRAP_FROM = 16;
const SCREEN = { w: 1300, h: 900 };
const onScreen = (w: number, h: number) => Math.min(1, SCREEN.w / (w || 1), SCREEN.h / (h || 1));

/** The downward layout folded into columns, cut between layers where few arrows pass, or null when one column is better. */
function wrap(layout: Layout, edges: Diagram["edges"]): Layout | null {
  const sorted = [...layout.boxes].sort((a, b) => a[1].y - b[1].y);
  const rows: { top: number; bottom: number; keys: string[] }[] = [];
  for (const [key, b] of sorted) {
    const last = rows[rows.length - 1];
    if (last && b.y < last.bottom) {
      last.keys.push(key);
      last.bottom = Math.max(last.bottom, b.y + b.h);
    } else rows.push({ top: b.y, bottom: b.y + b.h, keys: [key] });
  }
  const rowOf = new Map(rows.flatMap((r, i) => r.keys.map((k) => [k, i] as const)));
  const passing = (at: number) => edges.filter((e) => rowOf.get(e.from)! < at !== rowOf.get(e.to)! < at).length;
  const labels = Math.ceil(Math.max(0, ...edges.map((e) => (e.label ? textWidth(e.label, 13) : 0))));
  const gutter = Math.max(120, labels + 80);

  let best: Layout | null = null;
  let zoom = onScreen(layout.w, layout.h) * 1.15; // folding has to be clearly better
  for (let columns = 2; columns <= 6 && columns * 2 <= rows.length; columns++) {
    const each = layout.h / columns;
    const cuts = [0];
    for (let c = 1; c < columns; c++) {
      let pick = -1;
      let cost = Infinity;
      for (let at = cuts[cuts.length - 1]! + 1; at < rows.length; at++) {
        const off = Math.abs(rows[at]!.top - c * each) / each;
        const price = off * 4 + passing(at);
        if (off <= 0.35 && price < cost) [pick, cost] = [at, price];
      }
      if (pick < 0) break;
      cuts.push(pick);
    }
    if (cuts.length < columns) continue;
    const boxes = new Map<string, Rect>();
    let x = 0;
    let height = 0;
    cuts.forEach((from, c) => {
      const part = rows.slice(from, cuts[c + 1]);
      const keys = part.flatMap((r) => r.keys);
      const left = Math.min(...keys.map((k) => layout.boxes.get(k)!.x));
      for (const k of keys) {
        const b = layout.boxes.get(k)!;
        boxes.set(k, { ...b, x: x + b.x - left, y: b.y - part[0]!.top });
      }
      x += Math.max(...keys.map((k) => layout.boxes.get(k)!.x + layout.boxes.get(k)!.w)) - left + gutter;
      height = Math.max(height, part[part.length - 1]!.bottom - part[0]!.top);
    });
    const w = x - gutter;
    if (onScreen(w, height) > zoom * (best ? 1.05 : 1)) {
      zoom = onScreen(w, height);
      best = { direction: layout.direction, boxes, w, h: height };
    }
  }
  return best;
}

/** One ring keeps its loop. */
const isRing = (d: Pick<Diagram, "nodes" | "edges">) => d.edges.length === d.nodes.length && new Set(d.edges.map((e) => e.from)).size === d.nodes.length && new Set(d.edges.map((e) => e.to)).size === d.nodes.length;

/** Lay out a drawing the way it asks for; else whichever way shows it larger on a screen (downwards when in doubt). */
export function arrange(d: Pick<Diagram, "nodes" | "edges" | "direction">, sizes: ReadonlyMap<string, Size> = sizeBoxes(d.nodes), folding = true): Layout {
  const downwards = () => {
    const l = layoutDiagram(d, sizes, "TD");
    return (folding && d.nodes.length >= WRAP_FROM && l.h > 2 * l.w && !isRing(d) && wrap(l, d.edges)) || l;
  };
  if (d.direction) return d.direction === "TD" ? downwards() : layoutDiagram(d, sizes, d.direction);
  const down = downwards();
  const right = layoutDiagram(d, sizes, "LR");
  const zoom = (l: Layout) => Math.min(1, 1200 / (l.w || 1), 750 / (l.h || 1));
  return zoom(right) > zoom(down) * 1.15 ? right : down;
}
