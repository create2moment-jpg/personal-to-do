// @vitest-environment jsdom
// Minutes (B-126): what is copied for an e-mail, and where an accepted summary line goes.
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { addSummaryLine, emailHtml, plainText } from "./minutes";
import { noteExtensions } from "./noteMarkdown";

const editors: Editor[] = [];
const open = (content: string) => {
  const e = new Editor({ extensions: noteExtensions(), content });
  editors.push(e);
  return e;
};
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

const TEXT = "# Minutes: Release\n\nDate: today\n\n## Decisions\n\n- Keep SQLite, budget 2 \\* 3 and main\\_branch\n\n## Open points\n\n- ask Sam\n  - about hosting\n";

describe("copying", () => {
  it("as plain text keeps the words and the lists, without Markdown signs", () => {
    expect(plainText(open(TEXT).state.doc)).toBe("Minutes: Release\n\nDate: today\n\nDecisions\n\n- Keep SQLite, budget 2 * 3 and main_branch\n\nOpen points\n\n- ask Sam\n  - about hosting\n");
  });
  it("with formatting has no paragraph inside a list item", () => {
    const html = emailHtml(open(TEXT).getHTML());
    expect(html).toContain("<h2>Decisions</h2>");
    expect(html).toContain("<li>Keep SQLite, budget 2 * 3 and main_branch</li>");
  });
});

describe("an accepted summary line", () => {
  it("goes under Summary before the other parts, as text and in order", () => {
    const e = open(TEXT);
    addSummaryLine(e, "We keep **SQLite**.");
    addSummaryLine(e, "Sam is asked.");
    expect(plainText(e.state.doc)).toContain("Date: today\n\nSummary\n\n- We keep **SQLite**.\n- Sam is asked.\n\nDecisions");
  });
});
