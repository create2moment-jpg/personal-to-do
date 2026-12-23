import { Extension, Mark } from "@tiptap/core";
import { Fragment, type Mark as PMMark, type Node as PMNode } from "@tiptap/pm/model";
import { findMath } from "../components/mathScan";
import { SIZES } from "./textFormat";

/**
 * Underline, colour, font, size and alignment in a note (B-102): how they are written in its Markdown and read back.
 *
 * Markdown has no signs for them, so each one is a fixed HTML tag that Obsidian shows too: `<u>…</u>` or
 * `<span style="color: crimson">…</span>`. The tables below are the whole list: a tag is read as formatting only when it is
 * exactly one of these texts and sits where this file would write it. Every other tag stays what it was: kept as written, shown as
 * source. Values are CSS names and never `#aabbcc`, which would read as a #tag. `packages/ppos/domain/text_format.py` and migration
 * 0043 hold the same list, for search and everything else that wants the words only (a test compares them).
 */
export const COLOR_CSS: Record<string, string> = { gray: "gray", red: "crimson", orange: "chocolate", yellow: "darkgoldenrod", green: "seagreen", teal: "darkcyan", blue: "royalblue", purple: "mediumorchid", pink: "deeppink" };
export const FONT_CSS: Record<string, string> = { serif: "serif", mono: "monospace", hand: "cursive" };
export const SIZE_CSS: Record<string, string> = Object.fromEntries(SIZES.map((s) => [s.id, `${s.em}em`]));
export const ALIGN_VALUES = ["center", "right", "justify"] as const; // left is how text stands anyway: nothing is written for it
export type NoteAlign = (typeof ALIGN_VALUES)[number];

const span = (style: string) => `<span style="${style}">`;
const alignTag = (a: string) => span(`display: block; text-align: ${a}`); // a span and not a <div>: the line stays a paragraph, heading or list item everywhere

/** The marks from the outside in; Markdown's own (`**`, links …) are always inside them, so their signs touch the letters. */
export const FORMAT_MARKS = ["noteFont", "noteSize", "noteColor", "underline"] as const;
const VALUES: Record<string, { prop: string; css: Record<string, string> }> = {
  noteFont: { prop: "font-family", css: FONT_CSS },
  noteSize: { prop: "font-size", css: SIZE_CSS },
  noteColor: { prop: "color", css: COLOR_CSS },
};
interface Tag {
  rank: number;
  tag: "span" | "u";
  attrs: [string, string][];
}
const OPEN = new Map<string, Tag>([
  ...ALIGN_VALUES.map((a): [string, Tag] => [alignTag(a), { rank: 0, tag: "span", attrs: [["data-note-align", a]] }]),
  ...FORMAT_MARKS.flatMap((name, i): [string, Tag][] => {
    const v = VALUES[name];
    return v ? Object.values(v.css).map((css) => [span(`${v.prop}: ${css}`), { rank: i + 1, tag: "span", attrs: [["style", `${v.prop}: ${css}`]] }]) : [["<u>", { rank: i + 1, tag: "u", attrs: [] }]];
  }),
]);
export const FORMAT_TAGS = [...OPEN.keys(), "</u>", "</span>"];
const TAG = new RegExp(FORMAT_TAGS.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");

/** The words of a Markdown text, without the tags of its formatting: for the AI, comparisons, copies elsewhere. */
export function withoutFormats(md: string): string {
  if (!md.includes("</")) return md;
  const code = codeIn(md);
  return md.replace(TAG, (tag, at: number) => (code.some(([a, b]) => a <= at && at < b) ? tag : ""));
}

const FENCE = /^((?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*)(`{3,}|~{3,})([^]*)/;
const CODE_SPAN = /(?<!`)(?<!(?<!\\)\\)(`+)(?!`)(?:(?!\n[ \t>]*\r?\n)[^])*?(?<!`)\1(?!`)/g;
const LIST_LINE = /^[ \t>]*(?:[-*+]|\d{1,9}[.)])[ \t]/;
/**
 * Where the code is: fenced and indented blocks and `code` in a line. A tag in it is what the code says, not a format.
 * (The same steps as `_code` in packages/ppos/domain/text_format.py; both are tested with one list of texts.)
 */
function codeIn(md: string): [number, number][] {
  const out: [number, number][] = [];
  let [fence, quoted, at, start] = ["", false, 0, 0]; // start: of the text since the last block of code
  let [blank, listed, indented] = [true, false, false];
  const spans = (end: number) => {
    for (const m of md.slice(start, end).matchAll(CODE_SPAN)) out.push([start + m.index!, start + m.index! + m[0].length]);
  };
  for (const line of md.match(/[^\n]*\n|[^\n]+/g) ?? []) {
    const end = at + line.length;
    const m = FENCE.exec(line);
    if (fence && quoted && !/^\s*>/.test(line)) [fence, start] = ["", at];
    if (fence) {
      out.push([at, end]);
      const bare = line.replace(/^[ \t>\r\n]+|[ \t>\r\n]+$/g, "");
      if (bare.startsWith(fence) && [...bare].every((c) => c === fence[0])) fence = "";
      start = end;
    } else if (m && !(m[2]![0] === "`" && m[3]!.includes("`"))) {
      spans(at);
      [fence, quoted] = [m[2]!, m[1]!.includes(">")];
      out.push([at, end]);
      start = end;
    } else if (!line.trim()) {
      blank = true;
      at = end;
      continue;
    } else if ((blank || indented) && !listed && /^(?: {4}| {0,3}\t)/.test(line)) {
      spans(at);
      indented = true;
      out.push([at, end]);
      start = end;
    } else {
      indented = false;
      listed = LIST_LINE.test(line) || (listed && (!blank || /^[ \t]/.test(line)));
    }
    blank = false;
    at = end;
  }
  spans(md.length);
  return out;
}

/** Blanks on both sides of such tags are read as one, on the left: like blanks in a row in plain text. */
const BLANKS = new RegExp(`(?<=\\S)[ \\t]+((?:${TAG.source})+)[ \\t]+`, "g");
export const joinBlanks = (md: string) => (md.includes("</") ? md.replace(BLANKS, " $1") : md);

const KEEP = " data-keep";
/** The same source with its formatting tags marked to be kept as tags (for a block that would not come back the same). */
export const keepTags = (md: string) => md.replace(TAG, (t) => (t[1] === "/" ? t : `${t.slice(0, -1)}${KEEP}>`));
export const keptTag = (raw: string) => (raw.endsWith(`${KEEP}>`) ? `${raw.slice(0, -KEEP.length - 1)}>` : raw);

// ---------------------------------------------------------------- reading

interface Tok {
  type: string;
  tag: string;
  nesting: number;
  content: string;
  attrs: [string, string][] | null;
  children?: Tok[] | null;
}
interface Opened {
  at: number;
  /** Null: Markdown's own mark or a link. */
  tag: Tag | null;
  ok: boolean;
}

/** Turn the pairs of tags this file would have written into formatting; all others stay HTML kept as written. */
export function readFormats(tokens: Tok[]): void {
  let inCell = false;
  for (const t of tokens) {
    if (t.type === "td_open" || t.type === "th_open") inCell = true;
    else if (t.type === "td_close" || t.type === "th_close") inCell = false;
    else if (t.type === "inline" && t.children?.some((c) => c.type === "html_inline")) readLine(t.children, inCell);
  }
}
function readLine(line: Tok[], inCell: boolean) {
  let first = line[0]!.content.startsWith('<input class="task-list-item-checkbox"') ? 1 : 0; // the box of a `- [ ]` item, and the blank after it
  if (first && line[1]?.type === "text" && !line[1].content.trim()) first = 2;
  const open: Opened[] = [];
  const pairs: [Opened, number][] = [];
  const spoil = () => open.forEach((o) => o.tag?.rank !== 0 && (o.ok = false)); // an alignment holds anything
  line.forEach((c, at) => {
    if (c.type === "text") return;
    if (c.type === "html_inline") {
      const tag = OPEN.get(c.content);
      if (tag) {
        const ok = tag.rank ? open.every((o) => o.tag && o.tag.rank < tag.rank) : at === first && !inCell;
        if (!ok) spoil();
        open.push({ at, tag, ok });
      } else if (c.content === "</u>" || c.content === "</span>") {
        const top = open[open.length - 1];
        if (top?.tag && c.content === `</${top.tag.tag}>`) {
          open.pop();
          if (!top.tag.rank && at !== line.length - 1) top.ok = false;
          if (at === top.at + 1) (top.ok = false), spoil();
          pairs.push([top, at]);
        } else spoil();
      } else spoil();
    } else if (c.nesting === 1) open.push({ at, tag: null, ok: true });
    else if (c.nesting === -1) {
      while (open.length && open[open.length - 1]!.tag) (open.pop()!.ok = false), spoil();
      open.pop();
    } else spoil(); // a line break, code, a picture: no format goes across it
  });
  if (open.length) for (const [p] of pairs) if (open.some((o) => o.tag && o.at < p.at)) p.ok = false;
  for (const [{ at, tag, ok }, end] of pairs) {
    if (!ok) continue;
    Object.assign(line[at]!, { type: "note_format_open", tag: tag!.tag, nesting: 1, content: "", attrs: tag!.attrs });
    Object.assign(line[end]!, { type: "note_format_close", tag: tag!.tag, nesting: -1, content: "" });
  }
}

/** The aligned text of a paragraph or heading: the block gets the alignment (a line of a tight list gets a paragraph for it). */
export function readAligned(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>("span[data-note-align]").forEach((el) => {
    const align = el.dataset.noteAlign!;
    let block = el.parentElement!;
    if (!/^(P|H[1-6])$/.test(block.tagName)) {
      for (let list = el.closest("ul, ol"); list; list = list.parentElement?.closest("ul, ol") ?? null) if (!list.querySelector("p")) list.setAttribute("data-tight", "true");
      block = document.createElement("p");
      el.before(block);
      block.append(el);
    }
    block.style.textAlign = align;
    el.replaceWith(...el.childNodes);
  });
}

// ---------------------------------------------------------------- writing

interface State {
  out: string;
  text: (s: string, escape?: boolean) => void;
  render: (n: PMNode, parent: PMNode, index: number) => void;
  renderInline: (n: PMNode, fromBlockStart?: boolean) => void;
  inPieces?: boolean;
}
interface Piece {
  node: PMNode;
  formats: readonly PMMark[];
  /** Which child of the block it is (a part of). */
  index: number;
}
const isFormat = (m: PMMark) => (FORMAT_MARKS as readonly string[]).includes(m.type.name);
const same = (a: readonly PMMark[], b: readonly PMMark[]) => a.length === b.length && a.every((m, i) => m.eq(b[i]!));
const openTag = (m: PMMark) => {
  const v = VALUES[m.type.name];
  return v ? span(`${v.prop}: ${v.css[m.attrs.value as string]}`) : "<u>";
};
const EMPHASIS = new Set(["bold", "italic", "strike", "link"]);
export const CALLOUT = /^\[![A-Za-z]+\][+-]?/;
// what must not be cut by a tag: it is one thing only when its letters stand together
const WHOLE = /!?\[\[[^[\]\n]*\]\]|\[\^[^[\]\s]+\]|={2,}|(?:https?|ftp):\/\/\S+|#[\w/-]+/g;

/** The line's text with the formats of each letter, in a form that is read back the same. */
function pieces(block: PMNode): Piece[] {
  let s = "";
  const at: (readonly PMMark[])[] = [];
  block.forEach((n) => {
    const f = n.isText ? n.marks.filter((m) => isFormat(m) && (!VALUES[m.type.name] || VALUES[m.type.name]!.css[m.attrs.value as string])) : [];
    s += n.isText ? n.text! : n.type.name === "hardBreak" ? "\n" : "￼".repeat(n.nodeSize);
    while (at.length < s.length) at.push(f);
  });
  const whole = (from: number, to: number, f = at[from]!) => at.fill(f, from, to);
  for (const m of s.matchAll(WHOLE)) whole(m.index!, m.index! + m[0].length);
  for (const m of s.matchAll(/[ \t]{2,}/g)) whole(m.index!, m.index! + m[0].length); // blanks in a row are read as one
  if (s.includes("$")) for (const m of findMath(s)) whole(m.from, m.to, []);
  const marker = CALLOUT.exec(s);
  if (marker) whole(0, marker[0].length, []);
  for (const m of s.matchAll(/^[ \t]+|[ \t]+$/gm)) whole(m.index!, m.index! + m[0].length, []); // blanks at the ends of a line are layout
  // a blank beside a tag or at the end of a line is not bold, italic, struck or a link: `**` next to a blank is no sign
  const bare = new Set<number>();
  for (const m of s.matchAll(/[ \t]+/g)) {
    const end = m.index! + m[0].length;
    const edge = (i: number, inner: number) => !at[i] || s[i] === "\n" || !same(at[i]!, at[inner]!);
    if (edge(m.index! - 1, m.index!) || edge(end, end - 1)) for (let i = m.index!; i < end; i++) bare.add(i);
  }
  const gone = new Set<number>(); // blanks at the start of the text and around a line break: they are not read back
  for (const m of s.matchAll(/^[ \t]+|[ \t]+(?=\n)|(?<=\n)[ \t]+/g)) for (let i = 0; i < m[0].length; i++) gone.add(m.index! + i);
  const out: Piece[] = [];
  let pos = 0;
  block.forEach((n, _o, index) => {
    const end = pos + n.nodeSize;
    const rest = n.mark(n.marks.filter((m) => !isFormat(m)));
    if (!n.isText) return void (out.push({ node: rest, formats: [], index }), (pos = end));
    for (let from = pos; from < end; ) {
      if (gone.has(from)) {
        from++;
        continue;
      }
      let to = from + 1;
      while (to < end && !gone.has(to) && same(at[to]!, at[from]!) && bare.has(to) === bare.has(from)) to++;
      const node = rest.cut(from - pos, to - pos);
      out.push({ node: bare.has(from) ? node.mark(node.marks.filter((m) => !EMPHASIS.has(m.type.name))) : node, formats: at[from]!, index });
      from = to;
    }
    pos = end;
  });
  return out;
}

const hasFormats = (block: PMNode) => {
  let found = false;
  block.forEach((n) => void (found ||= n.marks.some(isFormat)));
  return found;
};
/** Can this paragraph or heading be aligned? Not the name of a callout, and nothing where there is no text. */
export const canAlign = (block: PMNode) => (block.type.name === "paragraph" || block.type.name === "heading") && !CALLOUT.test(block.textContent);

/** A line that is only a picture can be aligned too. */
const holdsPicture = (block: PMNode) => {
  let found = false;
  block.forEach((n) => void (found ||= n.type.name === "image"));
  return found;
};

/** What `renderInline` does, with the note's own formats. A block without any is written by `renderInline` itself, as ever. */
export function writeInline(state: State, block: PMNode, fromBlockStart = true): void {
  const align = (ALIGN_VALUES as readonly unknown[]).includes(block.attrs.textAlign) && canAlign(block) && (!/^\s*$/.test(block.textContent) || holdsPicture(block)) && block.firstChild!.type.name !== "hardBreak" ? alignTag(block.attrs.textAlign as string) : "";
  if (!align && !hasFormats(block)) return state.renderInline(block, fromBlockStart);
  let all = pieces(block);
  if (align) {
    state.text(align, false);
    const empty = (p: Piece | undefined) => !!p && (p.node.isText ? /^[ \t]*$/.test(p.node.text!) : p.node.type.name === "hardBreak");
    while (empty(all[0])) all = all.slice(1);
    while (empty(all[all.length - 1])) all = all.slice(0, -1); // the end tag stands right behind the last letter
    const first = all[0];
    if (first?.node.isText && /^[ \t]/.test(first.node.text!)) all = [{ ...first, node: first.node.cut(/^[ \t]+/.exec(first.node.text!)![0].length) }, ...all.slice(1)];
  }
  let on: readonly PMMark[] = [];
  const switchTo = (next: readonly PMMark[]) => {
    let keep = 0;
    while (keep < on.length && keep < next.length && on[keep]!.eq(next[keep]!)) keep++;
    for (const m of on.slice(keep).reverse()) state.text(m.type.name === "underline" ? "</u>" : "</span>", false);
    for (const m of next.slice(keep)) state.text(openTag(m), false);
    on = next;
  };
  state.inPieces = true;
  for (let i = 0; i < all.length; ) {
    const p = all[i]!;
    switchTo(p.formats);
    if (p.node.type.name === "hardBreak") {
      state.render(p.node, block, p.index);
      i++;
      continue;
    }
    let to = i + 1;
    while (to < all.length && all[to]!.node.type.name !== "hardBreak" && same(all[to]!.formats, p.formats)) to++;
    state.renderInline(block.type.create(null, Fragment.fromArray(all.slice(i, to).map((x) => x.node))), i ? all[i - 1]!.node.type.name === "hardBreak" : fromBlockStart);
    i = to;
  }
  state.inPieces = false;
  switchTo([]);
  if (align) {
    state.out = state.out.replace(/[ \t]+$/, "");
    state.text("</span>", false);
  }
}

// ---------------------------------------------------------------- the marks

const idOf = (css: Record<string, string>, value: string) => Object.keys(css).find((k) => css[k] === value.trim().toLowerCase());
const valueMark = (name: string, priority: number, cls: string) => {
  const { prop, css } = VALUES[name]!;
  return Mark.create({
    name,
    priority,
    addAttributes: () => ({ value: { default: null, rendered: false } }),
    // only the values of the list, also when text is pasted from elsewhere: anything else is the words alone
    parseHTML: () => [{ style: prop, consuming: false, getAttrs: (v) => (idOf(css, String(v)) ? { value: idOf(css, String(v)) } : false) }],
    renderHTML: ({ mark }) => {
      const id = mark.attrs.value as string;
      return ["span", css[id] ? { class: `${cls}-${id}`, style: `${prop}: ${css[id]}` } : {}, 0];
    },
  });
};
const Underline = Mark.create({
  name: "underline",
  priority: 1101,
  parseHTML: () => [{ tag: "u" }, { tag: "ins" }, { style: "text-decoration", consuming: false, getAttrs: (v) => (String(v).includes("underline") ? {} : false) }],
  renderHTML: () => ["u", 0],
});

const ALIGNABLE = ["paragraph", "heading"];
const md = new WeakSet<object>();
/** What a paragraph or heading is aligned to, and how all of it is read. The priorities put these marks around links and `**`. */
const Alignment = Extension.create({
  name: "noteFormats",
  addGlobalAttributes: () => [
    {
      types: ALIGNABLE,
      attributes: {
        textAlign: {
          default: null,
          parseHTML: (el: HTMLElement) => ((ALIGN_VALUES as readonly string[]).includes(el.style.textAlign) && !el.closest("td, th") ? el.style.textAlign : null), // in a table the column is aligned
          renderHTML: (a: { textAlign?: string | null }) => ((ALIGN_VALUES as readonly unknown[]).includes(a.textAlign) ? { style: `text-align: ${a.textAlign}` } : {}),
        },
      },
    },
  ],
  addStorage: () => ({
    markdown: {
      parse: {
        setup: (parser: { core: { ruler: { push: (name: string, fn: (s: { tokens: Tok[] }) => void) => void } } }) => {
          if (md.has(parser)) return;
          md.add(parser);
          parser.core.ruler.push("note_formats", (s) => readFormats(s.tokens));
        },
        updateDOM: readAligned,
      },
    },
  }),
});

export const NoteFormats = [Alignment, valueMark("noteFont", 1104, "tf-font"), valueMark("noteSize", 1103, "tf-size"), valueMark("noteColor", 1102, "tf-color"), Underline];

type HtmlRule = (state: { src: string; pos: number }, silent: boolean) => boolean;
interface InlineMd {
  inline: { ruler: { __rules__: { name: string; fn: HtmlRule }[]; at: (name: string, fn: HtmlRule) => void } };
  core: { ruler: { push: (name: string, fn: (s: { tokens: Tok[] }) => void) => void } };
  disable: (rules: string[]) => unknown;
}
const only = new WeakSet<object>();
/**
 * For a read-only copy of a note (an embed): the formats and no other HTML. The parser runs with HTML on, but takes a tag only when it
 * is one of the list; every other `<…>` is text on the page, as it is with HTML off, and so is a tag of ours that is not a format.
 */
export const FormatsOnly = [
  ...NoteFormats,
  Extension.create({
    name: "noteFormatsOnly",
    priority: 1, // after the others: its last step sees what they left
    addStorage: () => ({
      markdown: {
        parse: {
          setup: (parser: InlineMd) => {
            if (only.has(parser)) return;
            only.add(parser);
            parser.disable(["html_block"]);
            const html = parser.inline.ruler.__rules__.find((r) => r.name === "html_inline")!.fn;
            const listed = new Set(FORMAT_TAGS);
            parser.inline.ruler.at("html_inline", (state, silent) => FORMAT_TAGS.some((t) => state.src.startsWith(t, state.pos)) && html(state, silent));
            parser.core.ruler.push("note_formats_only", (s) => {
              for (const t of s.tokens) for (const c of t.children ?? []) if (c.type === "html_inline" && listed.has(c.content)) c.type = "text";
            });
          },
        },
      },
    }),
  }),
];
