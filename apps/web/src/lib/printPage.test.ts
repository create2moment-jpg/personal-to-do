import { describe, expect, it } from "vitest";
import { noteAsText, notePageHtml } from "./printPage";

const BODY = "Intro with [[Sam]].\n\n## What I bring\n- A <b> line\n  - What it changed: \\# less noise\n\n## Agreed\n- [ ] Mentor Ana\n- [x] A course\n";

describe("the page of a dialogue as text and on paper", () => {
  it("copies as plain words", () => {
    expect(noteAsText(BODY)).toBe("Intro with Sam.\n\nWhat I bring\n- A <b> line\n  - What it changed: # less noise\n\nAgreed\n- ☐ Mentor Ana\n- ☒ A course");
  });
  it("prints headings and nested lists, nothing as markup of the note's", () => {
    const html = notePageHtml("T", BODY);
    expect(html).toContain("<h2>What I bring</h2><ul><li>A &lt;b&gt; line</li><ul><li>What it changed: # less noise</li></ul></ul>");
    expect(html).toContain("<li>☐ Mentor Ana</li>");
  });
});
