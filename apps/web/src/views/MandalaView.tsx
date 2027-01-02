import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight, Copy, Grid3x3, LayoutGrid, ListPlus, ListTodo, Maximize2, Plus, Square, Trash2 } from "lucide-react";
import { type ClipboardEvent, type CSSProperties, type FormEvent, type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "../components/primitives";
import { api, ApiError } from "../lib/api";
import type { MandalaOut } from "../lib/api.gen";
import { errorText } from "../lib/errors";
import { changeKept } from "../lib/keptFields";
import { AROUND, asList, cellName, doneIn, filled, MAX_CELL, neighbour, nextSpot, nextUp, NUMBERS, pastedLines, placeAt, summary, totals } from "../lib/mandala";
import { invalidateTasks } from "../lib/queries";
import { tryUndo } from "../lib/tryUndo";
import { useUi } from "../lib/ui-store";
import { useKeptField } from "../lib/useKeptField";
import { cx } from "../lib/util";

/** A hard topic in the middle, eight parts around it, and each part again in the middle of eight details. */
export function MandalaView({ arg }: { arg?: string | null }) {
  const [id, box] = (arg ?? "").split("/");
  return id ? <Chart key={id} id={id} box={box === "all" ? null : box && /^[0-8]$/.test(box) ? Number(box) : 0} /> : <Charts />;
}

const hue = (box: number) => ({ "--h": box ? `var(--h-${box})` : undefined }) as CSSProperties;

/** Where each part lies around the topic, in turns of 45 degrees from the top. */
const TURN: Record<number, number> = { 2: 0, 3: 1, 5: 2, 8: 3, 7: 4, 6: 5, 4: 6, 1: 7 };
const PETAL = "M0 -11C15 -19 13 -37 0 -47C-13 -37 -15 -19 0 -11Z";

/** The chart as a flower: a petal for each part, in its place and colour, longer with every step, and bright as far as they are done. */
function Flower({ chart }: { chart: MandalaOut }) {
  return (
    <svg className="man-flower" viewBox="-50 -50 100 100" aria-hidden>
      {NUMBERS.map((n) => {
        const size = chart.cells[String(n)]?.text || filled(chart, n) ? 0.42 + filled(chart, n) * 0.0725 : 0;
        const done = doneIn(chart, n) ? 0.42 + doneIn(chart, n) * 0.0725 : 0;
        return (
          <g key={n} transform={`rotate(${TURN[n]! * 45})`} style={hue(n)}>
            <path className="ghost" d={PETAL} />
            {size > 0 && <path className="written" d={PETAL} transform={`translate(0 -11) scale(${size}) translate(0 11)`} />}
            {done > 0 && <path d={PETAL} transform={`translate(0 -11) scale(${done}) translate(0 11)`} />}
          </g>
        );
      })}
      <circle r="7.5" />
    </svg>
  );
}

/** The whole chart in small: where you are, what is written and what is done. */
function ChartMap({ chart, box, show }: { chart: MandalaOut; box: number; show: (box: number) => void }) {
  return (
    <div className="man-map" role="group" aria-label="Boxes of the chart">
      {AROUND.map((b) => (
        <button key={b} style={hue(b)} className={cx(b === box && "on")} aria-current={b === box ? "true" : undefined} aria-label={partName(chart, b)} title={partName(chart, b)} onClick={() => show(b)}>
          {AROUND.map((spot) => {
            const c = chart.cells[placeAt(b, spot)];
            return <i key={spot} style={b === 0 && spot ? hue(spot) : undefined} className={cx(!c?.text ? "blank" : spot === 0 || b === 0 ? "name" : c.done ? "done" : "open", b === 0 && spot === 0 && "topic")} />;
          })}
        </button>
      ))}
    </div>
  );
}
const partName = (m: MandalaOut, b: number) => (b ? m.cells[String(b)]?.text || `Part ${b}` : "The topic and its parts");

function useRemove() {
  const qc = useQueryClient();
  const again = () => qc.invalidateQueries({ queryKey: ["mandalas"] });
  return async (m: MandalaOut) => {
    try {
      await api.removeMandala(m.id);
      toast.success(`Removed “${m.topic || "No topic yet"}”`, { action: { label: "Undo", onClick: () => tryUndo(() => api.restoreMandala(m.id).then(again)) } });
      void again();
      return true;
    } catch (e) {
      toast.error(errorText(e));
      return false;
    }
  };
}

function Charts() {
  const ui = useUi();
  const remove = useRemove();
  const { data: all = [], isLoading, isError } = useQuery({ queryKey: ["mandalas"], queryFn: api.mandalas });
  const [topic, setTopic] = useState("");
  const [busy, setBusy] = useState(false);
  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !topic.trim()) return;
    setBusy(true);
    try {
      ui.navigate("mandala", (await api.addMandala(topic)).id);
    } catch (err) {
      toast.error(errorText(err)); // what was typed stays
      setBusy(false);
    }
  };
  return (
    <div className="page mandala-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Mandala</h1>
          <div className="page-sub">Split a difficult topic into eight parts, and each part into eight small steps. The colour rises as you get them done.</div>
        </div>
      </header>
      <form className="man-new" onSubmit={(e) => void start(e)}>
        <input autoFocus maxLength={MAX_CELL} value={topic} onChange={(e) => setTopic(e.target.value)} aria-label="Topic" placeholder="What is the difficult topic?" />
        <button className="btn primary" disabled={busy || !topic.trim()}>
          Split it up
        </button>
      </form>
      {isError && <p role="alert">The charts could not be read. They are tried again.</p>}
      {!isLoading && !isError && !all.length && (
        <EmptyState icon={Grid3x3} title="No charts yet">
          Write the topic above. It goes in the middle; you add what it is made of around it.
        </EmptyState>
      )}
      <ul className="man-list">
        {all.map((m) => (
          <li key={m.id}>
            <button className="man-open" onClick={() => ui.navigate("mandala", m.id)}>
              <Flower chart={m} />
              <span>
                <strong>{m.topic || "No topic yet"}</strong>
                <small>{summary(m)}</small>
              </span>
            </button>
            <button className="btn icon sm ghost" aria-label={`Remove ${m.topic || "chart without a topic"}`} title="Remove" onClick={() => void remove(m)}>
              <Trash2 />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Chart({ id, box }: { id: string; box: number | null }) {
  const ui = useUi();
  const qc = useQueryClient();
  const remove = useRemove();
  const root = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLElement>(null);
  const { data: others = [] } = useQuery({ queryKey: ["mandalas"], queryFn: api.mandalas });
  const all = useMemo(() => [...others].sort((a, b) => a.id === b.id ? 0 : a.created_at < b.created_at ? -1 : 1), [others]); // a tab keeps its place
  const [making, setMaking] = useState(false);
  const start = async () => {
    setMaking(true);
    try {
      const made = await api.addMandala("");
      void qc.invalidateQueries({ queryKey: ["mandalas"] });
      ui.navigate("mandala", made.id);
    } catch (e) {
      toast.error(errorText(e));
      setMaking(false);
    }
  };
  useEffect(() => void tabs.current?.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" }), [id, all.length]);
  const { data: chart, error } = useQuery({ queryKey: ["mandala", id], queryFn: () => api.mandala(id), staleTime: 0, retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 3 });
  /** The part whose two cells are lit: the one being written. */
  const [lit, setLit] = useState<string | null>(null);

  const show = useCallback((b: number | null) => ui.navigate("mandala", b === null ? `${id}/all` : b ? `${id}/${b}` : id), [ui, id]);
  const go = useCallback((to: [number, number] | null) => {
    const el = to && root.current?.querySelector<HTMLTextAreaElement>(`[data-go="${to[0]}:${to[1]}"]`);
    if (!el) return false;
    el.focus();
    el.select();
    return true;
  }, []);

  /** The cell to go to once its box is on the page. */
  const aim = useRef<[number, number] | null>(null);
  const goTo = useCallback(
    (to: [number, number]) => {
      if (go(to)) return;
      aim.current = to;
      show(to[0]);
    },
    [go, show],
  );

  // opened: on with the writing, where something is missing
  const ready = !!chart;
  useEffect(() => {
    if (!ready) return;
    const to = aim.current;
    aim.current = null;
    if (to && go(to)) return;
    const at = (sel: string) => root.current?.querySelector<HTMLTextAreaElement>(sel);
    (at('.topic.blank [data-go="0:0"]') ?? at(box === null ? '.middle .blank textarea' : ".blank:not(.centre) textarea"))?.focus({ preventScroll: true });
  }, [ready, box, go]);

  const tick = useCallback(
    async (place: string, done: boolean) => {
      const put = (c: MandalaOut["cells"][string]) => qc.setQueryData<MandalaOut>(["mandala", id], (now) => now && { ...now, cells: { ...now.cells, [place]: { ...now.cells[place]!, done: c.done } } });
      await qc.cancelQueries({ queryKey: ["mandala", id] });
      put({ text: "", task_id: null, done });
      try {
        put((await api.tickMandala(id, place, done)).cells[place]!);
      } catch (e) {
        toast.error(errorText(e));
      }
      invalidateTasks(qc); // the charts too
    },
    [id, qc],
  );

  const makeTask = useCallback(
    async (place: string) => {
      try {
        const next = await api.mandalaTask(id, place);
        qc.setQueryData<MandalaOut>(["mandala", id], (now) => now && { ...now, cells: { ...now.cells, [place]: next.cells[place]! } });
        invalidateTasks(qc);
        const made = next.cells[place]!.task_id!;
        toast.success("Added to the backlog", { action: { label: "Undo", onClick: () => tryUndo(() => api.deleteTask(made).then(() => invalidateTasks(qc))) } });
      } catch (e) {
        toast.error(errorText(e));
        void qc.invalidateQueries({ queryKey: ["mandala", id] }); // made in another window
      }
    },
    [id, qc],
  );

  /** A list pasted into an empty cell: one line a cell, in the empty ones from there on. */
  const fill = useCallback(
    (b: number, spot: number, lines: string[]) => {
      const inputs = NUMBERS.filter((n) => n >= Math.max(1, spot)).flatMap((n) => root.current?.querySelector<HTMLTextAreaElement>(`[data-go="${b}:${n}"]`) ?? []);
      const free = inputs.filter((el) => !el.value.trim());
      const put = free.slice(0, lines.length).map((el, i) => ({ at: `${id}:${el.dataset.place}`, text: lines[i]!.slice(0, MAX_CELL) }));
      for (const p of put) changeKept("mandala.cell", p.at, "", () => p.text);
      const left = lines.length - put.length;
      const cut = put.some((p, i) => p.text !== lines[i]);
      toast.success(`${put.length} ${put.length === 1 ? "cell" : "cells"} filled`, {
        description: [left > 0 && `${left} more ${left === 1 ? "line" : "lines"} did not fit in this box.`, cut && `Long lines end after ${MAX_CELL} letters.`].filter(Boolean).join(" ") || undefined,
        action: { label: "Undo", onClick: () => put.forEach((p) => changeKept("mandala.cell", p.at, p.text, (now) => (now === p.text ? "" : now))) },
      });
    },
    [id],
  );

  if (error && !chart)
    return (
      <div className="page mandala-page">
        <EmptyState icon={Grid3x3} title={error instanceof ApiError && error.status === 404 ? "This chart was removed" : "The chart could not be read"}>
          <button className="btn" onClick={() => ui.navigate("mandala")}>
            All charts
          </button>
        </EmptyState>
      </div>
    );
  if (!chart) return <div className="page mandala-page" aria-busy />;

  const sums = totals(chart);
  const next = nextUp(chart, box ?? 0);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(asList(chart));
      toast.success("Copied as a list");
    } catch {
      toast.error("The browser did not allow copying");
    }
  };

  return (
    <div
      className="page mandala-page man-chart"
      onKeyDown={(e) => {
        if (e.key === "Escape" && box !== 0 && !e.nativeEvent.isComposing && !e.defaultPrevented) show(0);
      }}
    >
      <header className="man-head">
        <h1 className="sr-only">{chart.topic || "No topic yet"}</h1>
        <button className="btn icon ghost" aria-label="All charts" title="All charts" onClick={() => ui.navigate("mandala")}>
          <LayoutGrid />
        </button>
        <nav className="man-tabs" aria-label="Your mandalas" ref={tabs}>
          {all.map((m) => (
            <button key={m.id} className={cx(m.id === id && "on")} aria-current={m.id === id ? "page" : undefined} title={m.topic} onClick={() => m.id !== id && ui.navigate("mandala", m.id)}>
              <Flower chart={m.id === id ? chart : m} />
              <span>{(m.id === id ? chart.topic : m.topic) || "No topic yet"}</span>
            </button>
          ))}
        </nav>
        <button className="btn sm" disabled={making} onClick={() => void start()}>
          <Plus /> New mandala
        </button>
        <div className="segmented man-how" role="group" aria-label="Show">
          <button className={cx(box !== null && "active")} aria-pressed={box !== null} onClick={() => box === null && show(0)}>
            <Square /> One box
          </button>
          <button className={cx(box === null && "active")} aria-pressed={box === null} onClick={() => show(null)}>
            <Grid3x3 /> Whole chart
          </button>
        </div>
        <button className="btn icon ghost" aria-label="Copy as a list" title="Copy as a list" onClick={() => void copy()}>
          <Copy />
        </button>
        <button className="btn icon ghost" aria-label="Remove this chart" title="Remove this chart" onClick={async () => (await remove(chart)) && ui.navigate("mandala")}>
          <Trash2 />
        </button>
      </header>
      <div className={cx(box !== null && "man-focus")}>
      <div className="man-scroll">
        <div ref={root} key={box ?? "all"} className={cx("man-grid", box !== null && "one")}>
          {(box === null ? AROUND : [box]).map((b) => (
            <section key={b} className={cx("man-box", !b && "middle")} style={hue(b)} aria-label={b ? `Part ${b}` : "The topic and its parts"}>
              {AROUND.map((spot) => {
                const place = placeAt(b, spot);
                const cell = chart.cells[place];
                const [of, done] = spot && b ? [1, cell?.done ? 1 : 0] : b || spot ? [filled(chart, b || spot), doneIn(chart, b || spot)] : [sums.steps, sums.done];
                return (
                  <CellField
                    key={place}
                    id={id}
                    box={b}
                    spot={spot}
                    text={cell?.text ?? ""}
                    taskId={cell?.task_id ?? null}
                    of={of}
                    done={done}
                    lit={lit === place && place !== "0" && !place.includes(".")}
                    large={box !== null}
                    go={go}
                    goTo={goTo}
                    tick={tick}
                    show={show}
                    onLit={setLit}
                    makeTask={makeTask}
                    openTask={ui.openTask}
                    fill={fill}
                  />
                );
              })}
            </section>
          ))}
        </div>
      </div>
      {box !== null && (
        <aside className="man-side" aria-label="How far it is">
          <ChartMap chart={chart} box={box} show={show} />
          <div className="man-far">
            <strong>{sums.done} done</strong>
            <span>
              {sums.steps} of 64 steps written{sums.parts < 8 && `, ${sums.parts} of 8 parts named`}
            </span>
          </div>
          {next && (
            <button className="man-next" style={hue(next.at[0])} onClick={() => goTo(next.at)}>
              <small>{next.write ? "Write the next step" : sums.done ? "Keep going" : "Begin with"}</small>
              <span>{next.text}</span>
            </button>
          )}
          <ul className="man-parts">
            {NUMBERS.filter((n) => chart.cells[String(n)]?.text || filled(chart, n)).map((n) => (
              <li key={n}>
                <button style={{ ...hue(n), "--fill": filled(chart, n) ? doneIn(chart, n) / filled(chart, n) : 0 } as CSSProperties} className={cx(n === box && "on")} onClick={() => show(n)}>
                  <span>{partName(chart, n)}</span>
                  <small>
                    {filled(chart, n) ? `${doneIn(chart, n)}/${filled(chart, n)}` : "no steps yet"}
                  </small>
                  <i />
                </button>
              </li>
            ))}
          </ul>
        </aside>
      )}
      </div>
    </div>
  );
}

interface CellProps {
  id: string;
  box: number;
  spot: number;
  text: string;
  taskId: string | null;
  /** Of how many steps how many are done: the colour stands that high. */
  of: number;
  done: number;
  lit: boolean;
  large: boolean;
  go: (to: [number, number] | null) => boolean;
  goTo: (to: [number, number]) => void;
  tick: (place: string, done: boolean) => Promise<void>;
  show: (box: number | null) => void;
  onLit: (place: string | null) => void;
  makeTask: (place: string) => Promise<void>;
  openTask: (id: string) => void;
  fill: (box: number, spot: number, lines: string[]) => void;
}

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const CellField = memo(function CellField({ id, box, spot, text, taskId, of, done, lit, large, go, goTo, tick, show, onLit, makeTask, openTask, fill }: CellProps) {
  const place = placeAt(box, spot);
  const field = useKeptField("mandala.cell", `${id}:${place}`, text, { twin: true });
  const name = cellName(box, spot);
  const part = box === 0 ? spot : spot === 0 ? box : 0; // a part, in either of its two cells
  const step = box > 0 && spot > 0;
  const written = !!field.value.trim();

  /** The server has the text that is seen. */
  const saved = async () => {
    await field.flush();
    if (!field.unsaved()) return true;
    toast.error("This is not saved yet. Try again in a moment.");
    return false;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault(); // a cell is one line
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const to = nextSpot(box, spot);
        if (to) goTo(to); // after the last one of a box: the next box
      }
      return;
    }
    const way = ARROWS[e.key];
    if (!way || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const { selectionStart: a, selectionEnd: b, value } = e.currentTarget;
    const all = a === 0 && b === value.length; // just arrived: the text is selected
    const back = way[0] + way[1] < 0;
    if ((all || (a === b && a === (back ? 0 : value.length))) && go(neighbour(box, spot, ...way))) e.preventDefault();
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const lines = pastedLines(e.clipboardData.getData("text/plain"));
    if (lines.length < 2 || field.value.trim() || spot === 0) return; // the middle, or a cell with text: as one line
    e.preventDefault();
    fill(box, spot, lines);
  };

  return (
    <div
      className={cx("man-cell", spot === 0 && "centre", box === 0 && spot === 0 && "topic", part > 0 && "part", !written && "blank", lit && "lit", step && done > 0 && "done", field.value.length > 70 && "long")}
      style={{ ...(box === 0 && spot ? hue(spot) : {}), "--fill": of && written ? done / of : 0 } as CSSProperties}
    >
      <label className="man-text" data-value={field.value || (part ? `Part ${part}` : "")}>
        <textarea
          ref={field.ref}
          rows={1}
          maxLength={MAX_CELL}
          value={field.value}
          aria-label={name}
          placeholder={box === 0 && spot === 0 ? "Topic" : part ? `Part ${part}` : large ? "A small step" : undefined}
          className={step ? "quiet" : undefined}
          data-go={`${box}:${spot}`}
          data-place={place}
          onChange={(e) => field.change(e.target.value.replace(/\s*\n\s*/g, " "))}
          onFocus={() => onLit(place)}
          onBlur={() => (onLit(null), void field.flush())}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
      </label>
      {part > 0 && box === 0 && large && (
        <button className="man-foot" aria-label={`Open part ${part} large`} title="Open this part" onClick={() => show(part)}>
          {of > 0 ? `${done}/${of}` : "Steps"} <ChevronRight />
        </button>
      )}
      {part > 0 && !large && (
        <button className="man-tool" aria-label={`Open part ${part} large`} title="Open this part large" onClick={() => show(part)}>
          <Maximize2 />
        </button>
      )}
      {step && written && (
        <button className={cx("man-tick", done > 0 && "on")} role="checkbox" aria-checked={done > 0} aria-label={`Done: ${name}`} title={done ? "Done. Open it again" : "Done"} onClick={async () => (await saved()) && tick(place, !done)}>
          <Check />
        </button>
      )}
      {step && taskId && (
        <button className="man-tool task" aria-label={`Open the task of ${name}`} title="It is a task. Open it" onClick={() => openTask(taskId)}>
          <ListTodo />
        </button>
      )}
      {step && written && !taskId && (
        <button className="man-tool" aria-label={`Make a task of ${name}`} title="Make it a task" onClick={async () => (await saved()) && makeTask(place)}>
          <ListPlus />
        </button>
      )}
    </div>
  );
});
