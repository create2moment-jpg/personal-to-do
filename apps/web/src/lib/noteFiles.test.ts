import { describe, expect, it } from "vitest";
import { fileMarkdown, filesIn, saveName } from "./noteFiles";

const address = (ext: string) => `/api/notes/files/${"a".repeat(64)}.${ext}`;

describe("files kept with a note", () => {
  it("reads back what it writes, and leaves pictures out", () => {
    const name = "Q3 [final] (1) *draft*_v2.pdf";
    const text = `words ${fileMarkdown(name, address("pdf"), 2_400_000)} ![a picture](${address("png")}) [typed [by] hand](${address("zip")})`;
    expect(filesIn(text)).toEqual([
      { href: address("pdf"), label: name, size: "2.4 MB" },
      { href: address("zip"), label: "typed [by] hand", size: "" },
    ]);
  });

  it("gives a saved copy the file's ending when the words lost it", () => {
    expect(saveName("Q3 report", "pdf")).toBe("Q3 report.pdf");
    expect(saveName("a/b:c.pdf", "pdf")).toBe("a_b_c.pdf");
    expect(saveName("x", "bin")).toBe("x");
  });
});
