/**
 * The box of the owner's own lines on a preparation sheet (B-180). A line leaves it only when the server has said
 * that this very line is in the note now.
 */

/** The line a field puts above a second text (fieldSaver.ts): the app's, not the owner's. */
const COPY = /^\s*(?:[-*+]\s+)?--- Conflict copy:.*---\s*$/;

/** The lines of the box, as they are sent. */
export const boxLines = (text: string): string[] => text.split("\n").map((l) => l.trim()).filter(Boolean);

/** How many of them the owner typed. */
export const typedCount = (text: string): number => boxLines(text).filter((l) => !COPY.test(l)).length;

/** The box without these lines; every other line stays where it is. */
export function without(text: string, gone: string[]): string {
  const out = text.split("\n").filter((l) => !gone.includes(l.trim())).join("\n");
  return out.trim() ? out : "";
}

/** The box with the lines taken back, none doubled, behind what it holds now. */
export function withBack(text: string, back: string[]): string {
  const have = new Set(boxLines(text));
  const missing = [...new Set(back.map((l) => l.trim()))].filter((l) => l && !have.has(l) && !COPY.test(l));
  if (!missing.length) return text;
  return [text.replace(/\s+$/, ""), ...missing].filter(Boolean).join("\n");
}
