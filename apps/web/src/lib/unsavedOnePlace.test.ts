// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { askBeforeLosing } from "./unsaved";

const asks = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? sources(join(dir, f.name)) : /(?<!\.test)\.tsx?$/.test(f.name) ? [join(dir, f.name)] : []));

describe("what only this page holds", () => {
  it("is asked about by one listener: nothing else in the app has its own", () => {
    const own = sources(join(__dirname, "..")).filter((f) => /beforeunload["'`]\s*,|onbeforeunload\s*=/.test(readFileSync(f, "utf8")));
    expect(own.map((f) => f.split("/").pop())).toEqual(["unsaved.ts"]);
  });
  it("asks while anything is held, each on its own, and runs every check", () => {
    let ran = 0;
    const check = () => (ran++, false);
    const first = askBeforeLosing(check);
    const second = askBeforeLosing(check);
    expect(asks()).toBe(false);
    const held = askBeforeLosing(() => true);
    ran = 0;
    expect(asks()).toBe(true);
    expect(ran).toBe(2);
    held();
    first();
    ran = 0;
    expect([asks(), ran]).toEqual([false, 1]);
    second();
  });
  it("asks when a check cannot tell", () => {
    const off = askBeforeLosing(() => {
      throw new Error("?");
    });
    expect(asks()).toBe(true);
    off();
    expect(asks()).toBe(false);
  });
});
