/** What the search boxes understand besides plain words (the server reads it: infrastructure/fts_query.py). */
export const SEARCH_TIP = 'Tip: "exact words" in quotes, -word leaves a word out.';
export const NEEDS_A_WORD = "-word only leaves things out: add a word to search for.";

const PART = /(?<!\S)-?"[^"]*"(?!\S)|\S+/g;
const WORD = /[\p{L}\p{N}_]/u;

/** Only words to leave out: there is nothing to look for, and the box says so. */
export function onlyLeftOut(text: string): boolean {
  const parts = (text.match(PART) ?? []).filter((p) => WORD.test(p));
  return parts.length > 0 && parts.every((p) => p.startsWith("-"));
}
