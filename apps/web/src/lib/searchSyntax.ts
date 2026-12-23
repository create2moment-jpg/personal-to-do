import type { SearchWords } from "./types";

/** What the search boxes understand besides plain words (the server reads it: domain/search_query.py). */
export const SEARCH_TIP = 'Tip: "exact words", -word to leave one out, tag: person: in: to narrow.';
export const NEEDS_A_WORD = "-word only leaves things out: add a word to search for.";

const PART = /(?<!\S)-?(?:tag|person|in):(?:"[^"]*"|[^\s"]*)(?!\S)|(?<!\S)-?"[^"]*"(?!\S)|\S+/gi;
const WORD = /[\p{L}\p{N}_]/u;

/** Only words to leave out: there is nothing to look for, and the box says so. */
export function onlyLeftOut(text: string): boolean {
  const parts = (text.match(PART) ?? []).filter((p) => WORD.test(p));
  return parts.length > 0 && parts.every((p) => p.startsWith("-"));
}

export const OPERATORS = [
  ["tag:", "with this tag"],
  ["person:", "naming this person"],
  ["in:", "notes, tasks, boards, documents, prompts, a folder or project"],
] as const;
const KINDS = ["notes", "tasks", "boards", "documents", "prompts", "inbox", "library", "archive"];
const MOST = 6;

export interface Suggestion {
  label: string;
  hint: string;
  /** The box's whole text once it is taken. */
  text: string;
  /** A tag, person or place (the operator is typed already), not the name of an operator. */
  value: boolean;
}

/** What could complete the word being typed: a known tag, person or place, or an operator. */
export function suggestions(text: string, words: SearchWords | undefined): Suggestion[] {
  const typed = /(?<!\S)(-?)((?:tag|person|in):(?:"[^"]*|[^\s"]*)|[a-z]{2,})$/i.exec(text);
  if (!typed) return [];
  const [, minus, token] = typed as unknown as [string, string, string];
  const before = text.slice(0, typed.index);
  const colon = token.indexOf(":");
  if (colon < 0)
    return OPERATORS.filter(([op]) => op.startsWith(token.toLowerCase())).map(([op, hint]) => ({ label: op, hint, text: `${before}${minus}${op}`, value: false }));
  const op = token.slice(0, colon).toLowerCase();
  const part = token.slice(colon + 1).replace(/^["#]+/, "").toLowerCase();
  const known = op === "tag" ? (words?.tags ?? []) : op === "person" ? (words?.people ?? []) : [...KINDS, ...(words?.places ?? [])];
  if (known.some((k) => k.toLowerCase() === part)) return []; // typed in full: Enter opens a result
  const starts = known.filter((k) => k.toLowerCase().startsWith(part));
  const holds = known.filter((k) => !starts.includes(k) && k.toLowerCase().includes(part));
  return [...starts, ...holds]
    .filter((k) => !k.includes('"'))
    .slice(0, MOST)
    .map((k) => ({ label: `${op}:${k}`, hint: "", text: `${before}${minus}${op}:${/\s/.test(k) ? `"${k}"` : k} `, value: true }));
}
