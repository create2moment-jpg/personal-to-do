/**
 * Did the stored text change only by a rename: the same words, some [[links]] pointing at another name? Then an editor
 * can make the same change to what it holds, instead of asking which text to keep.
 */
const LINKS = /(\\?\[\\?\[[^[\]\n]+?\\?\]\\?\])/;
const plain = (s: string) => s.replace(/\\(.)/g, "$1");
/** A link's target and what follows it (heading, shown words). */
const parts = (link: string) => /^\[\[([^#|]*)(#[^|]*)?(?:\|(.*))?\]\]$/.exec(plain(link));

export type Renames = [was: string, now: string][];

export function linkRename(before: string, after: string): Renames | null {
  const [a, b] = [before.split(LINKS), after.split(LINKS)];
  if (a.length !== b.length) return null;
  const found = new Map<string, string>();
  for (let i = 0; i < a.length; i++) {
    const [was, now] = [a[i]!, b[i]!];
    if (i % 2 === 0) {
      if (was !== now) return null;
      continue;
    }
    if (found.has(was) && found.get(was) !== now) return null;
    if (was !== now) {
      const [x, y] = [parts(was), parts(now)];
      if (!x || !y || x[1] === y[1] || x[2] !== y[2]) return null;
    }
    found.set(was, now);
  }
  const changed = [...found].filter(([was, now]) => was !== now);
  return changed.length ? changed : null;
}

export const applyRenames = (text: string, renames: Renames) => renames.reduce((t, [was, now]) => t.split(was).join(now), text);

/** The same text, however its signs are escaped. */
export const samePlain = (a: string, b: string) => plain(a) === plain(b);
export { plain as unescaped };
