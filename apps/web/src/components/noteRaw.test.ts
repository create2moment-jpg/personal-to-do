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

  it("typing over a selected block never replaces it and never drops the text: it goes into a new paragraph after it", () => {
    const e = open(SRC);
    e.commands.setTextSelection(outroStart(e));
    press(e, "Backspace");
    expect(e.state.selection).toBeInstanceOf(NodeSelection);
    expect(press(e, "x")).toBe(true);
    expect(e.state.selection).toBeInstanceOf(TextSelection);
    e.commands.insertContent("yz"); // the cursor is after the typed letter, in the new paragraph
    expect(md(e)).toContain("three |\n\nxyz\n\n");
    expect(md(e)).toContain("| 1 | 2 | three |"); // the block is as it was
  });

  it("text input over a selected block (composition, mobile keyboards) takes the same way", () => {
    const e = open(TABLE);
    e.commands.focus("end");
    press(e, "Backspace");
    expect(e.view.someProp("handleTextInput", (f) => f(e.view, 0, 0, "héllo", () => null as never))).toBe(true);
    expect(md(e).trimEnd()).toBe(`${TABLE}\n\nhéllo`);
  });

  it("Escape moves on to the next paragraph", () => {
    const e = open(SRC);
    e.commands.setTextSelection(outroStart(e));
    press(e, "Backspace");
    press(e, "Escape");
    expect(e.state.selection).toBeInstanceOf(TextSelection);
  });

  it("Ctrl+End and Ctrl+Home go to the lines beside a note's first and last raw blocks, never select the block", () => {
    const e = open(TABLE);
    const key = (k: string) => e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key: k, ctrlKey: true, bubbles: true, cancelable: true })));
    e.commands.setTextSelection(1);
    expect(key("End")).toBe(true);
    expect(e.state.selection).toBeInstanceOf(TextSelection);
    expect(e.state.selection.from).toBe(e.state.doc.content.size - 1);
    expect(key("Home")).toBe(true);
    expect(e.state.selection.from).toBe(1);
  });

  it("a paragraph that starts with a space is a paragraph, not a block kept as written", () => {
    const e = open("Intro.\n\n B013 B014\n\n   three spaces\n\nOutro.");
    expect(names(e)).toEqual(["paragraph", "paragraph", "paragraph", "paragraph"]);
    expect(guardMarkdown(" B013").includes("ppos-raw")).toBe(false);
    expect(guardMarkdown("a\n\n    four spaces is code").includes("ppos-raw")).toBe(true); // that one is indented code: still kept as written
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
    expect(edit!.hasAttribute("aria-pressed")).toBe(false); // the label says the state: not also "pressed"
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
    [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Convert anyway")!.click(); // "three" is a cell the table cannot hold: the dialog says so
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

// ---- cycle 5: nothing removes a selected raw block without a version first

const chooseBlock = (e: Editor) => {
  let at = -1;
  e.state.doc.descendants((n, pos) => {
    if (n.type.name === "rawMarkdown" && at < 0) at = pos;
  });
  e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, at)));
  return at;
};
const listen = (e: Editor, delay = 0) => {
  const seen: string[] = [];
  e.view.dom.addEventListener(RAW_CHANGE_EVENT, (ev) => {
    const d = (ev as CustomEvent<RawChangeDetail>).detail;
    d.handled = true;
    seen.push(`${d.reason}:${names(e).includes("rawMarkdown")}`);
    setTimeout(d.proceed, delay);
  });
  return seen;
};
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const SRC5 = `Intro.\n\n${TABLE}\n\nOutro.`;

describe("a selected raw block is never replaced or removed in one gesture", () => {
  it("a paste goes to a new line after the block, which stays", () => {
    const e = open(SRC5);
    chooseBlock(e);
    (globalThis as { ClipboardEvent?: unknown }).ClipboardEvent ??= class extends Event {}; // jsdom has none; pasteText builds one
    e.view.pasteText("extra row text");
    expect(md(e)).toContain(TABLE);
    expect(md(e)).toContain("extra row text");
    expect(md(e).indexOf("extra row text")).toBeGreaterThan(md(e).indexOf("three"));
    expect(md(e)).toContain("Outro.");
  });

  it("a cut waits for the page to keep a version, then removes the block", async () => {
    const e = open(SRC5);
    const seen = listen(e, 5);
    chooseBlock(e);
    e.view.dispatch(e.state.tr.deleteSelection().setMeta("uiEvent", "cut")); // what the editor does after copying for a cut
    expect(names(e)).toContain("rawMarkdown"); // held back
    await wait(2);
    expect(seen).toEqual(["before raw delete:true"]);
    await wait(30);
    expect(names(e)).not.toContain("rawMarkdown");
    expect(md(e)).toContain("Outro.");
  });

  it("Escape leaves the block and Ctrl+Enter no longer turns it into a hard break", async () => {
    const e = open(SRC5);
    chooseBlock(e);
    expect(press(e, "Escape")).toBe(true); // leaves the block, nothing removed
    chooseBlock(e);
    const ev = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
    expect(e.view.someProp("handleKeyDown", (f) => f(e.view, ev))).toBe(true);
    expect(md(e)).toContain("three"); // Ctrl+Enter used to turn the block into a hard break
    expect(e.state.selection).toBeInstanceOf(TextSelection);
  });

  it("select-all and delete keeps a version first as well", async () => {
    const e = open(SRC5);
    const seen = listen(e);
    e.commands.selectAll();
    e.view.dispatch(e.state.tr.deleteSelection());
    await wait(30);
    expect(seen).toEqual(["before raw delete:true"]);
    expect(names(e)).not.toContain("rawMarkdown");
  });

  it("a change that happened while the version was being saved cancels the removal", async () => {
    const e = open(SRC5);
    listen(e, 20);
    chooseBlock(e);
    e.view.dispatch(e.state.tr.deleteSelection());
    e.commands.setTextSelection(2);
    e.view.dispatch(e.state.tr.insertText("x")); // the person typed on
    await wait(60);
    expect(names(e)).toContain("rawMarkdown");
  });

  it("editing the source (even down to nothing) is not a removal", () => {
    const e = open(SRC5);
    const seen = listen(e);
    const at = chooseBlock(e);
    e.view.dispatch(e.state.tr.setNodeMarkup(at, undefined, { raw: "" }));
    expect(seen).toEqual([]);
    expect(names(e)).toContain("rawMarkdown");
  });

  it("loading other text over the note and undo are not held back", () => {
    const e = open(SRC5);
    const seen = listen(e);
    e.commands.setContent("plain", false);
    expect(seen).toEqual([]);
    expect(names(e)).not.toContain("rawMarkdown");
  });

  it("undo brings a removed block back, and redo removes it again without asking twice", async () => {
    const e = open(SRC5);
    const seen = listen(e);
    chooseBlock(e);
    e.view.dispatch(e.state.tr.deleteSelection().setMeta("uiEvent", "cut"));
    await wait(20);
    expect(names(e)).not.toContain("rawMarkdown");
    e.commands.undo();
    expect(names(e)).toContain("rawMarkdown");
    e.commands.redo();
    expect(names(e)).not.toContain("rawMarkdown");
    await wait(20);
    expect(seen).toEqual(["before raw delete:true"]);
  });

  it("a quote or list command leaves a raw block alone", () => {
    const e = open(SRC5);
    chooseBlock(e);
    e.commands.toggleBlockquote();
    e.commands.toggleBulletList();
    expect(e.state.doc.children.map((n) => n.type.name)).toEqual(["paragraph", "rawMarkdown", "paragraph"]);
  });

  it("Enter gives a new line after the block (the source opens with F2); Shift+Enter and Escape too, between two raw blocks as well", () => {
    const two = `${TABLE}\n\n${TABLE.replace("three", "four")}`;
    const e = open(two);
    chooseBlock(e);
    const opened: string[] = [];
    e.view.dom.querySelector(".raw-md")!.addEventListener("ppos-raw-edit", () => opened.push("edit"));
    expect(press(e, "F2")).toBe(true);
    expect(opened).toEqual(["edit"]);
    expect(e.view.dom.querySelector<HTMLTextAreaElement>(".raw-md textarea")!.hidden).toBe(false);
    chooseBlock(e);
    opened.length = 0;
    expect(press(e, "Enter")).toBe(true);
    expect(opened).toEqual([]); // Enter does not open the source
    expect(e.state.selection).toBeInstanceOf(TextSelection);
    e.commands.insertContent("typed");
    expect(md(e)).toContain("three |\n\ntyped\n\n| a | b |"); // not in a table row
  });

  it("Shift+Enter gives an editable line between two raw blocks", () => {
    const e = open(`${TABLE}\n\n${TABLE.replace("three", "four")}`);
    chooseBlock(e);
    const shift = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true });
    e.view.someProp("handleKeyDown", (f) => f(e.view, shift));
    expect(names(e)).toEqual(["paragraph", "rawMarkdown", "paragraph", "rawMarkdown", "paragraph"]);
    expect(e.state.selection).toBeInstanceOf(TextSelection);
    e.commands.insertContent("between");
    expect(md(e)).toContain(`three |\n\nbetween\n\n| a | b |`);
  });

  it("double-clicking the preview opens the source, and the block says why it is kept", () => {
    const e = open(SRC5);
    const dom = e.view.dom;
    expect(dom.querySelector(".raw-md-why")?.textContent).toMatch(/because row 1 of its table has 3 cells and the header has 2/);
    dom.querySelector(".raw-md-preview")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(dom.querySelector<HTMLTextAreaElement>(".raw-md textarea")!.hidden).toBe(false);
  });

  it("Escape in the source field leaves it: the field closes, the block is selected, and Enter then starts a new line", () => {
    const e = open(SRC5);
    const dom = e.view.dom;
    dom.querySelector(".raw-md-preview")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    const ta = dom.querySelector<HTMLTextAreaElement>(".raw-md textarea")!;
    ta.focus();
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(ta.hidden).toBe(true);
    expect(e.state.selection).toBeInstanceOf(NodeSelection);
    expect(press(e, "Enter")).toBe(true);
    e.commands.insertContent("after");
    expect(md(e)).toContain("three |\n\nafter");
  });

  it("a change from elsewhere never overwrites the source field the cursor is in; what is typed there goes back into the note", async () => {
    const e = open(SRC5);
    const dom = e.view.dom;
    dom.querySelector(".raw-md-preview")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    const ta = dom.querySelector<HTMLTextAreaElement>(".raw-md textarea")!;
    ta.focus();
    ta.value = `${ta.value} mine `;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    const at = (() => {
      let p = -1;
      e.state.doc.descendants((n, pos) => {
        if (n.type.name === "rawMarkdown") p = pos;
      });
      return p;
    })();
    e.view.dispatch(e.state.tr.setNodeMarkup(at, undefined, { raw: "| a | b |\n|---|---|\n| 1 | 2 | from the other tab |" }).setMeta("addToHistory", false));
    expect(ta.value.endsWith(" mine ")).toBe(true); // the trailing space is still there
    await new Promise((r) => setTimeout(r, 10));
    expect(md(e)).toContain(" mine "); // and is the note's text again
    expect(md(e)).not.toContain("from the other tab");
  });

  it("the preview marks the cell it would otherwise hide", () => {
    const e = open(SRC5);
    const extra = e.view.dom.querySelector(".raw-md-preview td.raw-md-extra");
    expect(extra?.textContent).toBe("three");
  });
});

describe("Convert warns, refuses, and keeps focus inside", () => {
  const click = (label: RegExp) => [...document.querySelectorAll("button")].find((b) => label.test(b.textContent ?? ""))!;

  it("warns when words would disappear and offers Convert anyway", () => {
    const e = open(SRC5);
    e.view.dom.querySelectorAll<HTMLButtonElement>(".raw-md-btn")[1]!.click();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("These words would disappear: three");
    expect(click(/^Convert anyway$/)).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Cancel");
    click(/^Cancel$/).click();
  });

  it("warns when maths would become plain text", () => {
    const e = open("Inline \\(x^2\\) maths.");
    expect(names(e)).toContain("rawMarkdown");
    e.view.dom.querySelectorAll<HTMLButtonElement>(".raw-md-btn")[1]!.click();
    expect(document.querySelector('[role="dialog"]')!.textContent).toMatch(/Maths written/);
    click(/^Cancel$/).click();
  });

  it("refuses when the result would come back as a raw block", () => {
    const e = open("- [-] cancelled\n- [>] deferred\n- [x] done");
    expect(names(e)).toContain("rawMarkdown");
    e.view.dom.querySelectorAll<HTMLButtonElement>(".raw-md-btn")[1]!.click();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("would come back");
    expect([...dialog.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Close"]);
    click(/^Close$/).click();
    expect(names(e)).toContain("rawMarkdown");
  });

  it("Tab and Shift+Tab stay inside the dialog", () => {
    const e = open(SRC5);
    e.view.dom.querySelectorAll<HTMLButtonElement>(".raw-md-btn")[1]!.click();
    const [cancel, ok] = [click(/^Cancel$/), click(/^Convert anyway$/)];
    ok.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(cancel);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(ok);
    document.body.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true);
    cancel.click();
  });
});

describe("raw HTML blocks", () => {
  it("have Edit source and Convert, and Edit source writes the HTML back byte for byte", () => {
    const e = open("Intro.\n\n<div class=\"x\">box  text</div>\n\nOutro.");
    expect(names(e)).toContain("rawHtmlBlock");
    const block = e.view.dom.querySelector(".raw-html-block")!;
    const [edit, convert] = [...block.querySelectorAll<HTMLButtonElement>(".raw-md-btn")];
    expect(convert!.textContent).toBe("Convert to rich text");
    edit!.click();
    const ta = block.querySelector("textarea")!;
    ta.value = '<div class="x">box  text two</div>';
    ta.dispatchEvent(new Event("input"));
    expect(md(e)).toContain('<div class="x">box  text two</div>');
  });
});
