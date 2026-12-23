// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterAll, describe, expect, it } from "vitest";
import { guardMarkdown } from "./noteGuard";
import { noteExtensions } from "./noteMarkdown";
import { captionShown, cleanCaption, joinAlt, pictureMarkdown, splitAlt, withCaption } from "./pictureText";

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
  it("keeps the words of a caption or file name as typed, never as a kept block", () => {
    const words = ["a*b*c", "2*3", "run `make` now", "`one", "C:\\temp\\new", "end\\", "Q&amp;A here", "a & b", "&#35; one", "<b>bold</b> plan", "a < b > c", "a_b_ _c", "==marked== text", "++more++ x", "~~gone~~ $x$", "# not a heading", '"quoted" one', "[[not a link", "[x] a](y)"];
    for (const typed of words) {
      const caption = cleanCaption(typed);
      const { title } = withCaption(caption, {});
      for (const src of [pictureMarkdown(caption, URL), `| a |\n| --- |\n| ${pictureMarkdown(caption, URL).replace(/\|/g, "\\|")} |`]) {
        expect(guardMarkdown(src), typed).toBe(src);
        expect(rt(src), typed).toBe(src);
        expect(pictures()[0]!.alt, typed).toBe(caption);
      }
      // as the Caption tool stores it, then read again
      ed.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "image", attrs: { src: URL, alt: caption, title, width: 300 } }] }] });
      const written = md();
      expect(guardMarkdown(written), written).toBe(written);
      expect(rt(written), typed).toBe(written);
      expect(pictures(), typed).toEqual([{ alt: caption, width: 300 }]);
    }
  });
  it("leaves a number that is no width in the words", () => {
    for (const src of [`![Q3|2024](${URL})`, `![Page|12](${URL})`]) {
      expect(rt(src)).toBe(src);
      expect(pictures()[0]!.width).toBeNull();
    }
    expect(splitAlt("a|2000").width).toBe(2000);
  });
  it("keeps captions free of what would break the picture", () => {
    expect(cleanCaption(" a [b] | c |\n 300 ")).toBe("a [b] | c / 300");
    expect(splitAlt("a|120")).toEqual({ alt: "a", width: 120 });
    expect(joinAlt("a", null)).toBe("a");
  });
});

describe("a title or caption that looks like something else", () => {
  it("opens: a number or yes/no in a title, a number as the address", () => {
    for (const src of ["2024", "400", "3.5", "-1", "true", "false"].map((v) => `![${v}](${URL} "${v}")`).concat("![a](2024)")) {
      expect(rt(src), src).toBe(src);
      expect(pictures()).toHaveLength(1);
    }
  });
  it("stays a picture with $ or comment signs in the caption, beside others in the line", () => {
    for (const caption of ["100$", "$", "a$b", "$x", "1$ 2$", "-->", "<!--", "a-->b", "x <!--", "<!-->", "100$ <!-- &#36;"]) {
      const attrs = { src: URL, alt: caption, title: withCaption(caption, {}).title, width: 300 };
      const image = { type: "image", attrs };
      ed.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [image, { type: "text", text: " b $y --> <!-- z" }] }, { type: "paragraph", content: [image] }, { type: "paragraph", content: [{ type: "text", text: "end --> $" }] }] }, false);
      const written = md();
      expect(guardMarkdown(written), caption).toBe(written);
      expect(rt(written), caption).toBe(written);
      expect(pictures().map((p) => p.alt), caption).toEqual([caption, caption]);
    }
  });
  it("leaves what other programs wrote with these signs as readable as before", () => {
    for (const src of [`![100$](${URL})`, `![<!--](${URL})`, `![Cost $5](${URL})`]) {
      expect(guardMarkdown(src), src).toBe(src);
    }
  });
});
