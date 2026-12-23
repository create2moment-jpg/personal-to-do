/** Words to a diagram, without a model: the text form of a drawing (no React). The reader takes arrows (`A -> B: label`),
 *  a decision (`Check?`), an indented list (a tree) and the plain part of Mermaid flowcharts; a line it does not understand is
 *  named and the rest is still read. The writer turns a diagram back into that text. See docs/specs/smart-drawing.md. */

export type NodeShape = "rect" | "diamond" | "ellipse";
export type Direction = "TD" | "LR";
export interface DiagramNode {
  /** The name it is matched by: no case, no extra spaces, no question mark at the end. */
  key: string;
  name: string;
  shape: NodeShape;
}
export interface DiagramEdge {
  from: string;
  to: string;
  label: string;
  dashed: boolean;
  /** False: a line without an arrowhead. */
  head: boolean;
}
export interface Problem {
  /** The line of the text, from 1. */
  line: number;
  text: string;
  why: string;
}
export interface Diagram {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  /** What the text asks for; null: the layout chooses. */
  direction: Direction | null;
  problems: Problem[];
}

export const MAX_BOXES = 60;
export const MAX_ARROWS = 150;
export const MAX_SOURCE = 6000;
const MAX_LINE = 400;
const MAX_NAME = 120;
const MAX_LABEL = 60;

export const nameKey = (name: string) => {
  const s = name.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
  return s.replace(/\s*\?+$/, "") || s;
};

const ARROWS = [
  ["-.->", true, true],
  ["-->", false, true],
  ["==>", false, true],
  ["-.-", true, false],
  ["---", false, false],
  ["->", false, true],
  ["=>", false, true],
  ["→", false, true],
  ["⇒", false, true],
] as const;
const MERMAID_ARROW = /-->|---|-\.->|-\.-|==>/;
const backwards = (s: string) => /<-|←|⇐/.test(s.replace(/"(?:\\.|[^"\\])*"/g, ""));

interface Part {
  raw: string;
  /** The arrow before this part (none before the first). */
  dashed: boolean;
  head: boolean;
  label: string;
  /** Where the arrow before it starts, and where the part itself starts and ends, in the line. */
  at: number;
  from: number;
  to: number;
}

/** The line cut at its arrows. Arrows inside "quotes" or (brackets) are words. */
function cut(line: string, brackets: boolean): { parts: Part[]; open: boolean } {
  const parts: Part[] = [{ raw: "", dashed: false, head: true, label: "", at: 0, from: 0, to: line.length }];
  let depth = 0;
  let quote = false;
  for (let i = 0; i < line.length; ) {
    const c = line[i]!;
    const last = parts[parts.length - 1]!;
    if (quote) {
      if (c === "\\" && i + 1 < line.length) {
        last.raw += c + line[i + 1]!;
        i += 2;
        continue;
      }
      if (c === '"') quote = false;
    } else if (c === '"' && /(^|[\s[({|:])$/.test(line.slice(Math.max(0, i - 1), i))) quote = true;
    else if (brackets && "[({".includes(c)) depth++;
    else if (brackets && "])}".includes(c)) depth = Math.max(0, depth - 1);
    else if (!depth) {
      const a = ARROWS.find(([t]) => line.startsWith(t, i));
      if (a) {
        const at = i;
        last.to = i;
        i += a[0].length;
        let label = "";
        // Mermaid's `-->|yes|`
        const m = /^\s*\|([^|]*)\|/.exec(line.slice(i));
        if (m) {
          label = m[1]!;
          i += m[0].length;
        }
        parts.push({ raw: "", dashed: a[1], head: a[2], label, at, from: i, to: line.length });
        continue;
      }
    }
    last.raw += c;
    i++;
  }
  return { parts, open: depth > 0 || quote };
}

const unquote = (s: string) => {
  const t = s.trim();
  return t.length > 1 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1).replace(/\\(.)/g, "$1") : null;
};

/** Where a trailing `: label` starts, outside quotes and brackets; -1 when there is none. */
function labelAt(s: string): number {
  let quote = false;
  let depth = 0;
  let at = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === '"') quote = false;
    } else if (c === '"') quote = true;
    else if ("[({".includes(c)) depth++;
    else if ("])}".includes(c)) depth = Math.max(0, depth - 1);
    else if (c === ":" && !depth && (i + 1 === s.length || /\s/.test(s[i + 1]!))) at = i;
  }
  return at;
}

/** A box as written: a plain name, "quoted", {a decision}, ((round)) or, in Mermaid, `id[words]`. */
interface Ref {
  id: string | null;
  name: string;
  shape: NodeShape | null;
  quoted: boolean;
}
const SHAPES: [string, string, NodeShape][] = [
  ["((", "))", "ellipse"],
  ["([", "])", "rect"],
  ["[[", "]]", "rect"],
  ["[(", ")]", "rect"],
  ["{{", "}}", "rect"],
  ["{", "}", "diamond"],
  ["[", "]", "rect"],
  ["(", ")", "rect"],
  [">", "]", "rect"],
];
function readRef(raw: string, mermaid: boolean): Ref | null {
  let s = raw.trim();
  if (mermaid) s = s.replace(/:::[\w-]+$/, "");
  if (!s) return null;
  const q = unquote(s);
  if (q !== null) return q.trim() ? { id: null, name: q.trim(), shape: null, quoted: true } : null;
  if (mermaid) {
    const m = /^([\p{L}\p{N}_.-]+?)\s*(?=[[({>])/u.exec(s);
    if (m) {
      const rest = s.slice(m[0].length);
      for (const [a, b, shape] of SHAPES) {
        if (!rest.startsWith(a) || !rest.endsWith(b) || rest.length <= a.length + b.length) continue;
        const inner = rest.slice(a.length, -b.length).trim();
        const name = (unquote(inner) ?? inner.replace(/<br\s*\/?>/gi, " ")).trim();
        return name ? { id: m[1]!, name, shape, quoted: false } : null;
      }
      return null; // `A[Start` and the like
    }
  }
  for (const [a, b, shape] of [SHAPES[0]!, SHAPES[5]!]) {
    if (s.startsWith(a) && s.endsWith(b) && s.length > a.length + b.length) {
      const inner = s.slice(a.length, -b.length).trim();
      const name = (unquote(inner) ?? inner).trim();
      return name ? { id: null, name, shape, quoted: true } : null;
    }
  }
  return { id: null, name: s, shape: null, quoted: false };
}

interface Link {
  dashed: boolean;
  head: boolean;
  label: string;
}
type Row =
  | { kind: "chain"; line: number; text: string; refs: Ref[]; links: Link[]; s: string; parts: Part[] }
  | { kind: "item"; line: number; text: string; indent: number; body: string; listed: boolean };

const NOT_READ = /^(subgraph\b|end$|classDef\b|class\s|style\s|linkStyle\b|click\s|%%\{)/;

/** Which boxes a line that was read names, for changing a text line by line. */
type Traced =
  | { kind: "chain"; line: number; s: string; parts: Part[]; refs: Ref[]; keys: (string | null)[] }
  | { kind: "item"; line: number; indent: number; key: string; parent: number | null; label: boolean };

export function parseDiagram(source: string, trace?: Traced[]): Diagram {
  const problems: Problem[] = [];
  const out: Diagram = { nodes: [], edges: [], direction: null, problems };
  let lines = source.slice(0, MAX_SOURCE).split(/\r\n?|\n/);
  if (source.length > MAX_SOURCE) problems.push({ line: lines.length, text: lines[lines.length - 1]!.slice(0, 40), why: `only the first ${MAX_SOURCE} characters are read` });
  if (lines.length > 400) lines = lines.slice(0, 400);
  let mermaid = false; // a `graph` or `flowchart` line was seen
  const rows: Row[] = [];
  const fail = (line: number, text: string, why: string) => problems.push({ line, text: text.trim().slice(0, 80), why });

  lines.forEach((full, n) => {
    const line = n + 1;
    let s = full.trim();
    if (!s || s.startsWith("%%") || /^```/.test(s)) return;
    if (full.length > MAX_LINE) return fail(line, full, "this line is too long");
    const head = /^(?:(graph|flowchart)(?:\s+(TD|TB|LR|BT|RL))?|direction\s+(TD|TB|LR|BT|RL)|(TD|TB|LR))\s*;?$/i.exec(s);
    if (head) {
      if (head[1]) mermaid = true;
      const d = (head[2] ?? head[3] ?? head[4] ?? "").toUpperCase();
      if (d === "TD" || d === "TB") out.direction = "TD";
      else if (d === "LR") out.direction = "LR";
      else if (d) fail(line, s, "only TD (downwards) and LR (to the right) are drawn");
      return;
    }
    if (mermaid && NOT_READ.test(s)) return fail(line, s, "this part of Mermaid is not read");
    const isMermaid = mermaid || MERMAID_ARROW.test(s);
    if (isMermaid) {
      s = s.replace(/;$/, "");
      // `A -- yes --> B`
      s = s.replace(/(\s|^|[\])}])--\s+([^>|\s-][^>|]*?)\s+-->/g, "$1-->|$2|").replace(/-\.\s+([^>|]+?)\s+\.->/g, "-.->|$1|");
    }
    let { parts, open } = cut(s, true);
    if (open) {
      if (isMermaid) return fail(line, s, "a bracket or a quote is not closed");
      parts = cut(s, false).parts; // ":( -> call" has no closing bracket and means none
    }
    if (parts.length === 1) {
      const indent = full.length - full.replace(/^[ \t]+/, "").length;
      const tabs = (/^[ \t]*/.exec(full)![0].match(/\t/g) ?? []).length;
      const bullet = /^(?:[-*•+]|\d{1,2}[.)])\s+/.exec(s);
      const body = bullet ? s.slice(bullet[0].length).trim() : s;
      if (backwards(body)) return fail(line, s, "arrows point forwards: write B -> A");
      rows.push({ kind: "item", line, text: s, indent: indent + tabs * 3, body, listed: !!bullet });
      return;
    }
    if (backwards(parts[0]!.raw)) return fail(line, s, "arrows point forwards: write B -> A");
    const refs: Ref[] = [];
    const links: Link[] = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      let raw = p.raw;
      let label = p.label;
      if (i > 0) {
        const at = labelAt(raw);
        if (at >= 0) {
          label = raw.slice(at + 1);
          raw = raw.slice(0, at);
        }
      } else raw = raw.replace(/^\s*(?:[-*•+]|\d{1,2}[.)])\s+/, "");
      const ref = readRef(raw, isMermaid);
      if (!ref) return fail(line, s, raw.trim() ? "a bracket is not closed or has no words" : "an arrow needs a box on both sides");
      refs.push(ref);
      if (i > 0) links.push({ dashed: p.dashed, head: p.head, label: (unquote(label) ?? label).trim().slice(0, MAX_LABEL) });
    }
    rows.push({ kind: "chain", line, text: s, refs, links, s, parts });
  });

  // ---- Mermaid ids: `A[Start]` anywhere names every `A`
  const itemRefs = new Map<number, Ref>();
  const chains = rows.some((r) => r.kind === "chain");
  for (const r of rows) {
    if (r.kind !== "item") continue;
    const ref = readRef(r.body, mermaid || (chains && /^[\p{L}\p{N}_]+[[{(]/u.test(r.body)));
    if (ref) itemRefs.set(r.line, ref);
  }
  const ids = new Map<string, Ref>();
  for (const r of rows) for (const ref of r.kind === "chain" ? r.refs : [itemRefs.get(r.line)]) if (ref?.id) ids.set(ref.id, ref);

  const nodes = new Map<string, DiagramNode>();
  const edges = new Map<string, DiagramEdge>();
  let tooMany = false;
  const node = (ref: Ref, line: number, text: string): DiagramNode | null => {
    const def = ref.id ? ref : !ref.quoted ? ids.get(ref.name) : undefined;
    const name = (def ?? ref).name.replace(/\s+/g, " ").trim();
    const shape = ref.shape ?? def?.shape ?? null;
    if (name.length > MAX_NAME) {
      fail(line, text, `a box holds at most ${MAX_NAME} characters`);
      return null;
    }
    const key = nameKey(name);
    const have = nodes.get(key);
    if (have) {
      if (/\?$/.test(name)) {
        if (!/\?$/.test(have.name)) have.name = name;
        if (have.shape === "rect") have.shape = "diamond";
      }
      if (shape && shape !== "rect") have.shape = shape;
      return have;
    }
    if (nodes.size >= MAX_BOXES) {
      if (!tooMany) fail(line, text, `a drawing has at most ${MAX_BOXES} boxes; the rest is left out`);
      tooMany = true;
      return null;
    }
    const made: DiagramNode = { key, name, shape: shape ?? (/\?$/.test(name) ? "diamond" : "rect") };
    nodes.set(key, made);
    return made;
  };
  const join = (a: DiagramNode, b: DiagramNode, link: Link, line: number, text: string) => {
    if (a.key === b.key) return void fail(line, text, "an arrow needs two different boxes");
    const id = `${a.key}\u0000${b.key}`;
    const have = edges.get(id);
    if (have) {
      if (link.label) have.label = link.label;
      return;
    }
    if (edges.size >= MAX_ARROWS) return void fail(line, text, `a drawing has at most ${MAX_ARROWS} arrows`);
    edges.set(id, { from: a.key, to: b.key, label: link.label, dashed: link.dashed, head: link.head });
  };

  /** The open branches of the indented list: who is at which depth. */
  let stack: { indent: number; node: DiagramNode; line: number }[] = [];
  rows.forEach((r, at) => {
    if (r.kind === "chain") {
      stack = [];
      let prev: DiagramNode | null = null;
      const keys: (string | null)[] = [];
      r.refs.forEach((ref, i) => {
        const next = node(ref, r.line, r.text);
        keys.push(next?.key ?? null);
        if (prev && next) join(prev, next, r.links[i - 1]!, r.line, r.text);
        prev = next;
      });
      trace?.push({ kind: "chain", line: r.line, s: r.s, parts: r.parts, refs: r.refs, keys });
      return;
    }
    while (stack.length && stack[stack.length - 1]!.indent >= r.indent) stack.pop();
    const parent = stack[stack.length - 1];
    let ref = itemRefs.get(r.line);
    let label = "";
    // "Ship: yes" under a decision: the arrow says "yes"
    if (parent && parent.node.shape === "diamond" && ref && !ref.quoted && !ref.id) {
      const i = labelAt(r.body);
      if (i > 0) {
        label = r.body.slice(i + 1).trim().slice(0, MAX_LABEL);
        ref = readRef(r.body.slice(0, i), mermaid) ?? ref;
      }
    }
    if (!ref || (!ref.quoted && !ref.id && !/[\p{L}\p{N}?]/u.test(ref.name))) return fail(r.line, r.text, "no words for a box");
    const next = rows[at + 1];
    const listed = !!parent || r.listed || r.indent > 0 || (next?.kind === "item" && next.indent > r.indent);
    // a sentence in the middle of nowhere is not a box
    if (!listed && !ref.quoted && !ref.id && ref.name.split(/\s+/).length > 9 && !ref.name.endsWith("?")) return fail(r.line, r.text, "not understood: join boxes with ->, or indent the lines of a list");
    const made = node(ref, r.line, r.text);
    if (!made) return;
    if (parent) join(parent.node, made, { dashed: false, head: true, label }, r.line, r.text);
    stack.push({ indent: r.indent, node: made, line: r.line });
    trace?.push({ kind: "item", line: r.line, indent: r.indent, key: made.key, parent: parent?.line ?? null, label: !!label });
  });

  out.nodes = [...nodes.values()];
  out.edges = [...edges.values()];
  problems.sort((a, b) => a.line - b.line);
  return out;
}

// ---- writing

const quote = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const PLAIN = (s: string) => !/->|=>|→|⇒|---|-\.-|<-|←|⇐|["|\\]|^%%|^```|^[-*•+]\s|^\d{1,2}[.)]\s|^[[({>]|[[({]|[\])}]|:(\s|$)|;$|^(?:graph|flowchart|direction)\b|^(?:TD|TB|LR)$/i.test(s);

function refText(n: DiagramNode): string {
  const name = oneLine(n.name);
  const body = PLAIN(name) ? name : quote(name);
  if (n.shape === "ellipse") return `((${body}))`;
  if (n.shape === "diamond" && !name.endsWith("?")) return `{${body}}`;
  return body;
}

/** The diagram in the text form; reading it gives the same boxes and arrows. */
export function writeDiagram(d: Pick<Diagram, "nodes" | "edges" | "direction">): string {
  const byKey = new Map(d.nodes.map((n) => [n.key, n]));
  const out: string[] = d.direction ? [d.direction] : [];
  const used = new Set<string>();
  const written = new Set<string>();
  /** A box says its shape the first time; after that its name is enough. */
  const say = (n: DiagramNode) => {
    used.add(n.key);
    if (written.has(n.key)) return refText({ ...n, shape: "rect" });
    written.add(n.key);
    return refText(n);
  };
  for (const e of d.edges) {
    const a = byKey.get(e.from);
    const b = byKey.get(e.to);
    if (!a || !b) continue;
    const arrow = e.head ? (e.dashed ? "-.->" : "->") : e.dashed ? "-.-" : "---";
    const label = oneLine(e.label);
    out.push(`${say(a)} ${arrow} ${say(b)}${label ? `: ${PLAIN(label) ? label : quote(label)}` : ""}`);
  }
  for (const n of d.nodes) {
    if (used.has(n.key)) continue;
    const t = say(n);
    out.push(t === oneLine(n.name) && t.split(" ").length > 9 ? quote(t) : t);
  }
  return out.join("\n");
}

/** The text with another direction line (null: without one). */
export function withDirection(source: string, direction: Direction | null): string {
  const lines = source.split("\n");
  const at = lines.findIndex((l) => /^\s*(?:(?:graph|flowchart)\b.*|direction\s+\w+|TD|TB|LR)\s*;?\s*$/i.test(l));
  if (at >= 0) {
    const head = /^(\s*(?:graph|flowchart))\b/i.exec(lines[at]!);
    if (head) lines[at] = direction ? `${head[1]} ${direction}` : head[1]!;
    else if (direction) lines[at] = direction;
    else lines.splice(at, 1);
  } else if (direction) lines.unshift(direction);
  return lines.join("\n");
}

/** The text without these boxes and arrows, changed only where a line names one of them: remarks, half-typed lines and
 *  everything else stay as written. A chain is cut where one is missing; the branches of a list that lose their parent
 *  move to the end, on their own. */
export function removeBoxes(source: string, gone: ReadonlySet<string>, goneArrows: ReadonlySet<string> = new Set()): string {
  const trace: Traced[] = [];
  parseDiagram(source, trace);
  const lines = source.split(/\r\n?|\n/);
  const out: (string | null)[] = [...lines];
  const cutOff = (a: string | null, b: string | null) => !!a && !!b && goneArrows.has(`${a}\u0000${b}`);
  const named = new Set<string>();
  const alone: { line: (string | null)[]; at: number; key: string; text: string; id: boolean }[] = [];
  const pieces = new Map<number, (string | null)[]>(); // what is left of a line that was cut, in order
  const moved: string[] = [];
  const items = new Map(trace.flatMap((t) => (t.kind === "item" ? [[t.line, t] as const] : [])));
  const home = new Map<number, number>(); // the line of a list → the line that starts the block it moves with

  for (const t of trace) {
    const full = lines[t.line - 1]!;
    if (t.kind === "item") {
      const parent = t.parent === null ? undefined : items.get(t.parent);
      if (gone.has(t.key)) out[t.line - 1] = null;
      else if (parent && (gone.has(parent.key) || cutOff(parent.key, t.key))) home.set(t.line, t.line);
      else if (parent && home.has(parent.line)) home.set(t.line, home.get(parent.line)!);
      if (!gone.has(t.key) && !home.has(t.line)) named.add(t.key);
      continue;
    }
    if (!t.keys.some((k, i) => (k !== null && gone.has(k)) || (i > 0 && cutOff(t.keys[i - 1]!, k)))) {
      for (const k of t.keys) if (k) named.add(k);
      continue;
    }
    const prefix = /^[ \t]*(?:(?:[-*•+]|\d{1,2}[.)])\s+)?/.exec(full)![0];
    const word = (i: number) => {
      let raw = t.s.slice(t.parts[i]!.from, t.parts[i]!.to);
      const at = i > 0 ? labelAt(raw) : -1;
      if (at >= 0) raw = raw.slice(0, at);
      return raw.replace(/^\s*(?:[-*•+]|\d{1,2}[.)])\s+/, "").trim();
    };
    const kept: (string | null)[] = [];
    let run: number[] = [];
    const close = () => {
      if (run.length > 1) {
        kept.push(prefix + word(run[0]!) + " " + run.slice(1).map((i) => t.s.slice(t.parts[i]!.at, t.parts[i]!.to).trim()).join(" "));
        for (const i of run) if (t.keys[i]) named.add(t.keys[i]!);
      } else if (run.length) alone.push({ line: kept, at: kept.push(null) - 1, key: t.keys[run[0]!] ?? "", text: prefix + word(run[0]!), id: !!t.refs[run[0]!]!.id });
      run = [];
    };
    t.keys.forEach((k, i) => {
      if (k !== null && gone.has(k)) return close();
      if (i > 0 && cutOff(t.keys[i - 1]!, k)) close();
      run.push(i);
    });
    close();
    pieces.set(t.line - 1, kept);
  }

  // a line that is no chain any more must not give the indented lines below it a parent nobody wrote: the box left alone goes
  // to the end, and lines that would now hang under an earlier one move there too
  const stays = new Set<number>(); // moved for that reason: written even when nothing hangs below them
  for (const [at, kept] of pieces) {
    if (kept.some((k) => k !== null)) continue;
    const below: (Traced & { kind: "item" })[] = [];
    for (let i = trace.findIndex((x) => x.line === at + 1) + 1; i < trace.length; i++) {
      const t = trace[i]!;
      if (t.kind !== "item") break;
      below.push(t);
    }
    if (!below.length || below[0]!.indent === 0) continue;
    for (let i = alone.length - 1; i >= 0; i--) {
      if (alone[i]!.line !== kept) continue;
      const a = alone.splice(i, 1)[0]!;
      if (!a.id && named.has(a.key)) continue;
      named.add(a.key);
      moved.push(a.text.trim());
    }
    for (const t of below) {
      const earlier = trace.some((x) => x.kind === "item" && x.line <= at && x.indent < t.indent && !gone.has(x.key));
      if (gone.has(t.key)) continue;
      if (t.parent === null && t.indent > 0 && earlier) home.set(t.line, t.line), stays.add(t.line);
      else if (t.parent !== null && home.has(t.parent)) home.set(t.line, home.get(t.parent)!);
    }
  }

  // the branches that lost their parent
  for (const [line, start] of home) {
    const t = items.get(line)!;
    const first = items.get(start)!;
    let text = lines[line - 1]!;
    out[line - 1] = null;
    if (line === start) {
      if (t.label) text = text.slice(0, text.lastIndexOf(":"));
      const lonely = ![...home].some(([l, s]) => s === start && l !== start);
      if (lonely && named.has(t.key) && !stays.has(line)) continue;
    }
    const lead = /^[ \t]*/.exec(lines[start - 1]!)![0].length;
    moved.push(text.slice(Math.min(lead, /^[ \t]*/.exec(text)![0].length)));
    named.add(first.key);
    named.add(t.key);
  }
  // a box left alone by a cut chain stays named
  for (const a of alone) {
    if (!a.id && named.has(a.key)) continue;
    named.add(a.key);
    a.line[a.at] = a.text;
  }
  for (const [at, kept] of pieces) out[at] = kept.filter((k) => k !== null).join("\n") || null;
  return [...out.filter((l) => l !== null), ...moved].join("\n");
}
