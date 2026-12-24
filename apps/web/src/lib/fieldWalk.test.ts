import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeCopies, mergeFree, mergeLines } from "./fieldMerge";
import { FieldSaver } from "./fieldSaver";
import { moveCaret } from "./takeover";

const random = (seed: number) => {
  let s = seed + 1;
  return (n: number) => (s = (s * 48271) % 2147483647) % n;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Two windows on one field, typing phrases letter by letter; the caret goes where the page would put it. */
async function walk(seed: number, lines: boolean) {
  const pick = random(seed);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let server = "";
  const window = () => {
    const w = { caret: 0, saver: undefined as unknown as FieldSaver, todo: "" };
    w.saver = new FieldSaver(
      {
        key: "k",
        lines,
        keepBoth: true,
        send: async (v, base) => {
          await wait(pick(700));
          if (base !== server) throw Object.assign(new Error("changed"), { status: 409 });
          server = v;
          await wait(pick(700));
        },
        fetchServer: async () => (await wait(pick(400)), server),
        onValue: (v, old) => {
          if (old !== undefined) w.caret = moveCaret(old, v, w.caret);
        },
        notify: () => undefined,
      },
      "",
    );
    return w;
  };
  const both = [window(), window()];
  const phrases: string[] = [];
  let count = 0;
  for (let step = 0; step < 220; step++) {
    const i = pick(2);
    const w = both[i]!;
    if (!w.todo) {
      if (count >= 8) continue;
      // the data was read again (nothing of this window was waiting), and the person goes to the end
      if (!w.saver.dirty && pick(2)) w.saver.adopt(server);
      w.caret = w.saver.value.length;
      const phrase = `${"ab"[i]}${count}x y${count}z`;
      phrases.push(phrase);
      count++;
      const before = w.saver.value ? (lines ? "\n" : [" ", "\n", "\n\n"][pick(3)]) : "";
      w.todo = `${before}${phrase}${lines ? "" : ["", " ", "\n"][pick(3)]}`;
    }
    const old = w.saver.value;
    const next = old.slice(0, w.caret) + w.todo[0] + old.slice(w.caret);
    w.caret++;
    w.todo = w.todo.slice(1);
    w.saver.change(next);
    await vi.advanceTimersByTimeAsync(pick(6) ? pick(120) : pick(2500));
  }
  // what was begun is typed to its end
  for (const w of both)
    for (; w.todo; w.todo = w.todo.slice(1)) {
      const old = w.saver.value;
      w.saver.change(old.slice(0, w.caret) + w.todo[0] + old.slice(w.caret));
      w.caret++;
      await vi.advanceTimersByTimeAsync(pick(200));
    }
  await vi.advanceTimersByTimeAsync(60_000);
  for (const w of both) w.saver.close();
  return { server, phrases };
}

describe("two windows typing letter by letter", () => {
  for (const lines of [false, true])
    it(`${lines ? "a box of lines" : "free text"}: every phrase stays whole, 400 walks`, async () => {
      const broken: string[] = [];
      for (let seed = 0; seed < 400; seed++) {
        const { server, phrases } = await walk(seed, lines);
        const gone = phrases.filter((p) => !server.includes(p));
        if (gone.length) broken.push(`seed ${seed}: ${JSON.stringify(gone)} in ${JSON.stringify(server.replace(/--- Conflict[^\n]*/g, "---"))}`);
      }
      expect(broken.length, broken.slice(0, 4).join("\n")).toBe(0);
    }, 120_000);

  it("a space or Enter typed just before a merge stays, and the next word is not glued on", () => {
    const at = new Date("2026-12-07T10:00:00Z");
    for (const tail of [" ", "\n", "\n\n"]) {
      const mine = `left${tail}`;
      const out = mergeCopies("left", "left and theirs", mine, at);
      const caret = moveCaret(mine, out, mine.length);
      expect(`${out.slice(0, caret)}right${out.slice(caret)}`).toContain(`left${tail}right`);
      expect(`${out.slice(0, caret)}right${out.slice(caret)}`).toContain("left and theirs");
    }
    // whitespace at the end of the part with the cursor, above a marker too
    const two = mergeCopies("", "one", "two", at);
    const spaced = two.replace("one", "one ");
    expect(mergeCopies(two, `${two} more`, spaced, at).endsWith("\none ")).toBe(true);
  });
});

describe("a conflict copy tidied differently in two windows", () => {
  const at = new Date("2026-12-07T10:00:00Z");
  const both = () => mergeCopies("", "the first", "the second", at);

  it("keeps what either window still has, and never leaves nothing", () => {
    for (const [theirs, mine] of [
      ["the first", "the second"],
      ["the second", "the first"],
      ["the first, mended", "the second"],
      ["the first", "the second, mended"],
    ] as const) {
      const out = mergeCopies(both(), theirs, mine, at);
      expect(out, `${theirs} / ${mine}`).toContain(theirs);
      expect(out, `${theirs} / ${mine}`).toContain(mine);
    }
    expect(mergeCopies(both(), "the first", "the first", at)).toBe("the first");
    expect(mergeLines("a\nb", "a", "b")).toBe("");
  });
});

describe("what one side did and is not to be seen", () => {
  const at = new Date("2026-12-07T10:00:00Z");
  it("is named: a shortening held by the longer text, and a clearing undone", () => {
    expect(mergeFree("Pay 100 000 to Dee now", "Pay 100 000 to Dee", "Pay 100 000", at)).toEqual({ text: "Pay 100 000 to Dee", undone: "longer" });
    expect(mergeFree("x", "x and more", "", at)).toEqual({ text: "x and more", undone: "kept" });
    expect(mergeFree("x", "", "x and more", at)).toEqual({ text: "x and more", undone: "kept" });
    expect(mergeFree("x", "x a", "x b", at).undone).toBeUndefined();
    expect(mergeFree(mergeCopies("", "x a", "x b", at), mergeCopies("", "x a", "x b", at), "x a", at).undone).toBeUndefined();
  });
});
