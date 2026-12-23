// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterAll, describe, expect, it } from "vitest";
import { guardMarkdown } from "./noteGuard";
import { noteExtensions } from "./noteMarkdown";
import { captionShown, cleanCaption, joinAlt, splitAlt, withCaption } from "./pictureText";

const ed = new Editor({ extensions: noteExtensions(), content: "" });
afterAll(() => ed.destroy());
const md = () => (ed.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
const rt = (src: string) => (ed.commands.setContent(guardMarkdown(src), false), md());
const pictures = () => {
  const out: { alt: unknown; width: unknown }[] = [];
  ed.state.doc.descendants((n) => void (n.type.name === "image" && out.push({ alt: n.attrs.alt, width: n.attrs.width })));
  return out;
};
const URL = `/api/notes/files/${"a".repeat(64)}.png`;

describe("a picture's width and caption in a note", () => {
  it("reads and writes the width after the caption", () => {
    for (const src of [`![Plan|400](${URL})`, `![|320](${URL})`, `![Plan](${URL})`, `![](${URL} "a title")`, `![a|b|200](${URL})`, `![400](${URL})`, `![x|0400](${URL})`, `![x|400x300](${URL})`]) {
      expect(rt(src)).toBe(src);
    }
    rt(`![Plan|400](${URL})`);
    expect(pictures()).toEqual([{ alt: "Plan", width: 400 }]);
    expect(ed.getHTML()).toContain('width="400"');
  });
  it("keeps it in a table, a list and an aligned line", () => {
    for (const src of [`| a | b |\n| --- | --- |\n| ![x\\|200](${URL}) | two |`, `- ![x|200](${URL})`, `<span style="display: block; text-align: center">![x|200](${URL})</span>`, `<span style="display: block; text-align: right">![](${URL})</span>`]) {
      expect(rt(src)).toBe(src);
    }
    rt(`<span style="display: block; text-align: center">![x|200](${URL})</span>`);
    expect(ed.state.doc.firstChild!.attrs.textAlign).toBe("center");
  });
  it("does not show a bare file name as a caption, but does show one that was typed", () => {
    for (const name of ["shot", "IMG_2031", "my-diagram-v2", "Screenshot 2026-12-23 at 14.05", "a plan.png", ""]) expect(captionShown(name, null)).toBe(false);
    expect(captionShown("Sales by month", null)).toBe(true);
    expect(withCaption("The plan", {})).toEqual({ alt: "The plan", title: null });
    expect(withCaption("Plan", { alt: "shot" })).toEqual({ alt: "Plan", title: "Plan" });
    expect(withCaption("Two words", { alt: "Plan", title: "Plan" })).toEqual({ alt: "Two words", title: null });
    expect(withCaption("Plan", { alt: "x", title: "their own" })).toEqual({ alt: "Plan", title: "their own" });
    expect(captionShown("Plan", "Plan")).toBe(true);
  });
  it("keeps captions free of what would break the picture", () => {
    expect(cleanCaption(" a [b] | 300\n c ")).toBe("a b / 300 c");
    expect(splitAlt("a|12")).toEqual({ alt: "a", width: 12 });
    expect(joinAlt("a", null)).toBe("a");
  });
});
