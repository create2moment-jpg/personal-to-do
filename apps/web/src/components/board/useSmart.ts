import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { BoardItem } from "../../lib/board";
import { fitArrows } from "../../lib/boardFit";
import { diffStep } from "../../lib/boardHistory";
import type { WithGestures } from "./useBoardGestures";

/** What is shown and can be applied: the board as it would be, and the words for it. */
export interface Proposal {
  kind: "fit";
  text: string;
  next: BoardItem[];
  /** The items that would change. */
  changed: BoardItem[];
  apply: () => void;
  dismiss: () => void;
}

/** Smart drawing on this screen: "Fit arrows" for the selection. Nothing is changed before Apply; with the switch off
 *  none of it runs. */
export function useSmart(board: WithGestures) {
  const { smart, items, itemsRef, sel, drag, editing, cell, tool, presenting, voting, openComment, finder, update, announce, stage } = board;
  const [asked, setAsked] = useState<{ kind: "fit"; ids: Set<string> } | null>(null);
  const last = useRef(items);
  const busy = !!drag || !!editing || !!cell || tool !== "select" || presenting !== null || voting || !!openComment || finder !== null;

  // simply going on ends the preview
  useEffect(() => {
    if (busy || (!drag && last.current !== items && diffStep(last.current, items))) setAsked(null);
    last.current = items;
  }, [items, busy]);

  // another selection: what was asked for is over
  const picked = [...sel].sort().join(" ");
  useEffect(() => setAsked((a) => (a && [...a.ids].sort().join(" ") === picked ? a : null)), [picked]);

  const preview = useMemo(() => {
    if (!smart || busy) return null;
    if (asked) return fitArrows(items, asked.ids);
    return null;
  }, [smart, busy, asked, items]);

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
    const done = () => {
      setAsked(null);
      if ((document.activeElement as HTMLElement | null)?.closest(".b-smart-chip")) stage.current?.focus();
    };
    proposal = {
      kind: "fit",
      text: "Fit these arrows",
      next: preview,
      changed,
      apply: () => {
        done();
        take(preview);
        announce("Applied. Undo takes it back.");
      },
      dismiss: done,
    };
  }

  // Tab applies, Escape cancels; before the board's own keys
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
    setAsked({ kind: "fit", ids });
    announce("Preview shown. Tab applies, Escape cancels.");
  };
  return { proposal, fitSelected };
}
export type WithSmart = WithGestures & ReturnType<typeof useSmart>;
