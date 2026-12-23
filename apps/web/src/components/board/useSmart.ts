import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { Keep } from "../../lib/boardVersions";
import { type BoardItem, isBox } from "../../lib/board";
import { fitArrows } from "../../lib/boardFit";
import { diffStep, type Step } from "../../lib/boardHistory";
import { applyChanges, suggest, type Suggestion, tidyDrawing } from "../../lib/boardSuggest";
import { useDrawState } from "./draw/store";
import type { WithActions } from "./useBoardActions";

/** About this long after the last change a suggestion comes. */
const WAIT = 1000;
/** Turned down this often in a row, it stays quiet until the board is opened again. */
const ENOUGH = 3;
/** Where someone is typing. A focused checkbox, button or slider is not. */
const TEXT_FIELD = "textarea, [contenteditable='true'], input:not([type=checkbox], [type=radio], [type=button], [type=range], [type=color], [type=file])";

/** What is shown and can be applied: the board as it would be, and the words for it. */
export interface Proposal {
  kind: "suggestion" | "fit" | "tidy";
  text: string;
  next: BoardItem[];
  /** The items that would change. */
  changed: BoardItem[];
  apply: () => void;
  /** Would Tab apply it now? */
  tab: boolean;
  dismiss: () => void;
}

/** The boxes a step moved, added or resized. */
const touched = (s: Step) =>
  new Set(
    Object.entries(s.after).flatMap(([id, a]) => {
      const b = s.before[id];
      return a && isBox(a) && (!b || (["x", "y", "w", "h"] as const).some((k) => a[k] !== b[k])) ? [id] : [];
    }),
  );

/** Smart drawing on this screen: the quiet suggestion after a change, and "Fit arrows" and "Tidy drawing" for the
 *  selection. Nothing is changed before Apply; with the switch off none of it runs. */
export function useSmart(board: WithActions) {
  const { smart, items, itemsRef, sel, drag, editing, cell, tool, presenting, voting, openComment, finder, steps, history, update, announce, stage } = board;
  const [hint, setHint] = useState<Suggestion | null>(null);
  const [asked, setAsked] = useState<{ kind: "fit" | "tidy"; ids: Set<string> } | null>(null);
  const [left, setLeft] = useState(0); // a text field was left that a suggestion waited for
  const mind = useRef({ seen: new WeakSet<Step>(), pending: null as Set<string> | null, declined: new Set<string>(), no: 0, last: items });
  const drawing = useDrawState(board.boardId).open; // a drawing is being written: nothing else is suggested
  const busy = drawing || !!drag || !!editing || !!cell || tool !== "select" || presenting !== null || voting || !!openComment || finder !== null || !!steps || board.versionsOpen; // the numbers of the steps are no place for a chip

  // Read while rendering, so that it belongs to the items of the same render. The effect of a drag's last move can run
  // after the release has already recorded its step; reading it there used the step up, and nothing was suggested.
  const step = history.current.undo[history.current.undo.length - 1];
  useEffect(() => {
    const m = mind.current;
    const fresh = !!step && !m.seen.has(step);
    if (!smart) {
      if (step) m.seen.add(step);
      m.pending = null;
      m.last = items;
      setHint(null);
      return;
    }
    // while something is dragged the items change with every move: only the finished step counts
    if (!drag) {
      const changed = m.last !== items && !!diffStep(m.last, items);
      m.last = items;
      if (step) m.seen.add(step); // only where it is looked at: not in the middle of a drag
      const moved = fresh ? touched(step!) : null;
      if (moved?.size) m.pending = moved;
      else if (changed && !fresh) m.pending = null; // undo, or a change from elsewhere
      if (changed || moved?.size) {
        setHint(null);
        setAsked(null);
      }
    }
    if (busy) {
      setHint(null);
      setAsked(null);
      return;
    }
    if (!m.pending || m.no >= ENOUGH) return;
    let waiting: Element | null = null;
    const again = () => setLeft((n) => n + 1);
    const t = window.setTimeout(() => {
      const field = (document.activeElement as HTMLElement | null)?.closest(TEXT_FIELD);
      if (field) {
        waiting = field; // still typing: asked again once the field is left
        return waiting.addEventListener("focusout", again, { once: true });
      }
      const found = suggest(itemsRef.current, m.pending!, m.declined);
      m.pending = null;
      setHint(found);
      if (found) announce(`${found.text}? ${free.current() ? "Tab applies, " : ""}Escape dismisses.`);
    }, WAIT);
    return () => {
      window.clearTimeout(t);
      waiting?.removeEventListener("focusout", again);
    };
  }, [smart, items, drag, busy, step, left]);

  // another selection: what was asked for is over
  const picked = [...sel].sort().join(" ");
  useEffect(() => setAsked((a) => (a && [...a.ids].sort().join(" ") === picked ? a : null)), [picked]);

  const preview = useMemo(() => {
    if (!smart || busy) return null;
    if (asked) return asked.kind === "fit" ? fitArrows(items, asked.ids) : tidyDrawing(items, asked.ids);
    return hint ? applyChanges(items, hint.changes) : null;
  }, [smart, busy, asked, hint, items]);

  /** Put it on the board as one step. */
  const take = (next: BoardItem[], keep?: Keep) => {
    const now = new Map(itemsRef.current.map((i) => [i.id, i]));
    const by = new Map(next.filter((i) => now.get(i.id) !== i).map((i) => [i.id, i]));
    update([...by.keys()], (i) => {
      const n = by.get(i.id)!;
      return { x: n.x, y: n.y, w: n.w, h: n.h, style: n.style };
    }, { keep });
  };

  /** Tab keeps what it does: it adds a mind-map child to one sticky or shape, and it moves on from a control or an item.
   *  Only where it would do neither does it apply. */
  const tabFree = () => {
    const el = document.activeElement;
    const one = sel.size === 1 ? itemsRef.current.find((i) => sel.has(i.id)) : undefined;
    return (!el || el === document.body) && !(one && (one.kind === "sticky" || one.kind === "shape"));
  };
  const free = useRef(tabFree);
  free.current = tabFree;

  let proposal: Proposal | null = null;
  if (preview) {
    const changed = preview.filter((i, n) => i !== items[n]);
    const done = (turnedDown: boolean) => {
      if (!asked && hint) {
        const m = mind.current;
        if (turnedDown) {
          m.declined.add(hint.key);
          m.no++;
        } else m.no = 0;
      }
      setHint(null);
      setAsked(null);
      if ((document.activeElement as HTMLElement | null)?.closest(".b-smart-chip")) stage.current?.focus();
    };
    proposal = {
      kind: asked?.kind ?? "suggestion",
      text: asked ? (asked.kind === "fit" ? "Fit these arrows" : "Tidy this drawing") : hint!.text,
      next: preview,
      changed,
      tab: tabFree(),
      apply: () => {
        done(false);
        take(preview, asked?.kind === "tidy" ? "tidy" : undefined);
        announce("Applied. Undo takes it back.");
      },
      dismiss: () => done(true),
    };
  }

  // Escape turns down, Tab applies where it has nothing else to do; before the board's own keys
  const [, setFocusMoved] = useState(0);
  const latest = useRef(proposal);
  latest.current = proposal;
  const shown = !!proposal;
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      const p = latest.current;
      if (!p || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement;
      const onBoard = el === document.body || (!!stage.current?.contains(el) && !el.closest("input, textarea, select, button, a, [contenteditable='true']"));
      if (e.key === "Tab" && !e.shiftKey && free.current()) p.apply();
      else if (e.key === "Escape" && (onBoard || el.closest(".b-smart-chip, .b-toolbar"))) p.dismiss();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // the chip names Tab only while it holds, so it follows the focus
    const moved = () => requestAnimationFrame(() => setFocusMoved((n) => n + 1));
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("focusin", moved);
    window.addEventListener("focusout", moved);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("focusin", moved);
      window.removeEventListener("focusout", moved);
    };
  }, [shown]);

  const ask = (kind: "fit" | "tidy") => {
    const ids = new Set(sel);
    if (!(kind === "fit" ? fitArrows(items, ids) : tidyDrawing(items, ids))) return void toast(kind === "fit" ? "These arrows are fitted already" : "This drawing is tidy already");
    setHint(null);
    setAsked({ kind, ids });
    announce(`Preview shown. ${free.current() ? "Tab applies, " : ""}Escape cancels.`);
  };
  return { proposal, fitSelected: () => ask("fit"), tidySelected: () => ask("tidy") };
}
export type WithSmart = WithActions & ReturnType<typeof useSmart>;
