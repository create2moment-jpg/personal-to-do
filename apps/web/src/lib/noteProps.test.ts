import { describe, expect, it } from "vitest";
import { filtered, filterText, grouped, parseNumber, type Property, type Row, placeChain, sorted, tableColumns, valueText, withChoices } from "./noteProps";

const prop = (id: string, type: Property["type"], options: Property["options"] = []): Property => ({ id, name: id, type, options, position: 0 });
const status = prop("Status", "choice", [
  { id: "n", name: "Not started", color: "gray", gone: false },
  { id: "d", name: "Done", color: "green", gone: false },
]);
const due = prop("Due", "date");
const owner = prop("Owner", "person");
const people = [{ id: "p1", name: "Asha" }];
const row = (title: string, values: Row["values"] = {}, sealed = false): Row => ({ id: title, title, kind: "general", home: "inbox", project_id: null, area_id: null, locked: sealed, sealed, starred: false, updated_at: "2026-11-01", values, choices: {} });

const rows = [row("empty"), row("done", { Status: "d", Due: "2026-11-30" }), row("new", { Status: "n", Due: "2026-11-20" }), row("shut", {}, true)];
const titles = (r: Row[]) => r.map((x) => x.title);
const props = [status, due, owner];

describe("tables of notes", () => {
  it("sorts by the order of the choices, locked before empty, in both directions", () => {
    expect(titles(sorted(rows, { key: "Status", dir: "asc" }, props, people))).toEqual(["new", "done", "shut", "empty"]);
    expect(titles(sorted(rows, { key: "Status", dir: "desc" }, props, people))).toEqual(["done", "new", "shut", "empty"]);
    expect(titles(sorted(rows, { key: "title", dir: "asc" }, props, people))).toEqual(["done", "empty", "new", "shut"]);
  });

  it("groups, with every choice, the locked ones and those without a value", () => {
    const g = grouped(rows, status, people);
    expect(g.map((x) => [x.label, titles(x.rows)])).toEqual([["Not started", ["new"]], ["Done", ["done"]], ["Locked", ["shut"]], ["No value", ["empty"]]]);
  });

  it("filters, and a locked row says nothing", () => {
    const today = new Date(2026, 10, 24, 12); // a Tuesday
    const by = (op: "is" | "empty" | "overdue" | "week" | "before" | "after", value?: string) => titles(filtered(rows, [{ property: "Due", op, value }], props, today));
    expect(by("overdue")).toEqual(["new"]);
    expect(by("empty")).toEqual(["empty"]);
    expect(by("week")).toEqual([]);
    expect(by("after", "2026-11-25")).toEqual(["done"]);
    expect(by("before", "2026-11-25")).toEqual(["new"]);
    expect(titles(filtered(rows, [{ property: "gone", op: "empty" }], props, today))).toHaveLength(4);
    expect(filterText({ property: "Status", op: "is", value: "d" }, status, people)).toBe("Status is Done");
  });

  it("takes the columns from the nearest folder that has a table", () => {
    const areas = [{ id: "a", parent_id: null }, { id: "b", parent_id: "a" }, { id: "c", parent_id: "b" }];
    const chain = placeChain({ home: "area", area_id: "c" }, areas);
    expect(chain).toEqual(["area:c", "area:b", "area:a", "home:area"]);
    expect(tableColumns(chain, {}, props)).toEqual([]);
    expect(tableColumns(chain, { "area:a": { columns: [{ id: "Due" }] } }, props)).toEqual(["Due"]);
    expect(tableColumns(chain, { "area:b": { columns: null }, "area:a": { columns: [] } }, props)).toEqual(["Status", "Due", "Owner"]);
  });

  it("reads a typed number only when it can be read one way", () => {
    const read = ["7", "-2.5", "1,5", "0,500", "1234,567", "1 000", "1,000,000", "1,234.5", "1.234,5", "1.000.000", "1e+21"];
    expect(read.map(parseNumber)).toEqual([7, -2.5, 1.5, 0.5, 1234.567, 1000, 1000000, 1234.5, 1234.5, 1000000, 1e21]);
    for (const t of ["1,000", "12,345", "1,00,000", "1.2.3", "0x10", "Infinity", "ten", ""]) expect(parseNumber(t), t).toBeNull();
  });

  it("shows a locked note's own choice without offering it", () => {
    const held = { id: "x", name: "ACME", color: "red", gone: true };
    const p = withChoices(status, [{ Status: held }, {}, { Status: held }]);
    expect(p.options.map((o) => o.id)).toEqual(["n", "d", "x"]);
    expect(valueText(p, "x", people)).toBe("ACME");
    expect(withChoices(status, [{}])).toBe(status);
  });

  it("says a value in words", () => {
    expect(valueText(owner, "p1", people)).toBe("Asha");
    expect(valueText(owner, "gone", people)).toBe("Former person");
    expect(valueText(status, "d", people)).toBe("Done");
  });
});
