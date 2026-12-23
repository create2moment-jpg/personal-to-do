// @vitest-environment jsdom
// Tables of a note (B-152): the actions, what is pasted and copied, and that everything survives being saved and read.
import { Editor } from "@tiptap/core";
import { undo } from "@tiptap/pm/history";
import { Fragment, Slice } from "@tiptap/pm/model";
import { CellSelection } from "@tiptap/pm/tables";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guardMarkdown } from "../../lib/noteGuard";
import { noteExtensions, writeNote } from "../../lib/noteMarkdown";
import { noteTools } from "./noteTools";
import { change, tableActions } from "./tableActions";
import * as T from "./tableModel";
import { cleanTables, parseTsv, toTsv } from "./tablePaste";

const toasts: string[] = [];
vi.mock("sonner", () => ({ toast: (title: string, more?: { description?: string }) => void toasts.push(`${title}: ${more?.description ?? ""}`) }));

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const open = (text: string) => {
  const e = new Editor({ extensions: [...noteExtensions(), ...noteTools()], content: guardMarkdown(text) });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
/** The cursor at the end of the cell that holds `text`. */
const at = (e: Editor, text: string) => {
  e.state.doc.descendants((n, pos) => {
    if (n.isTextblock && n.textContent === text) e.commands.setTextSelection(pos + n.nodeSize - 1);
  });
  return T.tableAt(e.state)!;
};
const act = (e: Editor, text: string, make: (g: T.Grid, a: T.TableAt) => T.Change | null) => {
  const a = at(e, text);
  expect(change(e, a, (g) => make(g, a))).toBe(true);
  return md(e);
};
const key = (e: Editor, k: string, code: number, mods: KeyboardEventInit = {}) => e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key: k, keyCode: code, ...mods } as KeyboardEventInit)));

const SRC = "| Name | Qty | Due |\n| --- | ---: | --- |\n| pear | 10 | 2026-03-01 |\n| apple | 9 | 2025-12-31 |\n| fig |  | 2026-01-15 |";
const rows = (text: string) => text.split("\n").filter((_, i) => i !== 1).map((l) => l.slice(2, -2).split(" | "));

describe("actions on a table", () => {
  const e0 = () => open(SRC);
  it("leaves an untouched note as it is", () => {
    expect(md(e0())).toBe(SRC);
  });
  it("inserts, moves, duplicates and deletes rows and columns, the header staying a header", () => {
    let e = e0();
    expect(act(e, "pear", (g, a) => T.insertRow(e.schema, g, a.row + 1, a.col)).split("\n")[3]).toBe("|  |  |  |");
    e = e0();
    expect(rows(act(e, "apple", (g, a) => T.moveRow(g, a.row, a.row - 1, 0))).map((r) => r[0])).toEqual(["Name", "apple", "pear", "fig"]);
    e = e0();
    expect(rows(act(e, "apple", (g, a) => T.duplicateRow(g, a.row, 0))).map((r) => r[0])).toEqual(["Name", "pear", "apple", "apple", "fig"]);
    e = e0();
    expect(rows(act(e, "Name", (g) => T.deleteRow(g, 0, 0)))[0]).toEqual(["pear", "10", "2026-03-01"]);
    expect(e.state.doc.firstChild!.firstChild!.firstChild!.type.name).toBe("tableHeader");
    e = e0();
    expect(act(e, "Qty", (g, a) => T.moveColumn(g, a.col, 0, 0)).split("\n").slice(0, 3)).toEqual(["| Qty | Name | Due |", "| ---: | --- | --- |", "| 10 | pear | 2026-03-01 |"]);
    e = e0();
    expect(act(e, "Qty", (g, a) => T.deleteColumn(g, a.col, 0)).split("\n")[1]).toBe("| --- | --- |");
    e = e0();
    expect(act(e, "Qty", (g, a) => T.insertColumn(e.schema, g, a.col, 0)).split("\n")[1]).toBe("| --- | --- | ---: | --- |");
    e = e0();
    expect(act(e, "Qty", (g, a) => T.duplicateColumn(g, a.col, 0)).split("\n")[1]).toBe("| --- | ---: | ---: | --- |");
    e = e0();
    expect(act(e, "Name", () => null)).toBe("");
  });
  it("aligns a column, and the header row can be turned off and on again", () => {
    const e = e0();
    expect(act(e, "Name", (g) => T.alignColumn(g, 0, "center", 0)).split("\n")[1]).toBe("| :---: | ---: | --- |");
    const off = act(e, "Name", (g) => T.toggleHeaderRow(e.schema, g, 0, 0));
    expect(off.split("\n").slice(0, 3)).toEqual(["|  |  |  |", "| :---: | ---: | --- |", "| Name | Qty | Due |"]);
    const again = open(off);
    expect(md(again)).toBe(off);
    expect(act(again, "Name", (g) => T.toggleHeaderRow(again.schema, g, 1, 0)).split("\n")[0]).toBe("| Name | Qty | Due |");
  });
  it("sorts numbers, dates and words, empty cells last, each action one Undo step", () => {
    const e = e0();
    expect(rows(act(e, "Qty", (g) => T.sortRows(g, 1, 1))).map((r) => r[1])).toEqual(["Qty", "9", "10", ""]);
    expect(rows(act(e, "Qty", (g) => T.sortRows(g, 1, -1))).map((r) => r[1])).toEqual(["Qty", "10", "9", ""]);
    expect(rows(act(e, "Due", (g) => T.sortRows(g, 2, 1))).map((r) => r[0])).toEqual(["Name", "apple", "fig", "pear"]);
    undo(e.view.state, e.view.dispatch);
    undo(e.view.state, e.view.dispatch);
    undo(e.view.state, e.view.dispatch);
    expect(md(e)).toBe(SRC);
    const order = (values: string[]) => [...values].sort(T.compareFor(values));
    expect(order(["1.234,5", "99", "2,50 €"])).toEqual(["2,50 €", "99", "1.234,5"]);
    expect(order(["$1,200", "$90", "-5%"])).toEqual(["-5%", "$90", "$1,200"]);
    expect(order(["12 Mar 2026", "02.01.2026", "March 3, 2025"])).toEqual(["March 3, 2025", "02.01.2026", "12 Mar 2026"]);
    expect(order(["3/15/2026", "4/2/2026"])).toEqual(["3/15/2026", "4/2/2026"]);
    expect(order(["item 10", "item 2", "Apple"])).toEqual(["Apple", "item 2", "item 10"]);
  });
  it("Tab past the end and Enter in the last row make a row; Enter goes down; from an empty last row out", () => {
    const e = e0();
    at(e, "apple");
    key(e, "Enter", 13);
    expect(e.state.selection.$from.parent.textContent).toBe("fig");
    key(e, "Enter", 13);
    expect(e.state.doc.firstChild!.childCount).toBe(5);
    key(e, "Enter", 13);
    expect(e.state.doc.firstChild!.childCount).toBe(4);
    expect(e.state.selection.$from.depth).toBe(1);
    e.commands.insertContent("after");
    expect(md(e)).toBe(`${SRC}\n\nafter`);
    at(e, "2026-01-15");
    key(e, "Tab", 9);
    expect(e.state.doc.firstChild!.childCount).toBe(5);
    expect(e.state.doc.firstChild!.lastChild!.child(1).attrs.align).toBe("right");
  });
  it("no block can be made in a cell", () => {
    const e = e0();
    at(e, "fig");
    for (const run of [() => e.commands.toggleBulletList(), () => e.commands.toggleHeading({ level: 1 }), () => e.commands.toggleCodeBlock(), () => e.commands.toggleBlockquote()]) run();
    expect(md(e)).toBe(SRC);
    for (const ch of " ---") e.view.someProp("handleTextInput", (f) => f(e.view, e.state.selection.from, e.state.selection.to, ch, () => e.state.tr)) || e.commands.insertContent({ type: "text", text: ch });
    expect(md(e)).toContain("| fig ");
    expect(e.state.doc.childCount).toBe(1);
  });
});

describe("cells keep what they hold", () => {
  const cases = [
    "| a \\| b | [[Note\\|alias]] |\n| --- | --- |\n| `x\\|y` | first<br>second |",
    "| h | i |\n| --- | --- |\n| [site](https://e.org/a%7Cb) [task](#/task/0b7e1c1e-0000-4000-8000-000000000001) | ![a](/api/notes/files/x.png) |",
    "| h | i |\n| --- | --- |\n| **b** *i* ~~s~~ <u>u</u> ==hl== | <span style=\"color: crimson\">red</span> c:\\temp |",
    "|  |  |\n| --- | --- |\n| only | data |",
  ];
  for (const src of cases)
    it(src.split("\n")[2]!, () => {
      const e = open(src);
      expect(md(e)).toBe(src);
      // an edit in the table writes the rest the same
      const a = T.tableAt(e.state, 4)!;
      change(e, a, (g) => T.insertRow(e.schema, g, g.length, 0));
      expect(md(e).startsWith(src)).toBe(true);
      expect(md(open(md(e)))).toBe(md(e));
    });
  it("typed pipes and line breaks", () => {
    const e = open(SRC);
    at(e, "fig");
    e.commands.insertContent({ type: "text", text: " | end\\" });
    e.commands.setHardBreak();
    e.commands.insertContent("two");
    const saved = md(e);
    const back = open(saved);
    expect(T.cellText(T.gridOf(back.state.doc.firstChild!)[3]![0]!)).toBe("fig | end\\\ntwo");
  });
});

describe("paste and copy", () => {
  it("makes a plain table of merged and nested things, and says so", () => {
    const out = cleanTables('<table><tr><td colspan="2">Title</td></tr><tr><td><ul><li>one</li><li>two</li></ul></td><td align="right"><p>a</p><p>b</p></td></tr></table>');
    expect([...out.lost].sort()).toEqual(["blocks", "merged"]);
    expect(out.only).toEqual([
      ["Title", ""],
      ["- one<br>- two", "a<br>b"],
    ]);
    expect(out.html).toContain('<th style="text-align: right;">');
    expect(cleanTables("<table><tr><td>one</td></tr></table>").only).toEqual([["one"]]);
    expect(cleanTables("<p>x</p><table><tr><td>a</td><td>b</td></tr></table>").only).toBeNull();
    const rows = cleanTables('<table><tbody><tr><td rowspan="2">tall</td><td>1</td></tr><tr><td>2</td></tr></tbody></table>');
    expect(rows.only).toEqual([
      ["tall", "1"],
      ["", "2"],
    ]);
  });
  it("reads and writes tab-separated text as spreadsheets do", () => {
    const grid = [
      ["a", "two\nlines"],
      ['"q"', "5' 6\""],
    ];
    expect(parseTsv(toTsv(grid))).toEqual(grid);
    expect(parseTsv("a\t\tc\r\nd\te\tf\r\n")).toEqual([
      ["a", "", "c"],
      ["d", "e", "f"],
    ]);
  });
  const clip = (e: Editor, data: Record<string, string>) => {
    const event = new Event("paste", { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", { value: { getData: (t: string) => data[t] ?? "", files: [], types: Object.keys(data) } });
    return !!e.view.someProp("handleDOMEvents", (h) => (h.paste ? h.paste(e.view, event) : false));
  };
  const EXCEL = '<html><head><style>td{}</style></head><body><!--StartFragment--><table><col><tr><td>A</td><td>B</td></tr><tr><td align=right>1</td><td>x<br style="mso-data-placement:same-cell;">y</td></tr></table><!--EndFragment--></body></html>';
  it("gives a table outside one", () => {
    const e = open("before\n\n");
    e.commands.focus("end");
    expect(clip(e, { "text/html": EXCEL, "text/plain": "A\tB" })).toBe(true);
    expect(md(e)).toBe("before\n\n| A | B |\n| ---: | --- |\n| 1 | x<br>y |");
    undo(e.view.state, e.view.dispatch);
    expect(md(e)).toBe("before");
  });
  it("fills cells from the cursor on and grows the table, one Undo step", () => {
    const e = open(SRC);
    at(e, "9");
    expect(clip(e, { "text/plain": "1\tnew\n2\tmore\n3\tlast\n" })).toBe(true);
    expect(md(e).split("\n").slice(3)).toEqual(["| apple | 1 | new |", "| fig | 2 | more |", "|  | 3 | last |"]);
    undo(e.view.state, e.view.dispatch);
    expect(md(e)).toBe(SRC);
    at(e, "fig");
    clip(e, { "text/html": EXCEL });
    expect(md(e).split("\n").slice(4)).toEqual(["| A | B | 2026-01-15 |", "| 1 | x<br>y |  |"]);
  });
  const cellsOf = (e: Editor, text: string) => {
    at(e, text);
    return e.state.selection.$from.before(-1);
  };
  it("one copied cell fills every selected cell, one Undo step", () => {
    const e = open(SRC);
    e.view.dispatch(e.state.tr.setSelection(CellSelection.create(e.state.doc, cellsOf(e, "apple"), cellsOf(e, "10"))));
    const before = md(e);
    expect(clip(e, { "text/html": "<table><tr><td>z</td></tr></table>", "text/plain": "z" })).toBe(true);
    expect(md(e).split("\n").filter((l) => l.includes("z"))).toHaveLength(2);
    expect((md(e).match(/\bz\b/g) ?? []).length).toBe(4);
    undo(e.view.state, e.view.dispatch);
    expect(md(e)).toBe(before);
  });
  it("blank lines in tab-separated text empty nothing", () => {
    expect(parseTsv("a\tb\n\nc\td\n\n\n")).toEqual([["a", "b"], [], ["c", "d"]]);
    const e = open(SRC);
    at(e, "9");
    clip(e, { "text/plain": "1\tnew\n\n3\tlast\n\n\n" });
    expect(md(e).split("\n").slice(3)).toEqual(["| apple | 1 | new |", "| fig |  | 2026-01-15 |", "|  | 3 | last |"]);
  });
  it("every word arrives: items with labels and paragraphs, raised signs", () => {
    const out = cleanTables('<table><tr><td><ul><li><label>TEXT</label> rest</li><li><p>first</p><p>second</p></li></ul></td><td>x<sup>2</sup> H<sub>2</sub>O <font>m<sup>3</sup></font></td></tr></table>');
    expect(out.only).toEqual([["- TEXT rest<br>- first<br>second", "x² H₂O <font>m³</font>"]]);
    const task = cleanTables('<table><tr><td><ul><li data-checked="true"><label><input type="checkbox" checked><span></span></label><div><p>done</p></div></li></ul></td><td>b</td></tr></table>');
    expect(task.only![0]![0]).toMatch(/^- \[x\] <span><\/span>(<br>)?done$|^- \[x\] (<br>)?done$/);
  });
  it("says what became plain when the table comes with other text", () => {
    const e = open("x");
    e.commands.focus("end");
    expect(clip(e, { "text/html": '<p>intro</p><table><tr><td colspan="2">m</td></tr><tr><td>a</td><td>b</td></tr></table>' })).toBe(false);
    expect(toasts.at(-1)).toContain("merged cells were split");
  });
  it("a divider or a kept block pasted into a cell stays as its words", () => {
    const e = open(SRC);
    at(e, "fig");
    for (const [name, attrs] of [["horizontalRule", null], ["rawHtmlBlock", { raw: "<div>kept</div>" }]] as const) {
      const slice = new Slice(Fragment.from(e.schema.nodes[name]!.create(attrs)), 0, 0);
      let next = slice;
      e.view.someProp("transformPasted", (f) => void (next = f(next, e.view, false)));
      e.view.dispatch(e.state.tr.replaceSelection(next));
    }
    expect(md(e)).toContain("---");
    expect(md(e)).toContain("kept");
    expect(e.state.doc.childCount).toBe(1);
  });
  it("a single cell is only its content; lists pasted as Markdown become lines", () => {
    const e = open(SRC);
    at(e, "fig");
    clip(e, { "text/html": "<table><tr><td>-date</td></tr></table>" });
    expect(md(e)).toContain("| fig-date |");
    at(e, "pear");
    e.view.pasteText("- one\n- two", new Event("paste") as ClipboardEvent);
    expect(e.state.doc.firstChild!.type.name).toBe("table");
    expect(md(e)).toContain("pear- one<br>\\- two");
  });
});

it("a table of 200 rows is changed quickly", () => {
  const src = ["| a | b | c | d |", "| --- | --- | --- | --- |", ...Array.from({ length: 200 }, (_, i) => `| r${i} | ${200 - i} | some words here | 2026-01-01 |`)].join("\n");
  const e = open(src);
  const t = performance.now();
  act(e, "r100", (g) => T.sortRows(g, 1, 1));
  expect(performance.now() - t).toBeLessThan(3000);
});

it("after every table action the note is written the same with and without the writer's memory", () => {
  const e = open('Intro\n\n| **a** (x) | n \\| m | <span style="color: crimson">c</span> |\n| :--- | ---: | --- |\n| x<br>y | 2 | ***t*** (u) |\n| [[L\\|al]] | 10 | z |\n| x<br>y | 2 | ***t*** (u) |\n\n> [!tip] Tip\n> | q | r |\n> | --- | --- |\n> | s | t |');
  const { serializer } = (e.storage as unknown as { markdown: { serializer: Parameters<typeof writeNote>[0] } }).markdown;
  const same = (what: string) => {
    expect(md(e), what).toBe(writeNote(serializer, e.state.doc, null).trimEnd());
    expect(md(open(md(e))), what).toBe(md(e));
  };
  same("as opened");
  expect(md(e)).not.toContain("ppos-raw");
  expect(e.view.dom.querySelectorAll("table").length, "both tables are tables").toBe(2);
  const cells = () => {
    const out: number[] = [];
    e.state.doc.descendants((n, pos) => void (/^table(Cell|Header)$/.test(n.type.name) && out.push(pos)));
    return out;
  };
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const ids = new Set<string>();
  for (let i = 0; i < 160; i++) {
    const all = cells();
    if (!all.length) break;
    e.commands.setTextSelection(all[random(all.length)]! + 2);
    const table = T.tableAt(e.state)!;
    const grid = T.gridOf(table.node);
    const list = tableActions(e, table).filter((a) => !a.disabled && a.id !== "delete" && !(a.id.endsWith("delete") && (grid.length < 3 || T.widthOf(grid) < 3)) && !(/^(row|col)-(above|below|left|right|copy)$/.test(a.id) && grid.length * T.widthOf(grid) > 40));
    const action = list[random(list.length)]!;
    action.run();
    ids.add(action.id);
    if (i % 7 === 0) e.commands.insertContent({ type: "text", text: "k" });
    if (i % 23 === 0) e.commands.undo();
    same(`${i}: ${action.id}`);
  }
  expect(ids.size).toBeGreaterThan(14);
});

it("sorting reads 1.500 by the person's number format where it could be either", () => {
  const order = (decimal: string, values: string[]) => [...values].sort(T.compareFor(values, decimal));
  expect(order(",", ["1.500", "2,000", "900"].filter((v) => v !== "2,000"))).toEqual(["900", "1.500"]);
  expect(order(".", ["1.500", "900"])).toEqual(["1.500", "900"]);
  expect(order(",", ["1.5", "1.25"])).toEqual(["1.25", "1.5"]); // only the English form fits
  expect(order(".", ["1,5", "1,25"])).toEqual(["1,25", "1,5"]);
});
