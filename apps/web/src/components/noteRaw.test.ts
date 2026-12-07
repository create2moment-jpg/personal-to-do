// @vitest-environment jsdom
// Raw blocks: a place to type before/after them, Backspace/Delete select first, a rendered preview with Edit source and
// Convert, hard breaks kept as written.
import { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { guardMarkdown } from "../lib/noteGuard";
import { noteExtensions } from "../lib/noteMarkdown";
import { RAW_CHANGE_EVENT, type RawChangeDetail } from "./noteRawMarkdown";
import { renderRawHtml } from "./noteRawPreview";

const editors: Editor[] = [];
afterEach(() => {
  editors.splice(0).forEach((e) => e.destroy());
  document.body.replaceChildren();
});
const open = (text: string) => {
  const e = new Editor({ element: document.body.appendChild(document.createElement("div")), extensions: noteExtensions(), content: guardMarkdown(text) });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
const names = (e: Editor) => e.state.doc.children.map((n) => n.type.name);
const press = (e: Editor, key: string) => {
  const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  const handled = e.view.someProp("handleKeyDown", (f) => f(e.view, ev));
  return !!handled;
};
const TABLE = "| a | b |\n|---|---|\n| 1 | 2 | three |"; // one cell too many: kept as a raw block

describe("a place to type beside a raw block", () => {
  it("a note that is only a raw block has an empty paragraph before and after it", () => {
    const e = open(TABLE);
    expect(names(e)).toEqual(["paragraph", "rawMarkdown", "paragraph"]);
    expect(md(e).trimEnd()).toBe(TABLE); // the empty paragraphs are not written out
  });

  it("typing at the start and the end lands in those paragraphs and the block is unchanged", () => {
    const e = open(TABLE);
    e.commands.setTextSelection(1);
    e.commands.insertContent("Start ");
    e.commands.focus("end");
    e.commands.insertContent("End");
    expect(md(e).trimEnd()).toBe(`Start \n\n${TABLE}\n\nEnd`);
    expect(guardMarkdown(md(e)).includes("ppos-raw")).toBe(true);
  });

  it("a raw HTML block at the start gets one too", () => {
    const e = open("<div>box</div>\n\nafter");
    expect(names(e)[0]).toBe("paragraph");
  });

  it("the block's DOM carries its source, so the browser's change reports can be read back", () => {
    const e = open(TABLE);
    expect(e.view.dom.querySelector(".raw-md")?.getAttribute("data-raw-md")).toBe(TABLE);
  });
});

describe("Backspace and Delete next to a raw block", () => {
  const SRC = `Intro.\n\n${TABLE}\n\nOutro.`;
  const outroStart = (e: Editor) => {
    let at = -1;
    e.state.doc.descendants((n, pos) => {
      if (n.isText && n.text === "Outro.") at = pos;
    });
    return at;
  };

  it("Backspace at the start of the next paragraph selects the block (visibly) and does not delete it", () => {
    const e = open(SRC);
    e.commands.setTextSelection(outroStart(e));
    expect(press(e, "Backspace")).toBe(true);
    expect(e.state.selection).toBeInstanceOf(NodeSelection);
    expect((e.state.selection as NodeSelection).node.type.name).toBe("rawMarkdown");
    expect(names(e)).toContain("rawMarkdown");
    expect(e.view.dom.querySelector(".raw-md.ProseMirror-selectednode")).not.toBeNull();
  });

  it("a second press deletes it, after the page was asked to keep a version", () => {
    const e = open(SRC);
    const seen: string[] = [];
    e.view.dom.addEventListener(RAW_CHANGE_EVENT, (ev) => {
      const d = (ev as CustomEvent<RawChangeDetail>).detail;
      d.handled = true;
      seen.push(`${d.reason}:${names(e).includes("rawMarkdown")}`); // the block is still there when the page is asked
      setTimeout(d.proceed, 0);
    });
    e.commands.setTextSelection(outroStart(e));
    press(e, "Backspace");
    press(e, "Backspace");
    expect(seen).toEqual(["before raw delete:true"]);
    expect(names(e)).toContain("rawMarkdown"); // not yet: waiting for the version
    return new Promise<void>((done) =>
      setTimeout(() => {
        expect(names(e)).not.toContain("rawMarkdown");
        expect(md(e)).toContain("Outro.");
        done();
      }, 10),
    );
  });

  it("without a page listening the second press deletes at once; the first never does", () => {
    const e = open(SRC);
    e.commands.setTextSelection(outroStart(e));
    press(e, "Backspace");
    expect(names(e)).toContain("rawMarkdown");
    press(e, "Delete");
    expect(names(e)).not.toContain("rawMarkdown");
  });

  it("Delete at the end of the paragraph before the block selects it too", () => {
    const e = open(SRC);
    e.commands.setTextSelection(1 + "Intro.".length);
    expect(press(e, "Delete")).toBe(true);
    expect(e.state.selection).toBeInstanceOf(NodeSelection);
    expect(names(e)).toContain("rawMarkdown");
  });

  it("an empty paragraph after a block does not take the block with it", () => {
    const e = open(TABLE);
    e.commands.focus("end");
    press(e, "Backspace");
    expect(e.state.selection).toBeInstanceOf(NodeSelection);
    expect(md(e).trimEnd()).toBe(TABLE);
  });

  it("typing while the block is selected does nothing; Enter moves on to the next paragraph", () => {
    const e = open(SRC);
    e.commands.setTextSelection(outroStart(e));
    press(e, "Backspace");
    expect(press(e, "x")).toBe(true);
    expect(e.view.someProp("handleTextInput", (f) => f(e.view, 0, 0, "x", () => null as never))).toBe(true);
    expect(md(e)).toContain("three");
    press(e, "Enter");
    expect(e.state.selection).toBeInstanceOf(TextSelection);
  });
});

describe("the preview, Edit source and Convert", () => {
  const fixture = "| a | b |\n|---|---|\n| 1 | 2 | three |\n\n- [x] done ==marked==\n- [ ] open\n\nNote[^1] and <script>window.__x = 1</script> <img src=x onerror=\"window.__x = 2\">";

  it("shows the Markdown rendered: tables and task lists, nothing executable", () => {
    const e = open(fixture);
    const html = renderRawHtml(e, fixture);
    expect(html).toContain("<table");
    expect(html).toContain("☑");
    expect(html).toContain("☐");
    expect(html).toContain("<sup>1</sup>");
    expect(html).not.toMatch(/<script|onerror/i);
  });

  it("has the header 'Kept exactly as written' with Edit source and Convert, and the source field is hidden until asked", () => {
    const e = open(TABLE);
    const dom = e.view.dom;
    expect(dom.querySelector(".raw-md-label")?.textContent).toBe("Kept exactly as written");
    const ta = dom.querySelector<HTMLTextAreaElement>(".raw-md textarea")!;
    expect(ta.hidden).toBe(true);
    expect(dom.querySelector(".raw-md-preview table")).not.toBeNull();
    const [edit, convert] = [...dom.querySelectorAll<HTMLButtonElement>(".raw-md-btn")];
    expect(edit!.textContent).toBe("Edit source");
    expect(convert!.textContent).toBe("Convert to rich text");
    edit!.click();
    expect(ta.hidden).toBe(false);
    ta.value = `${TABLE} four`;
    ta.dispatchEvent(new Event("input"));
    expect(md(e).trimEnd()).toBe(`${TABLE} four`); // saved byte for byte
    edit!.click();
    expect(ta.hidden).toBe(true);
    expect(dom.querySelector(".raw-md")?.getAttribute("data-raw-md")).toBe(`${TABLE} four`);
  });

  it("Convert shows what would change, keeps a version first, then makes ordinary nodes", () => {
    const e = open(TABLE);
    const reasons: string[] = [];
    e.view.dom.addEventListener(RAW_CHANGE_EVENT, (ev) => {
      const d = (ev as CustomEvent<RawChangeDetail>).detail;
      d.handled = true;
      reasons.push(d.reason);
      d.proceed();
    });
    e.view.dom.querySelectorAll<HTMLButtonElement>(".raw-md-btn")[1]!.click();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Convert to rich text?");
    expect(dialog.querySelector(".diff-add")).not.toBeNull(); // the extra cell is dropped from the table: shown before it happens
    expect(names(e)).toContain("rawMarkdown");
    [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Convert")!.click();
    expect(reasons).toEqual(["before raw convert"]);
    expect(names(e)).not.toContain("rawMarkdown");
    expect(names(e)).toContain("table");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("Cancel changes nothing", () => {
    const e = open(TABLE);
    e.view.dom.querySelectorAll<HTMLButtonElement>(".raw-md-btn")[1]!.click();
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
    expect(names(e)).toContain("rawMarkdown");
  });
});

describe("hard breaks are written as they were read", () => {
  const same = (src: string) => expect(md(open(src)).trimEnd()).toBe(src);
  it("two spaces, a backslash and <br> stay exactly as written", () => {
    same("Line A  \nLine B");
    same("Line A\\\nLine B");
    same("Line A<br>Line B");
    same("Line A <br/>Line B");
  });
  it("a plain newline stays a plain newline, and a break typed with Shift+Enter is a plain newline", () => {
    same("Line A\nLine B");
    const e = open("");
    e.commands.insertContent([{ type: "text", text: "A" }, { type: "hardBreak" }, { type: "text", text: "B" }]);
    expect(md(e).trimEnd()).toBe("A\nB");
  });
  it("is not raw: the line stays editable", () => {
    expect(names(open("Line A  \nLine B"))).toEqual(["paragraph"]);
  });
});

describe("copying as plain text", () => {
  it("includes the text of raw blocks", () => {
    const e = open(`Intro.\n\n${TABLE}\n\nOutro.`);
    const text = e.getText({ blockSeparator: "\n" });
    expect(text).toContain("Intro.");
    expect(text).toContain("| 1 | 2 | three |");
    expect(text).toContain("Outro.");
  });
});
