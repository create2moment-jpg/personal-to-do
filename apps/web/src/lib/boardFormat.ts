/** Formatted text on board items (no React). The stored text stays plain and readable: `**bold**`, `- a point`, `- [ ] to do`, a web
 *  address, `[words](https://…)`. Reading it never changes it; every change here is asked for by a button, a key or a tick. */

export interface Run {
  text: string;
  bold?: boolean;
  href?: string;
}
export interface Para {
  mark: "bullet" | "check" | null;
  /** Spaces before the mark. */
  indent: number;
  done?: boolean;
  /** Where in the text the character between `[` and `]` is. */
  at?: number;
  runs: Run[];
}

/** Room for the mark of a point, in em. */
export const markIndent = (p: Para) => p.indent * 0.5;
export const markRoom = (p: Para) => (p.mark ? markIndent(p) + 1.5 : 0);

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

const MARK = /^([ \t]*)[-*][ \t]+(?:\[([ xX])\](?:[ \t]+|$))?/;
const MAYBE = /\*\*|^[ \t]*[-*][ \t]|https?:\/\/|mailto:/im;
const spaces = (s: string) => s.replace(/\t/g, "    ").length;

/** Where bold begins and ends in a line: the places of both `**`. Sums like `2**3` stay as they are. */
function boldPairs(line: string): [number, number][] {
  const out: [number, number][] = [];
  let open = line.indexOf("**");
  while (open >= 0) {
    const close = line.indexOf("**", open + 2);
    if (close < 0) break;
    const sum = /[\p{L}\p{N}]/u.test(line[open - 1] ?? "") && /\d/.test(line[open + 2]!);
    if (close > open + 2 && !sum && /\S/.test(line[open + 2]!) && /\S/.test(line[close - 1]!)) {
      out.push([open, close]);
      open = line.indexOf("**", close + 2);
    } else open = close;
  }
  return out;
}

const LINK = /\[([^[\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s()]+)\)|(?:https?:\/\/|mailto:)[^\s<>"]+/gi;
/** Runs of plain text and links. */
function withLinks(text: string, bold: boolean, out: Run[]) {
  const push = (r: Run) => {
    const last = out[out.length - 1];
    if (!r.text) return;
    if (last && !r.href && !last.href && !!last.bold === !!r.bold) last.text += r.text;
    else out.push(r);
  };
  const b = bold ? { bold } : {};
  let from = 0;
  for (const m of text.matchAll(LINK)) {
    let words = m[1] ?? m[0];
    let url = m[2] ?? m[0];
    if (!m[1]) {
      url = url.replace(/[.,;:!?'’”»*]+$/, ""); // the end of the sentence is not part of the address
      while (/[)\]]$/.test(url) && url.split(/[([]/).length < url.split(/[)\]]/).length) url = url.slice(0, -1).replace(/[.,;:!?]+$/, "");
      words = url;
    }
    const href = safeHref(url);
    if (!href) continue;
    push({ text: text.slice(from, m.index), ...b });
    push({ text: words, href, ...b });
    from = m.index + (m[1] ? m[0].length : url.length);
  }
  push({ text: text.slice(from), ...b });
}

/** The text as it is shown, line by line, or null when nothing in it is formatted. */
export function parseFormat(text: string): Para[] | null {
  if (!MAYBE.test(text)) return null;
  let start = 0;
  let any = false;
  const paras = text.split("\n").map((line): Para => {
    const m = MARK.exec(line);
    const runs: Run[] = [];
    let from = m ? m[0].length : 0;
    for (const [a, b] of boldPairs(line).filter(([a]) => a >= from)) {
      withLinks(line.slice(from, a), false, runs);
      withLinks(line.slice(a + 2, b), true, runs);
      from = b + 2;
    }
    withLinks(line.slice(from), false, runs);
    const box = m?.[2];
    const p: Para = { mark: m ? (box ? "check" : "bullet") : null, indent: m ? Math.min(12, spaces(m[1]!)) : 0, runs };
    if (m && box) Object.assign(p, { done: box !== " ", at: start + m[0].indexOf("[") + 1 });
    any ||= !!m || runs.some((r) => r.bold || r.href);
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

type Chars = { c: string; bold: boolean; on: boolean; at: number }[];
/** The characters of a line after its mark, each bold or not, and whether it is in the selection. */
function chars({ from, line }: Line, s: Sel): { head: string; list: Chars } {
  const head = MARK.exec(line)?.[0] ?? "";
  const pairs = boldPairs(line).filter(([a]) => a >= head.length);
  const marks = new Set(pairs.flatMap(([a, b]) => [a, a + 1, b, b + 1]));
  const list: Chars = [];
  let n = 0;
  for (let k = head.length; k < line.length; k++) {
    if (marks.has(k)) continue;
    while (n < pairs.length && pairs[n]![1] < k) n++;
    list.push({ c: line[k]!, bold: n < pairs.length && pairs[n]![0] < k, on: from + k >= s.start && from + k < s.end, at: 0 });
  }
  return { head, list };
}

/** Is all of the selected text bold? */
export const isBold = (s: Sel) => {
  const on = touched(s).flatMap((l) => chars(l, s).list).filter((c) => c.on && c.c.trim());
  return on.length > 0 && on.every((c) => c.bold);
};

export function setBold(s: Sel, bold: boolean): Sel {
  let out = "";
  let last = 0;
  let start = -1;
  let end = -1;
  for (const l of touched(s)) {
    const { head, list } = chars(l, s);
    if (!list.some((c) => c.on)) continue; // this line stays as it is
    out += s.text.slice(last, l.from) + head;
    last = l.from + l.line.length;
    for (const c of list) if (c.on) c.bold = bold;
    // marks stand next to a letter, never next to a space
    for (let k = 0; k < list.length; k++) {
      if (list[k]!.c.trim()) continue;
      let to = k;
      while (to + 1 < list.length && !list[to + 1]!.c.trim()) to++;
      const inBold = k > 0 && to + 1 < list.length && list[k - 1]!.bold && list[to + 1]!.bold && list[k]!.bold;
      for (let j = k; j <= to; j++) list[j]!.bold = inBold;
      k = to;
    }
    let now = false;
    for (const c of list) {
      if (c.bold !== now) out += "**";
      now = c.bold;
      if (c.on && start < 0) start = out.length;
      out += c.c;
      if (c.on) end = out.length;
    }
    if (now) out += "**";
  }
  if (start < 0) return s;
  return { text: out + s.text.slice(last), start, end };
}

type ListKind = "bullet" | "check";
const kindOf = (line: string): ListKind | null => {
  const m = MARK.exec(line);
  return m ? (m[2] ? "check" : "bullet") : null;
};
/** The lines a list button is about: those with words, or the one empty line the caret is on. */
const listLines = (s: Sel) => {
  const all = touched(s);
  return all.length === 1 ? all : all.filter((l) => l.line.trim());
};
export const isList = (s: Sel, kind: ListKind) => {
  const lines = listLines(s);
  return lines.length > 0 && lines.every((l) => kindOf(l.line) === kind);
};

export function setList(s: Sel, kind: ListKind | null): Sel {
  let { text, start, end } = s;
  for (const { from, line } of listLines(s).reverse()) {
    if (kindOf(line) === kind) continue;
    const old = MARK.exec(line)?.[0] ?? /^[ \t]*/.exec(line)![0];
    const next = /^[ \t]*/.exec(line)![0] + (kind === "check" ? "- [ ] " : kind === "bullet" ? "- " : "");
    text = text.slice(0, from) + next + text.slice(from + old.length);
    const move = (p: number) => (p < from ? p : p <= from + old.length ? from + next.length : p + next.length - old.length);
    start = move(start);
    end = move(end);
  }
  return { text, start, end };
}

/** Enter in a list: the next point begins; Enter on an empty point ends the list. Null: an ordinary new line. */
export function nextPoint({ text, start, end }: Sel): Sel | null {
  if (start !== end) return null;
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const stop = text.indexOf("\n", start);
  const line = text.slice(from, stop < 0 ? text.length : stop);
  const m = MARK.exec(line);
  if (!m || start < from + m[0].length) return null;
  if (!line.slice(m[0].length).trim()) return { text: text.slice(0, from) + text.slice(from + line.length), start: from, end: from };
  const add = `\n${m[1]}${line[m[1]!.length]} ${m[2] ? "[ ] " : ""}`;
  return { text: text.slice(0, start) + add + text.slice(start), start: start + add.length, end: start + add.length };
}
