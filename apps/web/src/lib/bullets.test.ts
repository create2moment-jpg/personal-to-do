import { describe, expect, it } from "vitest";
import { appendBullet, bulletLine, removeLastLine, continueList, hasPlainText, parseBullets, toggleBullet } from "./bullets";

describe("bullets", () => {
  const d = "Context here\n- one\n* two\n• three\n- [ ] todo\n- [x] done\n- \nplain";
  it("parses bullets and checkboxes, skipping an empty bullet and plain lines", () => {
    expect(parseBullets(d)).toEqual([
      { line: 1, text: "one", checked: null },
      { line: 2, text: "two", checked: null },
      { line: 3, text: "three", checked: null },
      { line: 4, text: "todo", checked: false },
      { line: 5, text: "done", checked: true },
    ]);
  });
  it("tells plain text from bullets", () => {
    expect(hasPlainText(d)).toBe(true);
    expect(hasPlainText("- a\n- b\n")).toBe(false);
    expect(hasPlainText("")).toBe(false);
  });
  it("toggles one checkbox and leaves everything else byte for byte", () => {
    const t = toggleBullet(d, 4);
    expect(t).toBe(d.replace("- [ ] todo", "- [x] todo"));
    expect(toggleBullet(t, 4)).toBe(d);
    expect(toggleBullet(d, 1)).toBe(d); // a plain bullet has no box
    expect(toggleBullet(d, 99)).toBe(d);
    const crlf = "a\r\n- [ ] x\r\nb";
    expect(toggleBullet(crlf, 1)).toBe("a\r\n- [x] x\r\nb");
  });
  it("appends with the existing line ending", () => {
    expect(appendBullet("", "hi")).toBe("- hi");
    expect(appendBullet("note", "hi")).toBe("note\n- hi");
    expect(appendBullet("note\n", "hi", true)).toBe("note\n- [ ] hi");
    expect(appendBullet("a\r\nb", " x  y ")).toBe("a\r\nb\r\n- x y");
    expect(appendBullet("a", "   ")).toBe("a");
  });
  it("continues a list on Enter and ends it on an empty bullet", () => {
    expect(continueList("- one", 5)).toEqual({ value: "- one\n- ", caret: 8 });
    expect(continueList("- [x] one", 9)).toEqual({ value: "- [x] one\n- [ ] ", caret: 16 });
    expect(continueList("- one\n- ", 8)).toEqual({ value: "- one\n", caret: 6 });
    expect(continueList("plain", 5)).toBeNull();
  });
  it("removes an added line only while it is still the last one", () => {
    const added = appendBullet("note\n- a", "new");
    expect(removeLastLine(added, bulletLine("new"))).toBe("note\n- a");
    expect(removeLastLine(appendBullet("", "only"), bulletLine("only"))).toBe("");
    expect(removeLastLine(`${added}\nmore`, bulletLine("new"))).toBeNull();
  });
});
