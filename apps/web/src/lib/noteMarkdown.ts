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
import { TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";
import { Callouts, EmbedSlots } from "../components/noteBlocks";
import { CodeCopy } from "../components/noteCodeCopy";
import { pictureView } from "../components/editor/pictureView";
import { escapeAlt, escapeTitle, joinAlt, splitAlt } from "./pictureText";
import { isFileAddress } from "./noteFiles";
import { NoteFormats, writeInline } from "./noteFormats";
import { Diagrams } from "../components/noteDiagram";
import { Maths } from "../components/noteMath";
import { inlineText, inMathAt, MATH_LANG } from "../components/mathScan";
import { escapePipes } from "../components/noteText";
import { RawHtmlBlock, RawHtmlInline } from "../components/noteRawHtml";
import { AfterRawBlock, RawMarkdownBlock } from "../components/noteRawMarkdown";
import { WikiLink } from "../components/wikilink";

/** Smart typography (quotes, dashes, ½, ²…) everywhere except inside maths, where it would corrupt the TeX. No "×" for
 *  an x between digits: `1920x1080` and a part number like `AB12x34` are to stay as they are typed. */
export const SafeTypography = Typography.extend({
  addOptions() {
    return { ...this.parent?.(), multiplication: false as const };
  },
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
  addKeyboardShortcuts() {
    // Enter in the name of a kept file would make two files of it: the new line comes after it
    const leaveFile = () => {
      const { state, view } = this.editor;
      const { $from, $to } = state.selection;
      const link = $from.nodeAfter?.marks.find((m) => m.type === this.type && isFileAddress(m.attrs.href as string));
      if (!link || !$to.nodeBefore || !link.isInSet($to.nodeBefore.marks) || !link.isInSet($from.nodeBefore?.marks ?? [])) return false;
      let end = $to.pos;
      for (let next = $to.nodeAfter; next && link.isInSet(next.marks); next = state.doc.resolve(end).nodeAfter) end += next.nodeSize;
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, end)));
      return false; // and then what the key does anyway
    };
    return { Enter: leaveFile, "Shift-Enter": leaveFile, "Mod-Enter": leaveFile };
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
/** A cell is one piece of text (Markdown holds nothing else): no list, heading or code block can be made in one. */
const AlignedHeader = TableHeader.extend({
  content: "paragraph+",
  addAttributes() {
    return { ...this.parent?.(), ...alignAttr };
  },
});
const AlignedCell = TableCell.extend({
  content: "paragraph+",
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
interface BlockState {
  src: string;
  tokens: { content: string }[];
}
type BlockRule = (state: BlockState, from: number, to: number, silent: boolean) => boolean;
interface MdLike {
  block: { ruler: { __rules__: { name: string; fn: BlockRule; alt: string[] }[]; at: (name: string, fn: BlockRule, options: { alt: string[] }) => void } };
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
  closed: PMNode | null;
  inTightList: boolean;
  atBlank: () => boolean;
  renderContent: (n: PMNode) => void;
  flushClose: (size?: number) => void;
  wrapBlock: (delim: string, first: string | null, n: PMNode, f: () => void) => void;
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
const joined = (nodes: readonly PMNode[]) => {
  const all: PMNode[] = [];
  for (const n of nodes) {
    const before = all[all.length - 1];
    if (before?.isText && n.isText && before.sameMarkup(n)) all[all.length - 1] = n.type.schema.text(before.text! + n.text!, n.marks);
    else all.push(n);
  }
  return Fragment.fromArray(all);
};

/**
 * Bold, italic or struck text that starts or ends at a sign inside a word (`a**(b)**c`) is not read as such: Markdown wants the
 * stars at a letter. The library then moved the stars in the finished text, letter by letter, also into `&amp;` and `\_` and past
 * the end, so other characters than the typed ones were stored. Here the sign leaves the bold part before anything is written: the
 * words stay, and where the stars were moved without harm the text comes out the same as before.
 */
function holdEmphasis(block: PMNode): PMNode {
  const bits: Bit[] = [];
  block.forEach((node) => void bits.push({ node, marks: node.marks.filter((m) => m.type.name !== "code") }));
  if (!bits.some((b) => b.marks.some((m) => SIGN[m.type.name]))) return block;
  let changed = false;
  const open: (readonly PMMark[])[] = [[]]; // which marks are open before each bit
  for (let from = 0; ; ) {
    const wrong = firstWrong(bits, from, open);
    if (!wrong) break;
    const { at, mark, last } = wrong;
    from = at; // everything before it stays right
    const bit = bits[at]!;
    const c = edgeOf(bit, last);
    changed ||= !/^\s*$/.test(c) || !bit.node.isText;
    const without = { marks: bit.marks.filter((m) => m !== mark) };
    const size = bit.node.nodeSize;
    const link = bit.node.isText && (last ? /!?\[\[[^[\]\n]*\]\]$|&#?\w+;$/ : /^!?\[\[[^[\]\n]*\]\]/).exec(bit.node.text!)?.[0]; // a [[link]] is never cut, nor is a typed `&amp;`
    const length = link ? link.length : c.length;
    if (!bit.node.isText || c === "`" || length >= size) bits[at] = { node: bit.node, ...without };
    else {
      const cut = last ? size - length : length;
      const [a, b] = [bit.node.cut(0, cut), bit.node.cut(cut)];
      bits.splice(at, 1, ...(last ? [{ node: a, marks: bit.marks }, { node: b, ...without }] : [{ node: a, ...without }, { node: b, marks: bit.marks }]));
    }
  }
  if (!changed) return block; // blanks at the ends are moved out by the writer itself, as ever
  return block.type.create(block.attrs, joined(bits.map((b) => b.node.mark(b.node.marks.filter((m) => !SIGN[m.type.name] || m.isInSet(b.marks))))));
}
/** The first pair of stars that would not be read as one, in the order the writer opens and closes them. */
function firstWrong(bits: Bit[], from: number, open: (readonly PMMark[])[]): { at: number; mark: PMMark; last: boolean } | null {
  for (let at = from; at <= bits.length; at++) {
    const active = open[at]!;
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
    open[at + 1] = marks;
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
const linksIn = (s: string): string[] => s.match(/\[\[[^[\]\n]*\]\]/g) ?? [];
const embedsIn = (s: string): string[] => s.match(/(?<!\\)!\[\[[^[\]\n]*\]\]/g) ?? [];
/** Those of `need` that `have` holds, too (one that is there twice counts twice). */
const shared = (need: string[], have: string[]) => {
  const rest = [...have];
  return need.filter((x) => rest.includes(x) && rest.splice(rest.indexOf(x), 1));
};
const tagsIn = (s: string) => s.match(/<[a-z/!?]/gi)?.length ?? 0;
/** The same line without any bold, italic or struck part. */
const withoutEmphasis = (block: PMNode) => block.copy(joined(block.content.content.map((x) => x.mark(x.marks.filter((m) => !isEmphasis(m))))));
/** The same line with one kind of emphasis less on one stretch of it. */
function* lighter(block: PMNode): Generator<PMNode> {
  const nodes = block.content.content;
  for (const [i, n] of nodes.entries())
    for (const mark of n.marks.filter(isEmphasis)) yield block.copy(joined(nodes.map((x, k) => (k === i ? x.mark(mark.removeFromSet(x.marks)) : x))));
}
/** How much is tried for the tangles of one line, in letters written: a long one must not hold up typing. */
const TRIES = 20_000;
/** Tangles solved before (by their first text): the others in a line stay the same while one is typed in. */
const solved = new WeakMap<PMNode, { key: string; nodes: PMNode[]; result: readonly PMNode[] }>();

/**
 * How a line with bold, italic or struck text is written: as ever, when that reads back as the same letters. When it does not (the
 * library moved stars into `&amp;`, or left some behind), the signs that cannot be bold leave the bold part (`holdEmphasis`), and
 * in the rare tangle that still does not hold, single stretches lose their emphasis, or the whole tangle does. Letters come before bold.
 */
const own = (state: SerializerState) => {
  if (Object.prototype.hasOwnProperty.call(state, "renderInline")) return;
  const write = state.renderInline.bind(state);
  state.renderInline = (n, fromBlockStart) => {
    state.inlines = []; // the library's list of stars to move: every line starts and ends without any, so no line can change another
    if (!reader || !n.content.content.some((x) => x.marks.some(isEmphasis)) || isSimple(n)) {
      write(n, fromBlockStart);
      state.inlines = [];
      return;
    }
    state.write(""); // what is due before the line (blank line, indent), so that a second go starts at the same place
    const { out, last } = state;
    const base = out.trimEnd().length;
    const line = () => {
      const s = state.out.slice(base); // a line break as the first thing takes the blank before it away
      return state.delim ? s.replaceAll(`\n${state.delim}`, "\n") : s;
    };
    /** Write the line (again). `stars`: the library moves them, at the latest with the next things it writes, tried here with nothing at all. */
    const go = (block: PMNode, stars: boolean) => {
      state.out = out;
      state.last = last;
      state.inlines = stars ? [] : Object.assign([], { push: () => 0 });
      write(block, fromBlockStart);
      if (!stars) state.inlines = [];
    };
    const goal = (block: PMNode, plain = false) => {
      /** The line as it is written without any bold. */
      let bare: string | null = null;
      const plainLine = () => {
        if (bare !== null) return bare;
        const now = { out: state.out, last: state.last, inlines: state.inlines };
        go(withoutEmphasis(block), false);
        bare = line();
        Object.assign(state, now);
        return bare;
      };
      // which ones have to be there, not how many: one that is no link even without bold must not stand in for one that was cut
      const wanted = (of: (s: string) => string[]) => {
        const typed = block.content.content.flatMap((x) => of(x.text ?? ""));
        return plain ? shared(typed, of(plainLine())) : typed;
      };
      const letters = plain ? readBack(plainLine()) : lettersOf(block);
      const links = wanted(linksIn);
      const embeds = wanted(embedsIn);
      // `&amp` and `;` with stars between them: the same letters, but the note would not be written like this again
      const whole = !block.content.content.some((x, i, all) => /&#?\w+$/.test(x.text ?? "") && all[i + 1]?.text?.startsWith(";"));
      // `<` beside a letter that was not escaped, because stars stood between them when it was written: read as text, but the same applies
      const opened = (s: string) => tagsIn(s) > 0 && tagsIn(s) > tagsIn(plainLine());
      const right = () => {
        const s = line();
        return readBack(s) === letters && shared(links, linksIn(s)).length === links.length && shared(embeds, embedsIn(s)).length === embeds.length && !(whole && /&(?:amp;)?#?\w+[*~]+;/.test(s)) && !opened(s);
      };
      return { letters, links, embeds, right };
    };
    type Goal = ReturnType<typeof goal>;
    const asEver = ({ right }: Goal) => {
      go(n, true);
      let good: string | null = right() ? state.out : null;
      let fine = true;
      let ok = good !== null;
      let moved = "";
      const most = Math.min(20, Math.ceil(TRIES / (n.content.size + 1)));
      for (let due = state.inlines.length, seen = state.out, looks = 0; ; due = state.inlines.length) {
        state.render({ type: { name: "text" }, text: "" } as unknown as PMNode, n, 0);
        if (state.out !== seen) ok = ++looks <= most && right();
        seen = state.out;
        if (ok) moved ||= seen;
        else fine = false;
        if (state.inlines.length >= due) break; // one that is never finished (it began with the note's first letter) stays
      }
      state.inlines = [];
      // right only until the leftovers of the library's list are moved as well, or only after that
      if (!fine) good = moved || good;
      else good = state.out;
      if (good !== null) state.out = good;
      return good !== null;
    };
    const holds = (block: PMNode, { right }: Goal) => (go(block, false), right());
    let aim = goal(n);
    if (asEver(aim)) return;
    const plain = goal(n, true);
    if (plain.letters !== aim.letters) {
      // HTML in the line is not among its letters: what counts is what it reads as without bold. Anything else (`$…$` around a link)
      // is not about bold: as ever.
      if (n.content.content.every((x) => x.isText || /^(?:hardBreak|image)$/.test(x.type.name))) {
        go(n, true);
        state.inlines = [];
        return;
      }
    }
    const other = plain.letters !== aim.letters || plain.links.length !== aim.links.length || plain.embeds.length !== aim.embeds.length;
    aim = plain;
    if (other && asEver(aim)) return;
    if (holds(holdEmphasis(n), aim)) return;

    // Tangle by tangle, each between the letters beside it: what is read as it should on its own does not disturb the others.
    const nodes = n.content.content;
    const free = (x: PMNode | undefined) => !!x && !x.marks.some(isEmphasis);
    const tangles = nodes.filter((x, i) => !free(x) && (!i || free(nodes[i - 1]))).length;
    const share = TRIES >> Math.ceil(Math.log2(tangles));
    const solve = (block: PMNode): PMNode => {
      let left = share;
      const own = goal(block, true);
      const held = holdEmphasis(block);
      if (holds(held, own)) return held;
      let light = held;
      while (left > 0) {
        let next: PMNode | null = null;
        for (const one of lighter(light)) {
          next = one;
          const b = holdEmphasis(one);
          if (holds(b, own)) return b;
          left -= block.content.size + 50;
          if (left <= 0) break;
        }
        if (!next) break;
        light = next; // no single one was enough: one less, and again
      }
      return withoutEmphasis(block);
    };
    const beside = (x: PMNode | undefined, end: boolean) => {
      if (!x?.isText) return x;
      const c = edgeOf({ node: x, marks: x.marks }, end);
      return c === "`" ? x : end ? x.cut(x.nodeSize - c.length) : x.cut(0, c.length);
    };
    const all: PMNode[] = [];
    for (let i = 0; i < nodes.length; ) {
      if (free(nodes[i])) {
        all.push(nodes[i++]!);
        continue;
      }
      let to = i;
      while (to < nodes.length && !free(nodes[to])) to++;
      const before = [beside(nodes[i - 1], true)].filter((x) => !!x);
      const after = [beside(nodes[to], false)].filter((x) => !!x);
      if (after[0]?.type.name === "hardBreak") after.push(n.type.schema.text("x")); // a break is only written when something follows
      const size = (list: PMNode[]) => list.reduce((sum, x) => sum + x.nodeSize, 0);
      const tangle = nodes.slice(i, to);
      const key = [share, state.delim, state.inTable, ...before.map(String), "", ...after.map(String)].join("\0");
      let hit = solved.get(tangle[0]!);
      if (hit?.key !== key || hit.nodes.length !== tangle.length || hit.nodes.some((x, k) => x !== tangle[k])) {
        const done = solve(n.copy(Fragment.fromArray([...before, ...tangle, ...after])));
        hit = { key, nodes: tangle, result: done.content.cut(size(before), done.content.size - size(after)).content };
        solved.set(tangle[0]!, hit);
      }
      all.push(...hit.result);
      i = to;
    }
    if (holds(n.copy(joined(all)), aim)) return;
    go(withoutEmphasis(n), false);
  };
};

/**
 * What was written for a block, so that a key costs the block it is typed in and not the whole note. Nodes never change: a changed
 * block is another node. The rest of what the text depends on is in `key` (see `remember`).
 */
interface Written {
  key: string;
  text: string;
  /** What `last` and `closed` were afterwards (`closed` undefined: as before). */
  last: string;
  closed: PMNode | null | undefined;
}
interface Memory {
  blocks: WeakMap<PMNode, Written>;
  cells: WeakMap<PMNode, { delim: string; text: string }>;
}
const memoryOf = new WeakMap<object, Memory>();

/** Blocks are written on their own, with nothing of the text before them but what they can see of it, and are remembered. */
function remember(state: SerializerState, memory: Memory | null) {
  const render = state.render.bind(state);
  if (memory) memoryOf.set(state, memory);
  // an item of a list and a quote begin on a line of their own: they, too, see nothing of what stands above
  const wrapBlock = state.wrapBlock.bind(state);
  state.wrapBlock = (...block) => {
    state.flushClose(2);
    if (!state.atBlank()) return wrapBlock(...block);
    const { out } = state;
    const before = out && "\n";
    state.out = before;
    wrapBlock(...block);
    state.out = out + state.out.slice(before.length);
  };
  state.render = (node, parent, index) => {
    if (!node.isBlock || state.inTable) return render(node, parent, index);
    const { out, last, closed } = state;
    const top = !parent.type || parent.type === node.type.schema.topNodeType; // (a piece of a note has no type)
    let near = "";
    if (node.type.name === "orderedList") {
      let i = index;
      while (i > 0 && parent.child(i - 1).type === node.type) i--;
      near = (index - i) % 2 ? ")" : "."; // the second of two lists in a row is written `1)`
    } else if (top && !index && !node.childCount) near = parent.maybeChild(1)?.type.name ?? ""; // see `serializeParagraph`
    // after a closed block a new line begins, whatever stood there; otherwise what is on the line already (`- `, `> `) can be seen
    const before = closed ? (out ? "x" : "") : out;
    const key = [state.delim, state.inTightList, closed?.type.name, state.atBlank(), before, closed ? "" : last.slice(-2), top, near].join("\0");
    let hit = memory?.blocks.get(node);
    if (hit?.key !== key) {
      state.out = before;
      render(node, parent, index);
      if (!state.out.startsWith(before)) return; // blanks at the end of the line before it were taken away: only without `closed`, so `out` is whole
      hit = { key, text: state.out.slice(before.length), last: state.last, closed: state.closed === closed ? undefined : state.closed };
      memory?.blocks.set(node, hit);
    }
    state.out = out + hit.text;
    state.last = hit.last;
    if (hit.closed !== undefined) state.closed = hit.closed;
  };
}

function cellText(state: SerializerState, cell: PMNode): string {
  const memory = memoryOf.get(state);
  const hit = memory?.cells.get(cell);
  if (hit && hit.delim === state.delim) return hit.text;
  const { out, last } = state;
  const start = "| ";
  state.out = start;
  state.last = start;
  cell.forEach((block, _o, k) => {
    if (k) state.text("<br>", false);
    if (block.inlineContent) writeInline(state, block.attrs.textAlign ? block.type.create(null, block.content) : block);
    else state.text(block.textContent.replace(/\s+/g, " "), true);
  });
  const text = escapePipes(state.out.slice(start.length));
  state.out = out;
  state.last = last;
  memory?.cells.set(cell, { delim: state.delim, text });
  return text;
}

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
    state.write();
    state.write(`| ${Array.from({ length: cols }, (_, j) => (cells[j] ? cellText(state, cells[j]!) : "")).join(" | ")}`);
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

/**
 * The table rule trims every cell, also of blanks that are not layout (a non-breaking space alone or first in a cell was lost).
 * While it runs, such a blank is another sign of the same length.
 */
const STAND_IN = 0xe100;
const BLANKS = [..."\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f\u3000"];
const ANY_BLANK = new RegExp(`[${BLANKS.join("")}]`, "g");
function keepBlanksInCells(md: MdLike) {
  const rule = md.block.ruler.__rules__.find((r) => r.name === "table");
  if (!rule) return;
  const orig = rule.fn;
  let known = { src: "", held: "" }; // the rule is asked at every block of a note
  md.block.ruler.at(
    "table",
    (state, from, to, silent) => {
      const { src } = state;
      const start = state.tokens.length;
      if (known.src !== src) known = { src, held: /[\ue100-\ue10f]/.test(src) ? src : src.replace(ANY_BLANK, (c) => String.fromCharCode(STAND_IN + BLANKS.indexOf(c))) };
      if (known.held === src) return orig(state, from, to, silent);
      state.src = known.held;
      const ok = orig(state, from, to, silent);
      state.src = src;
      for (const t of state.tokens.slice(start)) t.content = t.content.replace(/[\ue100-\ue10f]/g, (c) => BLANKS[c.charCodeAt(0) - STAND_IN]!);
      return ok;
    },
    { alt: rule.alt },
  );
}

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

interface AltToken {
  type: string;
  children?: AltToken[] | null;
}
const asText = (t: AltToken) => void (t.type === "text_special" && (t.type = "text"));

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
            keepBlanksInCells(md);
            reader = md as unknown as typeof reader;
            // `config.py`, `README.md`, `setup.sh`, `main.rs` are file names that happen to be web domains: only an
            // address that says so (https://, www., mailto:, name@host) is a link, never a bare `word.tld`
            md.linkify.set({ fuzzyLink: false, fuzzyIP: false });
            md.core.ruler.push("note_split_mixed_lists", splitMixedLists);
            // an escaped character in a picture's alt text (`a\*b`) is one of its words: markdown-it leaves it out
            md.core.ruler.push("note_alt_escapes", (state: { tokens: AltToken[] }) => state.tokens.forEach((t) => t.children?.forEach((c) => c.type === "image" && c.children?.forEach(asText))));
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
    patch("image", serializeImage);
  },
});

interface SerializerLike {
  nodes: Record<string, unknown>;
  marks: Record<string, unknown>;
  serialize: (content: PMNode) => string;
}
const specs = new WeakMap<SerializerLike, { nodes: Record<string, unknown>; marks: Record<string, unknown> }>();
/** The library's writer, block by block. `memory`: what was written before (null: everything is written anew, for the tests). */
export function writeNote(serializer: SerializerLike, content: PMNode, memory: Memory | null): string {
  const own = Object.getPrototypeOf(serializer) as SerializerLike;
  let spec = specs.get(serializer);
  if (!spec) specs.set(serializer, (spec = { nodes: serializer.nodes, marks: serializer.marks }));
  // the library makes its state itself and hands it only to the nodes it writes: the whole note is given to it as one node
  const note = (state: SerializerState) => {
    remember(state, memory);
    state.renderContent(content);
  };
  const whole = { type: { name: "wholeNote" } };
  return own.serialize.call({ nodes: { ...spec.nodes, wholeNote: note }, marks: spec.marks } as unknown as SerializerLike, { forEach: (f: (n: unknown, o: number, i: number) => void) => f(whole, 0, 0) } as unknown as PMNode);
}

/** Puts `writeNote` in the place of the library's writer (after the library has made it, hence the low priority). */
const BlockMemory = Extension.create({
  name: "noteBlockMemory",
  priority: 1,
  onBeforeCreate() {
    const { serializer } = (this.editor.storage as unknown as { markdown: { serializer: SerializerLike } }).markdown;
    const memory: Memory = { blocks: new WeakMap(), cells: new WeakMap() };
    serializer.serialize = (content) => writeNote(serializer, content, memory);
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
  addAttributes() {
    return {
      ...this.parent?.(),
      // text stays text: without these the editor reads a title of "2024" or "true" as a number or a yes/no, and fails
      src: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute("src") },
      title: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute("title") },
      // `![caption|400](…)`: see lib/pictureText
      alt: { default: null, parseHTML: (el: HTMLElement) => splitAlt(el.getAttribute("alt")).alt },
      width: {
        default: null,
        parseHTML: (el: HTMLElement) => splitAlt(el.getAttribute("alt")).width ?? (Number(el.getAttribute("data-width")) || null),
        renderHTML: (a: { width?: number | null }) => (a.width ? { width: a.width, "data-width": a.width } : {}),
      },
    };
  },
  addNodeView() {
    return ({ node, editor, getPos }) => pictureView(node, editor, getPos as () => number | undefined);
  },
});

/** As tiptap-markdown writes a picture, plus its width. */
const serializeImage: Serialize = (state, node) => {
  const { src, alt, title, width } = node.attrs as { src: string; alt?: string | null; title?: string | null; width?: number | null };
  state.write(`![${joinAlt(escapeAlt(alt || ""), width)}](${src.replace(/[()]/g, "\\$&")}${title ? ` "${escapeTitle(title, alt ?? "")}"` : ""})`);
};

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
    BlockMemory,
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
