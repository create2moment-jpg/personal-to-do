import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeCopies, mergeLines } from "./fieldMerge";
import { FieldSaver } from "./fieldSaver";

const at = new Date("2026-12-07T10:00:00Z");
const random = (seed: number) => {
  let s = seed + 1;
  return (n: number) => (s = (s * 48271) % 2147483647) % n;
};
const words = (t: string) => t.split("\n").map((l) => l.trim()).filter(Boolean);
const times = (t: string, line: string) => words(t).filter((l) => l === line).length;
const copies = (t: string) => t.split("Conflict copy").length - 1;

/** `base` with lines removed, reworded and added. */
function edited(base: string[], pick: (n: number) => number, who: string): string {
  const out = [...base];
  for (let i = pick(5); i > 0; i--) {
    const what = pick(5);
    const k = out.length ? pick(out.length) : 0;
    if (what === 0) out.splice(k, 1);
    else if (what === 1 && out.length) out[k] = `${out[k]} ${who}`;
    else if (what === 2) out.splice(k, 0, `both ${pick(3)}`); // the other side may write the same
    else if (what === 3) out.splice(k, 0, "");
    else out.splice(pick(out.length + 1), 0, `${who} ${pick(1000)}`);
  }
  return out.join("\n");
}

describe("mergeLines", () => {
  it("keeps what both added, lets go what one removed and keeps both wordings", () => {
    expect(mergeLines("a\nb\nc", "a\nc\nfrom there", "a\nb\nc\nfrom here")).toBe("a\nc\nfrom there\nfrom here");
    expect(mergeLines("a\nb", "a\nb there", "a\nb here")).toBe("a\nb there\nb here");
    expect(mergeLines("a", "a\nsame", "a\nsame")).toBe("a\nsame");
    expect(mergeLines("", "one", "two\n")).toBe("two\none\n");
  });

  it("leaves the empty line the caret is on at the end", () => {
    expect(mergeLines("a", "a\nc", "a\n")).toBe("a\nc\n");
    expect(mergeLines("a", "c\na", "a\nty")).toBe("c\na\nty");
  });

  it("random boxes, 5,000 times", () => {
    for (let seed = 0; seed < 5000; seed++) {
      const pick = random(seed);
      const base = Array.from({ length: pick(6) }, (_, i) => (pick(8) ? `line ${i}` : `both ${pick(3)}`));
      const [b, theirs, mine] = [base.join("\n"), edited(base, pick, "there"), edited(base, pick, "here")];
      const out = mergeLines(b, theirs, mine);
      const why = `seed ${seed}: ${JSON.stringify([b, theirs, mine, out])}`;
      for (const line of new Set([...words(b), ...words(theirs), ...words(mine), ...words(out)])) {
        const [was, there, here, got] = [times(b, line), times(theirs, line), times(mine, line), times(out, line)];
        // the side that changed it says how often it is there; when both did, the larger number
        expect(got, why).toBe(here === was ? there : there === was ? here : Math.max(here, there));
      }
      expect(out.includes("Conflict"), why).toBe(false);
      // merged again with what is merged: nothing moves
      expect(mergeLines(theirs, theirs, out), why).toBe(out);
      expect(mergeLines(b, out, out), why).toBe(out);
    }
  });
});

describe("mergeCopies", () => {
  const second = (theirs: string, mine: string) => mergeCopies("", theirs, mine, at);

  it("adds nothing that is already held, and never nests", () => {
    const both = second("x a", "x b");
    expect(copies(both)).toBe(1);
    expect(second(both, "x a")).toBe(both);
    expect(second(both, "x b")).toBe(both);
    expect(second(both, both)).toBe(both);
    expect(second("x a", both)).toBe(both);
    expect(second("one\ntwo\nthree", "two")).toBe("one\ntwo\nthree");
    expect(second("ship it today", "ship it")).toBe("ship it today");
    expect(copies(second("do not ship", "ship"))).toBe(1); // not held as a whole: the copy stays
    expect(copies(second(both, "x c"))).toBe(2);
  });

  it("a part one side reworded and the other left alone is replaced, not repeated", () => {
    const both = second("x a", "x b");
    const out = mergeCopies("x a", both, "x a more", at);
    expect(words(out).filter((l) => l.startsWith("x "))).toEqual(["x b", "x a more"]);
  });

  it("random texts, 5,000 times: every word stays or was taken out by its side, and merging again adds nothing", () => {
    for (let seed = 0; seed < 5000; seed++) {
      const pick = random(seed);
      const text = (who: string, base: string) => {
        let t = base;
        for (let i = 1 + pick(3); i > 0; i--) {
          const what = pick(6);
          if (what === 0) t = `${t} ${who}${pick(50)}`.trim();
          else if (what === 1) t = `${t}\n${who}${pick(50)}`.trim();
          else if (what === 2) t = second(t, `${who}${pick(50)}`);
          else if (what === 3) t = second(t, t.split("\n")[0] ?? "");
          else if (what === 4 && !t.split("\n").at(-1)!.startsWith("--- ")) t = t.replace(/ [^ \n]+$/, "");
          else t = `${who}${pick(50)} ${t}`.trim();
        }
        return t;
      };
      const base = seed % 3 ? text("b", "start") : "";
      const [theirs, mine] = [text("t", base), text("m", base)];
      const out = mergeCopies(base, theirs, mine, at);
      const why = `seed ${seed}: ${JSON.stringify([base, theirs, mine, out])}`;
      const tokens = (t: string) => new Set(t.split("\n").filter((l) => !l.startsWith("--- ")).join(" ").split(/\s+/).filter(Boolean));
      const [was, got] = [tokens(base), tokens(out)];
      for (const word of [...tokens(theirs), ...tokens(mine)]) if (!was.has(word)) expect(got.has(word), `${word} ${why}`).toBe(true);
      expect(/--- Conflict copy[^\n]*\n\s*--- Conflict/.test(out), why).toBe(false);
      expect(out.length, why).toBeLessThanOrEqual(theirs.length + mine.length + 200);
      expect(mergeCopies(base, out, mine, at), why).toBe(out);
      expect(mergeCopies(base, out, out, at), why).toBe(out);
    }
  });
});

describe("two windows typing, slow answers", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function walk(seed: number, lines: boolean) {
    const pick = random(seed);
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let server = "";
    const window = () =>
      new FieldSaver(
        {
          key: "k",
          lines,
          keepBoth: true,
          send: async (v, base) => {
            await wait(pick(900));
            if (base !== server) throw Object.assign(new Error("changed"), { status: 409 });
            server = v;
            await wait(pick(900));
          },
          fetchServer: async () => (await wait(pick(600)), server),
          onValue: () => undefined,
          notify: () => undefined,
        },
        "",
      );
    const both = [window(), window()];
    const typed: string[] = [];
    let longest = 0;
    for (let i = 0; i < 24; i++) {
      const w = both[pick(2)]!;
      if (pick(3) === 0) w.adopt(server);
      const word = `w${String(i).padStart(2, "0")}`;
      typed.push(word);
      w.change(w.value ? `${w.value}${lines ? "\n" : " "}${word}` : word);
      await vi.advanceTimersByTimeAsync(pick(2500));
      longest = Math.max(longest, server.length);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    for (const w of both) w.close();
    return { server, typed, longest, dirty: both.map((w) => w.dirty) };
  }

  for (const lines of [true, false])
    it(`${lines ? "lines" : "free text"}: every word stays and nothing grows by itself, 1,000 walks`, async () => {
      for (let seed = 0; seed < 1000; seed++) {
        const { server, typed, dirty } = await walk(seed, lines);
        const why = `seed ${seed}: ${server}`;
        expect(dirty, why).toEqual([false, false]);
        for (const word of typed) expect(server, `${word} ${why}`).toContain(word);
        // lines: each once. Free text: a second text only for something new that was written, never a doubling
        if (lines) expect(words(server).sort(), why).toEqual(typed);
        else expect(copies(server), why).toBeLessThan(typed.length / 2);
      }
    }, 120_000);

  it("windows that only answer each other settle after one exchange", async () => {
    let server = "start";
    const window = () =>
      new FieldSaver(
        {
          key: "k",
          keepBoth: true,
          send: async (v, base) => {
            if (base !== server) throw Object.assign(new Error("changed"), { status: 409 });
            server = v;
          },
          fetchServer: async () => server,
          onValue: () => undefined,
          notify: () => undefined,
        },
        "start",
      );
    const [a, b] = [window(), window()];
    a.change("start, from a");
    b.change("start, from b");
    await a.flush();
    await b.flush();
    const once = server;
    expect(copies(once)).toBe(1);
    for (let i = 0; i < 10; i++)
      for (const w of [a, b]) {
        w.change(w.value); // nothing new, sent again
        await w.flush();
      }
    expect(server).toBe(once);
  });
});
