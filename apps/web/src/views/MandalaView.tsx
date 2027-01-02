import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Circle, Copy, Grid3x3, LayoutGrid, ListPlus, Maximize2, Plus, Trash2 } from "lucide-react";
import { type ClipboardEvent, type CSSProperties, type FormEvent, type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "../components/primitives";
import { api, ApiError } from "../lib/api";
import type { MandalaOut } from "../lib/api.gen";
import { errorText } from "../lib/errors";
import { changeKept } from "../lib/keptFields";
import { AROUND, asList, cellName, filled, MAX_CELL, neighbour, nextSpot, NUMBERS, pastedLines, placeAt, summary } from "../lib/mandala";
import { invalidateTasks } from "../lib/queries";
import { tryUndo } from "../lib/tryUndo";
import type { TaskRef } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { useKeptField } from "../lib/useKeptField";
import { cx } from "../lib/util";

/** A hard topic in the middle, eight parts around it, and each part again in the middle of eight details. */
export function MandalaView({ arg }: { arg?: string | null }) {
  const [id, box] = (arg ?? "").split("/");
  return id ? <Chart key={id} id={id} box={box && /^[0-8]$/.test(box) ? Number(box) : null} /> : <Charts />;
}

const hue = (box: number) => ({ "--h": box ? `var(--h-${box})` : undefined }) as CSSProperties;

/** Where each part lies around the topic, in turns of 45 degrees from the top. */
const TURN: Record<number, number> = { 2: 0, 3: 1, 5: 2, 8: 3, 7: 4, 6: 5, 4: 6, 1: 7 };
const PETAL = "M0 -11C15 -19 13 -37 0 -47C-13 -37 -15 -19 0 -11Z";

/** The chart as a flower: a petal for each part, in its place and colour, longer with every detail. */
function Flower({ chart }: { chart: MandalaOut }) {
  return (
    <svg className="man-flower" viewBox="-50 -50 100 100" aria-hidden>
      {NUMBERS.map((n) => {
        const size = chart.cells[String(n)]?.text || filled(chart, n) ? 0.42 + filled(chart, n) * 0.0725 : 0;
        return (
          <g key={n} transform={`rotate(${TURN[n]! * 45})`} style={hue(n)}>
            <path className="ghost" d={PETAL} />
            {size > 0 && <path d={PETAL} transform={`translate(0 -11) scale(${size}) translate(0 11)`} />}
          </g>
        );
      })}
      <circle r="7.5" />
    </svg>
  );
}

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
          <div className="page-sub">Split a difficult topic into eight parts, and each part into eight small steps.</div>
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
  const taskIds = useMemo(() => [...new Set(Object.values(chart?.cells ?? {}).flatMap((c) => c.task_id ?? []))].sort(), [chart]);
  const { data: refs, isPlaceholderData } = useQuery({ queryKey: ["task-refs", "mandala", taskIds], queryFn: () => api.taskRefs(taskIds), enabled: taskIds.length > 0, placeholderData: (old) => old });
  const tasks = useMemo(() => new Map((refs ?? []).filter((r) => !r.deleted_at).map((r) => [r.id, r])), [refs]);
  /** The part whose two cells are lit: the one being written. */
  const [lit, setLit] = useState<string | null>(null);

  const show = useCallback((b: number | null) => ui.navigate("mandala", b === null ? id : `${id}/${b}`), [ui, id]);
  const go = useCallback((to: [number, number] | null) => {
    const el = to && root.current?.querySelector<HTMLTextAreaElement>(`[data-go="${to[0]}:${to[1]}"]`);
    if (!el) return false;
    el.focus();
    el.select();
    return true;
  }, []);

  // opened: on with the writing (a new chart has its topic already)
  const ready = !!chart;
  const blank = !chart?.topic;
  useEffect(() => {
    if (ready) root.current?.querySelector<HTMLTextAreaElement>(box ? `[data-go="${box}:1"]` : blank ? '[data-go="0:0"]' : '[data-go="0:1"]')?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- "blank" as it is when the chart opens
  }, [ready, box]);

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
        if (e.key === "Escape" && box !== null && !e.nativeEvent.isComposing && !e.defaultPrevented) show(null);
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
        <span className="man-sum">{summary(chart)}</span>
        <button className="btn icon ghost" aria-label="Copy as a list" title="Copy as a list" onClick={() => void copy()}>
          <Copy />
        </button>
        <button className="btn icon ghost" aria-label="Remove this chart" title="Remove this chart" onClick={async () => (await remove(chart)) && ui.navigate("mandala")}>
          <Trash2 />
        </button>
      </header>
      {box !== null && (
        <nav className="man-nav" aria-label="Boxes of the chart">
          <button className="btn sm" onClick={() => show(null)}>
            <Grid3x3 /> Whole chart
          </button>
          {[0, ...NUMBERS].map((b) => (
            <button key={b} style={hue(b)} className={cx("man-pill", !b && "middle", b === box && "on")} aria-current={b === box ? "true" : undefined} onClick={() => show(b)}>
              <i />
              <span>{chart.cells[String(b)]?.text || (b ? `Part ${b}` : "Topic")}</span>
              {b > 0 && filled(chart, b) > 0 && <small>{filled(chart, b)}</small>}
            </button>
          ))}
        </nav>
      )}
      <div className="man-scroll">
        <div ref={root} key={box ?? "all"} className={cx("man-grid", box !== null && "one")}>
          {(box === null ? AROUND : [box]).map((b) => (
            <section key={b} className={cx("man-box", !b && "middle")} style={hue(b)} aria-label={b ? `Part ${b}` : "The topic and its parts"}>
              {AROUND.map((spot) => {
                const place = placeAt(b, spot);
                const cell = chart.cells[place];
                return (
                  <CellField
                    key={place}
                    id={id}
                    box={b}
                    spot={spot}
                    text={cell?.text ?? ""}
                    task={(cell?.task_id && tasks.get(cell.task_id)) || undefined}
                    waiting={!!cell?.task_id && (!refs || isPlaceholderData)}
                    lit={lit === place && place !== "0" && !place.includes(".")}
                    large={box !== null}
                    go={go}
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
    </div>
  );
}

interface CellProps {
  id: string;
  box: number;
  spot: number;
  text: string;
  task?: TaskRef;
  /** It has a task, and how that is is not known yet. */
  waiting: boolean;
  lit: boolean;
  large: boolean;
  go: (to: [number, number] | null) => boolean;
  show: (box: number | null) => void;
  onLit: (place: string | null) => void;
  makeTask: (place: string) => Promise<void>;
  openTask: (id: string) => void;
  fill: (box: number, spot: number, lines: string[]) => void;
}

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const CellField = memo(function CellField({ id, box, spot, text, task, waiting, lit, large, go, show, onLit, makeTask, openTask, fill }: CellProps) {
  const place = placeAt(box, spot);
  const field = useKeptField("mandala.cell", `${id}:${place}`, text, { twin: true });
  const name = cellName(box, spot);
  const part = box === 0 ? spot : spot === 0 ? box : 0; // a part, in either of its two cells
  const done = task?.status === "done";

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault(); // a cell is one line
      if (!e.ctrlKey && !e.metaKey && !e.altKey) go(nextSpot(box, spot));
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
    <div className={cx("man-cell", spot === 0 && "centre", box === 0 && spot === 0 && "topic", part > 0 && "part", !field.value && "blank", lit && "lit", done && "done", field.value.length > 70 && "long")} style={box === 0 && spot ? hue(spot) : undefined}>
      <label className="man-text" data-value={field.value || (part ? `Part ${part}` : "")}>
        <textarea
          ref={field.ref}
          rows={1}
          maxLength={MAX_CELL}
          value={field.value}
          aria-label={name}
          placeholder={box === 0 && spot === 0 ? "Topic" : part ? `Part ${part}` : undefined}
          data-go={`${box}:${spot}`}
          data-place={place}
          onChange={(e) => field.change(e.target.value.replace(/\s*\n\s*/g, " "))}
          onFocus={() => onLit(place)}
          onBlur={() => (onLit(null), void field.flush())}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
      </label>
      {part > 0 && !(large && box > 0) && (
        <button className="man-tool" aria-label={`Open part ${part} large`} title="Open this part large" onClick={() => show(part)}>
          <Maximize2 />
        </button>
      )}
      {part === 0 && spot > 0 && task && (
        <button className="man-tool task" aria-label={`${done ? "Done" : "Open"}: open the task of ${name}`} title={done ? "Done. Open the task" : "Open the task"} onClick={() => openTask(task.task_id)}>
          {done ? <CheckCircle2 /> : <Circle />}
        </button>
      )}
      {part === 0 && spot > 0 && !task && !waiting && field.value.trim() && (
        <button
          className="man-tool"
          aria-label={`Make a task of ${name}`}
          title="Make it a task"
          onClick={async () => {
            await field.flush();
            if (field.unsaved()) toast.error("The cell is not saved yet, so no task was made");
            else await makeTask(place);
          }}
        >
          <ListPlus />
        </button>
      )}
    </div>
  );
});
