/**
 * Links and pictures in Markdown text, read once from start to end (the same reading as `ppos.domain.md_links`). A pattern
 * for a whole link would look for the end again from every bracket, and a pasted log has thousands of them.
 */
export interface MdLink {
  start: number;
  /** Where its words begin and end, still escaped. */
  first: number;
  last: number;
  end: number;
  address: string;
  /** What stands between the address and the closing bracket. */
  rest: string;
  picture: boolean;
}

const TOKEN = /\\.|!?\[|\]|\n(?=[ \t\r]*\n)/g;
const ADDRESS = /\(\s*(<[^<>\n]*>|(?:\\.|[^\s()\\]|\([^\s()]*\))*)(?=[\s)])/y;
const TITLED = /\s+"(?:\\.|[^"\\\n])*"\s*\)/y;

/** An inner one comes before the one around it. The words may hold brackets: escaped ones, or pairs. `[[a]](b)` is none. */
export function mdLinks(text: string): MdLink[] {
  const found: MdLink[] = [];
  if (!text.includes("](")) return found;
  const ahead: Record<string, number> = { ")": -1, "\n": -1 }; // where the next one is, looked up once
  const following = (char: ")" | "\n", at: number): number => {
    if (ahead[char]! < at) {
      const i = text.indexOf(char, at);
      ahead[char] = i < 0 ? text.length : i;
    }
    return ahead[char]!;
  };
  const opened: [number, number][] = [];
  let used = 0; // a link holds no link: the brackets below this one can only be pictures
  for (const token of text.matchAll(TOKEN)) {
    const at = token.index!;
    const kind = token[0];
    if (kind === "\n") opened.length = 0;
    else if (kind === "[" || kind === "![") opened.push([at, at + kind.length]);
    else if (kind === "]" && opened.length) {
      const [start, first] = opened.pop()!;
      const picture = text[start] === "!";
      const inactive = opened.length < used;
      used = Math.min(used, opened.length);
      if (!picture && inactive) continue;
      ADDRESS.lastIndex = at + 1;
      const address = ADDRESS.exec(text);
      if (!address) continue;
      const wiki = text[first] === "[" && text[at - 1] === "]"; // but a file may be named "[[x]]"
      if (wiki && !picture && !/^<?\/api\/(?:notes|boards)\/files\//.test(address[1]!)) continue;
      const after = ADDRESS.lastIndex;
      TITLED.lastIndex = after;
      const end = TITLED.test(text) ? TITLED.lastIndex : following(")", after) + 1;
      if (end > text.length || following("\n", after) < end - 1) continue;
      if (!picture) used = opened.length;
      found.push({ start, first, last: at, end, address: address[1]!.replace(/^<|>$/g, ""), rest: text.slice(after, end - 1), picture });
    }
  }
  return found;
}

/** The text with the words of these links in their place. */
export function unwrapLinks(text: string, which: (l: MdLink) => boolean): string {
  const cuts = mdLinks(text).filter(which).flatMap((l): [number, number][] => [[l.start, l.first], [l.last, l.end]]);
  const out: string[] = [];
  let done = 0;
  for (const [a, b] of cuts.sort((x, y) => x[0] - y[0])) {
    out.push(text.slice(done, a));
    done = b;
  }
  return out.join("") + text.slice(done);
}

/** The text with each picture, as it is written, replaced. */
export function mapPictures(text: string, map: (picture: string) => string): string {
  const out: string[] = [];
  let done = 0;
  for (const p of mdLinks(text).filter((l) => l.picture).sort((x, y) => x.start - y.start)) {
    if (p.start < done) continue;
    out.push(text.slice(done, p.start), map(text.slice(p.start, p.end)));
    done = p.end;
  }
  return out.join("") + text.slice(done);
}
