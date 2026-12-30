import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Columns3, Filter as FilterIcon, Lock, Plus, Rows3, X } from "lucide-react";
import { type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { newNotePlace, type NoteFilter } from "../../lib/noteHomes";
import {
  complete, filtered, type Filter, filterText, type Group, grouped, GROUPABLE, type Person, type Property, propsApi, propsQuery,
  type Row, type Settings, sorted, tableQuery, tablesQuery, TABLES_KEY, type Value, valueText, withChoices,
} from "../../lib/noteProps"; // prettier-ignore
import { usePeople } from "../../lib/queries";
import { tryUndo } from "../../lib/tryUndo";
import { cx, relativeTime } from "../../lib/util";
import { visibleRange } from "../../lib/virtual";
import { BarMenu, type BarItem } from "../board/BarMenu";
import { Pop } from "./Pop";
import { ManageProperty, NewProperty } from "./PropertyDialogs";
import { Shown, useSetValue, ValueEditor } from "./PropertyValue";
import "../../styles/note-props.css";

/** What a place's table remembers; a change is shown at once and stored. */
export function useTableSettings(place: string): [Settings, (next: Partial<Settings>, said?: string) => void] {
  const qc = useQueryClient();
  const { data } = useQuery(tablesQuery);
  const settings = complete(data?.[place]);
  const apply = (next: Partial<Settings>, said?: string) => {
    const before = complete(qc.getQueryData<Record<string, Settings>>(TABLES_KEY)?.[place]);
    const save = (s: Settings) => {
      qc.setQueryData<Record<string, Settings>>(TABLES_KEY, (old) => ({ ...old, [place]: s }));
      return propsApi.setTable(place, s);
    };
    save({ ...before, ...next }).catch((e: unknown) => toast.error(`The table's settings were not saved: ${errorText(e)}`));
    if (said) toast.success(said, { id: "note-table", action: { label: "Undo", onClick: () => tryUndo(() => save(before), said) } });
  };
  // a press before the settings are read waits for them: writing over unread ones would lose them
  const change = (next: Partial<Settings>, said?: string) =>
    void qc.ensureQueryData(tablesQuery).then(
      () => apply(next, said),
      (e: unknown) => toast.error(`The table's settings could not be read: ${errorText(e)}`),
    );
  return [settings, change];
}

type Item = { key: string } & ({ group: Group } | { row: Row } | { add: Group | null });
const TITLE = 280;
const WIDTH: Record<string, number> = { updated: 130 };

interface Props {
  place: string;
  filter: NoteFilter;
  /** A note is open over the table; on the way back its row is shown again. */
  activeId?: string;
  onOpen: (id: string) => void;
  onTotal: (total: number) => void;
}

/** The notes of a place as rows with their values. Only the rows in the window are drawn. */
export function NoteTable({ place, filter, activeId, onOpen, onTotal }: Props) {
  const qc = useQueryClient();
  const { data: rows, isError, refetch } = useQuery(tableQuery(filter));
  const { data: defs } = useQuery(propsQuery);
  const props = useMemo(() => (defs ?? []).map((p) => withChoices(p, (rows ?? []).map((r) => r.choices))), [defs, rows]);
  const { data: people = [] } = usePeople();
  const [settings, change] = useTableSettings(place);
  const set = useSetValue();
  const total = rows?.length;
  useEffect(() => void (total !== undefined && onTotal(total)), [total, onTotal]);

  const all = useMemo(() => [...props.map((p) => p.id), "updated"], [props]);
  const columns = (settings.columns ?? all.map((id) => ({ id, width: null }))).filter((c) => all.includes(c.id));
  const widths = [TITLE, ...columns.map((c) => c.width ?? WIDTH[c.id] ?? 170)];
  const template = `var(--tv-title, ${TITLE}px) ${widths.slice(1).map((w) => `${w}px`).join(" ")} 2.5rem`;
  const byId = (id: string) => props.find((p) => p.id === id);
  const groupBy = byId(settings.group ?? "");
  const active = settings.filters.filter((f) => byId(f.property));
  const shownRows = useMemo(() => sorted(filtered(rows ?? [], settings.filters, props), settings.sort, props, people), [rows, settings.filters, settings.sort, props, people]);
  const hidden = (rows?.length ?? 0) - shownRows.length;

  const items: Item[] = groupBy
    ? grouped(shownRows, groupBy, people).flatMap((g): Item[] => [
        { key: `g:${g.key}`, group: g },
        ...g.rows.map((r): Item => ({ key: r.id, row: r })),
        ...(g.value === undefined ? [] : [{ key: `add:${g.key}`, add: g }]),
      ])
    : [...shownRows.map((r): Item => ({ key: r.id, row: r })), { key: "add:", add: null }];

  // ------------------------------------------------------------ only what is in the window
  const box = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const [rowHeight, setRowHeight] = useState(38);
  const [view, setView] = useState({ top: 0, height: 900 });
  const top = useRef(0);
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => {
      const h = ruler.current!.getBoundingClientRect().height;
      if (h > 0) setRowHeight(h);
      if (el.clientHeight) setView({ top: el.scrollTop, height: el.clientHeight });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(ruler.current!);
    return () => ro.disconnect();
  }, []);
  const range = visibleRange(view.top, view.height, rowHeight, items.length);

  // ------------------------------------------------------------ the keyboard, as in a spreadsheet
  const [at, setAt] = useState<{ key: string; col: number }>({ key: "", col: 0 });
  const want = useRef(false);
  const lines = items.filter((i) => !("group" in i));
  const here = lines.some((i) => i.key === at.key) ? at.key : (lines[0]?.key ?? "");
  const go = (key: string, col: number) => {
    const el = box.current!;
    const index = items.findIndex((i) => i.key === key);
    const y = index * rowHeight;
    // the head lies over the first row of the window
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + 2 * rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = y + 2 * rowHeight - el.clientHeight;
    setView({ top: el.scrollTop, height: el.clientHeight });
    want.current = true;
    setAt({ key, col });
  };
  const cell = (key: string, col: number) => box.current?.querySelector<HTMLElement>(`[data-cell="${CSS.escape(key)}"][data-col="${col}"]`);
  useEffect(() => {
    if (!want.current) return;
    const el = cell(at.key, at.col);
    if (el) {
      want.current = false;
      el.focus();
    }
  });
  // back from a note: the same row, where it was
  const opened = useRef("");
  useEffect(() => {
    if (activeId || !opened.current) return;
    box.current!.scrollTop = top.current;
    setView({ top: top.current, height: box.current!.clientHeight });
    want.current = true;
    setAt({ key: opened.current, col: 0 });
    opened.current = "";
  }, [activeId]);
  const open = (id: string) => {
    opened.current = id;
    onOpen(id);
  };

  const [editing, setEditing] = useState<{ note: string; prop: string; anchor: HTMLElement } | null>(null);
  const edit = (r: Row, p: Property, anchor: HTMLElement) => {
    if (r.sealed) window.dispatchEvent(new CustomEvent("ppos-unlock-ask", { detail: "Enter your password to see and change the values of locked notes." }));
    else setEditing({ note: r.id, prop: p.id, anchor });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (!t.dataset.cell || e.altKey || e.ctrlKey || e.metaKey) return;
    const key = t.dataset.cell;
    const col = Number(t.dataset.col);
    const n = lines.findIndex((i) => i.key === key);
    const last = (k: string) => (k.startsWith("add:") ? 0 : columns.length);
    let to: [number, number] | null = null;
    if (e.key === "ArrowDown") to = [n + 1, col];
    else if (e.key === "ArrowUp") to = [n - 1, col];
    else if (e.key === "ArrowRight") to = [n, col + 1];
    else if (e.key === "ArrowLeft") to = [n, col - 1];
    else if (e.key === "Home") to = [n, 0];
    else if (e.key === "End") to = [n, columns.length];
    else if (e.key === "Tab") {
      to = e.shiftKey ? (col > 0 ? [n, col - 1] : [n - 1, columns.length]) : col < last(key) ? [n, col + 1] : [n + 1, 0];
      if (!lines[to[0]]) return; // out of the table
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      t.click();
      return;
    } else return;
    e.preventDefault();
    const line = lines[to[0]];
    if (line) go(line.key, Math.max(0, Math.min(to[1], last(line.key))));
  };

  // ------------------------------------------------------------ a new note in this place, and in this group
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const create = async (key: string, group: Group | null) => {
    const title = (drafts[key] ?? "").trim();
    if (!title) return;
    setDrafts((d) => ({ ...d, [key]: "" }));
    try {
      const note = await api.createNote({ title, kind: filter.kind ?? "general", ...newNotePlace(filter), tags: filter.tags ?? [] });
      // the note is there from here on: a value that fails is said, and the title is not offered to be added again
      let unset = "";
      if (group && groupBy && group.value !== null && group.value !== undefined) {
        await propsApi.set(note.id, groupBy.id, group.value, null).catch((e: unknown) => (unset = errorText(e)));
      }
      await qc.invalidateQueries({ queryKey: ["notes"] });
      const action = { label: "Undo", onClick: () => tryUndo(async () => (await api.deleteNote(note.id), await qc.invalidateQueries({ queryKey: ["notes"] })), title) };
      if (unset) toast.error(`Added “${title}”, but its ${groupBy!.name} was not set: ${unset}`, { action });
      else toast.success(`Added “${title}”`, { action });
    } catch (e) {
      setDrafts((d) => ({ ...d, [key]: title }));
      toast.error(`The note was not added: ${errorText(e)}`);
      void qc.invalidateQueries({ queryKey: ["notes"] });
    }
  };

  // ------------------------------------------------------------ columns
  const [menu, setMenu] = useState("");
  const [managing, setManaging] = useState<string | null>(null);
  const [filtering, setFiltering] = useState<{ anchor: HTMLElement; property: string } | null>(null);
  const [newProp, setNewProp] = useState<HTMLElement | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const name = (id: string) => (id === "updated" ? "Changed" : (byId(id)?.name ?? ""));
  const putColumns = (next: Settings["columns"], said?: string) => change({ columns: next }, said);
  const move = (id: string, before: number) => {
    const from = columns.findIndex((c) => c.id === id);
    if (from < 0 || before === from) return;
    const next = [...columns];
    const [c] = next.splice(from, 1);
    next.splice(Math.max(0, Math.min(before, next.length)), 0, c!);
    putColumns(next, `Moved “${name(id)}”`);
  };
  const resize = (id: string, width: number) => putColumns(columns.map((c) => (c.id === id ? { ...c, width: Math.round(Math.max(80, Math.min(600, width))) } : c)));
  const drag = (id: string, e: ReactPointerEvent) => {
    e.preventDefault();
    const head = (e.currentTarget as HTMLElement).parentElement!;
    const start = e.clientX;
    const was = head.getBoundingClientRect().width;
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointerup", up);
      if (ev.clientX !== start) resize(id, was + ev.clientX - start);
    };
    window.addEventListener("pointerup", up);
  };
  const sortBy = (key: string, dir: "asc" | "desc") => change({ sort: { key, dir } });
  const headMenu = (id: string, i: number): BarItem[] => {
    const p = byId(id);
    const items: BarItem[] = [
      { label: "Sort ascending", run: () => sortBy(id, "asc"), checked: settings.sort?.key === id && settings.sort.dir === "asc" },
      { label: "Sort descending", run: () => sortBy(id, "desc"), checked: settings.sort?.key === id && settings.sort.dir === "desc" },
    ];
    if (settings.sort?.key === id) items.push({ label: "Stop sorting", run: () => change({ sort: null }) });
    if (p && GROUPABLE.includes(p.type)) items.push({ label: "Group by this", apart: true, run: () => change({ group: id }), checked: settings.group === id });
    if (p) items.push({ label: "Filter…", run: () => setFiltering({ anchor: bar.current!, property: id }) });
    if (id !== "title") {
      if (i > 0) items.push({ label: "Move left", apart: true, run: () => move(id, i - 1) });
      if (i < columns.length - 1) items.push({ label: "Move right", run: () => move(id, i + 1) });
      items.push({ label: "Wider", run: () => resize(id, widths[i + 1]! + 60) }, { label: "Narrower", run: () => resize(id, widths[i + 1]! - 60) });
      items.push({ label: "Hide column", run: () => putColumns(columns.filter((c) => c.id !== id), `Hid “${name(id)}”`) });
    }
    if (p) items.push({ label: "Edit property…", apart: true, run: () => setManaging(id) });
    return items;
  };
  const columnItems: BarItem[] = [
    ...all.map((id) => {
      const on = columns.some((c) => c.id === id);
      return {
        label: name(id),
        checked: on,
        run: () => putColumns(on ? columns.filter((c) => c.id !== id) : [...columns, { id, width: null }], on ? `Hid “${name(id)}”` : undefined),
      };
    }),
    { label: "New property…", apart: true, icon: <Plus />, run: () => setNewProp(bar.current!) },
  ];
  const groupItems: BarItem[] = [
    { label: "Do not group", run: () => change({ group: null }), checked: !groupBy },
    ...props.filter((p) => GROUPABLE.includes(p.type)).map((p) => ({ label: p.name, run: () => change({ group: p.id }), checked: groupBy?.id === p.id })),
  ];

  const header = (id: string, i: number, label: string) => (
    <div
      key={id}
      role="columnheader"
      className={cx("tv-th", id === "title" && "tv-title")}
      aria-sort={settings.sort?.key === id ? (settings.sort.dir === "asc" ? "ascending" : "descending") : undefined}
      draggable={id !== "title"}
      onDragStart={(e: DragEvent) => e.dataTransfer.setData("text/ppos-column", id)}
      onDragOver={(e) => id !== "title" && e.dataTransfer.types.includes("text/ppos-column") && e.preventDefault()}
      onDrop={(e) => (e.preventDefault(), move(e.dataTransfer.getData("text/ppos-column"), i))}
    >
      <BarMenu className="tv-th-btn" menu={label} items={headMenu(id, i)} open={menu === id} setOpen={(o) => setMenu(o ? id : "")}>
        <span>{label}</span>
        {settings.sort?.key === id && (settings.sort.dir === "asc" ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden />)}
      </BarMenu>
      {id !== "title" && <span className="tv-resize" aria-hidden draggable={false} onPointerDown={(e) => drag(id, e)} />}
    </div>
  );

  const editRow = editing && (rows ?? []).find((r) => r.id === editing.note);
  const editProp = editing && byId(editing.prop);
  const tab = (key: string, col: number) => (key === here && col === at.col ? 0 : -1);
  const focused = (key: string, col: number) => () => (at.key !== key || at.col !== col) && setAt({ key, col });

  return (
    <div className="tv">
      <div ref={bar} className="tv-bar">
        <BarMenu className={cx("btn sm ghost", groupBy && "tv-on")} menu="Group by" items={groupItems} open={menu === "group"} setOpen={(o) => setMenu(o ? "group" : "")}>
          <Rows3 /> {groupBy ? `Grouped by ${groupBy.name}` : "Group"}
        </BarMenu>
        <button className="btn sm ghost" disabled={!props.length} onClick={(e) => setFiltering(filtering ? null : { anchor: e.currentTarget, property: props[0]!.id })}>
          <FilterIcon /> Filter
        </button>
        <BarMenu className="btn sm ghost" menu="Columns" items={columnItems} open={menu === "columns"} setOpen={(o) => setMenu(o ? "columns" : "")}>
          <Columns3 /> Columns
        </BarMenu>
      </div>
      {active.length > 0 && (
        <div className="tv-filters" role="status">
          {active.map((f, i) => (
            <span key={i} className="tv-filter">
              {filterText(f, byId(f.property)!, people)}
              <button type="button" aria-label={`Remove the filter ${filterText(f, byId(f.property)!, people)}`} onClick={() => change({ filters: settings.filters.filter((x) => x !== f) }, "Filter removed")}>
                <X />
              </button>
            </span>
          ))}
          <span className="faint">{hidden === 1 ? "1 note hidden" : `${hidden} notes hidden`}</span>
        </div>
      )}
      <div
        ref={box}
        className="tv-scroll"
        role="grid"
        aria-label="Table of notes"
        aria-rowcount={items.length + 1}
        aria-busy={!rows}
        onKeyDown={onKeyDown}
        onScroll={(e) => {
          top.current = e.currentTarget.scrollTop;
          setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight });
        }}
      >
        <div ref={ruler} className="tv-ruler" aria-hidden />
        <div role="row" className="tv-row tv-head" style={{ gridTemplateColumns: template }}>
          {header("title", -1, "Title")}
          {columns.map((c, i) => header(c.id, i, name(c.id)))}
          <div role="columnheader" className="tv-th">
            <button type="button" className="btn icon sm ghost" aria-label="Add a property" title="Add a property" onClick={(e) => setNewProp(newProp ? null : e.currentTarget)}>
              <Plus />
            </button>
          </div>
        </div>
        <div className="tv-body" style={{ height: items.length * rowHeight }}>
          {items.slice(range.from, range.to).map((item, i) => {
            const index = range.from + i;
            const style = { top: index * rowHeight, height: rowHeight, gridTemplateColumns: template };
            if ("group" in item)
              return (
                <div key={item.key} role="row" aria-rowindex={index + 2} className="tv-row tv-group" style={style}>
                  <div role="gridcell" className="tv-group-name">
                    {groupBy && item.group.value !== null && item.group.value !== undefined ? <Shown prop={groupBy} value={item.group.value} people={people} /> : <span>{item.group.label}</span>}
                    <span className="faint">{item.group.rows.length}</span>
                  </div>
                </div>
              );
            if ("add" in item)
              return (
                <div key={item.key} role="row" aria-rowindex={index + 2} className="tv-row tv-add" style={style}>
                  <div role="gridcell" className="tv-td tv-title">
                    <Plus aria-hidden />
                    <input
                      data-cell={item.key}
                      data-col={0}
                      tabIndex={tab(item.key, 0)}
                      onFocus={focused(item.key, 0)}
                      aria-label={item.add ? `New note in ${item.add.label}` : "New note"}
                      placeholder="New note"
                      maxLength={200}
                      value={drafts[item.key] ?? ""}
                      onChange={(e) => setDrafts((d) => ({ ...d, [item.key]: e.target.value }))}
                      onKeyDown={(e) => {
                        // the text field keeps its own arrows; up, down and Tab leave it
                        if (e.key === "Enter") (e.stopPropagation(), e.preventDefault(), void create(item.key, item.add));
                        else if (["ArrowLeft", "ArrowRight", "Home", "End", " "].includes(e.key)) e.stopPropagation();
                      }}
                    />
                  </div>
                </div>
              );
            const r = item.row;
            return (
              <div key={item.key} role="row" aria-rowindex={index + 2} className={cx("tv-row", r.id === activeId && "active")} style={style} data-note={r.title}>
                <div role="gridcell" className="tv-td tv-title" data-cell={r.id} data-col={0} tabIndex={tab(r.id, 0)} onFocus={focused(r.id, 0)} onClick={() => open(r.id)} title={r.title}>
                  {r.locked && <Lock size={12} aria-label="Locked" />}
                  <span>{r.title || "Untitled"}</span>
                </div>
                {columns.map((c, j) => {
                  const p = byId(c.id);
                  const value: Value = r.values[c.id] ?? null;
                  return (
                    <div
                      key={c.id}
                      role="gridcell"
                      className={cx("tv-td", p?.type === "number" && "tv-num", !p && "tv-fixed")}
                      data-cell={r.id}
                      data-col={j + 1}
                      data-prop={name(c.id)}
                      tabIndex={tab(r.id, j + 1)}
                      onFocus={focused(r.id, j + 1)}
                      onClick={(e) => p && edit(r, p, e.currentTarget)}
                      title={p && !r.sealed ? valueText(p, value, people) : undefined}
                    >
                      {!p ? <time dateTime={r.updated_at}>{relativeTime(r.updated_at)}</time> : r.sealed ? <span className="np-none">Locked</span> : <Shown prop={p} value={value} people={people} />}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        {isError && (
          <p className="tv-message faint" role="alert">
            The table could not be loaded.{" "}
            <button className="btn sm" onClick={() => void refetch()}>
              Try again
            </button>
          </p>
        )}
        {rows && !shownRows.length && <p className="tv-message faint">{rows.length ? "Every note here is hidden by the filter." : "No notes here yet."}</p>}
      </div>
      {editing && editRow && editProp && (
        <ValueEditor
          key={`${editing.note}/${editing.prop}`}
          note={editing.note}
          prop={editProp}
          value={editRow.values[editProp.id] ?? null}
          people={people}
          anchor={editing.anchor}
          onCommit={(v, was) => set(editRow.id, editProp, v, was, people)}
          onClose={() => setEditing(null)}
        />
      )}
      {filtering && (
        <FilterPop
          anchor={filtering.anchor}
          start={filtering.property}
          props={props}
          held={new Set((rows ?? []).flatMap((r) => Object.values(r.choices).map((o) => o.id)))}
          people={people}
          onClose={() => setFiltering(null)}
          onAdd={(f) => {
            change({ filters: [...settings.filters.filter((x) => x.property !== f.property || x.op !== f.op), f] });
            setFiltering(null);
          }}
        />
      )}
      {newProp && (
        <Pop anchor={newProp} label="Add property" onClose={() => setNewProp(null)}>
          <NewProperty
            onMade={(made) => {
              setNewProp(null);
              if (settings.columns) putColumns([...columns, ...made.map((p) => ({ id: p.id, width: null }))]);
            }}
          />
        </Pop>
      )}
      <ManageProperty id={managing} onClose={() => setManaging(null)} />
    </div>
  );
}

function FilterPop({ anchor, start, props, held, people, onAdd, onClose }: { anchor: HTMLElement; start: string; props: Property[]; held: Set<string>; people: Person[]; onAdd: (f: Filter) => void; onClose: () => void }) {
  const [property, setProperty] = useState(start);
  const p = props.find((x) => x.id === property) ?? props[0]!;
  const ops: [Filter["op"], string][] =
    p.type === "date"
      ? [["overdue", "is overdue"], ["week", "is this week"], ["before", "is before"], ["after", "is after"], ["is", "is"], ["empty", "is empty"]]
      : [["is", "is"], ["empty", "is empty"]]; // prettier-ignore
  const [picked, setOp] = useState<Filter["op"]>(ops[0]![0]);
  const op = ops.some(([o]) => o === picked) ? picked : ops[0]![0];
  const [typed, setValue] = useState("");
  const choices: [string, string][] | null =
    p.type === "choice"
      ? p.options.filter((o) => !o.gone || held.has(o.id)).map((o) => [o.id, o.name])
      : p.type === "person"
        ? people.map((x) => [x.id, x.name])
        : p.type === "yesno"
          ? [["true", "Yes"], ["false", "No"]] // prettier-ignore
          : null;
  const needs = op === "is" || op === "before" || op === "after";
  const raw = choices && !choices.some(([v]) => v === typed) ? (choices[0]?.[0] ?? "") : typed;
  const value: Value = !needs ? null : p.type === "yesno" ? raw === "true" : p.type === "number" ? Number(raw) : raw;
  return (
    <Pop anchor={anchor} label="Add a filter" onClose={onClose}>
      <form
        className="np-filter-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!needs || raw !== "") onAdd({ property: p.id, op, value });
        }}
      >
        <select className="input" aria-label="Filter by" value={p.id} onChange={(e) => (setProperty(e.target.value), setValue(""))}>
          {props.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <select className="input" aria-label="Condition" value={op} onChange={(e) => setOp(e.target.value as Filter["op"])}>
          {ops.map(([o, label]) => (
            <option key={o} value={o}>
              {label}
            </option>
          ))}
        </select>
        {needs &&
          (choices ? (
            <select className="input" aria-label="Value" value={raw} onChange={(e) => setValue(e.target.value)}>
              {choices.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          ) : (
            <input className="input" aria-label="Value" type={p.type === "date" ? "date" : p.type === "number" ? "number" : "text"} step="any" value={typed} onChange={(e) => setValue(e.target.value)} />
          ))}
        <button type="submit" className="btn sm primary" disabled={needs && raw === ""}>
          Add filter
        </button>
      </form>
    </Pop>
  );
}
