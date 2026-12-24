// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { keep } from "./captureKept";
import { discardSeen, firstLines, keptEntries, keptLinesGone } from "./lockedCopy";

const KEY = "ppos.note-outbox.n1.deadtab";
const put = (pending: object) => localStorage.setItem(KEY, JSON.stringify({ at: 1, pending }));

beforeEach(() => localStorage.clear());

describe("kept text shown before it is discarded", () => {
  it("shows a title and tags too, with no body", () => {
    put({ title: "New name", tags: ["salary", "hr"] });
    const shown = firstLines(keptEntries([KEY]));
    expect(shown).toContain("New name");
    expect(shown).toContain("salary, hr");
  });

  it("says how many lines are not shown", () => {
    put({ body: "one\ntwo\n\nthree\nfour\nfive" });
    expect(firstLines(keptEntries([KEY]))).toContain("one / two / three … and 2 more lines");
    put({ body: "one\ntwo\nthree\nfour" });
    expect(firstLines(keptEntries([KEY]))).toContain("… and 1 more line”");
  });

  it.each([
    ["title", { body: "text", title: "other" }],
    ["tags", { body: "text", title: "T", tags: ["new"] }],
  ])("leaves an entry whose %s changed after it was shown", (_what, after) => {
    put({ body: "text", title: "T" });
    const seen = keptEntries([KEY]);
    put(after);
    discardSeen(seen);
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it("discards an entry that is as it was shown", () => {
    put({ title: "only a title" });
    discardSeen(keptEntries([KEY]));
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

describe("kept lines before a note is locked", () => {
  const line = (key: string) => ({ key, text: `Note: ${key}`, note: true, note_id: "n1" });
  beforeEach(() => vi.restoreAllMocks());
  it("names every locked copy made, also when a later line could not be put away", async () => {
    for (const k of ["a", "b", "c"]) keep(line(k));
    const made: string[] = [];
    vi.spyOn(api, "noteLinePutAway").mockImplementation(async ({ key, note_id }) => {
      if (!note_id) return { state: "waiting", note_id: null } as never;
      if (made.length === 2) throw new Error("no answer");
      made.push(key);
      return { state: "kept", note_id: `copy-${key}` } as never;
    });
    const put = await keptLinesGone("n1");
    expect(put.ok).toBe(false);
    expect(put.copies).toEqual(made.map((key) => ({ key, id: `copy-${key}` })));
    expect(put.copies).toHaveLength(2);
  });
});
