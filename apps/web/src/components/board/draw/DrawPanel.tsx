import { Check, PencilRuler, Workflow, X } from "lucide-react";
import { type RefObject, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { replaceRange } from "../../../lib/scratchEdit";
import { inShareView } from "../../../lib/shareView";
import { spaced } from "../../../lib/speaking";
import { useVoiceTarget } from "../../Speak";
import { fieldCaret } from "../../../lib/voice/fields";
import { fitBox, union, visibleBox } from "../../../lib/board";
import { changedDrawing, drawingOf, drawingParts, drawingSource, freePlace, lostByRemoving, newDrawing, type Plan } from "../../../lib/diagramBoard";
import { arrange } from "../../../lib/diagramLayout";
import { takeIn } from "../../../lib/diagramMerge";
import { type Direction, MAX_SOURCE, parseDiagram, withDirection } from "../../../lib/diagramText";
import { setOutcome, useOutcomeState } from "../outcome/store";
import type { LoadedBoard } from "../types";
import { Assist } from "./Assist";
import { drawState, setDraw, useDrawState } from "./store";
import "../../../styles/board-draw.css";

const PANEL = 340; // the panel's width on a wide screen (board-outcome.css)
const EXAMPLES = [
  ["A flow", "Order -> Check?\nCheck? -> Ship: yes\nCheck? -> Tell customer: no"],
  ["A tree", "Launch\n  Product\n    Design\n    Build\n  Marketing\n    Website\n    Newsletter\n  Support"],
] as const;
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

export function openDraw(board: Pick<LoadedBoard, "boardId" | "setCommentsPanel" | "setFinder">) {
  board.setCommentsPanel(false);
  board.setFinder(null);
  setOutcome(board.boardId, { panel: false });
  setDraw(board.boardId, { open: true });
}

/** In the bar above the board, while Smart drawing is on. */
export function DrawButton({ board }: { board: LoadedBoard }) {
  const { boardId, smart, voting } = board;
  const { open } = useDrawState(boardId);
  if (!smart) return null;
  return (
    <button className="btn sm ghost" aria-label="Draw" aria-pressed={open} disabled={voting} title="Draw: write steps or a list and get a diagram. Nothing is added before you place it" onClick={() => (open ? setDraw(boardId, { open: false, edit: null }) : openDraw(board))}>
      <Workflow /> <span className="lbl">Draw</span>
    </button>
  );
}

/** In the toolbar above a selected drawing. */
export function EditDrawingButton({ board }: { board: LoadedBoard }) {
  const { boardId, smart, items, sel } = board;
  const ref = smart ? drawingOf(items, sel) : null;
  if (!ref) return null;
  const open = () => {
    const was = drawingSource(board.itemsRef.current, ref);
    openDraw(board);
    setDraw(boardId, { edit: { ref, text: was, was } });
    board.setSel(new Set()); // the preview is what is looked at now, not the toolbar
  };
  return (
    <>
      <button className="btn sm ghost" title="Change this drawing by its text" onClick={open}>
        <PencilRuler /> Edit drawing
      </button>
      <span className="b-sep" />
    </>
  );
}

/** The board again, with its Draw box: the words said for it wait there. */
function showDraw(boardId: string) {
  location.hash = `#/boards/${boardId}`;
  setTimeout(() => window.dispatchEvent(new Event("ppos:draw")), 1200); // the board is read first
}

/** Speaking into the Draw box (B-141): the words are put there to be corrected; placing stays yours.
 *  Not part of a share view. */
function DrawSpeak({ boardId, locked, box }: { boardId: string; locked: boolean; box: RefObject<HTMLTextAreaElement> }) {
  const speak = useVoiceTarget({
    scope: () => box.current?.closest("aside") ?? null, // the hold keys work anywhere in the panel
    owns: (el) => el === box.current,
    caret: () => (box.current ? fieldCaret(box.current) : null),
    place: { key: `draw:${boardId}`, boardId, locked, show: () => showDraw(boardId) },
    insert: (heard) => {
      const el = box.current;
      if (!el) return false;
      const from = el.selectionStart;
      const words = spaced(el.value.slice(0, from), heard);
      replaceRange(el, from, el.selectionEnd, words);
      el.setSelectionRange(from + words.length, from + words.length);
      return true;
    },
  });
  return speak.button ? <div className="bd-speak">{speak.button}</div> : null;
}

export function DrawPanel({ board }: { board: LoadedBoard }) {
  const { boardId, smart, voting, presenting, commentsPanel } = board;
  const { open } = useDrawState(boardId);
  const ideas = useOutcomeState(boardId).panel;
  const shown = open && smart && !voting && presenting === null && !commentsPanel && !ideas;
  // something else took its place: it closes (what was written stays)
  // "Draw a diagram" in the command menu
  const latest = useRef(board);
  latest.current = board;
  useEffect(() => {
    const ask = () => latest.current.smart && !latest.current.voting && latest.current.presenting === null && openDraw(latest.current);
    window.addEventListener("ppos:draw", ask);
    return () => window.removeEventListener("ppos:draw", ask);
  }, []);
  useEffect(() => {
    if (open && !shown) setDraw(boardId, { open: false, ghost: null });
  }, [open, shown, boardId]);
  return shown ? <Panel board={board} /> : null;
}

function Panel({ board }: { board: LoadedBoard }) {
  const { boardId, meta, items, itemsRef, commit, setSel, liveView, screen, setVp, announce, stage } = board;
  const { text: draft, edit } = useDrawState(boardId);
  const text = edit ? edit.text : draft;
  const setText = (t: string) => {
    const s = drawState(boardId);
    const next = t.slice(0, MAX_SOURCE);
    if (!s.edit) return setDraw(boardId, { text: next });
    // Undo (and Redo) of "Take in their changes" also goes back to what the text is compared with
    const { before, after } = s.edit.took ?? {};
    const was = before?.text === next ? before.was : after?.text === next ? after.was : s.edit.was;
    setDraw(boardId, { edit: { ...s.edit, text: next, was } });
  };
  const source = useDeferredValue(text);
  const diagram = useMemo(() => parseDiagram(source), [source]);
  const gone = !!edit && !drawingParts(items, edit.ref).boxes.length;

  // the drawing changed under the open text (another window, or by hand): say so; the text is never changed unasked
  const now = edit && !gone ? drawingSource(items, edit.ref) : null;
  const elsewhere = !!edit && now !== null && now !== edit.was;

  /** The part of the canvas that the panel does not cover. */
  const room = () => (screen.w > 640 ? { w: screen.w - PANEL, h: screen.h } : { w: screen.w, h: screen.h * 0.42 });
  /** Where a new drawing goes; it stays there while the text grows, as long as it fits. */
  const at = useRef<{ x: number; y: number } | null>(null);
  const home = useRef(liveView.current);
  const planFor = (now = itemsRef.current): Plan | null => {
    if (!diagram.nodes.length || gone) return null;
    if (edit) return changedDrawing(diagram, source, now, edit.ref, edit.was);
    const layout = arrange(diagram);
    const view = visibleBox(home.current, room().w, room().h);
    const held = at.current;
    const free = held && !now.some((i) => i.kind !== "connector" && i.kind !== "comment" && held.x < i.x + i.w + 24 && i.x < held.x + layout.w + 24 && held.y < i.y + i.h + 24 && i.y < held.y + layout.h + 24);
    at.current = free ? held : freePlace(now, view, layout.w, layout.h);
    return newDrawing(diagram, source, now, at.current, layout);
  };
  const plan = useMemo(() => planFor(), [diagram, items, gone, screen.w, screen.h]);
  useEffect(() => setDraw(boardId, { ghost: plan }), [plan, boardId]);
  useEffect(() => () => setDraw(boardId, { ghost: null }), [boardId]);

  // the view follows the preview when it does not fit, a moment after the typing pauses
  const moved = useRef<string | null>(null);
  useEffect(() => {
    if (!plan || (!plan.added.length && !plan.removed.length && !plan.changed.length && !edit)) return;
    const timer = setTimeout(() => {
      const box = [...plan.removed.filter((i) => i.kind !== "connector")].reduce<typeof plan.box>(union, plan.box);
      const space = room();
      const v = liveView.current;
      const seen = visibleBox(v, space.w, space.h);
      if (box.x >= seen.x && box.y >= seen.y && box.x + box.w <= seen.x + seen.w && box.y + box.h <= seen.y + seen.h) return;
      const next = fitBox(box, space.w, space.h, screen.w > 640 ? 64 : 24, 1);
      setVp(next);
      moved.current = JSON.stringify(liveView.current);
    }, 300);
    return () => clearTimeout(timer);
  }, [plan]);

  const area = useRef<HTMLTextAreaElement>(null);
  const [scroll, setScroll] = useState(0);
  useEffect(() => {
    area.current?.focus({ preventScroll: true });
  }, [edit?.ref.id]);

  const close = () => {
    setDraw(boardId, { open: false, edit: null, ghost: null });
    // back to where the board was, unless it was moved by hand meanwhile
    if (moved.current === JSON.stringify(liveView.current)) setVp(home.current);
    stage.current?.focus({ preventScroll: true });
  };
  const changes = plan ? plan.added.length + plan.removed.length + plan.changed.length : 0;
  const stale = source !== text;
  const ready = !!plan && !stale && (edit ? text !== edit.was || changes > 0 : true);
  const place = () => {
    if (!ready) return;
    const made = planFor()!; // from the board as it is this moment
    commit(made.items, { keep: "draw" });
    setSel(new Set(made.ids));
    setDraw(boardId, { open: false, edit: null, ghost: null, ...(!edit && { text: "" }) });
    announce(edit ? "Drawing updated. Press Control Z to undo." : `Drawing placed: ${many(made.ids.length, "box", "boxes")}. Press Control Z to undo.`);
    stage.current?.focus({ preventScroll: true });
  };
  const takeInTheirs = () => {
    const s = drawState(boardId).edit;
    const el = area.current;
    if (!s || !el) return;
    const theirs = drawingSource(itemsRef.current, s.ref);
    const merged = takeIn(s.text, s.was, theirs);
    if (merged === s.text) return void setDraw(boardId, { edit: { ...s, was: theirs } });
    setDraw(boardId, { edit: { ...s, was: theirs, took: { before: { text: s.text, was: s.was }, after: { text: merged, was: theirs } } } });
    // through the field itself, so that its own Undo takes it back
    el.focus();
    el.select();
    if (!document.execCommand("insertText", false, merged)) setText(merged);
  };
  const lost = plan && edit ? lostByRemoving(plan, items) : [];
  const goTo = (line: number) => {
    const el = area.current;
    if (!el) return;
    const lines = text.split("\n");
    const start = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
    el.focus();
    el.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
  };

  const bad = new Set(diagram.problems.map((p) => p.line));
  const summary = () => {
    if (!plan) return "";
    if (!edit) return `${many(diagram.nodes.length, "box", "boxes")}, ${many(diagram.edges.length, "arrow")}`;
    const boxes = (list: Plan["added"]) => list.filter((i) => i.kind !== "connector").length;
    const arrows = (list: Plan["added"]) => list.length - boxes(list);
    const said = [
      boxes(plan.added) && `${many(boxes(plan.added), "new box", "new boxes")}`,
      boxes(plan.removed) && `${many(boxes(plan.removed), "box", "boxes")} removed (marked red)`,
      boxes(plan.changed) && `${many(boxes(plan.changed), "box", "boxes")} changed`,
      (arrows(plan.added) || arrows(plan.removed) || arrows(plan.changed)) && "arrows updated",
    ].filter(Boolean);
    return said.length ? `${said.join(", ")}. The other boxes stay where they are.` : "Nothing on the board changes.";
  };
  const direction = diagram.direction;

  return (
    <aside
      className="b-comments-panel b-ideas b-draw-panel"
      role="complementary"
      aria-label="Draw"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          place();
        }
      }}
    >
      <div className="b-panel-head">
        <strong>{edit ? "Edit drawing" : "Draw"}</strong>
        <button type="button" className="btn icon sm ghost" aria-label="Close draw" onClick={close}>
          <X />
        </button>
      </div>
      <p className="faint bo-draw-about">{edit ? "Change the text. Boxes are matched by name, and words you wrote in a box stay." : "Write steps or a list. The preview on the board is added only when you place it."}</p>
      {gone && (
        <div className="wg-error" role="alert">
          This drawing is no longer on the board.{" "}
          <button type="button" className="btn sm" onClick={() => setDraw(boardId, { edit: null, text: text })}>
            Place it as a new one
          </button>
        </div>
      )}
      {elsewhere && (
        <div className="bd-moved" role="status">
          This drawing was changed in another window or on the board.{" "}
          <button type="button" className="btn sm" onClick={takeInTheirs}>
            Take in their changes
          </button>
        </div>
      )}
      {lost.map((l, n) => (
        <p key={n} className="bd-moved bd-lost">
          “{l.name}” has {l.what}; it will be removed.
        </p>
      ))}
      {!meta?.locked && !gone && (
        <Assist
          key={edit?.ref.id ?? "new"}
          boardId={boardId}
          text={text}
          now={() => {
            const s = drawState(boardId);
            return s.edit ? s.edit.text : s.text;
          }}
          setText={setText}
        />
      )}
      {!inShareView && <DrawSpeak boardId={boardId} locked={!!meta?.locked} box={area} />}
      <div className="bd-write">
        <div className="bd-marks" aria-hidden>
          {[...bad].map((line) => (
            <i key={line} style={{ top: `calc(var(--bd-pad) + ${line - 1} * var(--bd-line) - ${scroll}px)` }} />
          ))}
        </div>
        <textarea
          ref={area}
          className="textarea"
          aria-label="What to draw"
          wrap="off"
          spellCheck={false}
          value={text}
          placeholder={"Order -> Check -> Ship\nCheck -> Tell customer: no\nCheck?"}
          onChange={(e) => setText(e.target.value)}
          onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        />
      </div>
      <div className="bd-status" role="status" aria-live="polite">
        {summary()}
      </div>
      {diagram.problems.length > 0 && (
        <ul className="bd-problems" aria-label="Lines not understood">
          {diagram.problems.slice(0, 6).map((p) => (
            <li key={`${p.line}${p.why}`}>
              <button type="button" onClick={() => goTo(p.line)}>
                <b>Line {p.line}</b> “{p.text}”: {p.why}
              </button>
            </li>
          ))}
          {diagram.problems.length > 6 && <li className="faint">and {diagram.problems.length - 6} more</li>}
        </ul>
      )}
      {!edit && (
        <div className="bd-row">
          <span className="faint">Direction</span>
          <div className="segmented mini" role="group" aria-label="Direction">
            {(
              [
                [null, "Auto"],
                ["TD", "Down"],
                ["LR", "Right"],
              ] as [Direction | null, string][]
            ).map(([d, label]) => (
              <button key={label} type="button" aria-pressed={direction === d} onClick={() => setText(withDirection(text, d))}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {!text.trim() && (
        <div className="bd-help">
          <div className="bd-row">
            <span className="faint">Start from</span>
            {EXAMPLES.map(([label, example]) => (
              <button
                key={label}
                type="button"
                className="btn sm"
                onClick={() => {
                  setText(example);
                  area.current?.focus();
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <ul className="faint">
            <li>
              <code>A -&gt; B -&gt; C</code> steps, <code>A -&gt; B: yes</code> a label
            </li>
            <li>
              <code>Ready?</code> a decision
            </li>
            <li>indent lines for a tree</li>
            <li>Mermaid flowcharts work too</li>
          </ul>
        </div>
      )}
      <div className="bo-foot bd-foot">
        <button type="button" className="btn sm ghost" onClick={close}>
          Cancel
        </button>
        <button type="button" className="btn sm primary" disabled={!ready} title="Ctrl+Enter" onClick={place}>
          <Check /> {edit ? "Update" : "Place"}
        </button>
      </div>
    </aside>
  );
}
