import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ArrowDown, ArrowUp, ChevronRight, ChevronsDownUp, ChevronsUpDown, Code, Copy, CopyPlus, FileOutput, Heading1, Heading2, Heading3, Info, List, ListChecks, ListOrdered, ListPlus, ListTodo, SquareArrowOutUpRight, SquareCheck, type LucideIcon, Quote, Trash2, Type } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { cx } from "../../lib/util";
import { blockAround, chunks, droppedBy, duplicate, kindOf, move, remove, sameUnit, serializerOf, turnable, turnInto, type TurnKind, type Unit } from "./blockModel";
import { hiddenSpans, nameOf } from "./blockNames";
import { foldableAt, foldablesOf, flip, foldAll } from "./folding";
import { MARK_KINDS, markLines, MARKS, toggleMark } from "./lineMarks";
import { lineAt } from "./makeTask";
import type { TextAsk } from "./moveText";
import { taskTieStorage } from "./taskTie";
import { TextSelection } from "@tiptap/pm/state";
import { offerTakeBack, offerUndo } from "./undoDelete";

export const TURN: { kind: TurnKind; label: string; icon: LucideIcon }[] = [
  { kind: "text", label: "Text", icon: Type },
  { kind: "h1", label: "Heading 1", icon: Heading1 },
  { kind: "h2", label: "Heading 2", icon: Heading2 },
  { kind: "h3", label: "Heading 3", icon: Heading3 },
  { kind: "bullets", label: "Bullet list", icon: List },
  { kind: "numbers", label: "Numbered list", icon: ListOrdered },
  { kind: "todo", label: "Checklist", icon: ListChecks },
  { kind: "quote", label: "Quote", icon: Quote },
  { kind: "code", label: "Code", icon: Code },
  { kind: "callout", label: "Callout", icon: Info },
  { kind: "toggle", label: "Toggle", icon: ChevronRight },
];

/** The menu of one block: what it can turn into, and what can be done with it. */
export function BlockMenu({ editor, held, anchor, focusFirst, onToNote, onUnit, onClose }: { editor: Editor; held: { unit: Unit; doc: PMNode }; anchor: HTMLElement; focusFirst: boolean; onToNote?: (ask: TextAsk) => void; onUnit: (u: Unit) => void; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const { unit } = held;
  const node = held.doc.nodeAt(unit.from);
  const hidden = hiddenSpans(editor);
  const stale = !sameUnit(held.doc, editor.state.doc, unit);
  // several blocks or items at once (selected, then Alt+Shift+M) can be moved, copied and deleted, not turned into something
  const several = unit.kind === "item" ? node?.nodeSize !== unit.to - unit.from : chunks(held.doc, hidden).filter((c) => c.from >= unit.from && c.to <= unit.to).length > 1;
  const can = useMemo(() => (stale || several ? new Set<TurnKind>() : turnable(editor.state, unit, TURN.map((t) => t.kind), serializerOf(editor))), [editor, unit, stale, several]); // eslint-disable-line react-hooks/exhaustive-deps
  const up = !stale && move(editor.state, unit, -1, hidden);
  const down = !stale && move(editor.state, unit, 1, hidden);
  const whole = unit.kind === "item" ? blockAround(held.doc, unit, hidden) : null;
  const fold = !stale && !several && unit.kind === "block" ? foldableAt(editor.state, unit.from) : null;
  const others = stale ? [] : foldablesOf(editor.state).filter((f) => f.count && f.pos !== fold?.pos);
  // the line this unit is (a paragraph, or the first paragraph of an item): a task can be made from it
  const para = stale || several || !node ? null : node.type.name === "paragraph" ? unit.from : (node.type.name === "taskItem" || node.type.name === "listItem") && node.firstChild?.type.name === "paragraph" ? unit.from + 1 : null;
  const line = para === null ? null : lineAt(editor.state, para + 1);
  const ties = taskTieStorage(editor);
  const tied = line?.tie ? ties?.refs.get(line.tie) : undefined;
  const task = tied && !tied.deleted_at ? tied : null;
  const make = (keep: boolean) => () => {
    close();
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, para! + 1)));
    ties?.make?.(keep);
  };
  // the lines a mark goes on: all of several selected blocks, else the first line of this one
  const all = stale ? [] : markLines(held.doc, unit.from, unit.to);
  const marking = several ? all.filter((l) => l.end > l.start) : all.slice(0, 1);
  const marked: [number, number] = several ? [unit.from, unit.to] : [marking[0]?.start ?? 0, marking[0]?.start ?? 0];
  const now = node && (unit.kind === "item" ? kindOf(held.doc.resolve(unit.from).parent) : kindOf(node));

  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const a = anchor.getBoundingClientRect();
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    // beside the handle, under it; above when there is no room; always inside the window
    const below = a.bottom + 4;
    const top = below + h <= innerHeight - 8 ? below : a.top - 4 - h >= 8 ? a.top - 4 - h : Math.max(8, innerHeight - h - 8);
    setPlace({ left: Math.max(8, Math.min(a.left, innerWidth - w - 8)), top });
  }, [anchor, unit]);

  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
  useEffect(() => {
    menu.current?.focus({ preventScroll: true });
    if (focusFirst) items()[0]?.focus({ preventScroll: true });
    const away = (e: Event) => {
      if (!menu.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    const gone = () => onClose();
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", gone);
    const scroll = (e: Event) => !menu.current?.contains(e.target as Node) && onClose();
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", gone);
      window.removeEventListener("scroll", scroll, true);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    onClose();
    if (!editor.isDestroyed) editor.view.focus();
  };
  /** Do it, if the block is still what it was when the menu opened (another tab may have changed the note meanwhile). */
  const act = (make: () => Transaction | null, first?: (before: PMNode) => void, then?: (before: PMNode) => void) => {
    const before = editor.state.doc;
    if (!editor.isEditable || !sameUnit(held.doc, before, unit)) {
      toast("The note changed meanwhile, so nothing was done", { description: "Open the menu again on the block you mean." });
      return close();
    }
    const tr = make();
    first?.(before);
    if (tr) editor.view.dispatch(tr);
    if (tr) then?.(before);
    close();
  };
  const step = (by: number | "first" | "last") => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = by === "first" ? 0 : by === "last" ? all.length - 1 : at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length;
    all[to]?.focus();
  };

  const turning = several ? [] : TURN.filter((t) => can.has(t.kind) || t.kind === now);
  return createPortal(
    <div
      ref={menu}
      className="nb-menu"
      role="menu"
      tabIndex={-1}
      aria-label={several ? "Menu of the selected blocks" : `${nameOf(node)} menu`}
      style={place ? { left: place.left, top: place.top } : { left: 0, top: 0, opacity: 0 }} // (not "hidden": that could not take the focus)
      onKeyDown={(e) => {
        e.stopPropagation(); // single letters are shortcuts of the page
        const inGrid = !!(document.activeElement as HTMLElement | null)?.closest(".nb-turn");
        if (e.key === "Escape" || e.key === "Tab") (e.preventDefault(), close());
        else if (e.key === "ArrowDown") (e.preventDefault(), step(inGrid ? 2 : 1));
        else if (e.key === "ArrowUp") (e.preventDefault(), step(inGrid ? -2 : -1));
        else if (e.key === "ArrowRight" && inGrid) (e.preventDefault(), step(1));
        else if (e.key === "ArrowLeft" && inGrid) (e.preventDefault(), step(-1));
        else if (e.key === "Home") (e.preventDefault(), step("first"));
        else if (e.key === "End") (e.preventDefault(), step("last"));
        else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const all = items();
          const at = all.indexOf(document.activeElement as HTMLButtonElement);
          [...all.slice(at + 1), ...all.slice(0, at + 1)].find((b) => b.textContent!.trim().toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
        }
      }}
    >
      {whole && (
        <div className="nb-scope" role="group" aria-label="What to change">
          <button type="button" role="menuitemradio" aria-checked="true" className="on">
            This item
          </button>
          <button type="button" role="menuitemradio" aria-checked="false" onClick={() => (onUnit(whole), menu.current?.focus())}>
            Whole list
          </button>
        </div>
      )}
      {turning.length > 1 || (turning.length === 1 && turning[0]!.kind !== now) ? (
        <>
          <div className="nb-label" id="nb-turn-label">
            Turn into
          </div>
          <div className="nb-turn" role="group" aria-labelledby="nb-turn-label">
            {turning.map((t) => (
              <button key={t.kind} type="button" role="menuitemradio" aria-checked={t.kind === now} className={cx(t.kind === now && "on")} onClick={() => (t.kind === now ? close() : act(() => turnInto(editor.state, unit, t.kind, serializerOf(editor)), undefined, (before) => {
                  const dropped = droppedBy(before, editor.state.doc, t.kind);
                  if (dropped) offerTakeBack(editor, before, `Turned into ${t.label.toLowerCase()}: ${dropped}`);
                }))}>
                <t.icon aria-hidden="true" /> {t.label}
              </button>
            ))}
          </div>
          <div className="nb-sep" role="separator" />
        </>
      ) : null}
      {!stale && marking.length > 0 && (
        <>
          <div className="nb-label" id="nb-mark-label">
            Mark
          </div>
          <div className="nb-turn" role="group" aria-labelledby="nb-mark-label">
            {MARK_KINDS.map((k) => {
              const on = marking.every((l) => l.marks.some((m) => m.kind === k));
              return (
                <button key={k} type="button" role="menuitemcheckbox" aria-checked={on} className={cx(on && "on")} title={MARKS[k].shown} onClick={() => act(() => toggleMark(editor.state, k, marked[0], marked[1]))}>
                  <span aria-hidden="true">{MARKS[k].sign}</span> {MARKS[k].name}
                </button>
              );
            })}
          </div>
          <div className="nb-sep" role="separator" />
        </>
      )}
      {line && ties?.make && (
        <>
          {task && (
            <>
              <button type="button" role="menuitem" onClick={() => (close(), ties.open?.(task.task_id))}>
                <SquareArrowOutUpRight aria-hidden="true" /> Open the task <kbd>Alt Enter</kbd>
              </button>
              <button type="button" role="menuitem" onClick={() => (close(), ties.toggle?.(task, task.status !== "done"))}>
                <SquareCheck aria-hidden="true" /> {task.status === "done" ? "Reopen the task" : "Mark the task done"}
              </button>
            </>
          )}
          {!(line.tie && line.kind === "check") && line.text && (
            <button type="button" role="menuitem" onClick={make(false)}>
              <ListTodo aria-hidden="true" /> Make a task
            </button>
          )}
          {line.kind === "plain" && !line.tie && line.text && (
            <button type="button" role="menuitem" onClick={make(true)}>
              <ListPlus aria-hidden="true" /> Make a task and keep it here
            </button>
          )}
          <div className="nb-sep" role="separator" />
        </>
      )}
      {(fold || others.length > 0) && (
        <>
          {fold && (
            <button type="button" role="menuitem" onClick={() => act(() => flip(editor.state, fold))}>
              <ChevronRight aria-hidden="true" /> {fold.folded ? `Unfold (${fold.count} hidden)` : fold.count ? "Fold" : "Write under it"} <kbd>Alt ⇧ F</kbd>
            </button>
          )}
          {others.some((f) => !f.folded) && (
            <button type="button" role="menuitem" onClick={() => act(() => foldAll(editor.state, true))}>
              <ChevronsDownUp aria-hidden="true" /> Fold all
            </button>
          )}
          {others.some((f) => f.folded) && (
            <button type="button" role="menuitem" onClick={() => act(() => foldAll(editor.state, false))}>
              <ChevronsUpDown aria-hidden="true" /> Unfold all
            </button>
          )}
          <div className="nb-sep" role="separator" />
        </>
      )}
      <button type="button" role="menuitem" disabled={!up} onClick={() => act(() => move(editor.state, unit, -1, hidden))}>
        <ArrowUp aria-hidden="true" /> Move up <kbd>Alt ⇧ ↑</kbd>
      </button>
      <button type="button" role="menuitem" disabled={!down} onClick={() => act(() => move(editor.state, unit, 1, hidden))}>
        <ArrowDown aria-hidden="true" /> Move down <kbd>Alt ⇧ ↓</kbd>
      </button>
      <button type="button" role="menuitem" disabled={stale} onClick={() => act(() => duplicate(editor.state, unit))}>
        <CopyPlus aria-hidden="true" /> Duplicate
      </button>
      {onToNote && (
        <>
          <button type="button" role="menuitem" disabled={stale} onClick={() => act(() => (onToNote({ op: "move", unit, doc: editor.state.doc }), null))}>
            <FileOutput aria-hidden="true" /> {fold?.folded && fold.kind === "heading" ? "Move section to note…" : "Move to note…"}
          </button>
          <button type="button" role="menuitem" disabled={stale} onClick={() => act(() => (onToNote({ op: "copy", unit, doc: editor.state.doc }), null))}>
            <Copy aria-hidden="true" /> Copy to note…
          </button>
        </>
      )}
      <button type="button" role="menuitem" className="danger" disabled={stale} onClick={() => act(() => remove(editor.state, unit), (before) => offerUndo(editor, before, unit, several ? "Blocks" : fold?.folded && fold.kind === "heading" ? "Section" : nameOf(node)))}>
        <Trash2 aria-hidden="true" /> {fold?.folded && fold.kind === "heading" ? `Delete with ${fold.count} hidden` : "Delete"}
      </button>
    </div>,
    document.body,
  );
}
