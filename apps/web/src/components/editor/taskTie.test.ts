// @vitest-environment jsdom
// A line tied to a task (B-120): the text stays the plain link, the box is drawn as the task is, and the letter in the
// text changes only along with a change the person makes.
import { Editor } from "@tiptap/core";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guardMarkdown } from "../../lib/noteGuard";
import { noteExtensions } from "../../lib/noteMarkdown";
import { api } from "../../lib/api";
import { boxWanted } from "../../lib/taskLinks";
import type { TaskRef } from "../../lib/types";
import { move, unitAt } from "./blockModel";
import { addTie, asCheckLine, lineAt, makeTask } from "./makeTask";
import { noteTools } from "./noteTools";
import { findPointLine } from "./reveal";
import { taskFrom } from "./selectionText";
import { findTies, redrawTies, taskTieStorage } from "./taskTie";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const open = (text: string) => {
  const e = new Editor({ element: document.body.appendChild(document.createElement("div")), extensions: [...noteExtensions(), ...noteTools()], content: guardMarkdown(text) });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
const ref = (id: string, status: TaskRef["status"], deleted_at: string | null = null): TaskRef => ({ id, task_id: id, title: "T", status, scheduled_date: null, deleted_at });
const know = (e: Editor, ...refs: TaskRef[]) => {
  const st = taskTieStorage(e)!;
  for (const r of refs) st.refs.set(r.id, r);
  redrawTies(e);
};
const at = (e: Editor, text: string, end = false) => {
  let found = 0;
  e.state.doc.descendants((n, pos) => {
    if (!found && n.isTextblock && n.textContent.includes(text)) found = pos + 1 + n.textContent.indexOf(text) + (end ? text.length : 0);
  });
  return found;
};
const box = (e: Editor, n = 0) => e.view.dom.querySelectorAll<HTMLInputElement>('li > label > input[type="checkbox"]')[n]!;
const key = (e: Editor, k: string, code: number) => e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key: k, keyCode: code } as KeyboardEventInit)));

const LINE = "- [ ] Send figures [task](#/task/a1)";

describe("the text", () => {
  it.each([LINE, `${LINE}\n- [x] two [task](#/task/b2)`, "- [ ] **Send** to [[Ana]] by ==Friday== [task](#/task/a1)", "plain [task](#/task/a1)", "- item [task](#/task/a1)\n- other"])("is read and written back as it is: %s", (text) => {
    const e = open(text);
    expect(md(e)).toBe(text);
    expect(findTies(e.state.doc).length).toBeGreaterThan(0);
  });
  it("a link with other words, or in code, is no tie", () => {
    expect(findTies(open("[the task](#/task/a1) and `[task](#/task/a1)`").state.doc)).toEqual([]);
  });
});

describe("the box", () => {
  it("is drawn by the task, and the text is not touched by that", () => {
    const e = open(`${LINE}\n- [x] not tied`);
    const before = e.state.doc;
    know(e, ref("a1", "done"));
    expect([box(e).checked, box(e, 1).checked]).toEqual([true, true]);
    expect(e.state.doc.eq(before)).toBe(true);
    expect(e.view.dom.querySelector(".tl-chip")!.getAttribute("data-tl")).toBe("Done");
    know(e, ref("a1", "backlog"));
    expect(box(e).checked).toBe(false);
  });
  it("its letter follows with the next thing typed, not by itself and not on a load", () => {
    const e = open(`${LINE}\n\nother`);
    know(e, ref("a1", "done"));
    e.chain().setMeta("addToHistory", false).setContent(guardMarkdown(`${LINE}\n\nother`), false).run();
    expect(md(e)).toContain("- [ ] Send figures");
    e.commands.insertContentAt(at(e, "other", true), "!");
    expect(md(e)).toBe("- [x] Send figures [task](#/task/a1)\n\nother!");
  });
  it("a click asks for the task and writes nothing", () => {
    const e = open(LINE);
    know(e, ref("a1", "backlog"));
    const toggle = vi.fn();
    taskTieStorage(e)!.toggle = toggle;
    box(e).click();
    expect(toggle).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }), true);
    expect(box(e).checked).toBe(false);
    expect(md(e)).toBe(LINE);
  });
  it("of a deleted task shows its last state, and is an ordinary one once clicked", () => {
    const e = open(LINE);
    taskTieStorage(e)!.saved = "2026-11-24T09:00:00+00:00";
    know(e, ref("a1", "done", "2026-11-24T10:00:00+00:00"));
    expect(box(e).checked).toBe(true);
    box(e).click(); // unticked by the person
    expect(box(e).checked).toBe(false);
    e.commands.insertContentAt(1, "x");
    expect(md(e)).toContain("- [ ] ");
  });
  it("the letter counts for a removed task and for a note saved after the deletion", () => {
    expect(boxWanted(undefined, "2026-11-24T09:00:00Z")).toBeNull();
    expect(boxWanted(ref("a", "done", "2026-11-24T08:00:00Z"), "2026-11-24T09:00:00Z")).toBeNull();
    expect(boxWanted(ref("a", "done", "2026-11-24T10:00:00Z"), "2026-11-24T09:00:00Z")).toBe(true);
  });
});

describe("the tie", () => {
  it("stays through edits around it, a move of the block and Undo", () => {
    const e = open(`${LINE}\n\nafter`);
    e.commands.insertContentAt(at(e, "Send"), "Please ");
    const tr = move(e.state, unitAt(e.state.doc, at(e, "after"))!, -1);
    e.view.dispatch(tr!);
    expect(md(e)).toContain("- [ ] Please Send figures [task](#/task/a1)");
    e.commands.undo();
    e.commands.undo();
    expect(md(e)).toBe(`${LINE}\n\nafter`);
  });
  it("Backspace after the chip takes the whole link, and Undo brings it back", () => {
    const e = open(LINE);
    e.commands.setTextSelection(at(e, "task", true));
    key(e, "Backspace", 8);
    expect(md(e)).toBe("- [ ] Send figures");
    e.commands.undo();
    expect(md(e)).toBe(LINE);
  });
  it("the cursor does not stop inside the chip", () => {
    const e = open(LINE);
    e.commands.setTextSelection(at(e, "task") + 2);
    expect(e.state.selection.from).toBe(at(e, "task", true));
  });
  it("is not part of the words of a new task", () => {
    const e = open(LINE);
    e.commands.selectAll();
    expect(taskFrom(e.state, "N")!.title).toBe("Send figures");
  });
});

describe("making one", () => {
  const tie = (text: string, where: string, keep = true) => {
    const e = open(text);
    const line = lineAt(e.state, at(e, where))!;
    expect(line.kind === "check" || keep).toBe(true);
    const made = asCheckLine(e, line)!;
    e.view.dispatch(addTie(made.tr, made.block, "a1"));
    return md(e);
  };
  it("on a checklist line adds the link at its end", () => {
    expect(tie("- [ ] one\n- [ ] two", "two", false)).toBe("- [ ] one\n- [ ] two [task](#/task/a1)");
  });
  it("a paragraph or a list line becomes a checklist line", () => {
    expect(tie("before\n\nSend figures\n\nafter", "Send")).toBe("before\n\n- [ ] Send figures [task](#/task/a1)\n\nafter");
    expect(tie("- one\n- two", "two")).toBe("- one\n\n- [ ] two [task](#/task/a1)"); // as "Turn into" writes it
  });
  it("only the first line of a paragraph with line breaks carries it", () => {
    expect(tie("- [ ] one\\\nmore", "one", false)).toBe("- [ ] one [task](#/task/a1)\\\n  more");
  });
  it("leaves the note alone when the line was split before the task was there", async () => {
    const e = open("- [ ] Send figures to Ana");
    let answer!: (t: unknown) => void;
    vi.spyOn(api, "createTask").mockReturnValue(new Promise((r) => (answer = r)) as never);
    const said = vi.spyOn(toast, "success");
    const made = makeTask(e, { note: { title: "Call" }, at: at(e, "figures"), open: () => {} });
    e.commands.setTextSelection(at(e, "figures"));
    e.commands.splitListItem("taskItem");
    answer({ id: "a1", title: "Send figures to Ana" });
    await made;
    expect(md(e)).not.toContain("#/task/");
    expect(said.mock.calls[0]![1]!.description).toBe("The line changed meanwhile, so the note was not changed.");
    vi.restoreAllMocks();
  });
  it("not on a heading, in a table, code or a quote", () => {
    for (const text of ["# word", "| word |\n| --- |\n| x |", "```\nword\n```", "> word"]) {
      const e = open(text);
      expect(lineAt(e.state, at(e, "word"))).toBeNull();
    }
  });
});

describe("a locked note", () => {
  it("has only text: no chip, no box of a task, no letter written", () => {
    const e = open("- [ ] one [task](#/task/a1)\n\nEnd");
    know(e, ref("a1", "done"));
    const shown = () => [e.view.dom.querySelectorAll(".tl-chip, li[data-tl-id]").length, e.view.dom.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked];
    expect(shown()).toEqual([2, true]);
    const st = taskTieStorage(e)!;
    st.off = true;
    st.refs.clear();
    st.asked.clear();
    redrawTies(e);
    expect(shown()).toEqual([0, false]);
    e.commands.insertContentAt(at(e, "End", true), "!");
    expect(md(e)).toContain("- [ ] one [task](#/task/a1)");
  });
});

describe("the line of an open point", () => {
  it("is found by its words near its place, else by its place", () => {
    const e = open("- [ ] call\n- [x] send **figures** [task](#/task/a1)\n\ntext\n\n- [ ] call\n- [ ] [[Ana|her]] too");
    const words = (pos: number | null) => (pos === null ? null : e.state.doc.nodeAt(pos)!.textContent);
    const item = (position: number, text: string) => findPointLine(e, position, text);
    expect(words(item(1, "send figures"))).toContain("send figures");
    expect(item(0, "call")).toBeLessThan(item(2, "call")!);
    expect(words(item(3, "her too"))).toContain("too"); // written another way in the editor: by its place
    expect(item(9, "gone")).toBeNull();
  });
});
