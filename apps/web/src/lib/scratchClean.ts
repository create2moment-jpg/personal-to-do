/**
 * Scratchpad clean-up tools: pure functions from text to text. They act on the selection, or on the whole pad
 * when nothing is selected (the caller decides what to pass in). A tool that cannot do its job (JSON that is not
 * JSON) says so and leaves the text alone.
 */

export type CleanResult = { ok: true; text: string } | { ok: false; error: string };

const ok = (text: string): CleanResult => ({ ok: true, text });

/** Remove spaces and tabs at the end of every line. */
export function trimLineEnds(text: string): string {
  return text.replace(/[ \t\u00a0]+(?=\r?$)/gm, "");
}

/** All lines into one line, separated by one space (blank lines and surrounding spaces dropped). */
export function joinLines(text: string): string {
  const joined = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .join(" ");
  return joined !== "" && /\n$/.test(text) ? joined + "\n" : joined; // a selection of whole lines keeps its final break
}

/** A selection widened to whole lines: from the start of its first line to the end of its last, break included. */
export function extendToLines(text: string, start: number, end: number): { start: number; end: number } {
  const from = text.lastIndexOf("\n", Math.max(0, start) - 1) + 1;
  if (end > from && text[end - 1] === "\n") return { start: from, end }; // already ends after a line break
  const nl = text.indexOf("\n", end);
  return { start: from, end: nl < 0 ? text.length : nl + 1 };
}

/**
 * Shell lines ending in a backslash become one line: `a \⏎  b` -> `a b`. A space is only put where there was one
 * around the break, comment lines are left alone, and so are all other line breaks.
 */
export function joinShellLines(text: string): string {
  const parts = text.split(/(\r?\n)/); // lines at even places, their breaks at odd ones
  let out = "";
  let joining: { spaced: boolean } | null = null;
  for (let k = 0; k < parts.length; k += 2) {
    let line = parts[k]!;
    const br = parts[k + 1] ?? "";
    const comment = !joining && /^\s*#/.test(line);
    if (joining) {
      const lead = /^[ \t]*/.exec(line)![0];
      line = line.slice(lead.length);
      if ((joining.spaced || lead !== "") && line !== "") out += " ";
      joining = null;
    }
    const m = /([ \t]*)(\\+)[ \t]*$/.exec(line);
    const last = k + 2 === parts.length - 1 && parts[k + 2] === ""; // nothing follows the break
    // only an odd number of backslashes continues the line: `\\` is an escaped backslash and ends it
    if (br && !comment && !last && m && m[2]!.length % 2 === 1) {
      out += line.slice(0, m.index);
      if (m[2]!.length > 1) out += m[1]! + "\\".repeat(m[2]!.length - 1);
      joining = { spaced: m[1] !== "" };
    } else out += line + br;
  }
  return out;
}

/** Remove lines that are empty or only spaces. */
export function removeBlankLines(text: string): string {
  const trailing = /\n$/.test(text);
  const kept = text.split("\n").filter((l) => l.trim() !== "");
  return kept.join("\n") + (trailing && kept.length > 0 ? "\n" : "");
}

/** Split into lines, keeping whether the text ended with a line break (so a selection of whole lines keeps it). */
function lines(text: string): { rows: string[]; trailing: boolean } {
  const trailing = text.endsWith("\n");
  const rows = text.split("\n");
  if (trailing) rows.pop();
  return { rows, trailing };
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Sort lines A to Z (numbers by value, upper and lower case together; ties by exact text so the result is stable). */
export function sortLines(text: string): string {
  const { rows, trailing } = lines(text);
  const sorted = [...rows].sort((a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));
  return sorted.join("\n") + (trailing ? "\n" : "");
}

/** Remove repeated lines, keeping the first of each (exact match). Blank lines stay. */
export function removeDuplicateLines(text: string): string {
  const { rows, trailing } = lines(text);
  const seen = new Set<string>();
  const kept = rows.filter((l) => l.trim() === "" || (seen.has(l) ? false : (seen.add(l), true)));
  return kept.join("\n") + (trailing ? "\n" : "");
}

/**
 * Curly quotes, long dashes, non-breaking and zero-width spaces to the plain characters a shell or an editor expects.
 * An en dash becomes `-` and an em dash `--`: word processors turn `--flag` into an em dash.
 */
export function straightenText(text: string): string {
  return text
    .replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb]/g, '"')
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/\u2014/g, "--")
    .replace(/[\u2013\u2212\u2010\u2011]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[\u00a0\u2002\u2003\u2009\u202f]/g, " ")
    .replace(/[\u200b\u200c\ufeff]/g, "");
}

// `(venv) user@host:~/path$ cmd` and `[user@host dir]# cmd`. The path must start at `~` or `/` and a space must
// follow the sign: `git@github.com:org/repo#v1`, `me@web:$HOME` and `bob@x.com:#12` are not prompts.
const HOST_PROMPT = /^(?:\([^()\r\n]*\) )?(?:[\w.-]+@[\w.-]+:[~/][^\s$#]*|\[[\w.-]+@[\w.-]+ [^\]\r\n]*\])[$#] +(\S.*)$/;

/**
 * One line without its shell prompt, or the line itself when it does not look like one. `> ` is only a prompt
 * when `continued` says the line above was a `$` or `user@host` command. A line starting with `#` is never touched.
 */
export function stripPrompt(line: string, continued = false): string {
  return unprompt(line, continued).text;
}

function unprompt(line: string, continued: boolean): { text: string; command: boolean } {
  const indent = /^\s*/.exec(line)![0];
  const rest = line.slice(indent.length);
  let m: RegExpExecArray | null;
  // PowerShell: a drive path (PS C:\dir>) or a slash path (PS /dir>)
  if ((m = /^PS (?:[A-Za-z]:\\[^>\r\n]*|\/[^>\r\n]*)> ?(.*)$/.exec(rest))) return { text: indent + m[1], command: false };
  if ((m = HOST_PROMPT.exec(rest))) return { text: indent + m[1], command: true };
  // `$ cmd`, but not an amount of money (`$ 100`)
  if ((m = /^\$ +(?!\d[\d.,]*(?:\s|$))(\S.*)$/.exec(rest))) return { text: indent + m[1], command: true };
  if (continued && (m = /^> +(\S.*)$/.exec(rest))) return { text: indent + m[1], command: true };
  return { text: line, command: false };
}

/** Remove `$ ` and `user@host:path$ ` prompts, and the `> ` lines that continue an unfinished command. */
export function stripPrompts(text: string): string {
  let continued = false; // the line above was a command that goes on
  let heredoc = ""; // the word that ends the here-document being typed
  return text
    .split("\n")
    .map((row) => {
      const end = row.endsWith("\r") ? "\r" : "";
      const r = unprompt(row.slice(0, row.length - end.length), continued);
      // a `> ` line belongs to the command only when the line above says it is not finished; a quoted mail does not
      if (heredoc) heredoc = r.command && r.text.trim() !== heredoc ? heredoc : "";
      else if (r.command) heredoc = /<<-?\s*['"]?(\w+)/.exec(r.text)?.[1] ?? "";
      continued = r.command && (heredoc !== "" || /(\\|\||&&|\(|\{)\s*$/.test(r.text));
      return r.text + end;
    })
    .join("\n");
}

// A small JSON re-printer that works on the text, not on parsed values: numbers, key order, duplicate keys and
// escapes come out exactly as they went in (parsing and printing would round 12345678901234567890).
function reprint(text: string, indent: string | null): string {
  let out = "";
  let depth = 0;
  const nl = () => (indent === null ? "" : "\n" + indent.repeat(depth));
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "{" || c === "[") {
      let j = i + 1;
      while (/\s/.test(text[j] ?? "")) j++;
      if (text[j] === (c === "{" ? "}" : "]")) {
        out += c + text[j];
        i = j;
      } else {
        depth++;
        out += c + nl();
      }
    } else if (c === "}" || c === "]") {
      depth--;
      out += nl() + c;
    } else if (c === ",") out += "," + nl();
    else if (c === ":") out += indent === null ? ":" : ": ";
    else if (!/\s/.test(c)) out += c;
  }
  return out;
}

function checkedJson(text: string): string | null {
  try {
    JSON.parse(text);
    return null;
  } catch (e) {
    const detail = e instanceof Error ? e.message.replace(/^JSON\.parse: /, "") : "";
    return `This isn’t valid JSON, so nothing was changed${detail ? ` (${detail})` : ""}.`;
  }
}

export function formatJson(text: string): CleanResult {
  const bad = checkedJson(text);
  if (bad) return { ok: false, error: bad };
  const lead = /^\s*/.exec(text)![0];
  const tail = /\s*$/.exec(text)![0];
  return ok(lead + reprint(text.trim(), "  ") + tail);
}

export function minifyJson(text: string): CleanResult {
  const bad = checkedJson(text);
  if (bad) return { ok: false, error: bad };
  const lead = /^\s*/.exec(text)![0];
  const tail = /\s*$/.exec(text)![0];
  return ok(lead + reprint(text.trim(), null) + tail);
}

export interface CleanTool {
  id: string;
  label: string;
  hint: string;
  /** Works on whole lines: a selection that starts or ends mid-line is widened to the lines it touches. */
  lines?: boolean;
  run: (text: string) => CleanResult;
}

const pure = (f: (t: string) => string) => (t: string) => ok(f(t));

export const CLEAN_TOOLS: CleanTool[] = [
  { id: "trim", lines: true, label: "Trim line ends", hint: "Remove spaces and tabs at the end of each line", run: pure(trimLineEnds) },
  { id: "join", lines: true, label: "Join lines into one", hint: "Put everything on one line, separated by spaces", run: pure(joinLines) },
  { id: "join-shell", lines: true, label: "Join shell lines (\\)", hint: "Lines that end in a backslash become one command", run: pure(joinShellLines) },
  { id: "blank", lines: true, label: "Remove blank lines", hint: "Delete empty lines", run: pure(removeBlankLines) },
  { id: "sort", lines: true, label: "Sort lines", hint: "A to Z, numbers by value", run: pure(sortLines) },
  { id: "dedupe", lines: true, label: "Remove duplicate lines", hint: "Keep the first of each; blank lines stay", run: pure(removeDuplicateLines) },
  { id: "straight", label: "Straight quotes and dashes", hint: "Curly quotes, long dashes and non-breaking spaces to plain ones", run: pure(straightenText) },
  { id: "prompts", lines: true, label: "Strip prompts ($ user@host)", hint: "Remove $ and user@host prompts, and the > lines below them", run: pure(stripPrompts) },
  { id: "json", label: "Format JSON", hint: "Indent JSON so it can be read", run: formatJson },
  { id: "json-min", label: "Minify JSON", hint: "JSON on one line", run: minifyJson },
  { id: "upper", label: "UPPER CASE", hint: "", run: pure((t) => t.toUpperCase()) },
  { id: "lower", label: "lower case", hint: "", run: pure((t) => t.toLowerCase()) },
];

// ---------------------------------------------------------------------------- secrets

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/,
  /\b(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*["']?(?![$<{%*]|x{3,}|\.{3})[^\s"']{4,}/i,
  /\bghp_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bgh[ousr]_[A-Za-z0-9]{30,}/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/,
  /:\/\/[^\s/:@]+:[^\s/@]{3,}@/,
];

/** Does this text seem to hold a password, key or token? Local only: the text is not kept, sent or logged. */
export function looksLikeSecret(text: string): boolean {
  if (text.length < 8) return false;
  const sample = text.length > 300_000 ? text.slice(0, 300_000) : text;
  return SECRET_PATTERNS.some((re) => re.test(sample));
}

// ---------------------------------------------------------------------------- tab names

/** What a tab is called: its title, else the first line with text (cut to fit), else "Empty pad". */
export function padLabel(title: string, body: string, max = 28): string {
  const t = title.trim();
  const first = t || (body.match(/^\s*(\S[^\n]*)/)?.[1] ?? "").trim();
  if (!first) return "Empty pad";
  const chars = [...first];
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : first;
}

/** Lines and characters, as shown in the status line. */
export function countText(text: string): { lines: number; chars: number } {
  return { lines: text === "" ? 0 : text.split("\n").length, chars: [...text].length };
}
