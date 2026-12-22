/** Formatted text on board items (no React). The stored text stays plain and readable: `**bold**`, `*italic*`, `~~struck~~`,
 *  `<u>underlined</u>`, `- a point`, `1. a step`, `- [ ] to do`, a web address, `[words](https://…)`. Reading it never changes it; every
 *  change here is asked for by a button, a key or a tick, and touches only the marks. */

export type Look = "bold" | "italic" | "underline" | "strike";
export const LOOKS: readonly Look[] = ["bold", "italic", "underline", "strike"];
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  href?: string;
}
export type ListKind = "bullet" | "number" | "check";
export interface Para {
  mark: ListKind | null;
  /** Spaces before the mark. */
  indent: number;
  /** A numbered point: its number as it is written. */
  label?: string;
  done?: boolean;
  /** Where in the text the character between `[` and `]` is. */
  at?: number;
  runs: Run[];
}

/** Room for the mark of a point, in em. */
export const markIndent = (p: Pick<Para, "indent">) => p.indent * 0.5;
export const markRoom = (p: Pick<Para, "indent" | "mark" | "label">) => (p.mark ? markIndent(p) + Math.max(1.5, (p.label?.length ?? 0) * 0.6 + 0.4) : 0);

/** An address that may be opened from a board: http, https or mailto, nothing else. */
export function safeHref(url: string): string | null {
  if (!/^(https?:\/\/[^\s/]|mailto:[^\s])/i.test(url)) return null;
  try {
    const u = new URL(url);
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}
/** What was typed as an address, as it is stored: `www.x.org` and `ana@x.org` are completed. Null when it is none, or not a safe one. */
export function toAddress(typed: string): string | null {
  const t = typed.trim();
  const full = /^(https?:|mailto:)/i.test(t) ? t : /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(t) ? `mailto:${t}` : /^[^\s/:]+\.[^\s/:]{2,}(:\d+)?([/?#]\S*)?$/.test(t) ? `https://${t}` : "";
  return safeHref(full)?.replace(/\(/g, "%28").replace(/\)/g, "%29") ?? null;
}

// ---- reading one line

const HEAD = /^([ \t]*)(?:[-*][ \t]+(?:\[([ xX])\](?:[ \t]+|$))?|(\d{1,3}[.)])[ \t]+|\[([ xX])\](?:[ \t]+|$))/;
export interface Head {
  length: number;
  indent: string;
  kind: ListKind;
  label?: string;
  /** The place of the character in the box. */
  box?: number;
  done?: boolean;
}
export function headOf(line: string): Head | null {
  const m = HEAD.exec(line);
  if (!m) return null;
  const length = m[0].length;
  const indent = m[1]!;
  const box = m[2] ?? m[4];
  if (box) return { length, indent, kind: "check", box: m[0].indexOf("[") + 1, done: box !== " " };
  return m[3] ? { length, indent, kind: "number", label: m[3] } : { length, indent, kind: "bullet" };
}

/** A part of a line: words with their look, or (`mark`) characters that only say how the words look. `pair` is all that belongs together. */
export interface Piece extends Omit<Run, "text"> {
  from: number;
  to: number;
  mark?: boolean;
  pair?: [number, number];
}
const TOKEN = /\[([^[\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s()]+)\)|(?:https?:\/\/|mailto:)[^\s<>"]+|\*+|~~|<\/?u>/gi;
const MAYBE = /[*~]|<u>|^[ \t]*(?:-[ \t]|\d{1,3}[.)][ \t]|\[[ xX]\])|https?:\/\/|mailto:/im;
const word = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const inked = (c: string | undefined) => !!c && /\S/.test(c);

/** The parts of a line behind its mark. Linear in the length of the line. What is no format (`2**3`, `5 * 3`, a lone `*`) stays words. */
export function scan(line: string, start = headOf(line)?.length ?? 0): Piece[] {
  const open = new Map<Look, [number, number]>();
  const looks: { look: Look; a: [number, number]; b: [number, number] }[] = [];
  const links: { from: number; to: number; words: [number, number]; href: string }[] = [];
  const close = (look: Look, at: number, size: number): boolean => {
    const a = open.get(look);
    if (!a || a[1] >= at) return false;
    looks.push({ look, a, b: [at, at + size] });
    // what was opened inside and is still open does not end inside: it is no format
    for (const [k, v] of open) if (v[0] >= a[0]) open.delete(k);
    return true;
  };
  TOKEN.lastIndex = start;
  for (let m = TOKEN.exec(line); m; m = TOKEN.exec(line)) {
    const t = m[0];
    const at = m.index;
    if (m[1]) {
      const href = safeHref(m[2]!);
      if (href) links.push({ from: at, to: at + t.length, words: [at + 1, at + 1 + m[1].length], href });
      else TOKEN.lastIndex = at + 1;
    } else if (/^[hm]/i.test(t)) {
      let url = t.replace(/[.,;:!?'’”»*~]+$/, ""); // the end of the sentence is not part of the address
      while (/[)\]]$/.test(url) && url.split(/[([]/).length < url.split(/[)\]]/).length) url = url.slice(0, -1).replace(/[.,;:!?*~]+$/, "");
      const href = safeHref(url);
      if (href) links.push({ from: at, to: at + url.length, words: [at, at + url.length], href });
      TOKEN.lastIndex = at + (href ? url.length : 4);
    } else {
      const before = line[at - 1];
      const after = line[at + t.length];
      const ends = at > start && inked(before);
      const begins = inked(after);
      if (t[0] === "*") {
        if (t.length > 3) continue;
        let left = t.length;
        let p = at;
        while (left && ends) {
          // the one that was opened last ends first
          const b = left >= 2 ? open.get("bold") : undefined;
          const i = word(after) ? undefined : open.get("italic");
          const look = b && (left === 2 || !i || b[0] > i[0]) ? "bold" : i && left !== 2 ? "italic" : null;
          const size = look === "bold" ? 2 : 1;
          if (!look || !close(look, p, size)) break;
          p += size;
          left -= size;
        }
        if (left >= 2 && begins && !(word(before) && /\d/.test(after!))) {
          open.set("bold", [p, p + 2]);
          p += 2;
          left -= 2;
        }
        if (left === 1 && begins && !word(before)) open.set("italic", [p, p + 1]);
      } else if (t[0] === "~") {
        if (!(ends && close("strike", at, 2)) && begins) open.set("strike", [at, at + 2]);
      } else if (t[1] === "/") close("underline", at, 4);
      else open.set("underline", [at, at + 3]);
    }
  }
  // cut the line wherever something changes
  const cuts = new Set([start, line.length]);
  for (const { a, b } of looks) for (const p of [...a, ...b]) cuts.add(p);
  for (const l of links) for (const p of [l.from, l.to, ...l.words]) cuts.add(p);
  const at = [...cuts].sort((x, y) => x - y);
  const marks = new Map<number, [number, number]>();
  for (const { a, b } of looks) for (const m of [a, b]) marks.set(m[0], [a[0], b[1]]);
  const starts = new Map<number, typeof looks>();
  for (const l of looks) starts.set(l.a[1], [...(starts.get(l.a[1]) ?? []), l]);
  const now = new Map<Look, number>();
  const out: Piece[] = [];
  let link = 0;
  for (let n = 0; n < at.length - 1; n++) {
    const [from, to] = [at[n]!, at[n + 1]!];
    for (const l of starts.get(from) ?? []) now.set(l.look, l.b[0]);
    for (const [k, end] of now) if (end <= from) now.delete(k);
    while (link < links.length && links[link]!.to <= from) link++;
    const l = links[link];
    const inLink = l && l.from <= from ? l : null;
    if (marks.has(from)) out.push({ from, to, mark: true, pair: marks.get(from)! });
    else if (inLink && (from < inLink.words[0] || from >= inLink.words[1])) out.push({ from, to, mark: true, pair: [inLink.from, inLink.to] });
    else {
      const p: Piece = { from, to };
      for (const look of now.keys()) p[look] = true;
      if (inLink) p.href = inLink.href;
      out.push(p);
    }
  }
  return out;
}

/** The text as it is shown, line by line, or null when nothing in it is formatted. */
export function parseFormat(text: string): Para[] | null {
  if (!MAYBE.test(text)) return null;
  let start = 0;
  let any = false;
  const paras = text.split("\n").map((line): Para => {
    const h = headOf(line);
    const pieces = scan(line, h?.length ?? 0);
    const runs = pieces.filter((p) => !p.mark).map(({ from, to, pair: _pair, ...look }): Run => ({ text: line.slice(from, to), ...look }));
    const p: Para = { mark: h?.kind ?? null, indent: h ? Math.min(12, h.indent.replace(/\t/g, "    ").length) : 0, runs };
    if (h?.label) p.label = h.label;
    if (h?.box !== undefined) Object.assign(p, { done: h.done, at: start + h.box });
    any ||= !!h || pieces.some((x) => x.mark || x.href);
    start += line.length + 1;
    return p;
  });
  return any ? paras : null;
}

/** The words without the marks: for a label, a title, what a screen reader says. */
export const plainWords = (text: string) => parseFormat(text)?.map((p) => p.runs.map((r) => r.text).join("")).join("\n") ?? text;

/** Tick or untick the box at this place; only that one character changes. */
export function tick(text: string, at: number): string {
  if (!/^\[[ xX]\]$/.test(text.slice(at - 1, at + 2))) return text;
  return text.slice(0, at) + (text[at] === " " ? "x" : " ") + text.slice(at + 1);
}

// ---- changing the format of a part of the text: the text, and what is selected in it

export interface Sel {
  text: string;
  start: number;
  end: number;
}
interface Line {
  from: number;
  line: string;
}
const touched = ({ text, start, end }: Sel): Line[] => {
  const out: Line[] = [];
  let from = 0;
  for (const line of text.split("\n")) {
    if (from <= end && from + line.length >= start) out.push({ from, line });
    from += line.length + 1;
  }
  return out;
};

/** `at`: where it stands in the line. */
type Char = { c: string; at: number; on: boolean; label?: string } & Partial<Record<Look, boolean>>;
/** The characters of a line behind its mark, each with its look, and whether it is in the selection. A link is one piece. */
function chars({ from, line }: Line, s: Sel): { head: string; list: Char[] } {
  const head = line.slice(0, headOf(line)?.length ?? 0);
  const on = (a: number, b: number) => from + a < s.end && from + b > s.start;
  const list: Char[] = [];
  const pieces = scan(line, head.length);
  for (const p of pieces) {
    if (p.mark) continue;
    const look = Object.fromEntries(LOOKS.filter((l) => p[l]).map((l) => [l, true]));
    if (p.href) {
      const named = pieces.find((x) => x.mark && x.pair && x.to === p.from && line[x.from] === "[");
      const [a, b] = named ? named.pair! : [p.from, p.to];
      list.push({ c: line.slice(a, b), at: a, on: on(p.from, p.to), ...(named && { label: line.slice(p.from, p.to) }), ...look });
    } else for (let k = p.from; k < p.to; k++) list.push({ c: line[k]!, at: k, on: on(k, k + 1), ...look });
  }
  return { head, list };
}

/** Has all of the selected text this look? */
export const hasLook = (s: Sel, look: Look) => {
  const on = touched(s).flatMap((l) => chars(l, s).list).filter((c) => c.on && c.c.trim());
  return on.length > 0 && on.every((c) => c[look]);
};

const OPEN: Record<Look, string> = { bold: "**", italic: "*", underline: "<u>", strike: "~~" };
const CLOSE: Record<Look, string> = { ...OPEN, underline: "</u>" };

/** Write characters with their looks: marks stand next to a letter, never next to a space, and always one inside the other. */
function write(list: Char[]): { text: string; at: number[] } {
  let text = "";
  const at: number[] = []; // where each character ends up
  const now: Look[] = [];
  /** How far this look goes from here: what goes furthest is written outside. */
  const reach = (k: number, look: Look) => {
    let to = k;
    while (to < list.length && list[to]![look]) to++;
    return to;
  };
  list.forEach((c, k) => {
    const blank = !c.c.trim();
    while (now.some((l) => !c[l])) text += CLOSE[now.pop()!];
    if (!blank) for (const l of LOOKS.filter((l) => c[l] && !now.includes(l)).sort((x, y) => reach(k, y) - reach(k, x))) {
      text += OPEN[l];
      now.push(l);
    }
    at.push(text.length);
    text += c.c;
  });
  while (now.length) text += CLOSE[now.pop()!];
  return { text, at };
}

/** A line with the look on or off for the characters that are selected; null when it cannot be written so that it reads the same. */
function relook(l: Line, s: Sel, looks: readonly Look[], value: boolean, whole: boolean): { list: Char[]; text: string; at: number[] } | null {
  const { head, list } = chars(l, s);
  const chosen = list.map((c) => c.on);
  if (whole)
    for (let k = 0; k < list.length; k++) {
      let to = k;
      while (to < list.length && list[to]!.c.trim()) to++;
      if (chosen.slice(k, to).includes(true)) chosen.fill(true, k, to);
      k = to;
    }
  list.forEach((c, k) => chosen[k] && looks.forEach((look) => (c[look] = value)));
  return compose(head, list);
}

/** Write a line so that it reads back exactly as it is meant; null when that is not possible. */
function compose(head: string, list: Char[]): { list: Char[]; text: string; at: number[] } | null {
  // a space between has a look only when the words on both sides have it
  for (let k = 0; k < list.length; k++) {
    if (list[k]!.c.trim()) continue;
    let to = k;
    while (to + 1 < list.length && !list[to + 1]!.c.trim()) to++;
    for (let j = k; j <= to; j++) for (const look of LOOKS) list[j]![look] = !!(list[k - 1]?.[look] && list[to + 1]?.[look] && list[j]![look]);
    k = to;
  }
  const w = write(list);
  const flat = (l: Char[]) => l.flatMap((c) => c.c.split("").map((x) => x + (x.trim() ? LOOKS.map((k) => +!!c[k]).join("") : "")));
  const back = flat(chars({ from: 0, line: head + w.text }, { text: "", start: 0, end: 0 }).list);
  const meant = flat(list);
  const same = back.length === meant.length && back.every((c, k) => c === meant[k]);
  return same ? { list, text: head + w.text, at: w.at.map((p) => p + head.length) } : null;
}
/** The characters of a line before or after a place in it; a link that is cut there keeps its address on both sides. */
const part = (list: Char[], at: number, side: "before" | "after") =>
  list.flatMap((c) => {
    const end = c.at + c.c.length;
    if (side === "before" ? end <= at : c.at >= at) return [c];
    if (side === "before" ? c.at >= at : end <= at) return [];
    const cut = Math.max(0, at - c.at - (c.label ? 1 : 0));
    const own = c.label ?? c.c;
    const text = side === "before" ? own.slice(0, cut) : own.slice(cut);
    return text ? [{ ...c, c: c.label ? `[${text}]${c.c.slice(c.label.length + 2)}` : text, label: c.label && text }] : [];
  });

/** Take the selected characters away, and the marks that would be left alone with them. */
export function cut(s: Sel): Sel {
  const lines = touched(s);
  const [a, b] = [lines[0]!, lines[lines.length - 1]!];
  const plain = { text: s.text.slice(0, s.start) + s.text.slice(s.end), start: s.start, end: s.start };
  if (s.start === s.end) return s;
  const [from, to] = [s.start - a.from, s.end - b.from];
  const none = { text: "", start: 0, end: 0 };
  const [x, y] = [chars(a, none), chars(b, none)];
  if (![a, b].some((l) => scan(l.line).some((p) => p.mark)) && !y.head) return plain;
  const kept = part(x.list, from, "before");
  // the invisible beginning of a point that is joined to other words goes; a line of its own keeps it
  const head = a.line.slice(0, Math.min(from, x.head.length)) + (from === 0 && to < y.head.length ? y.head.slice(to) : "");
  const list = [...kept, ...part(y.list, to, "after")];
  // two halves of words that cannot have the look they had now that they are one word (`a` and `*f*`): better no look than a bare mark
  let [l, r] = [kept.length, kept.length];
  while (l > 0 && word(list[l - 1]!.c)) l--;
  while (r < list.length && word(list[r]!.c)) r++;
  const without = (looks: readonly Look[], p: number, q: number) => list.map((c, k) => (k < p || k >= q ? c : { ...c, ...Object.fromEntries(looks.map((x) => [x, false])) }));
  const done = compose(head, list) ?? compose(head, without(["italic"], l, r)) ?? compose(head, without(LOOKS, l, r)) ?? compose(head, without(LOOKS, 0, list.length));
  if (!done) return plain;
  const last = kept.length - 1;
  const at = a.from + (last < 0 ? head.length : done.at[last]! + kept[last]!.c.length);
  return { text: s.text.slice(0, a.from) + done.text + s.text.slice(b.from + b.line.length), start: at, end: at };
}

/** Before a line is broken at the caret: what is bold (or a link) on both sides of it gets its marks on both sides. */
export function openAt(s: Sel): Sel {
  const l = touched(s)[0]!;
  const at = s.start - l.from;
  if (!scan(l.line).some((p) => p.pair && p.pair[0] < at && p.pair[1] > at)) return s;
  const { head, list } = chars(l, { text: "", start: 0, end: 0 });
  const [a, b] = [compose(head, part(list, at, "before")), compose("", part(list, at, "after"))];
  if (!a || !b) return s;
  const caret = l.from + a.text.length;
  return { text: s.text.slice(0, l.from) + a.text + b.text + s.text.slice(l.from + l.line.length), start: caret, end: caret };
}

/** While a phrase is typed, its marks stand next to a space for a moment (`**big |**`). For painting, such a line is read as if a
 *  letter stood there; the places stay the same. */
export function probe(line: string, caret: number): string {
  const blank = /[ \t]+$/.exec(line.slice(0, caret))?.[0].length ?? 0;
  return blank && /^(\*|~~|<\/u>)/i.test(line.slice(caret)) ? line.slice(0, caret - blank) + "x".repeat(blank) + line.slice(caret) : line;
}
/** Afterwards the space goes outside of the marks, where they can be read: `**big **` → `**big** `. */
export function settle(line: string): string {
  const move = (re: RegExp, blankFirst: boolean) => {
    re.lastIndex = 0;
    for (let m = re.exec(line); m; m = re.exec(line)) {
      const [blank, mark] = blankFirst ? [m[1]!, m[2]!] : [m[2]!, m[1]!];
      const at = m.index + (blankFirst ? blank.length : 0);
      const isMark = (l: string) => scan(l).some((p) => p.mark && p.from === at && p.pair![blankFirst ? 1 : 0] === (blankFirst ? p.to : p.from));
      const read = line.slice(0, blankFirst ? m.index : at + mark.length) + "x".repeat(blank.length) + line.slice(blankFirst ? at : m.index + m[0].length);
      if (!isMark(line) && isMark(read)) line = line.slice(0, m.index) + (blankFirst ? mark + blank : blank + mark) + line.slice(m.index + m[0].length);
      re.lastIndex = m.index + 1;
    }
  };
  move(/([ \t]+)(\*{1,3}|~~|<\/u>)/gi, true);
  move(/(\*{1,3}|~~|<u>)([ \t]+)/gi, false);
  return line;
}

/** Give the selected words a look or take it away. Part of a word is possible where it can be written; otherwise it is the whole word. */
export function setLook(s: Sel, looks: Look | readonly Look[], value: boolean): Sel {
  const which = typeof looks === "string" ? [looks] : looks;
  let out = "";
  let last = 0;
  let start = -1;
  let end = -1;
  for (const l of touched(s)) {
    if (!chars(l, s).list.some((c) => c.on)) continue; // this line stays as it is
    const r = relook(l, s, which, value, false) ?? relook(l, s, which, value, true);
    if (!r) continue;
    out += s.text.slice(last, l.from);
    last = l.from + l.line.length;
    r.list.forEach((c, k) => {
      if (!c.on) return;
      if (start < 0) start = out.length + r.at[k]!;
      end = out.length + r.at[k]! + c.c.length;
    });
    out += r.text;
  }
  if (start < 0) return s;
  return { text: out + s.text.slice(last), start, end };
}

/** The words that are selected (or, with none, the address itself) become a link. */
export function setLink(s: Sel, address: string): Sel {
  const words = s.text.slice(s.start, s.end);
  const line = touched(s)[0]!;
  const hit = scan(line.line).find((p) => p.href && line.from + (p.pair?.[0] ?? p.from) <= s.start && line.from + p.to >= s.end);
  if (hit) {
    // a link is changed: its words stay
    const label = line.line.slice(hit.from, hit.to);
    const [a, b] = scan(line.line).find((p) => p.mark && p.to === hit.from && line.line[p.from] === "[")?.pair ?? [hit.from, hit.to];
    const put = safeHref(label) ? address : `[${label}](${address})`;
    return { text: s.text.slice(0, line.from + a) + put + s.text.slice(line.from + b), start: line.from + a + put.length, end: line.from + a + put.length };
  }
  const clean = /[[\]\n]/.test(words) ? "" : words.trim();
  const put = !words.trim() ? address : clean ? `${/^\s*/.exec(words)![0]}[${clean}](${address})${/\s*$/.exec(words)![0]}` : `${words} ${address}`;
  return { text: s.text.slice(0, s.start) + put + s.text.slice(s.end), start: s.start + put.length, end: s.start + put.length };
}

/** The lines a list button is about: those with words, or the one empty line the caret is on. */
const listLines = (s: Sel) => {
  const all = touched(s);
  return all.length === 1 ? all : all.filter((l) => l.line.trim());
};
export const isList = (s: Sel, kind: ListKind) => {
  const lines = listLines(s);
  return lines.length > 0 && lines.every((l) => headOf(l.line)?.kind === kind);
};

/** Each of these lines gets another beginning; the selection stays where it was in the words. */
function rehead(s: Sel, lines: Line[], head: (line: string, n: number) => string): Sel {
  let { text, start, end } = s;
  lines
    .map((l, n) => ({ ...l, next: head(l.line, n) }))
    .reverse()
    .forEach(({ from, line, next }) => {
      const old = headOf(line)?.length ?? /^[ \t]*/.exec(line)![0].length;
      text = text.slice(0, from) + next + text.slice(from + old);
      const move = (p: number) => (p < from ? p : p <= from + old ? from + next.length : p + next.length - old);
      start = move(start);
      end = move(end);
    });
  return { text, start, end };
}

export function setList(s: Sel, kind: ListKind | null): Sel {
  return rehead(s, listLines(s), (line, n) => {
    const h = headOf(line);
    if (h && h.kind === kind) return line.slice(0, h.length);
    const indent = h?.indent ?? /^[ \t]*/.exec(line)![0];
    return indent + (kind === "check" ? "- [ ] " : kind === "bullet" ? "- " : kind === "number" ? `${n + 1}. ` : "");
  });
}

/** Tab and Shift+Tab in a list: one level in or out. Null: the lines are no list. */
export function indentList(s: Sel, by: 1 | -1): Sel | null {
  const lines = touched(s).filter((l) => headOf(l.line));
  if (!lines.length) return null;
  return rehead(s, lines, (line) => {
    const h = headOf(line)!;
    const own = line.slice(h.indent.length, h.length);
    return (by > 0 ? (h.indent.length < 12 ? `${h.indent}  ` : h.indent) : h.indent.replace(/ {1,2}$|\t$/, "")) + own;
  });
}

/** Enter in a list: the next point begins; Enter on an empty point ends the list. Null: an ordinary new line. */
export function nextPoint({ text, start, end }: Sel): Sel | null {
  if (start !== end) return null;
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const stop = text.indexOf("\n", start);
  const line = text.slice(from, stop < 0 ? text.length : stop);
  const h = headOf(line);
  if (!h || start < from + h.length) return null;
  if (!line.slice(h.length).trim()) return { text: text.slice(0, from) + text.slice(from + line.length), start: from, end: from };
  const num = h.label ? parseInt(h.label, 10) + 1 : 0;
  const own = h.kind === "number" ? `${num}${h.label!.slice(-1)} ` : h.kind === "check" ? line.slice(h.indent.length, h.box! - 1) + "[ ] " : `${line[h.indent.length]} `;
  const add = `\n${h.indent}${own}`;
  // the numbers below go on counting
  let rest = text.slice(from + line.length);
  if (h.kind === "number") {
    const lines = rest.split("\n");
    for (let k = 1, n = num; k < lines.length; k++, n++) {
      const x = headOf(lines[k]!);
      if (x?.kind !== "number" || x.indent !== h.indent || parseInt(x.label!, 10) !== n) break;
      lines[k] = `${x.indent}${n + 1}${lines[k]!.slice(x.indent.length + String(n).length)}`;
    }
    rest = lines.join("\n");
  }
  return { text: text.slice(0, start) + add + text.slice(start, from + line.length) + rest, start: start + add.length, end: start + add.length };
}
