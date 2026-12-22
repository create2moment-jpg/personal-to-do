// What the corpus tests share. They are several files because the large samples take most of the time of all web tests:
// this way they run next to each other.
import { Editor } from "@tiptap/core";
import { afterEach, expect, it } from "vitest";
import { CORPUS, CORPUS_QA3, CORPUS_QA4 } from "./noteCorpus";
import { guardMarkdown } from "./noteGuard";
import { detectLayout, editorText, joinFrontMatter, noteExtensions, splitFrontMatter, withLayout } from "./noteMarkdown";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
export const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
export const open = (text: string) => {
  const e = new Editor({ extensions: noteExtensions(), content: guardMarkdown(text) }); // as the app opens a note
  editors.push(e);
  return e;
};
export const typeAtEnd = (text: string) => (e: Editor) => {
  e.commands.focus("end");
  e.commands.insertContent([{ type: "text", text }]);
};
export const MK = "¤";
const words = (s: string) => s.match(/[\p{L}\p{N}]+/gu) ?? [];
export const missing = (a: string, b: string) => {
  const have = new Map<string, number>();
  for (const w of words(b)) have.set(w, (have.get(w) ?? 0) + 1);
  const out: string[] = [];
  for (const w of words(a)) {
    const c = have.get(w) ?? 0;
    if (c > 0) have.set(w, c - 1);
    else out.push(w);
  }
  return out;
};
const rawBlocks = (e: Editor) => e.state.doc.children.filter((n) => n.type.name === "rawMarkdown").length;
/**
 * Open, optionally type at the end, save: as the app does, with the note's own front matter, line endings and byte-order mark.
 * `raw`: how many raw blocks the opened note had.
 */
export const saveWithRaw = (src: string, type: boolean) => {
  const layout = detectLayout(src);
  const sp = splitFrontMatter(editorText(src));
  const e = open(sp.text);
  const raw = rawBlocks(e);
  if (type) typeAtEnd(MK)(e);
  return { text: withLayout(joinFrontMatter(sp.front, md(e), sp.tail), layout), raw };
};
export const saveLayout = (src: string, type: boolean) => saveWithRaw(src, type).text;

/** Every sample of every review. The slowest one has a test file of its own. */
export const ALL: [string, string][] = [...Object.entries(CORPUS), ...Object.entries(CORPUS_QA3), ...Object.entries(CORPUS_QA4)];
const SLOWEST = "very_large_raw_heavy";
export const slowest = ALL.filter(([name]) => name === SLOWEST);
export const others = ALL.filter(([name]) => name !== SLOWEST);

/** A second save changes nothing (no typing needed to show it). */
export function stable(samples: [string, string][]) {
  for (const [name, src] of samples) {
    it(`${name}: save, save again, and again with typing: the same text`, () => {
      const once = saveLayout(src, false);
      expect(missing(src, once)).toEqual([]);
      const twice = saveLayout(once, false);
      expect(twice.trimEnd()).toBe(once.trimEnd());
      const typed = saveLayout(once, true);
      expect(saveLayout(typed.replace(MK, ""), true).replace(MK, "").trimEnd()).toBe(typed.replace(MK, "").trimEnd());
    });
  }
}
