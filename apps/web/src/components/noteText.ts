/**
 * How the editor writes ordinary text into Markdown.
 *
 * The stock serializer backslash-escapes every `[`, `]`, `\` and `<`, which turns `[[Link]]` into `\[\[Link\]\]`,
 * `> [!tip]` into `> \[!tip\]`, `C:\Users` into `C:\\Users` and stops other tools from reading the note. These
 * rules escape only what would really change meaning when the text is read back, and leave
 * wikilinks, callout markers, footnote labels and harmless brackets exactly as written.
 */

export interface EscapeContext {
  /** The text starts a line (a block start), where `# `, `- `, `1. `, `>` would turn into block syntax. */
  startOfLine: boolean;
  /** The line has `__name__`: with only its outer signs escaped the inner ones would still make it italic (see `hasDunder`). */
  dunder?: boolean;
}

const PUNCT = /[!-/:-@[-`{-~]/;
// what is safe to write as typed, tried at every `[` (the order matters)
const WIKILINK = /^\[\[[^[\]\n]+?\]\]/;
const FOOTNOTE = /^\[\^[^[\]\s]+\]/;
const CALLOUT = /^\[![A-Za-z]+\][+-]?/;
const PAIR = /^\[[^[\]\n]*\]/;

/** `[`…`]` runs that can be written as typed (returns the length), or 0 when the bracket needs escaping. */
function safeBracket(s: string, i: number, startOfLine: boolean): number {
  const rest = s.slice(i);
  const next = (len: number) => rest[len];
  let m = WIKILINK.exec(rest);
  if (m) return m[0].length;
  if ((m = FOOTNOTE.exec(rest))) return next(m[0].length) === "(" ? 0 : m[0].length;
  if (i === 0 && startOfLine && (m = CALLOUT.exec(rest))) return m[0].length;
  if ((m = PAIR.exec(rest))) {
    const len = m[0].length;
    const after = next(len);
    if (after === undefined || after === "(" || after === "[") return 0; // could join the next text into a link
    if (/^\[[ xX]\]$/.test(m[0]) && i === 0 && startOfLine) return 0; // would become a task item
    return len;
  }
  return 0;
}

/** `__init__`: two or more `_` before a word, and later two or more behind one. */
export const hasDunder = (line: string) => /(?<!\w)_{2,}(?=[A-Za-z0-9])[^]*(?<=[A-Za-z0-9])_{2,}(?!\w)/.test(line);
/** Is this `_` part of a run with a letter or digit on both sides (`a__b`)? Such a run is never a sign. */
function insideWord(s: string, i: number): boolean {
  let a = i;
  let b = i;
  while (s[a - 1] === "_") a--;
  while (s[b + 1] === "_") b++;
  return /[A-Za-z0-9]/.test(s[a - 1] ?? "") && /[A-Za-z0-9]/.test(s[b + 1] ?? "");
}

/** Escape one text run (no newlines handled specially beyond line starts). */
export function escapeText(str: string, ctx: EscapeContext): string {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const c = str[i]!;
    const atLineStart = i === 0 ? ctx.startOfLine : str[i - 1] === "\n";
    if (c === "[") {
      const len = safeBracket(str, i, atLineStart);
      if (len) {
        out += str.slice(i, i + len);
        i += len - 1;
        if (str[i + 1] === "(" && str[i - 1] === "]") {
          out += "\\("; // `[[a]](b)` would be read as a web link: with the bracket escaped it stays a `[[link]]`
          i++;
        }
      } else out += "\\[";
    } else if (c === "]") out += "\\]";
    else if (c === "\\") {
      const next = str[i + 1];
      out += next === undefined || next === "\n" || PUNCT.test(next) ? "\\\\" : "\\";
    } else if ((c === "*" || c === "_" || c === "~") && /\s/.test(str[i - 1] ?? "x") && /\s/.test(str[i + 1] ?? "x")) out += c; // "a * b" cannot start emphasis
    else if (c === "`" || c === "*" || c === "~") out += "\\" + c;
    else if (c === "_" && ctx.dunder && !insideWord(str, i)) out += "\\_";
    else if (c === "_") out += i > 0 && i + 1 < str.length && /\w/.test(str[i - 1]!) && /\w/.test(str[i + 1]!) ? "_" : "\\_";
    else if (c === "<") out += /[A-Za-z/!?]/.test(str[i + 1] ?? "") ? "&lt;" : "<";
    else if (c === "&") out += /^&(#\d+|#x[\da-f]+|\w+);/i.test(str.slice(i)) ? "&amp;" : "&";
    else out += c;
  }
  // block syntax at the start of a line
  return out
    .split("\n")
    .map((line, n) => (n > 0 || ctx.startOfLine ? lineStart(line) : line))
    .join("\n");
}

function lineStart(line: string): string {
  if (/^[-+](\s|$)/.test(line)) return "\\" + line; // `*` is escaped everywhere already
  if (line.startsWith(">")) return "\\" + line;
  if (/^\s*#{1,6}(\s|$)/.test(line)) return line.replace("#", "\\#");
  if (/^\s*\d+[.)]\s/.test(line)) return line.replace(/^(\s*\d+)([.)])/, "$1\\$2");
  if (/^([-_=])\1{2,}\s*$/.test(line)) return "\\" + line;
  return line;
}

/**
 * Write `|` as `\|` in a table cell, leaving ones that are already escaped. Cells are rendered like any text and
 * then fixed up here, so pipes in plain text, code spans, wikilink aliases (`[[Note\|alias]]`) and HTML all work.
 */
export function escapePipes(cell: string): string {
  return cell.replace(/(\\*)\|/g, (m, slashes: string) => (slashes.length % 2 ? m : `${slashes}\\|`));
}
