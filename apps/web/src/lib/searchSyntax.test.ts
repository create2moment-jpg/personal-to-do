import { describe, expect, it } from "vitest";
import { onlyLeftOut } from "./searchSyntax";

describe("onlyLeftOut", () => {
  it("is true only when every word is one to leave out", () => {
    for (const q of ["-draft", ' -"two words" ', "-a -b", "- -x"]) expect(onlyLeftOut(q), q).toBe(true);
    for (const q of ["", "-", '"', '-""', "a -b", '"a" -b', "follow-up", "a - b"]) expect(onlyLeftOut(q), q).toBe(false);
  });
});
