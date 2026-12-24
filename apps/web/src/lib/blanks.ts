/** Blanks in a command or a prompt: {{name}}, {{name=default}}, {{name:one|two}}. The one parser for code blocks and the
 *  Prompt Book (the server's copy is domain/blanks.py; tests/fixtures/blanks.json holds both to the same rules). */

export interface Blank {
  name: string;
  def?: string;
  options?: string[];
  secret: boolean;
}

const BLANK = /\{\{([^{}\n]*)\}\}/g;
const INSIDE = /^\s*([A-Za-z_][A-Za-z0-9_.-]{0,40})\s*(?:=(.*)|:([^|]*\|.*))?$/;

function read(inside: string, before: string): Omit<Blank, "secret"> | null {
  if (before === "$" && /^\s/.test(inside)) return null; // ${{ github.ref }} belongs to the build system
  const m = INSIDE.exec(inside);
  if (!m) return null;
  const [, name, def, list] = m;
  if (def !== undefined) return { name: name!, def: def.trim() };
  if (list !== undefined) return { name: name!, options: list.split("|").map((o) => o.trim()) };
  return { name: name! };
}

/** A name that sounds like it holds a secret: such a value is masked and never remembered. */
export function isSecretName(name: string): boolean {
  return name
    .split(/[_.-]|(?<=[a-z0-9])(?=[A-Z])/)
    .some((part) => /^(pin|pincode|otp|auth)$|(pass|password|passwd|passphrase|pwd|token|secret|key|apikey|credential)s?$/i.test(part));
}

/** Each name once, in order; a default or choices written anywhere count. */
export function parseBlanks(text: string): Blank[] {
  const found = new Map<string, Blank>();
  for (const m of text.matchAll(BLANK)) {
    const b = read(m[1]!, text.charAt(m.index - 1));
    if (!b) continue;
    const had = found.get(b.name);
    if (!had) found.set(b.name, { ...b, secret: isSecretName(b.name) });
    else {
      had.def ??= b.def;
      had.options ??= b.options;
    }
  }
  return [...found.values()];
}

/** Put the values in, as they are (nothing is escaped). An empty one takes the default or first choice, else stays. */
export function fillBlanks(text: string, values: Record<string, string>): string {
  const blanks = new Map(parseBlanks(text).map((b) => [b.name, b]));
  return text.replace(BLANK, (whole, inside: string, at: number) => {
    const b = read(inside, text.charAt(at - 1));
    if (!b) return whole;
    const spec = blanks.get(b.name)!;
    return (Object.hasOwn(values, b.name) && values[b.name]) || spec.def || spec.options?.[0] || whole;
  });
}

export const hasLineEnd = (value: string) => /[\r\n\u2028\u2029]/.test(value);

/* Last values, per command, on this computer only. The command itself is not stored, only a hash of it. */
const STORE = "ppos.blanks";
const KEPT = 200;

function hash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b);
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

/** A command's hash, the values, and the notes they were typed on. */
type Kept = [string, Record<string, string>, string[]?];

function load(): Kept[] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(all) ? (all as Kept[]) : [];
  } catch {
    return [];
  }
}

export function lastValues(text: string): Record<string, string> {
  const key = hash(text);
  return load().find(([k]) => k === key)?.[1] ?? {};
}

function store(all: Kept[]): void {
  try {
    localStorage.setItem(STORE, JSON.stringify(all.slice(0, KEPT)));
  } catch {
    /* storage full or blocked: nothing is remembered */
  }
}

export function rememberValues(text: string, values: Record<string, string>, notes: readonly string[] = []): void {
  const key = hash(text);
  const kept = Object.fromEntries(Object.entries(values).filter(([name]) => !isSecretName(name)));
  const all = load();
  const on = [...new Set([...(all.find(([k]) => k === key)?.[2] ?? []), ...notes])];
  const rest = all.filter(([k]) => k !== key);
  if (Object.keys(kept).length) rest.unshift(on.length ? [key, kept, on] : [key, kept]);
  store(rest);
}

/** These notes are locked: what was typed on them is not kept in the open. */
export function forgetValuesOf(notes: readonly string[]): void {
  const all = load();
  const rest = all.filter(([, , on]) => !on?.some((id) => notes.includes(id)));
  if (rest.length < all.length) store(rest);
}

/** What "Fill in" acts on in a plain text: the selection, or else the paragraph (lines with no empty one between) at the cursor. */
export function blankTarget(text: string, start: number, end: number): string {
  if (end > start) return text.slice(start, end);
  const lines = text.split("\n");
  let at = text.slice(0, start).split("\n").length - 1;
  const full = (i: number) => (lines[i] ?? "").trim() !== "";
  if (!full(at)) return "";
  let last = at;
  while (full(at - 1)) at--;
  while (full(last + 1)) last++;
  return lines.slice(at, last + 1).join("\n");
}
