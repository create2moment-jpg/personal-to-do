import { expect, it } from "vitest";
import { readable } from "../components/editor/selectionText";
import { sendable } from "./minutes";
import { filesIn } from "./noteFiles";
import { canon } from "./noteGuard";

const FILE = `/api/notes/files/${"a".repeat(64)}.xlsx`;

it("a name with brackets is read whole", () => {
  for (const name of [String.raw`Budget \[q3\].xlsx`, "Budget [q3].xlsx", String.raw`Budget \[q3.xlsx`, "a [b [c [d]]].xlsx"]) {
    expect(sendable(`See [${name}](${FILE} "2 KB") now`)).toBe(`See ${name} now`);
    expect(filesIn(`See [${name}](${FILE} "2 KB")`)).toEqual([{ href: FILE, label: name.replace(/\\/g, ""), size: "2 KB" }]);
  }
  expect(sendable("[a [1]](https://x.example) ![p [2]](/api/x.png) [n](#/notes/1)")).toBe("[a [1]](https://x.example) p [2] n");
  expect(sendable("[![p](/api/x.png)](https://x.example)")).toBe("[p](https://x.example)");
  expect(filesIn(`![p](${FILE}) \\[a](${FILE})`)).toEqual([]);
  expect(filesIn(`[a](${FILE} "v (2) KB")`)[0]!.size).toBe("v (2) KB");
});

const PIECES = [String.raw`\[INFO\] ok `, String.raw`\[1\] `, "[INFO] ok ", "[a](x ", "![a](x ", "[a](<b ", `[a](${FILE} "t `, "[[a ", "[[a|b ", "[[", "![[a ", "![", "![a ", "<", "](", "](a(b)", "[a](b("];
const took = (read: (t: string) => unknown, text: string) => {
  let best = Infinity;
  for (let i = 0; i < 3 && best > 1; i++) {
    const begun = performance.now();
    read(text);
    best = Math.min(best, performance.now() - begun);
  }
  return best;
};
it.each([
  ["a copy", sendable],
  ["files", filesIn],
  ["comparing blocks", canon],
  ["selected text", readable],
] as [string, (t: string) => unknown][])("%s: the time grows with the text", (_n, read) => {
  for (const p of PIECES) {
    const many = (n: number) => p.repeat(n / p.length);
    const [small, big] = [took(read, many(50_000)), took(read, many(200_000))];
    expect(big, `${p}: ${small} ms, then ${big} ms`).toBeLessThan(Math.max(150, 9 * small));
  }
  const nested = (n: number) => "[a".repeat(n / 4) + "]".repeat(n / 4) + "](x)";
  expect(took(read, nested(200_000))).toBeLessThan(Math.max(150, 9 * took(read, nested(50_000))));
});
