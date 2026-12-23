import { InputRule, Extension, mergeAttributes, type Extensions } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import Typography from "@tiptap/extension-typography";
import { Fragment, type Mark as PMMark, type Node as PMNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";
import { Callouts, EmbedSlots } from "../components/noteBlocks";
import { CodeCopy } from "../components/noteCodeCopy";
import { setImgSrc } from "./bind";
import { NoteFormats, writeInline } from "./noteFormats";
import { Diagrams } from "../components/noteDiagram";
import { Maths } from "../components/noteMath";
import { inlineText, inMathAt, MATH_LANG } from "../components/mathScan";
import { escapePipes } from "../components/noteText";
import { RawHtmlBlock, RawHtmlInline } from "../components/noteRawHtml";
import { AfterRawBlock, RawMarkdownBlock } from "../components/noteRawMarkdown";
import { WikiLink } from "../components/wikilink";

/** Smart typography (quotes, dashes, ½, ²…) everywhere except inside maths, where it would corrupt the TeX. */
export const SafeTypography = Typography.extend({
  addInputRules() {
    return (this.parent?.() ?? []).map(
      (rule) =>
        new InputRule({
          find: rule.find,
          handler: (props) => {
            const $from = props.state.doc.resolve(props.range.from);
            if (inMathAt(inlineText($from.parent), props.range.from - $from.start())) return null;
            return rule.handler(props);
          },
        }),
    );
  },
});

/**
 * Typing after a link does not extend it (tiptap makes the mark "inclusive" when autolink is on, so
 * `[the guide](…)` + " before Friday" became one link). Autolinking of typed URLs still works. A link keeps
 * its `"title"` too.
 */
const EXPLICIT_LINK = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:|[^\s@/]+@[^\s@/]+\.[a-z]{2,}$)/i;
export const NoteLink = Link.extend({
  inclusive: () => false,
  addOptions() {
    // typing or pasting `config.py` must not make a link: only an address that says what it is
    return { ...this.parent?.(), validate: (url: string) => EXPLICIT_LINK.test(url), shouldAutoLink: (url: string) => EXPLICIT_LINK.test(url) };
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      title: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute("title") },
      // `<https://…>` is written back with its angle brackets (marked by the "note_angle_autolinks" rule below)
      angle: { default: false, parseHTML: (el: HTMLElement) => el.hasAttribute("data-angle"), renderHTML: () => ({}) },
    };
  },
});

/** Column alignment (`|:--|:-:|--:|`) is kept: markdown-it gives the cell `style="text-align:…"`. */
const alignAttr = {
  align: {
    default: null,
    parseHTML: (el: HTMLElement) => el.style.textAlign || el.getAttribute("align") || null,
    renderHTML: (a: { align?: string | null }) => (a.align ? { style: `text-align: ${a.align}` } : {}),
  },
};
const AlignedHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...alignAttr };
  },
});
const AlignedCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...alignAttr };
  },
});

// ---------------------------------------------------------------- front matter

/**
 * A leading `---` YAML block, kept verbatim and out of the editor (it is not a heading and not text to edit), together
 * with the blank lines after it, and the note's closing newlines: put back as they were when the note is saved.
 */
export function splitFrontMatter(body: string): { front: string; text: string; tail: string } {
  const tail = /(?:\r?\n)+$/.exec(body)?.[0] ?? "";
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(body);
  if (!m) return { front: "", text: body, tail };
  const yaml = m[1]!.split(/\r?\n/);
  if (!yaml.every((l) => /^(\s*$|\s*#|\s+\S|\s*-\s|[A-Za-z_][\w -]*:)/.test(l))) return { front: "", text: body, tail }; // two horizontal rules, not YAML
  const rest = body.slice(m[0].length);
  const blank = /^(?:[ \t]*\r?\n)*/.exec(rest)![0];
  return { front: m[0].replace(/\r?\n?$/, "\n") + blank, text: rest.slice(blank.length), tail };
}

/** How a note was written: a byte-order mark at the start, and Windows line endings. Kept as they were when the note is saved. */
export interface Layout {
  bom: boolean;
  crlf: boolean;
}
export function detectLayout(body: string): Layout {
  const crlf = (body.match(/\r\n/g) ?? []).length;
  const lf = (body.match(/\n/g) ?? []).length - crlf;
  return { bom: body.charCodeAt(0) === 0xfeff, crlf: crlf > 0 && crlf >= lf };
}
/** The text the editor works on: no byte-order mark, `\n` line endings. */
export const editorText = (body: string) => body.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
export const withLayout = (text: string, layout: Layout) => (layout.bom ? "\uFEFF" : "") + (layout.crlf ? text.replace(/\r?\n/g, "\r\n") : text);

export const joinFrontMatter = (front: string, text: string, tail = "") => (text ? `${front}${text}${tail}` : front);

// ---------------------------------------------------------------- markdown rules that keep a note as written

interface Tok {
  type: string;
  level: number;
  map?: [number, number] | null;
  markup: string;
  block: boolean;
  hidden?: boolean;
  attrSet: (name: string, value: string) => void;
  attrGet: (name: string) => string | null;
}
interface CoreState {
  tokens: Tok[];
  Token: new (type: string, tag: string, nesting: number) => Tok;
}
interface InlineState {
  src: string;
  pos: number;
  tokens: Tok[];
}
type InlineRule = (state: InlineState, silent: boolean) => boolean;
interface MdLike {
  inline: { ruler: { __rules__: { name: string; fn: InlineRule }[]; at: (name: string, fn: InlineRule) => void } };
  renderer: { rules: Record<string, unknown> };
  use: (plugin: unknown, ...options: unknown[]) => unknown;
  disable: (rules: string[], ignoreInvalid?: boolean) => unknown;
  linkify: { set: (options: { fuzzyLink?: boolean; fuzzyEmail?: boolean; fuzzyIP?: boolean }) => unknown };
  core: { ruler: { push: (name: string, fn: (state: CoreState) => void) => void } };
}
const lite = new WeakSet<object>();

const hasClass = (t: Tok | undefined, cls: string) => !!t && (t.attrGet("class") ?? "").split(" ").includes(cls);

/**
 * One run of a mixed list is written without blank lines inside it: read it as such. (The blank line that keeps it apart from
 * the next run makes Markdown call the whole list "loose", and the note then came back with a blank line between every item.)
 */
function tightenRun(run: Tok[][], level: number) {
  const spans = run.map((it) => it[0]!.map ?? null);
  const filled = (it: Tok[]) => Math.max(...it.filter((t) => t.map && (t.type === "inline" || t.type === "fence" || t.type === "html_block")).map((t) => t.map![1]), 0);
  for (let i = 0; i < run.length; i++) {
    if (i + 1 < run.length && (!spans[i + 1] || filled(run[i]!) < spans[i + 1]![0])) return; // a blank line between two of its items
    if (run[i]!.filter((t) => t.type === "paragraph_open" && t.level === level + 2).length !== 1) return; // an item with paragraphs of its own
    if (run[i]!.some((t) => t.level === level + 2 && /^(fence|html_block|blockquote_open|table_open|heading_open|hr)$/.test(t.type))) return;
  }
  for (const it of run) for (const t of it) if (/^paragraph_(open|close)$/.test(t.type) && t.level === level + 2) t.hidden = true;
}

/**
 * `- item` and `- [ ] task` in one list (copied from Obsidian or a chat) would give a task list with plain items
 * in it, which the editor cannot hold (it showed an empty checkbox and split the list). Cut such a list into runs
 * of plain items and runs of tasks.
 */
function splitMixedLists(state: CoreState): void {
  const out: Tok[] = [];
  const toks = state.tokens;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.type !== "bullet_list_open" || !hasClass(t, "contains-task-list")) {
      out.push(t);
      continue;
    }
    let close = i + 1;
    while (!(toks[close]!.type === "bullet_list_close" && toks[close]!.level === t.level)) close++;
    const items: { task: boolean; tokens: Tok[] }[] = [];
    for (let p = i + 1; p < close; ) {
      let end = p;
      while (!(toks[end]!.type === "list_item_close" && toks[end]!.level === t.level + 1)) end++;
      items.push({ task: hasClass(toks[p], "task-list-item"), tokens: toks.slice(p, end + 1) });
      p = end + 1;
    }
    let from = 0;
    while (from < items.length) {
      let to = from;
      while (to + 1 < items.length && items[to + 1]!.task === items[from]!.task) to++;
      const open = new state.Token("bullet_list_open", "ul", 1);
      Object.assign(open, { level: t.level, markup: t.markup, block: true, map: t.map }); // the pieces still say which source lines they came from
      if (items[from]!.task) open.attrSet("class", "contains-task-list");
      const end = new state.Token("bullet_list_close", "ul", -1);
      Object.assign(end, { level: t.level, markup: t.markup, block: true });
      if (items.some((it) => it.task !== items[0]!.task)) tightenRun(items.slice(from, to + 1).map((it) => it.tokens), t.level);
      out.push(open, ...items.slice(from, to + 1).flatMap((it) => it.tokens), end);
      from = to + 1;
    }
    i = close;
  }
  state.tokens = out;
}

type Serialize = (this: unknown, state: SerializerState, node: PMNode, parent: PMNode, index: number) => void;
interface SerializerState {
  out: string;
  delim: string;
  last: string;
  write: (s?: string) => void;
  text: (s: string, escape?: boolean) => void;
  render: (n: PMNode, parent: PMNode, index: number) => void;
  renderInline: (n: PMNode, fromBlockStart?: boolean) => void;
  ensureNewLine: () => void;
  closeBlock: (n: PMNode) => void;
  inlines: unknown[];
  inTable?: boolean;
  /** The line is written in pieces, between the tags of its underlined or coloured parts. */
  inPieces?: boolean;
  inAutolink?: boolean;
}

interface Bit {
  node: PMNode;
  marks: readonly PMMark[];
}
const SIGN: Record<string, string> = { bold: "*", italic: "*", strike: "~" };
const MIXABLE = new Set(["bold", "italic", "link"]);
const blank = (c: string) => !c || /\s/.test(c);
const sign = (c: string) => /[\p{P}\p{S}]/u.test(c);
/** The first or last letter as Markdown's rules see it (a picture, code and a line break are not letters). */
const edgeOf = (b: Bit | undefined, last: boolean) => {
  if (!b || b.node.type.name === "hardBreak") return "";
  const chars = b.node.isText && !b.node.marks.some((m) => m.type.name === "code") ? (last ? [...b.node.text!.slice(-2)] : [...b.node.text!.slice(0, 2)]) : ["`"];
  return chars[last ? chars.length - 1 : 0] ?? "";
};

/** Neighbours with the same marks become one text: the writer looks at a text as a whole (`<` before a letter). */
const joined = (nodes: PMNode[]) => nodes.reduce((all, n) => all.append(Fragment.from(n)), Fragment.empty);

/**
 * Bold, italic or struck text that starts or ends at a sign inside a word (`a**(b)**c`) is not read as such: Markdown wants the
 * stars at a letter. The library then moved the stars in the finished text, letter by letter, also into `&amp;` and `\_` and past
 * the end, so other characters than the typed ones were stored. Here the sign leaves the bold part before anything is written: the
 * words stay, and where the stars were moved without harm the text comes out the same as before.
 */
function holdEmphasis(block: PMNode): PMNode {
  let bits: Bit[] = [];
  block.forEach((node) => void bits.push({ node, marks: node.marks.filter((m) => m.type.name !== "code") }));
  if (!bits.some((b) => b.marks.some((m) => SIGN[m.type.name]))) return block;
  let changed = false;
  for (;;) {
    const wrong = firstWrong(bits);
    if (!wrong) break;
    const { at, mark, last } = wrong;
    const bit = bits[at]!;
    const c = edgeOf(bit, last);
    changed ||= !/^\s*$/.test(c) || !bit.node.isText;
    const without = { marks: bit.marks.filter((m) => m !== mark) };
    const size = bit.node.nodeSize;
    const link = bit.node.isText && (last ? /\[\[[^[\]\n]*\]\]$|&#?\w+;$/ : /^!?\[\[[^[\]\n]*\]\]/).exec(bit.node.text!)?.[0]; // a [[link]] is never cut, nor is a typed `&amp;`
    const length = link ? link.length : c.length;
    if (!bit.node.isText || c === "`" || length >= size) bits[at] = { node: bit.node, ...without };
    else {
      const cut = last ? size - length : length;
      const [a, b] = [bit.node.cut(0, cut), bit.node.cut(cut)];
      bits = [...bits.slice(0, at), ...(last ? [{ node: a, marks: bit.marks }, { node: b, ...without }] : [{ node: a, ...without }, { node: b, marks: bit.marks }]), ...bits.slice(at + 1)];
    }
  }
  if (!changed) return block; // blanks at the ends are moved out by the writer itself, as ever
  return block.type.create(block.attrs, joined(bits.map((b) => b.node.mark(b.node.marks.filter((m) => !SIGN[m.type.name] || m.isInSet(b.marks))))));
}
/** The first pair of stars that would not be read as one, in the order the writer opens and closes them. */
function firstWrong(bits: Bit[]): { at: number; mark: PMMark; last: boolean } | null {
  let active: readonly PMMark[] = [];
  for (let at = 0; at <= bits.length; at++) {
    let marks = bits[at]?.marks ?? [];
    // the writer's own order: a mark that is open already comes first
    outer: for (let i = 0; i < marks.length && MIXABLE.has(marks[i]!.type.name); i++)
      for (let j = 0; j < active.length && MIXABLE.has(active[j]!.type.name); j++) {
        const mark = marks[i]!;
        if (!mark.eq(active[j]!)) continue;
        if (i > j) marks = [...marks.slice(0, j), mark, ...marks.slice(j, i), ...marks.slice(i + 1)];
        else if (j > i) marks = [...marks.slice(0, i), ...marks.slice(i + 1, j), mark, ...marks.slice(j)];
        continue outer;
      }
    let keep = 0;
    while (keep < active.length && keep < marks.length && active[keep]!.eq(marks[keep]!)) keep++;
    const tokens = [...active.slice(keep).reverse().map((mark) => ({ mark, open: false })), ...marks.slice(keep).map((mark) => ({ mark, open: true }))].map((t) => ({ ...t, c: SIGN[t.mark.type.name] ?? (bareLink(t.mark, bits, t.open ? at : at - 1) ? "" : t.open ? "[" : ")") }));
    active = marks;
    const seen = tokens.filter((t) => t.c);
    for (const [i, t] of seen.entries()) {
      if (!SIGN[t.mark.type.name]) continue;
      let a = i;
      let b = i;
      while (seen[a - 1]?.c === t.c) a--;
      while (seen[b + 1]?.c === t.c) b++;
      const before = seen[a - 1]?.c ?? edgeOf(bits[at - 1], true);
      const after = seen[b + 1]?.c ?? edgeOf(bits[at], false);
      const ok = t.open ? !blank(after) && (!sign(after) || blank(before) || sign(before)) : !blank(before) && (!sign(before) || blank(after) || sign(after));
      if (!ok) return { at: t.open ? at : at - 1, mark: (t.open ? bits[at] : bits[at - 1])!.marks.find((m) => m.eq(t.mark))!, last: !t.open };
    }
  }
  return null;
}
const bareLink = (mark: PMMark, bits: Bit[], at: number) => bits[at]?.node.text === mark.attrs.href;
type Inline = { type: string; content: string; children?: Inline[] | null };
let reader: { parseInline: (src: string, env: object) => Inline[] } | null = null;
const words = (s: string) => s.replace(/\s+/g, " ").trim();
/** The letters Markdown reads in a line (code, too), without the pictures and tags in it. */
const readBack = (md: string) => words((reader!.parseInline(md, {})[0]?.children ?? []).map((t) => (/^(?:text|code_inline)/.test(t.type) ? t.content : /break$/.test(t.type) || /^<br\b/i.test(t.content) ? " " : "")).join(""));
const lettersOf = (block: PMNode) => {
  let s = "";
  block.forEach((n) => (s += n.isText ? n.text! : n.type.name === "hardBreak" ? " " : ""));
  return words(s);
};
const isEmphasis = (m: PMMark) => m.type.name in SIGN;
/** Every bold, italic or struck part is plain text between two letters and stands alone: written right by the library, no need to read it back. */
const isSimple = (block: PMNode) =>
  block.content.content.every((n, i, all) => !n.marks.some(isEmphasis) || (n.isText && n.marks.every(isEmphasis) && !(n.marks.length > 1 && n.marks.some((m) => m.type.name === "strike")) && /^[\p{L}\p{N}](?:.*[\p{L}\p{N}])?$/u.test(n.text!) && ![all[i - 1], all[i + 1]].some((x) => x?.marks.some(isEmphasis))));
/** Whole `[[links]]`: one that was made bold as a whole is not cut by the stars, or it is no link any more. */
const linksIn = (s: string) => s.match(/\[\[[^[\]\n]*\]\]/g)?.length ?? 0;
const tagsIn = (s: string) => s.match(/<[a-z/!?]/gi)?.length ?? 0;
/** The same line with one kind of emphasis less on one stretch of it. */
function* lighter(block: PMNode): Generator<PMNode> {
  const nodes = block.content.content;
  for (const [i, n] of nodes.entries())
    for (const mark of n.marks.filter(isEmphasis)) yield block.copy(joined(nodes.map((x, k) => (k === i ? x.mark(mark.removeFromSet(x.marks)) : x))));
}

/**
 * How a line with bold, italic or struck text is written: as ever, when that reads back as the same letters. When it does not (the
 * library moved stars into `&amp;`, or left some behind), the signs that cannot be bold leave the bold part (`holdEmphasis`), and
 * in the rare tangle that still does not hold, single stretches lose their emphasis. Letters come before bold.
 */
const own = (state: SerializerState) => {
  if (Object.prototype.hasOwnProperty.call(state, "renderInline")) return;
  const write = state.renderInline.bind(state);
  state.renderInline = (n, fromBlockStart) => {
    if (!reader || !n.content.content.some((x) => x.marks.some(isEmphasis))) return write(n, fromBlockStart);
    if (isSimple(n)) {
      const { inlines } = state;
      state.inlines = [];
      write(n, fromBlockStart);
      state.inlines = inlines; // nothing had to move, so nothing is left over that could do harm further down
      return;
    }
    state.write(""); // what is due before the line (blank line, indent), so that a second go starts at the same place
    const { out, last } = state;
    const inlines = [...state.inlines];
    let letters = lettersOf(n);
    let links = n.content.content.reduce((sum, x) => sum + linksIn(x.text ?? ""), 0);
    const line = () => {
      const s = state.out.slice(out.trimEnd().length); // a line break as the first thing takes the blank before it away
      return state.delim ? s.replaceAll(`\n${state.delim}`, "\n") : s;
    };
    // `&amp` and `;` with stars between them: the same letters, but the note would not be written like this again
    const whole = !n.content.content.some((x, i, all) => /&#?\w+$/.test(x.text ?? "") && all[i + 1]?.text?.startsWith(";"));
    /** The line as it is written without any bold. */
    let bare: string | null = null;
    const plainLine = () => {
      if (bare !== null) return bare;
      const now = { out: state.out, last: state.last, inlines: state.inlines };
      start([]);
      write(n.copy(joined(n.content.content.map((x) => x.mark(x.marks.filter((m) => !isEmphasis(m)))))), fromBlockStart);
      bare = line();
      Object.assign(state, now);
      return bare;
    };
    // `<` beside a letter that was not escaped, because stars stood between them when it was written: read as text, but the same applies
    const opened = (s: string) => tagsIn(s) > 0 && tagsIn(s) > tagsIn(plainLine());
    const right = () => readBack(line()) === letters && linksIn(line()) >= links && !(whole && /&(?:amp;)?#?\w+[*~]+;/.test(line())) && !opened(line());
    const start = (lines: unknown[]) => {
      state.out = out;
      state.last = last;
      state.inlines = lines;
    };
    /** As ever. The library moves the last stars of a line only with the next things it writes: tried here with nothing at all. */
    const asEver = () => {
      start([...inlines]);
      write(n, fromBlockStart);
      const first = { out: state.out, last: state.last, inlines: [...state.inlines] };
      const goes = [state.out];
      const fine = [right()];
      let due: number;
      do {
        due = state.inlines.length;
        state.render({ type: { name: "text" }, text: "" } as unknown as PMNode, n, 0);
        goes.push(state.out);
        fine.push(right());
      } while (state.inlines.length < due); // one that is never finished (it began with the note's first letter) stays
      if (fine.slice(1).every(Boolean)) {
        // in a table the places move with every `|`, and between tags no one comes back to a line: there it is done now
        if (!state.inTable && !state.inPieces) Object.assign(state, first);
        else state.inlines = [];
        return true;
      }
      // right only until the leftovers of the library's list are moved as well, or only after that
      const good = goes.find((_, i) => i && fine[i]) ?? (fine[0] ? goes[0] : undefined);
      state.inlines = [];
      if (good !== undefined) state.out = good;
      return good !== undefined;
    };
    const holds = (block: PMNode) => {
      start(Object.assign([], { push: () => 0 }));
      write(block, fromBlockStart);
      state.inlines = inlines;
      return right();
    };
    const asEverLeft = () => {
      start(inlines);
      write(n, fromBlockStart);
    };
    if (asEver()) return;
    const plain = readBack(plainLine());
    links = Math.min(links, linksIn(plainLine()));
    if (plain !== letters) {
      // HTML in the line is not among its letters: what counts is what it reads as without bold. Anything else (`$…$` around a link)
      // is not about bold: as ever.
      if (n.content.content.every((x) => x.isText || /^(?:hardBreak|image)$/.test(x.type.name))) return asEverLeft();
      letters = plain;
      if (asEver()) return;
    }
    const held = holdEmphasis(n);
    if (holds(held)) return;
    let light = held;
    for (let left = 300; left > 0; ) {
      let next: PMNode | null = null;
      for (const one of lighter(light)) {
        next = one;
        const block = holdEmphasis(one);
        if (holds(block)) return;
        if (--left <= 0) break;
      }
      if (!next) break;
      light = next; // no single one was enough: one less, and again
    }
    asEverLeft();
  };
};

/** One GFM table: always a header row, `|` escaped in cells, several paragraphs in a cell joined with `<br>`. */
const serializeTable: Serialize = (state, node) => {
  own(state);
  const rows: PMNode[][] = [];
  node.forEach((row) => {
    const cells: PMNode[] = [];
    row.forEach((cell) => cells.push(cell));
    rows.push(cells);
  });
  const cols = Math.max(1, ...rows.map((r) => r.length));
  state.inTable = true;
  rows.forEach((cells, i) => {
    state.write("| ");
    for (let j = 0; j < cols; j++) {
      if (j) state.write(" | ");
      const cell = cells[j];
      if (!cell) continue;
      const start = state.out.length;
      cell.forEach((block, _o, k) => {
        if (k) state.text("<br>", false);
        if (block.inlineContent) writeInline(state, block.attrs.textAlign ? block.type.create(null, block.content) : block);
        else state.text(block.textContent.replace(/\s+/g, " "), true);
      });
      state.out = state.out.slice(0, start) + escapePipes(state.out.slice(start));
    }
    state.write(" |");
    state.ensureNewLine();
    if (!i) {
      const rule = (j: number) => {
        const a = cells[j]?.attrs.align as string | null | undefined;
        return a === "center" ? ":---:" : a === "left" ? ":---" : a === "right" ? "---:" : "---";
      };
      state.write(`| ${Array.from({ length: cols }, (_, j) => rule(j)).join(" | ")} |`);
      state.ensureNewLine();
    }
  });
  state.closeBlock(node);
  state.inTable = false;
};

const isPlainUrl = (mark: PMMark, parent: PMNode, index: number) => {
  const href = mark.attrs.href as string;
  if (mark.attrs.title || !/^\w+:/.test(href)) return false;
  const content = parent.child(index);
  const text = content.text ?? "";
  // the text is the address itself, or the address as it was written: `www.x.org` (linked as http://www.x.org), `me@x.org` (mailto:)
  const written = text === href || (href.startsWith("mailto:") && text === href.slice(7)) || (/^www\./i.test(text) && href === `http://${text}`);
  if (!content.isText || !written || content.marks[content.marks.length - 1] !== mark) return false;
  return index === parent.childCount - 1 || !mark.isInSet(parent.child(index + 1).marks);
};

/** A link whose text is its address is written as the bare address (read as a link by Obsidian and by us), not `<address>`. */
const linkMark = {
  open(this: unknown, state: SerializerState, mark: PMMark, parent: PMNode, index: number) {
    state.inAutolink = isPlainUrl(mark, parent, index);
    if (state.inAutolink && mark.attrs.angle) return "<"; // written as `<https://…>`, as it was
    return state.inAutolink ? "" : "[";
  },
  close(this: unknown, state: SerializerState, mark: PMMark) {
    const bare = state.inAutolink;
    state.inAutolink = undefined;
    if (bare) return mark.attrs.angle ? ">" : "";
    const href = (mark.attrs.href as string).replace(/[()"]/g, "\\$&");
    return `](${href}${mark.attrs.title ? ` "${(mark.attrs.title as string).replace(/"/g, '\\"')}"` : ""})`;
  },
  mixable: true,
};

/**
 * A fenced code block: the fence is longer than any run of backticks in the code (CommonMark), so code that
 * itself holds ``` (a prompt about Markdown, a README snippet) is stored and read back unchanged. A language
 * with a backtick in it needs `~~~`. Maths blocks (`$$` language, see mathScan) are written as `$$ … $$`.
 */
export function fenceFor(code: string, lang: string): string {
  const ch = lang.includes("`") ? "~" : "`";
  const longest = Math.max(0, ...[...code.matchAll(ch === "~" ? /~+/g : /`+/g)].map((m) => m[0].length));
  return ch.repeat(Math.max(3, longest + 1));
}

const serializeCode: Serialize = (state, node) => {
  const code = node.textContent;
  const lang = ((node.attrs.language as string | null) ?? "").trim();
  const asMaths = lang === MATH_LANG && !/\$\$[ \t]*$/m.test(code); // a line ending in $$ would end the block early
  const fence = asMaths ? "$$" : fenceFor(code, asMaths ? "" : lang === MATH_LANG ? "math" : lang);
  state.write(asMaths ? "$$\n" : `${fence}${lang === MATH_LANG ? "math" : lang}\n`);
  state.text(code, false);
  state.ensureNewLine();
  state.write(fence);
  state.closeBlock(node);
};

/**
 * A line break is written as it was read: two spaces or a backslash before the newline when the source had them (other
 * tools only show those as breaks), otherwise a plain newline (Obsidian shows it as a break). In a table cell it is `<br>`.
 */
const serializeBreak: Serialize = (state, node, parent, index) => {
  for (let i = index + 1; i < parent.childCount; i++)
    if (parent.child(i).type !== node.type) {
      const style = node.attrs.hb as string | null | undefined;
      if (!state.inTable) state.out = state.out.replace(/[ \t]+$/, ""); // blanks before a break are layout (a single one would not survive being read again)
      state.write(state.inTable ? "<br>" : style?.startsWith("html:") ? style.slice(5) : style === "space" ? "  \n" : style === "backslash" ? "\\\n" : "\n");
      if (!state.inTable && state.out.endsWith("\n")) state.write(); // and the same for a line of its own after the break
      return;
    }
};

/** Mark the hard break an inline rule just made with how it was written (`hb`), so it is written back the same way. */
function rememberBreak(md: MdLike) {
  for (const [name, style] of [
    ["newline", "space"],
    ["escape", "backslash"],
  ] as const) {
    const rule = md.inline.ruler.__rules__.find((r) => r.name === name);
    if (!rule) continue;
    const orig = rule.fn;
    md.inline.ruler.at(name, (state, silent) => {
      const before = state.tokens.length;
      const ok = orig(state, silent);
      const t = state.tokens[state.tokens.length - 1];
      if (ok && !silent && state.tokens.length > before && t?.type === "hardbreak") t.markup = style;
      return ok;
    });
  }
  md.renderer.rules.hardbreak = (tokens: Tok[], idx: number) => `<br data-hb="${tokens[idx]!.markup === "space" ? "space" : "backslash"}">\n`;
}

/** The empty paragraph that holds the cursor before a raw block at the start of a note is not written out. */
const serializeParagraph: Serialize = (state, node, parent, index) => {
  own(state);
  const next = parent.maybeChild(index + 1);
  if (!node.childCount && parent.type.name === "doc" && index === 0 && next && (next.type.name === "rawMarkdown" || next.type.name === "rawHtmlBlock")) return;
  if (node.childCount) state.write(); // the `> ` of a quote goes out before a bold or italic start is noted, or the `**` lands in front of it
  writeInline(state, node);
  state.closeBlock(node);
};
const serializeHeading: Serialize = (state, node) => {
  own(state);
  state.write(`${"#".repeat(node.attrs.level as number)} `);
  writeInline(state, node, false);
  state.closeBlock(node);
};

/** Markdown behaviour that keeps notes written by other tools intact (see the tests for the samples). */
export const NoteMarkdownRules = Extension.create({
  name: "noteMarkdownRules",
  addStorage() {
    return {
      markdown: {
        parse: {
          // `[^1]: source` and `[text]: url` are plain text to us, not link definitions that vanish on load
          // `- [ ] task` leaves a space after the (removed) checkbox; pasted into a note it showed up as `[ ]  task`
          updateDOM: (element: HTMLElement) => {
            element.querySelectorAll('li[data-type="taskItem"], li.task-list-item').forEach((li) => {
              const first = [...li.childNodes].find((n) => !(n instanceof HTMLInputElement));
              const text = first instanceof HTMLElement ? first.firstChild : first;
              if (text?.nodeType === Node.TEXT_NODE) text.textContent = (text.textContent ?? "").replace(/^\s+/, "");
            });
          },
          setup: (md: MdLike) => {
            if (lite.has(md)) return;
            lite.add(md);
            md.disable(["reference"], true);
            // the checklist plugin is added again at every parse: once is enough, or each parse is slower than the one before
            const use = md.use.bind(md);
            const has = new Set<unknown>();
            md.use = (plugin, ...options) => (has.has(plugin) ? md : (has.add(plugin), use(plugin, ...options)));
            rememberBreak(md);
            reader = md as unknown as typeof reader;
            // `config.py`, `README.md`, `setup.sh`, `main.rs` are file names that happen to be web domains: only an
            // address that says so (https://, www., mailto:, name@host) is a link, never a bare `word.tld`
            md.linkify.set({ fuzzyLink: false, fuzzyIP: false });
            md.core.ruler.push("note_split_mixed_lists", splitMixedLists);
            md.core.ruler.push("note_angle_autolinks", (state: { tokens: { type: string; children?: { type: string; markup: string; attrSet: (k: string, v: string) => void }[] }[] }) => {
              for (const t of state.tokens) for (const c of t.children ?? []) if (c.type === "link_open" && c.markup === "autolink") c.attrSet("data-angle", "1");
            });
          },
        },
      },
    };
  },
  addGlobalAttributes() {
    // task lists are tight unless the source had paragraphs in them (like bullet and numbered lists)
    return [
      {
        types: ["hardBreak"],
        attributes: {
          hb: {
            default: null,
            parseHTML: (el: HTMLElement) => el.getAttribute("data-hb"),
            renderHTML: (a: { hb?: string | null }) => (a.hb ? { "data-hb": a.hb } : {}),
          },
        },
      },
      {
        types: ["taskList"],
        attributes: {
          tight: {
            default: true,
            parseHTML: (el: HTMLElement) => el.getAttribute("data-tight") === "true" || !el.querySelector("p"),
            renderHTML: (a: { tight?: boolean }) => (a.tight ? { class: "tight", "data-tight": "true" } : {}),
          },
        },
      },
    ];
  },
  onBeforeCreate() {
    const patch = (name: string, serialize: unknown) => {
      const ext = this.editor.extensionManager.extensions.find((e) => e.name === name);
      if (!ext) return;
      const storage = (ext.storage ?? {}) as { markdown?: Record<string, unknown> };
      storage.markdown = { ...storage.markdown, serialize };
      ext.storage = storage;
    };
    patch("table", serializeTable);
    patch("paragraph", serializeParagraph);
    patch("heading", serializeHeading);
    patch("hardBreak", serializeBreak);
    patch("codeBlock", serializeCode);
    patch("link", linkMark);
  },
});

export interface NoteExtensionOptions {
  placeholder?: string;
}

/** Pictures of a note live behind the API: a plain <img src> cannot send the bind header, so the live editor gets a short-lived signed URL (the stored note keeps the plain /api/notes/files/… address). */
export const NoteImage = Image.extend({
  // The editor first draws the note with `renderHTML` and only then installs the node views. A picture behind the API must
  // not get a plain `src` there (the browser would ask for it at once, without the header, and be refused), so its address
  // is carried as `data-ppos-src` until the node view signs it. Copy and paste read it back.
  renderHTML({ HTMLAttributes }) {
    const { src, ...rest } = HTMLAttributes as Record<string, unknown>;
    if (typeof src === "string" && src.startsWith("/api/")) return ["img", mergeAttributes(this.options.HTMLAttributes, rest, { "data-ppos-src": src })];
    return ["img", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)];
  },
  parseHTML() {
    return [
      ...(this.parent?.() ?? []),
      {
        tag: "img[data-ppos-src]",
        getAttrs: (el) => ({ src: (el as HTMLElement).getAttribute("data-ppos-src") }),
      },
    ];
  },
  addNodeView() {
    return ({ node }) => {
      const img = document.createElement("img");
      const show = (n: PMNode) => {
        const { alt, title } = n.attrs as { alt?: string | null; title?: string | null };
        if (alt) img.setAttribute("alt", alt);
        else img.removeAttribute("alt");
        if (title) img.setAttribute("title", title);
        else img.removeAttribute("title");
        setImgSrc(img, (n.attrs as { src?: string }).src);
      };
      show(node);
      return {
        dom: img,
        update: (n) => {
          if (n.type !== node.type) return false;
          show(n);
          return true;
        },
      };
    };
  },
});

/** The editor's full extension list (shared by the app and the Markdown round-trip tests). */
export function noteExtensions(opts: NoteExtensionOptions = {}): Extensions {
  return [
    StarterKit.configure({ heading: { levels: [1, 2, 3, 4, 5, 6] } }),
    ...(opts.placeholder ? [Placeholder.configure({ placeholder: opts.placeholder })] : []),
    TaskList,
    TaskItem.configure({ nested: true }),
    ...NoteFormats,
    NoteLink.configure({ openOnClick: false, autolink: true }),
    NoteImage.configure({ inline: true, allowBase64: true }),
    SafeTypography,
    Table.configure({ resizable: false }),
    TableRow,
    AlignedHeader,
    AlignedCell,
    Markdown.configure({ html: true, transformPastedText: true, linkify: true, breaks: true }),
    NoteMarkdownRules,
    RawHtmlBlock,
    RawHtmlInline,
    RawMarkdownBlock,
    AfterRawBlock,
    WikiLink.configure({}), // an own copy: a shared one also shares what a click on a link opens
    Callouts,
    EmbedSlots,
    CodeCopy,
    Diagrams,
    Maths,
  ];
}
