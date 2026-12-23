// @vitest-environment jsdom
// Find and replace in a note (B-153): what is found, what is replaced, and that the note is otherwise untouched.
import { Editor } from "@tiptap/core";
import { undo } from "@tiptap/pm/history";
import { afterEach, describe, expect, it } from "vitest";
import { guardMarkdown } from "../../lib/noteGuard";
import { noteExtensions } from "../../lib/noteMarkdown";
import { endSearch, findState, NoteFindMarks, replaceAll, replaceCurrent, search, step } from "./find";
import { occurrences } from "./findModel";
import { foldedSpans, setFolds, foldablesOf } from "./folding";
import { noteTools } from "./noteTools";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const open = (text: string) => {
  const tools = noteTools();
  if (!tools.some((t) => t.name === "noteFind")) tools.push(NoteFindMarks.configure({}));
  const e = new Editor({ extensions: [...noteExtensions(), ...tools], content: guardMarkdown(text) });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
const q = (text: string, more: { matchCase?: boolean; wholeWords?: boolean } = {}) => ({ text, matchCase: false, wholeWords: false, ...more });
const found = (e: Editor, text: string, more = {}) => {
  e.commands.setTextSelection(1);
  search(e, null);
  search(e, q(text, more));
  return findState(e.state).hits.length;
};

const starts = (text: string, query: Parameters<typeof occurrences>[1]) => occurrences(text, query).map((s) => s[0]);

describe("find", () => {
  it("é as one sign and as two find each other; no hit starts or ends inside a letter", () => {
    const two = "cafe\u0301";
    const e = open(`${two} caf\u00e9 cafe`);
    expect(found(e, "caf\u00e9")).toBe(2);
    expect(found(e, two)).toBe(2);
    expect(found(e, "cafe")).toBe(1); // only the one without an accent
    expect(found(e, "\u0301")).toBe(0);
    search(e, q("caf\u00e9"));
    expect(replaceAll(e, "bar")).toEqual({ replaced: 2, left: 0 });
    expect(md(e)).toBe("bar bar cafe"); // no accent is left on the new word
    // an accent in other formatting than its letter is still one letter
    const split = open("**cafe**\u0301 au lait");
    expect(found(split, "cafe")).toBe(0);
    expect(found(split, "caf\u00e9 au")).toBe(1);
    expect(occurrences("\ud83d\udc69\u200d\ud83d\udcbb x", q("\ud83d\udc69"))).toEqual([]);
    expect(occurrences("x e\u0301e\u0301", q("\u00e9", { matchCase: true }))).toEqual([[2, 4], [4, 6]]);
  });

  it("counts by case and whole words, without overlaps", () => {
    expect(starts("Cat concat cat_ CAT", q("cat"))).toEqual([0, 7, 11, 16]);
    expect(starts("Cat concat cat_ CAT", q("cat", { wholeWords: true }))).toEqual([0, 16]);
    expect(starts("Cat concat cat_ CAT", q("cat", { matchCase: true }))).toEqual([7, 11]);
    expect(starts("aaaa", q("aa"))).toEqual([0, 2]);
    expect(starts("İstanbul x. (x)", q("x", { wholeWords: true }))).toEqual([9, 13]);
    expect(starts("a.c abc", q("a.c"))).toEqual([0]);
  });
  it("finds over formatting, in code, tables and kept blocks; not in what is not shown", () => {
    const e = open('A **bo**ld [li](https://bold.example)nk <span style="color: crimson">re</span>d\n\n```\nbold = 1\n```\n\n| bold |\n| --- |\n| x |\n\n> [!tip] Tip\n> body\n\nsee [task](#/task/0b7e1c1e-0000-4000-8000-000000000001) task');
    expect(found(e, "bold")).toBe(3);
    expect(found(e, "link")).toBe(1);
    expect(found(e, "red")).toBe(1);
    expect(found(e, "tip")).toBe(1); // the title, not the [!tip]
    expect(found(e, "task")).toBe(1); // the word, not the chip
    const raw = open("needle\n\n| a | b |\n| --- | --- |\n| needle | needle | extra |");
    expect(found(raw, "needle")).toBe(3);
    expect(findState(raw.state).hits.map((h) => !!h.raw)).toEqual([false, true, true]);
    expect(replaceAll(raw, "pin")).toEqual({ replaced: 1, left: 2 });
    expect(md(raw)).toBe("pin\n\n| a | b |\n| --- | --- |\n| needle | needle | extra |");
  });
  it("searching changes nothing", () => {
    const src = "# One\n\none two\n\n| one |\n| --- |\n| one |";
    const e = open(src);
    let changes = 0;
    e.on("update", () => changes++);
    search(e, q("one"));
    step(e, 1);
    step(e, -1);
    endSearch(e);
    expect(changes).toBe(0);
    expect(md(e)).toBe(src);
    expect(e.view.dom.querySelector(".nf-hit")).toBeNull();
  });
  it("moves round, follows the note's changes and leaves the cursor at the hit", () => {
    const e = open("x1 x2\n\nx3");
    e.commands.setTextSelection(1);
    search(e, q("x"));
    expect(findState(e.state).current).toBe(0);
    step(e, -1);
    expect(findState(e.state).current).toBe(2);
    step(e, 1);
    step(e, 1);
    e.commands.setContent("x0 x1 x2\n\nx3", false);
    expect(findState(e.state).hits.length).toBe(4);
    endSearch(e);
    expect(e.state.selection.empty).toBe(true);
    expect(e.state.doc.textBetween(e.state.selection.from - 1, e.state.selection.from)).toBe("x");
  });
  it("opens a fold that holds the current hit", () => {
    const e = open("# A\n\nhidden word\n\n# B");
    e.view.dispatch(setFolds(e.state, [[foldablesOf(e.state)[0]!.pos, true]]));
    expect(foldedSpans(e.state).length).toBe(1);
    search(e, q("word"));
    expect(foldedSpans(e.state).length).toBe(0);
  });
});

describe("replace", () => {
  it("one at a time, keeping the look, also when the new words hold the old", () => {
    const e = open("**cat** and cat and cat");
    search(e, q("cat"));
    e.commands.setTextSelection(1);
    search(e, null);
    search(e, q("cat"));
    expect(replaceCurrent(e, "cats")).toBe(true);
    expect(md(e)).toBe("**cats** and cat and cat");
    expect(findState(e.state).current).toBe(1);
    replaceCurrent(e, "");
    expect(md(e)).toBe("**cats** and  and cat");
    undo(e.view.state, e.view.dispatch);
    expect(md(e)).toBe("**cats** and cat and cat");
  });
  it("all in one Undo step, and what is typed stays text", () => {
    const src = "# old\n\n- old [old](https://old.example) [[old]]\n\n| old | b |\n| --- | --- |\n| `old` | c |\n\n```\nold\n```";
    const e = open(src);
    found(e, "old");
    expect(replaceAll(e, "a|b *c*").replaced).toBe(7);
    const out = md(e);
    expect(out).toContain("https://old.example");
    expect(md(open(out))).toBe(out);
    undo(e.view.state, e.view.dispatch);
    expect(md(e)).toBe(src);
  });
});

it("a note of 5000 lines is searched quickly", () => {
  const e = open(Array.from({ length: 2500 }, (_, i) => `line ${i} with some words`).join("\n\n"));
  let t = performance.now();
  search(e, q("some"));
  expect(findState(e.state).hits.length).toBe(2500);
  const first = performance.now() - t;
  t = performance.now();
  e.commands.insertContentAt(1, "a");
  const typed = performance.now() - t;
  expect(first).toBeLessThan(3000);
  expect(typed).toBeLessThan(1500);
  console.log(`search ${Math.round(first)} ms, a letter with the bar open ${Math.round(typed)} ms (jsdom)`);
});
