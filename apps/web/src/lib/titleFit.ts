/**
 * Titles are counted and cut the way the server does it: by character (code point), never inside an emoji or
 * an accented letter, so a cut never leaves half a surrogate pair (which the server cannot store).
 */
export const TITLE_LIMIT = 300;

const segmenter: { segment(text: string): Iterable<{ segment: string }> } | null = (() => {
  try {
    const S = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
    return S ? new S(undefined, { granularity: "grapheme" }) : null;
  } catch {
    return null;
  }
})();

/** Characters (code points) in a title: what the server counts. */
export const titleLength = (text: string): number => Array.from(text).length;

/** Replace halves of a surrogate pair that have no partner (the server refuses them) with U+FFFD. */
export function wellFormed(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        out += text[i]! + text[i + 1]!;
        i++;
      } else out += "�";
    } else if (c >= 0xdc00 && c <= 0xdfff) out += "�";
    else out += text[i]!;
  }
  return out;
}

/** The first `limit` characters: cut by grapheme where the browser can tell, else by code point; never splits a pair. */
export function cutTitle(text: string, limit = TITLE_LIMIT): string {
  const clean = wellFormed(text);
  if (titleLength(clean) <= limit) return clean;
  let out = "";
  let n = 0;
  const parts: Iterable<string> = segmenter ? Array.from(segmenter.segment(clean), (s) => s.segment) : Array.from(clean);
  for (const g of parts) {
    const len = titleLength(g);
    if (n + len > limit) break;
    out += g;
    n += len;
  }
  if (out === "") out = Array.from(clean).slice(0, limit).join("");
  return out;
}
