import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { type BoardItem, isBox } from "../../lib/board";
import { fitArrows } from "../../lib/boardFit";
import { diffStep, type Step } from "../../lib/boardHistory";
import { applyChanges, suggest, type Suggestion } from "../../lib/boardSuggest";
import type { WithGestures } from "./useBoardGestures";

/** About this long after the last change a suggestion comes. */
const WAIT = 1000;
/** Turned down this often in a row, it stays quiet until the board is opened again. */
const ENOUGH = 3;

/** What is shown and can be applied: the board as it would be, and the words for it. */
export interface Proposal {
  kind: "suggestion" | "fit";
  text: string;
  next: BoardItem[];
  /** The items that would change. */
  changed: BoardItem[];
  apply: () => void;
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

/** Smart drawing on this screen: the quiet suggestion after a change, and "Fit arrows" for the selection. Nothing is changed before Apply; with the switch off none of it runs. */
export function useSmart(board: WithGestures) {
  const { smart, items, itemsRef, sel, drag, editing, cell, tool, presenting, voting, openComment, finder, history, update, announce, stage } = board;
  const [hint, setHint] = useState<Suggestion | null>(null);
  const [asked, setAsked] = useState<{ kind: "fit"; ids: Set<string> } | null>(null);
  const mind = useRef({ seen: new WeakSet<Step>(), pending: null as Set<string> | null, declined: new Set<string>(), no: 0, last: items });
  const busy = !!drag || !!editing || !!cell || tool !== "select" || presenting !== null || voting || !!openComment || finder !== null;

  useEffect(() => {
    const m = mind.current;
    const step = history.current.undo[history.current.undo.length - 1];
    const fresh = !!step && !m.seen.has(step);
    if (step) m.seen.add(step);
    if (!smart) {
      m.pending = null;
      m.last = items;
      setHint(null);
      return;
    }
    // while something is dragged the items change with every move: only the finished step counts
    if (!drag) {
      const changed = m.last !== items && !!diffStep(m.last, items);
      m.last = items;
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
    const t = window.setTimeout(() => {
      if ((document.activeElement as HTMLElement | null)?.closest("input, textarea, [contenteditable='true']")) return; // still typing
      const found = suggest(itemsRef.current, m.pending!, m.declined);
      m.pending = null;
      setHint(found);
      if (found) announce(`${found.text}? Tab applies, Escape dismisses.`);
    }, WAIT);
    return () => window.clearTimeout(t);
  }, [smart, items, drag, busy]);

  // another selection: what was asked for is over
  const picked = [...sel].sort().join(" ");
  useEffect(() => setAsked((a) => (a && [...a.ids].sort().join(" ") === picked ? a : null)), [picked]);

  const preview = useMemo(() => {
    if (!smart || busy) return null;
    if (asked) return fitArrows(items, asked.ids);
    return hint ? applyChanges(items, hint.changes) : null;
  }, [smart, busy, asked, hint, items]);

  /** Put it on the board as one step. */
  const take = (next: BoardItem[]) => {
    const now = new Map(itemsRef.current.map((i) => [i.id, i]));
    const by = new Map(next.filter((i) => now.get(i.id) !== i).map((i) => [i.id, i]));
    update([...by.keys()], (i) => {
      const n = by.get(i.id)!;
      return { x: n.x, y: n.y, w: n.w, h: n.h, style: n.style };
    });
  };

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
      text: asked ? "Fit these arrows" : hint!.text,
      next: preview,
      changed,
      apply: () => {
        done(false);
        take(preview);
        announce("Applied. Undo takes it back.");
      },
      dismiss: () => done(true),
    };
  }

  // Tab applies, Escape turns down; before the board's own keys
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
      if (e.key === "Tab" && !e.shiftKey && onBoard) p.apply();
      else if (e.key === "Escape" && (onBoard || el.closest(".b-smart-chip, .b-toolbar"))) p.dismiss();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shown]);

  const fitSelected = () => {
    const ids = new Set(sel);
    if (!fitArrows(items, ids)) return void toast("These arrows are fitted already");
    setHint(null);
    setAsked({ kind: "fit", ids });
    announce("Preview shown. Tab applies, Escape cancels.");
  };
  return { proposal, fitSelected };
}
export type WithSmart = WithGestures & ReturnType<typeof useSmart>;
