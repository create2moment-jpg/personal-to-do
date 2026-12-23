import { describe, expect, it } from "vitest";
import { onlyLeftOut, suggestions } from "./searchSyntax";

describe("onlyLeftOut", () => {
  it("is true only when every word is one to leave out", () => {
    for (const q of ["-draft", ' -"two words" ', "-a -b", "- -x"]) expect(onlyLeftOut(q), q).toBe(true);
    for (const q of ["", "-", '"', '-""', "a -b", '"a" -b', "follow-up", "a - b", "tag:x", "in:notes -a"]) expect(onlyLeftOut(q), q).toBe(false);
  });
});

describe("suggestions", () => {
  const words = { tags: ["work", "workshop", "home"], people: ["Priya Shah"], places: ["Apollo"] };
  const taken = (q: string) => suggestions(q, words).map((s) => s.text);

  it("completes operators and known values, and keeps what is before", () => {
    expect(taken("plan ta")).toEqual(["plan tag:"]);
    expect(taken("plan -tag:wor")).toEqual(["plan -tag:work ", "plan -tag:workshop "]);
    expect(taken("person:pri")).toEqual(['person:"Priya Shah" ']);
    expect(taken('person:"Priya S')).toEqual(['person:"Priya Shah" ']);
    expect(taken("in:apo")).toEqual(["in:Apollo "]);
    for (const q of ["", "tag:work", "a ", "p", "zebra", "note:x", '"in']) expect(taken(q), q).toEqual([]);
  });
});
