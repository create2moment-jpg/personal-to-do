/**
 * What a field holds when its text was changed here and elsewhere. `base` is the last text both knew; `theirs` what
 * the server has now; `mine` what is on this page. Neither way ever drops a word that one side wrote and the other did
 * not itself take out or change, and neither lets a text grow by being merged again.
 */

/** The line above a second text. */
const MARKER = /^--- Conflict copy: what you typed here at .*---\s*$/;

/** How often a part is in the merged text: the side that changed it says; when both did, the larger number stays. */
const share = (base: number, theirs: number, mine: number): number => (mine === base ? theirs : theirs === base ? mine : Math.max(mine, theirs));

const tally = (keys: string[]) => {
  const n = new Map<string, number>();
  for (const k of keys) n.set(k, (n.get(k) ?? 0) + 1);
  return (k: string) => n.get(k) ?? 0;
};

/**
 * A box of lines: both sides' lines, no marker. A line removed on one side and untouched on the other goes; a line
 * reworded on both stays twice (both wordings); one added by both is there once. The order, and the empty lines, are
 * this page's (the caret is in them); their added lines go behind the line they followed there.
 */
export function mergeLines(base: string, theirs: string, mine: string): string {
  if (theirs === base || theirs === mine) return mine;
  const keys = (t: string) => t.split("\n").map((l) => l.trim()).filter(Boolean);
  const [b, t, m] = [tally(keys(base)), tally(keys(theirs)), tally(keys(mine))];
  const want = (k: string) => share(b(k), t(k), m(k));
  interface Row {
    text: string;
    key: string;
  }
  const out: Row[] = [];
  const emitted = new Map<string, number>();
  const count = (k: string) => emitted.set(k, (emitted.get(k) ?? 0) + 1);
  /** Rows of mine that a line of theirs can be matched with. */
  const free = new Map<string, Row[]>();
  for (const text of mine.split("\n")) {
    const key = text.trim();
    if (key && (emitted.get(key) ?? 0) >= want(key)) continue;
    const row = { text, key };
    out.push(row);
    if (!key) continue;
    count(key);
    free.set(key, [...(free.get(key) ?? []), row]);
  }
  const other = theirs.split("\n").filter((l) => l.trim());
  let at: Row | undefined; // the row of the line of theirs before this one
  other.forEach((text, i) => {
    const key = text.trim();
    const match = free.get(key)?.shift();
    if (match) return void (at = match);
    if ((emitted.get(key) ?? 0) >= want(key)) return;
    let to: number;
    if (at) to = out.indexOf(at) + 1;
    else {
      // before the first of their later lines that is here, or behind the last line with words
      const next = other.slice(i + 1).map((l) => free.get(l.trim())?.[0]).find(Boolean);
      to = next ? out.indexOf(next) : out.reduce((last, r, j) => (r.key ? j + 1 : last), 0);
    }
    at = { text, key };
    out.splice(to, 0, at);
    count(key);
  });
  return out.map((r) => r.text).join("\n");
}

interface Part {
  text: string;
  key: string;
  marker?: string;
}

/** A text as its parts: what stands above the first marker, and under each. Markers never nest. */
function parts(text: string): Part[] {
  const out: Part[] = [];
  let marker: string | undefined;
  let lines: string[] = [];
  const done = () => {
    const body = lines.join("\n").replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "");
    const key = body.split("\n").map((l) => l.trimEnd()).join("\n");
    if (key) out.push({ text: body, key, marker });
    lines = [];
  };
  for (const line of text.split("\n")) {
    if (!MARKER.test(line)) lines.push(line);
    else {
      done();
      marker = line;
    }
  }
  done();
  return out;
}

/** `long` has all of `short` as it stands: as whole lines in a row, or as its beginning up to a word's end. */
const holds = (long: string, short: string): boolean => `\n${long}\n`.includes(`\n${short}\n`) || (long.startsWith(short) && /\s/.test(long.charAt(short.length)));

const marker = (at: Date) => `--- Conflict copy: what you typed here at ${at.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}, kept because this was changed elsewhere ---`;

/**
 * Free text: the other text first and yours under a marker. Part by part (the texts between markers) by the same rule
 * as lines, and nothing is added that is already held: by the whole of another part.
 */
export function mergeCopies(base: string, theirs: string, mine: string, at: Date): string {
  const [b, t, m] = [parts(base), parts(theirs), parts(mine)];
  const has = (list: Part[]) => {
    const keys = new Set(list.map((p) => p.key));
    return (k: string) => (keys.has(k) ? 1 : 0);
  };
  const [inBase, inTheirs, inMine] = [has(b), has(t), has(m)];
  const kept: Part[] = [];
  for (const p of [...t, ...m]) if (share(inBase(p.key), inTheirs(p.key), inMine(p.key)) && !kept.some((x) => x.key === p.key)) kept.push(p);
  // the longest first: one that holds another is never itself let go for it
  const out = [...kept].sort((x, y) => y.key.length - x.key.length).reduce<Part[]>((got, p) => (got.some((x) => holds(x.key, p.key)) ? got : [...got, p]), []);
  const stay = kept.filter((p) => out.includes(p));
  // one side says it all: its own text, as it stands
  const is = (list: Part[]) => stay.length === new Set(list.map((p) => p.key)).size && list.every((p) => stay.some((x) => x.key === p.key));
  if (is(t)) return theirs;
  if (is(m)) return mine;
  return stay.map((p, i) => (i ? `${p.marker ?? marker(at)}\n${p.text}` : p.text)).join("\n\n");
}

/** Whether a merged text holds a copy the person has to look at. */
export const hasCopy = (text: string): boolean => text.split("\n").some((l) => MARKER.test(l));
