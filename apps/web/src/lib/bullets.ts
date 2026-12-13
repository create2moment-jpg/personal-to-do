/**
 * Bullet points inside a task's description (plain text). A bullet is a line starting with "- ", "* " or "• ", optionally
 * followed by "[ ]" / "[x]" to make it a checkbox. Everything else is left exactly as typed, line endings included.
 */
export interface Bullet {
  /** Index of the line in the description (lines split on \n or \r\n). */
  line: number;
  text: string;
  /** null: a plain bullet; otherwise a checkbox and whether it is ticked. */
  checked: boolean | null;
}

const BULLET = /^(\s*)([-*•])(\s+)(?:\[([ xX])\](\s+|$))?(.*)$/;
const lines = (s: string) => s.split(/(\r\n|\n)/); // [text, sep, text, sep, ...]: the separators are kept

export function parseBullets(desc: string): Bullet[] {
  const parts = lines(desc);
  const out: Bullet[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const m = BULLET.exec(parts[i]!);
    if (!m) continue;
    const box = m[4];
    if (box === undefined && m[6]!.trim() === "") continue; // "- " alone is not a bullet yet
    out.push({ line: i / 2, text: m[6]!.trim(), checked: box === undefined ? null : box.toLowerCase() === "x" });
  }
  return out;
}

/** Some text that is not a bullet (a card shows only a small "has notes" mark for it). */
export function hasPlainText(desc: string): boolean {
  return lines(desc).some((p, i) => i % 2 === 0 && p.trim() !== "" && !BULLET.test(p));
}

/** Ticks or unticks the checkbox on `line`; any other line is returned unchanged. */
export function toggleBullet(desc: string, line: number): string {
  const parts = lines(desc);
  const i = line * 2;
  const m = BULLET.exec(parts[i] ?? "");
  if (!m || m[4] === undefined) return desc;
  const now = m[4].toLowerCase() === "x";
  parts[i] = `${m[1]}${m[2]}${m[3]}[${now ? " " : "x"}]${m[5] || " "}${m[6]}`;
  return parts.join("");
}

/** Adds "- text" (or "- [ ] text") as a new last line, using the line ending the text already uses. */
export function appendBullet(desc: string, text: string, checkbox = false): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return desc;
  const item = `${checkbox ? "- [ ] " : "- "}${t}`;
  if (desc.trim() === "") return item;
  const eol = desc.includes("\r\n") ? "\r\n" : "\n";
  return desc.endsWith("\n") ? `${desc}${item}` : `${desc}${eol}${item}`;
}

/**
 * Enter inside a textarea: on a bullet line, continue the list on a new line (an empty bullet ends it).
 * Returns the new value and caret, or null when the key should do its normal thing.
 */
export function continueList(value: string, caret: number): { value: string; caret: number } | null {
  const start = value.lastIndexOf("\n", caret - 1) + 1;
  const end = value.indexOf("\n", caret);
  const lineText = value.slice(start, end === -1 ? value.length : end).replace(/\r$/, "");
  const m = BULLET.exec(lineText);
  if (!m || caret < start + m[1]!.length + 2) return null;
  const empty = m[6]!.trim() === "";
  if (empty) {
    // "- " or "- [ ] " alone: remove it and end the list
    const cut = end === -1 ? value.length : end;
    const v = value.slice(0, start) + value.slice(cut);
    return { value: v, caret: start };
  }
  const prefix = `${m[1]}${m[2]}${m[3]}${m[4] === undefined ? "" : "[ ] "}`;
  const eol = value.includes("\r\n") ? "\r\n" : "\n";
  const v = value.slice(0, caret) + eol + prefix + value.slice(caret);
  return { value: v, caret: caret + eol.length + prefix.length };
}

/** The line `appendBullet` adds for this text. */
export const bulletLine = (text: string, checkbox = false) => `${checkbox ? "- [ ] " : "- "}${text.replace(/\s+/g, " ").trim()}`;

/** Removes the last line when it is exactly `expected` (to undo an add); null when the text moved on since. */
export function removeLastLine(desc: string, expected: string): string | null {
  const parts = lines(desc);
  const last = parts.length - 1;
  if (parts[last] !== expected) return null;
  // drop the line and the line ending before it
  return parts.slice(0, Math.max(0, last - 1)).join("");
}
