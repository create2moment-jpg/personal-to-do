import { pressed } from "../../../lib/keymap";
import { ArrowLeft, CopyPlus, Maximize, Pencil, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../../lib/api";
import { type BoardItem, bounds, type CardRef, fitBox, visibleBox } from "../../../lib/board";
import { type BoardVersion, backTo, reasonOf, saysBack, timeOf, titleOf } from "../../../lib/boardVersions";
import { wheelZoom, zoomAround } from "../../../lib/boardZoom";
import { cx } from "../../../lib/util";
import { BoardItems } from "../BoardItems";
import { DotGrid } from "../DotGrid";
import type { LoadedBoard } from "../types";
import { useLiveView } from "../useLiveView";
import "../../../styles/board-versions.css";

type Shown = { version: BoardVersion; items: BoardItem[]; refs: Record<string, CardRef> };
const NOBODY = new Set<string>();
const nothing = () => undefined;

/** The earlier versions of this board, over the board itself: looked at, never changed here. What is read stays in this
 *  component and goes with it (a locked board's text must not wait in a cache). */
export function VersionsMode({ board }: { board: LoadedBoard }) {
  const { boardId, meta, items, refs, itemsRef, settle, commit, announce, setVersionsOpen, stage: canvas, ui, qc } = board;
  const [list, setList] = useState<BoardVersion[] | null>(null);
  const [error, setError] = useState("");
  /** The version on the canvas; null: the board as it is now. */
  const [shown, setShown] = useState<Shown | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  /** Said here, not in a passing message: with a full disk those are left out, and neither of the two goes on by itself. */
  const [refused, setRefused] = useState("");
  const asked = useRef<number | null>(null);
  const here = useRef(true);
  const root = useRef<HTMLElement>(null);
  const head = useRef<HTMLHeadingElement>(null);

  const close = () => {
    setVersionsOpen(false);
    requestAnimationFrame(() => canvas.current?.focus({ preventScroll: true }));
  };
  const load = () =>
    settle() // what was typed a moment ago is on the board first
      .then(() => api.boardVersions(boardId))
      .then((v) => (setList(v), setError("")))
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    here.current = true;
    void load();
    head.current?.focus({ preventScroll: true });
    // the board behind is not there for the keyboard, the mouse and screen readers meanwhile
    const behind = [...root.current!.parentElement!.children].filter((el): el is HTMLElement => el !== root.current && el instanceof HTMLElement);
    for (const el of behind) el.inert = true;
    return () => {
      here.current = false;
      for (const el of behind) el.inert = false;
    };
  }, []);
  const closing = useRef(close);
  closing.current = close;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("[role='dialog']")) return;
      e.preventDefault();
      closing.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pick = async (number: number | null) => {
    asked.current = number;
    setPicked(number);
    if (number === null) return setShown(null);
    try {
      const v = await api.boardVersion(boardId, number);
      if (asked.current === number) setShown(v);
    } catch (e) {
      if (asked.current !== number) return;
      setPicked(shown?.version.number ?? null);
      toast.error(`This version could not be shown: ${(e as Error).message}`);
    }
  };
  const keep = async () => {
    if (!name.trim() || busy) return;
    setRefused("");
    setBusy(true);
    try {
      await settle();
      const v = await api.keepBoardVersion(boardId, name);
      setName("");
      announce(`Kept as ${v.name}`);
      await load();
    } catch (e) {
      setRefused(`This was not kept. ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const rename = async (v: BoardVersion, to: string) => {
    if (to.trim() === v.name) return;
    try {
      const now = await api.nameBoardVersion(boardId, v.number, to);
      setList((l) => l?.map((x) => (x.number === v.number ? now : x)) ?? l);
      setShown((s) => (s && s.version.number === v.number ? { ...s, version: now } : s));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const back = async () => {
    if (!shown || busy) return;
    setRefused("");
    setBusy(true);
    try {
      await settle();
      await api.keepBeforeRestore(boardId);
    } catch (e) {
      setRefused(`Nothing was brought back: the board as it is now could not be kept first. ${(e as Error).message}`);
      return;
    } finally {
      setBusy(false);
    }
    if (!here.current) return; // left, or the lock closed meanwhile
    const next = backTo(itemsRef.current, shown.items);
    commit(next.items, { keep: "restore" });
    close();
    announce("The earlier version is back. Press Control Z to undo.");
    toast.success(`Brought back: ${timeOf(shown.version)}`, { description: "Undo (Ctrl+Z) takes it back. The board as it was before is kept as a version too." });
  };
  const openNew = async () => {
    if (!shown || busy) return;
    setBusy(true);
    try {
      const b = await api.openBoardVersion(boardId, shown.version.number);
      for (const k of ["boards"]) void qc.invalidateQueries({ queryKey: [k] });
      toast.success(`Opened as “${b.title}”`);
      ui.navigate("boards", b.id);
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };

  const diff = useMemo(() => (shown ? backTo(items, shown.items) : null), [shown, items]);
  const isSame = !!diff && !(diff.back + diff.changed + diff.gone);
  return (
    <section ref={root} className="b-versions" aria-label="Earlier versions">
      <header>
        <button type="button" className="btn sm ghost" onClick={close}>
          <ArrowLeft /> Back to the board
        </button>
        <div className="b-ver-what">
          <h2 ref={head} tabIndex={-1}>
            {shown ? `${meta.title}: ${timeOf(shown.version)}` : `${meta.title}: now`}
          </h2>
          <span className="faint" role="status">
            {shown ? `Only to look at. ${saysBack(diff!)}` : "Pick an earlier version to look at it here."}
          </span>
        </div>
        {shown && (
          <>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void openNew()}>
              <CopyPlus /> Open as a new board
            </button>
            <button type="button" className="btn sm primary" disabled={busy || isSame} onClick={() => void back()}>
              <RotateCcw /> Bring back
            </button>
          </>
        )}
      </header>
      <Canvas board={board} items={shown?.items ?? items} refs={shown?.refs ?? refs} at={shown?.version.number ?? null} />
      <aside aria-label="Versions">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void keep();
          }}
        >
          <input className="input" aria-label="Name for the board as it is now" placeholder="Keep the board as it is now as…" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn sm" disabled={busy || !name.trim()}>
            Keep
          </button>
        </form>
        {refused && (
          <p role="alert" className="b-ver-refused">
            {refused}
          </p>
        )}
        {error && (
          <p role="alert" className="b-panel-empty">
            {error}{" "}
            <button type="button" className="btn sm" onClick={() => void load()}>
              Try again
            </button>
          </p>
        )}
        <ul>
          <li className={cx(picked === null && "on")}>
            <button type="button" className="b-ver-row" aria-current={picked === null || undefined} onClick={() => void pick(null)}>
              <strong>Now</strong>
              <span className="faint">The board as it is</span>
            </button>
          </li>
          {list?.map((v) => (
            <Row key={v.number} v={v} on={picked === v.number} onPick={() => void pick(v.number)} onName={(to) => void rename(v, to)} />
          ))}
        </ul>
        {list?.length === 0 && <p className="faint b-panel-empty">No earlier version yet. One is kept by itself when you come back to the board after a while, and before a large deletion, tidying or a drawing from words.</p>}
        {!!list?.length && <p className="faint b-panel-empty">Nothing is removed by itself. How much they hold: Settings, Backup &amp; Data.</p>}
      </aside>
    </section>
  );
}

function Row({ v, on, onPick, onName }: { v: BoardVersion; on: boolean; onPick: () => void; onName: (name: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const done = () => {
    if (typed !== null) onName(typed);
    setTyped(null);
  };
  return (
    <li className={cx(on && "on")}>
      <button type="button" className="b-ver-row" aria-current={on || undefined} onClick={onPick}>
        <strong>{titleOf(v)}</strong>
        <span className="faint">
          {timeOf(v)} · {v.items} item{v.items === 1 ? "" : "s"}
          {v.name && v.reason !== "named" ? ` · ${reasonOf(v)}` : ""}
        </span>
        {v.changes && <span className="b-ver-changes">{v.changes}</span>}
      </button>
      {on &&
        (typed === null ? (
          <button type="button" className="btn icon sm ghost" aria-label={v.name ? "Change the name" : "Give it a name"} title={v.name ? "Change the name" : "Give it a name"} onClick={() => setTyped(v.name)}>
            <Pencil />
          </button>
        ) : (
          <input
            className="input"
            aria-label="Name of this version"
            autoFocus
            maxLength={80}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={done}
            onKeyDown={(e) => {
              if (e.key === "Enter") done();
              else if (e.key === "Escape") {
                e.stopPropagation();
                setTyped(null);
              }
            }}
          />
        ))}
    </li>
  );
}

/** The board's own drawing with nothing to take hold of: it can be moved about and zoomed. */
function Canvas({ board, items, refs, at }: { board: LoadedBoard; items: BoardItem[]; refs: Record<string, CardRef>; at: number | null }) {
  const { liveView, vp } = useLiveView();
  const stage = useRef<HTMLDivElement>(null);
  const [screen, setScreen] = useState(board.screen);
  const [comment, setComment] = useState<string | null>(null);
  const [from, setFrom] = useState<{ x: number; y: number } | null>(null);
  liveView.screen = screen;
  const fit = () => {
    const box = bounds(items);
    const el = stage.current!;
    if (box) liveView.jump(fitBox(box, el.clientWidth, el.clientHeight, 48, 1));
  };
  useEffect(() => {
    const el = stage.current!;
    liveView.jump(board.liveView.current); // where the board was looked at
    const size = new ResizeObserver(() => setScreen({ w: el.clientWidth, h: el.clientHeight }));
    size.observe(el);
    // React listens for "wheel" passively, which cannot stop the page zoom
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const v = liveView.current;
      const line = e.deltaMode === 0 ? 1 : e.deltaMode === 1 ? 16 : r.height;
      if (!e.ctrlKey && !e.metaKey) return liveView.move({ ...v, x: v.x - e.deltaX * line, y: v.y - e.deltaY * line });
      const { factor, notch } = wheelZoom(e.deltaY, e.deltaMode);
      if (notch) liveView.zoomBy(factor, e.clientX - r.left, e.clientY - r.top);
      else liveView.move(zoomAround(v, v.zoom * factor, e.clientX - r.left, e.clientY - r.top));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      size.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, []);
  // another version: the same place, or all of it when nothing of it is there
  useEffect(() => {
    setComment(null);
    const el = stage.current!;
    const seen = visibleBox(liveView.current, el.clientWidth, el.clientHeight);
    if (items.length && !items.some((i) => i.kind !== "connector" && i.x < seen.x + seen.w && i.x + i.w > seen.x && i.y < seen.y + seen.h && i.y + i.h > seen.y)) fit();
  }, [at]);

  const still: LoadedBoard = {
    ...board, items, refs, liveView, vp, screen, stage, setVp: (v) => liveView.jump(v),
    boardId: "", // no drawing that is being written is shown on it
    sel: NOBODY, selRef: { current: NOBODY }, setSel: nothing, tool: "hand", voting: true, editing: null, cell: null, drag: null, guides: null, proposal: null, smart: false,
    steps: null, presenting: null, show: null, slideList: [], update: nothing, openComment: comment, setOpenComment: setComment as LoadedBoard["setOpenComment"],
  };
  const said = comment ? items.find((i) => i.id === comment) : undefined;
  return (
    <div
      ref={stage}
      className={cx("board-stage b-ver-stage", from && "panning")}
      role="region"
      aria-label="The board at that time, only to look at"
      tabIndex={0}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest("button, a")) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setFrom({ x: e.clientX - liveView.current.x, y: e.clientY - liveView.current.y });
      }}
      onPointerMove={(e) => from && liveView.move({ ...liveView.current, x: e.clientX - from.x, y: e.clientY - from.y })}
      onPointerUp={() => setFrom(null)}
      onPointerCancel={() => setFrom(null)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
        if (step) liveView.move({ ...liveView.current, x: liveView.current.x + step[0]!, y: liveView.current.y + step[1]! });
        else if (pressed(e.nativeEvent, "board.zoom-in") || pressed(e.nativeEvent, "board.zoom-out")) liveView.zoomBy(pressed(e.nativeEvent, "board.zoom-in") ? 1.2 : 1 / 1.2, screen.w / 2, screen.h / 2);
        else return;
        e.preventDefault();
      }}
    >
      <DotGrid board={still} />
      <BoardItems board={still} />
      <button type="button" className="btn sm b-ver-fit" onClick={fit}>
        <Maximize /> Show all
      </button>
      {said && <div className="b-ver-comment">{said.text}</div>}
    </div>
  );
}
