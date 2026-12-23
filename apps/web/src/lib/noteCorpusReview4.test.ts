// @vitest-environment jsdom
// ---- the fourth review's 48 notes (Notion, Bear, Joplin, Jupyter, RFC, CRLF, BOM, 200 KB…): fewer raw blocks, nothing lost ----
import { describe, expect, it } from "vitest";
import { CORPUS_QA4 } from "./noteCorpus";
import { missing, MK, saveLayout, saveWithRaw } from "./noteCorpusKit";
import { detectLayout } from "./noteMarkdown";

describe("the fourth review's corpus", () => {
  const names = Object.keys(CORPUS_QA4);
  it("has the 48 notes", () => expect(names.length).toBe(48));

  // the first save of each note, kept for the two tests at the end that look at all of them
  const kept = new Map<string, ReturnType<typeof saveWithRaw>>();
  const first = (name: string, type: boolean) => {
    const key = `${name}|${type}`;
    if (!kept.has(key)) kept.set(key, saveWithRaw(CORPUS_QA4[name]!, type));
    return kept.get(key)!;
  };

  for (const name of names) {
    const src = CORPUS_QA4[name]!;
    it(`${name}: no word lost, and a second save changes nothing`, () => {
      expect(missing(src, first(name, false).text)).toEqual([]);
      const once = first(name, true).text;
      expect(missing(src, once)).toEqual([]);
      expect(once).toContain(MK);
      const twice = saveLayout(once.replace(MK, ""), true);
      expect(twice.replace(MK, "").trimEnd()).toBe(once.replace(MK, "").trimEnd());
    });
  }

  it("keeps a note's line endings and byte-order mark", () => {
    for (const name of names) {
      const src = CORPUS_QA4[name]!;
      const out = first(name, true).text;
      expect(detectLayout(out)).toEqual(detectLayout(src));
      if (detectLayout(src).crlf) expect(out.replace(/\r\n/g, "")).not.toContain("\n"); // no bare newline mixed in
    }
  });

  it("fewer notes need a raw block (was 28 of 48 in the review)", () => {
    const withRaw = names.filter((n) => first(n, false).raw).length;
    expect(withRaw).toBeLessThanOrEqual(17);
  });
});
