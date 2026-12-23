import { toast } from "sonner";
import { inShareView } from "../../lib/shareView";
import { api } from "../../lib/api";
import { type BoardItem, DEFAULT_SIZE, newId, snap } from "../../lib/board";
import { arrowShape, holds } from "../../lib/boardArrows";
import { addGone, addGoneInMemory, clearGone, loadGone, storedGone } from "../../lib/boardGone";
import { conflictCopy, type ConflictPair } from "../../lib/boardSync";
import type { WithSaving } from "./useBoardSaving";

/** Two editors, one board: conflicts, items deleted elsewhere, and deletes that were refused. Nothing typed is ever discarded. */
export function useBoardConflicts(board: WithSaving) {
  const {
    boardId, setItems, setSel, editing, cellRef, setSaveState, announce, boardToasts, say, restoreRef, commitRef, pendingGone, confirmGoneRef,
    keepBothRef, goneRef, offerGoneRef, keptRef, stage, staleEdit, itemsRef, liveView, screen, focusItem, announceRef, persistRef, lockedRef, sync, flush,
    settle, commit,
  } = board;
  // ---- two editors, one item: nothing typed is ever discarded
  /** What keeps the user's side of a conflict: a copy next to the item (an arrow's label becomes a note beside the arrow; a changed
   *  arrow end becomes a second arrow). Nothing is returned when there is nothing to keep. */
  const keepersOf = (p: ConflictPair, byId: Map<string, BoardItem>, z: number): BoardItem[] => {
    const { mine, theirs } = p;
    if (mine.kind !== "connector") return [conflictCopy(mine, theirs, newId(), z)];
    const out: BoardItem[] = [];
    const at = arrowShape(theirs, byId);
    const all = p.fields.length ? p.fields : ["text"];
    if (all.includes("text") && mine.text.trim() && at) {
      const [w, h] = DEFAULT_SIZE.text;
      const { mid } = at;
      out.push({ id: newId(), kind: "text", x: snap(mid.x - w / 2, true), y: snap(mid.y + 14, true), w, h, z, text: mine.text, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null });
    }
    if ((all.includes("from_id") || all.includes("to_id")) && holds(mine, (id) => byId.has(id)) && (mine.from_id !== theirs.from_id || mine.to_id !== theirs.to_id)) {
      const { updated_at: _rev, ...rest } = mine;
      out.push({ ...rest, id: newId(), z: z + 0.5, text: "" });
    }
    return out;
  };
  keepBothRef.current = (pairs, why = "live") => {
    if (!pairs.length) return;
    const theirs = new Map(pairs.map((p) => [p.theirs.id, p.theirs]));
    const base = itemsRef.current.map((i) => theirs.get(i.id) ?? i);
    const baseById = new Map(base.map((i) => [i.id, i]));
    const top = Math.max(0, ...base.map((i) => i.z)) + 1;
    const kept = pairs.map((p, n) => ({ p, copies: keepersOf(p, baseById, top + n) }));
    const copies = kept.flatMap((k) => k.copies);
    const next = [...base, ...copies];
    itemsRef.current = next;
    setItems(next);
    for (const c of copies) sync.up.add(c.id);
    // a text box is open on an item that was just replaced: what is typed there when it closes goes into the copy, not over theirs
    for (const k of kept) {
      const id = k.p.theirs.id;
      if (k.copies[0] && (editing === id || cellRef.current?.id === id)) staleEdit.current.set(id, k.copies[0].id);
    }
    if (copies.length) {
      setSaveState("dirty");
      persistRef.current();
      flush();
    }
    const what = pairs.every((p) => p.mine.kind === "connector") ? "label" : "text";
    const n = pairs.length;
    announce(`${n === 1 ? "An item was" : `${n} items were`} ${why === "replay" ? "changed elsewhere since you last saw it" : "edited elsewhere at the same time"}. Your ${what} is kept in a copy next to it.`);
    say(why === "replay" ? (n === 1 ? "Unsaved text kept in a copy" : `${n} items have unsaved text kept in copies`) : n === 1 ? "Edited in two places at once" : `${n} items were edited in two places at once`, {
      description: `The other version is shown. What you typed is kept ${what === "label" ? "in a note next to the arrow" : "in a copy next to it"}.`,
      duration: 20_000,
      action: {
        label: "Use mine instead",
        onClick: () => {
          const drop = new Set(copies.map((c) => c.id));
          const byTheirs = new Map(kept.map((k) => [k.p.theirs.id, k.p]));
          commit(
            itemsRef.current
              .filter((i) => !drop.has(i.id))
              .map((i) => {
                const p = byTheirs.get(i.id);
                if (!p) return i;
                const patch: Record<string, unknown> = {};
                for (const f of p.fields.length ? p.fields : ["text"]) patch[f] = (p.mine as unknown as Record<string, unknown>)[f];
                return { ...i, ...patch } as BoardItem;
              }),
          );
        },
      },
    });
  };
  /** Offer Restore / Discard for items another tab deleted while this tab had edited them. It stays until one is chosen, and is kept in
   *  this browser (per board) so a closed board or a reload does not lose the typed text. */
  const offerGone = (list: BoardItem[], fresh: boolean) => {
    if (!list.length) return;
    if (fresh) {
      const ids = new Set(list.map((i) => i.id));
      const next = itemsRef.current.filter((i) => !ids.has(i.id));
      if (next.length !== itemsRef.current.length) {
        itemsRef.current = next;
        setItems(next);
      }
      setSel((p) => new Set([...p].filter((id) => !ids.has(id))));
      if (lockedRef.current) addGoneInMemory(boardId, list);
      else if (!addGone(boardId, list)) toast.error("Could not keep a copy of the deleted items in this browser", { description: "Its storage is full or blocked. Restore them now or copy their text; nothing older was removed.", duration: 20_000 });
      announce(`${list.length === 1 ? "An item" : `${list.length} items`} you edited ${list.length === 1 ? "was" : "were"} deleted elsewhere.`);
    }
    const all = loadGone(boardId);
    const shown = all.length ? all : list;
    if (!fresh) announce(`${shown.length === 1 ? "An item" : `${shown.length} items`} you edited here before ${shown.length === 1 ? "was" : "were"} deleted on another tab or device. Choose Restore or Discard. Leaving the board keeps ${shown.length === 1 ? "it" : "them"} for later.`);
    // one that is up already is changed in place: dismissed and made again at once it would be swallowed, and the text never offered
    boardToasts.current.add(`board-gone-${boardId}`);
    toast(shown.length === 1 ? "This item was deleted on another tab or device" : `${shown.length} items were deleted on another tab or device`, {
      id: `board-gone-${boardId}`,
      description:
        lockedRef.current && storedGone(boardId).length
          ? "Its text was kept in this browser unencrypted from before the board was locked. Restore it (it is saved encrypted) or discard it; either removes that copy."
          : lockedRef.current
            ? "Your last change to it was not kept. Restore it or discard it. This board is locked, so it is kept only until you close or reload this page."
            : "Your last change to it was not kept. Restore it to bring it back as you had it, or discard it. Leaving the board keeps it for later.",
      duration: Infinity,
      closeButton: false, // no way to dismiss it without choosing
      action: {
        label: "Restore",
        onClick: () => {
          toast.dismiss(`board-gone-${boardId}`);
          void restoreRef.current(shown);
        },
      },
      cancel: {
        label: "Discard",
        onClick: () => {
          toast.dismiss(`board-gone-${boardId}`);
          clearGone(boardId, shown.map((i) => i.id));
          for (const i of shown) pendingGone.current.delete(i.id);
        },
      },
    });
  };
  /** The toast that was just dismissed is still leaving: a new one with the same id made at once would be swallowed. */
  const reofferSoon = () => void setTimeout(() => offerGoneRef.current(), 600);
  goneRef.current = (list) => offerGone(list, true);
  // (not in a share view: what was deleted before is offered, with its words, in the main window)
  offerGoneRef.current = () => void (inShareView || offerGone(loadGone(boardId), false));
  /** Restore what the "deleted elsewhere" toast offered. Nothing typed is lost: an item that is back already (another device undid the delete,
   *  or restored it first) keeps this tab's text in a copy next to it; a comment or arrow whose item is gone too becomes a note of its own.
   *  The stash is cleared only for what the server has confirmed. */
  restoreRef.current = async (list) => {
    // what the server holds right now decides what is "back already" and which anchors still exist (this tab may not have polled yet)
    let server: Map<string, BoardItem>;
    try {
      server = new Map((await api.board(boardId)).items.map((i) => [i.id, i]));
    } catch {
      toast.error("Could not check the board", { id: "board-restore-failed", description: `Your text is still kept in this ${lockedRef.current ? "page" : "browser"}. Choose Restore again when the connection is back.`, duration: 15_000 });
      reofferSoon();
      return;
    }
    const stashIds = new Set(list.map((i) => i.id));
    // an item still on this screen that the server no longer holds is a stale copy: the stashed one replaces it
    const cur = itemsRef.current.filter((i) => !stashIds.has(i.id) || server.has(i.id));
    const byId = new Map(cur.map((i) => [i.id, i]));
    for (const [id, i] of server) if (!byId.has(id)) byId.set(id, i);
    // an anchor counts only if the server holds it, or it is new here and still to be saved (an older copy on this screen was deleted elsewhere)
    const present = new Set([...byId.keys()].filter((id) => server.has(id) || !sync.baseOf(id)));
    const rank = (i: BoardItem) => (i.kind === "connector" ? 1 : i.kind === "comment" ? 2 : 0);
    let z = Math.max(0, ...cur.map((i) => i.z)) + 1;
    const vp = liveView.current;
    const view = { x: (screen.w / 2 - vp.x) / vp.zoom, y: (screen.h / 2 - vp.y) / vp.zoom };
    const add: BoardItem[] = [];
    const carried = new Map<string, string[]>(); // stashed id -> the ids on the board that now hold its text
    let back = 0;
    let already = 0;
    let copies = 0;
    let notes = 0;
    for (const stashed of [...list].sort((a, b) => rank(a) - rank(b))) {
      const { updated_at: _rev, ...mine } = stashed;
      const notesOf = (i: { style: BoardItem["style"] }) => String(i.style.notes ?? ""); // a frame's speaker notes are typed words too
      const typed = mine.text.trim().length > 0 || notesOf(mine).length > 0;
      const earlier = pendingGone.current.get(mine.id);
      if (earlier && earlier.ids.every((id) => itemsRef.current.some((i) => i.id === id))) {
        carried.set(mine.id, earlier.ids); // restored a moment ago and still being saved: never a second copy
        continue;
      }
      const now = server.get(mine.id) ?? add.find((a) => a.id === mine.id);
      if (now) {
        // it is back already (an undo elsewhere, or another Restore): this tab's words must not be thrown away
        if (!typed || (now.text === mine.text && notesOf(now) === notesOf(mine))) {
          already++;
          carried.set(mine.id, []); // the server holds it
          continue;
        }
        // a copy of exactly this text already sits on the board (an earlier Restore whose save was replayed after a reload): no second one
        if (typed && [...byId.values(), ...add].some((o) => o.id !== mine.id && o.id !== now.id && o.text === mine.text && notesOf(o) === notesOf(mine))) {
          already++;
          carried.set(mine.id, []);
          continue;
        }
        const keep = keepersOf({ mine: mine as BoardItem, theirs: now, fields: ["text"] }, new Map([...byId, ...add.map((a) => [a.id, a] as const)]), z++);
        if (!keep.length) {
          // an arrow whose ends are gone has nowhere to put a label: it becomes a note
          notes++;
          const [w, h] = DEFAULT_SIZE.text;
          const note: BoardItem = { ...(mine as BoardItem), id: newId(), kind: "text", x: snap(view.x - w / 2 + 24 * notes, true), y: snap(view.y - h / 2 + 24 * notes, true), w, h, z: z++, color: null, style: {}, from_id: null, to_id: null };
          add.push(note);
          carried.set(mine.id, [note.id]);
          continue;
        }
        add.push(...keep);
        copies++;
        carried.set(mine.id, keep.map((k) => k.id));
        continue;
      }
      const orphan = (mine.kind === "comment" && !!mine.to_id && !present.has(mine.to_id)) || (mine.kind === "connector" && !holds(mine as BoardItem, (id) => present.has(id)));
      if (orphan) {
        // the item it hung on is gone too: what was typed becomes a note of its own, in the middle of the view
        if (!typed) {
          carried.set(mine.id, []);
          continue;
        }
        if ([...byId.values(), ...add].some((o) => o.id !== mine.id && o.text === mine.text)) {
          already++;
          carried.set(mine.id, []);
          continue;
        }
        notes++;
        const kind = mine.kind === "comment" ? "sticky" : "text";
        const [w, h] = DEFAULT_SIZE[kind];
        const note: BoardItem = { ...(mine as BoardItem), id: newId(), kind, x: snap(view.x - w / 2 + 24 * notes, true), y: snap(view.y - h / 2 + 24 * notes, true), w, h, z: z++, color: kind === "sticky" ? "yellow" : null, style: {}, from_id: null, to_id: null };
        add.push(note);
        carried.set(mine.id, [note.id]);
        continue;
      }
      add.push(mine as BoardItem);
      present.add(mine.id);
      carried.set(mine.id, [mine.id]);
      back++;
    }
    if (add.length || cur.length !== itemsRef.current.length) commitRef.current([...cur, ...add]);
    await settle();
    const parts: string[] = [];
    if (back) parts.push(back === 1 ? "It is back as you had it." : `${back} items are back as you had them.`);
    if (already) parts.push(already === 1 ? "It had already been brought back elsewhere, with the same text." : `${already} had already been brought back elsewhere.`);
    if (copies) parts.push(`It was already back with other text, so what you typed is kept in ${copies === 1 ? "a copy" : "copies"} next to it.`);
    if (notes) parts.push(`${notes === 1 ? "The item it was attached to is gone too, so your text is now a note" : `${notes} items were attached to something that is gone too, so your text is now in notes`} in the middle of the view.`);
    const title = copies || notes ? "Restored, with your text kept" : already && !back ? "Already restored" : back === 1 ? "Item restored" : "Items restored";
    const msg = parts.join(" ") || "Nothing needed restoring.";
    // only what the server now holds may leave the stash; the rest stays until a later save confirms it
    for (const [id, ids] of carried) if (ids.length) pendingGone.current.set(id, { ids, title, msg });
    const stillOpen = carriedStillPending(carried);
    clearGone(boardId, [...carried.keys()].filter((id) => !stillOpen.includes(id)));
    for (const id of carried.keys()) if (!stillOpen.includes(id)) pendingGone.current.delete(id);
    if (stillOpen.length) {
      toast.error("Not saved yet", { id: "board-restore-failed", description: `What you typed is kept in this ${lockedRef.current ? "page" : "browser"} and is sent again automatically. It stays on offer until the board has saved it.`, duration: 15_000 });
      reofferSoon();
      return;
    }
    say(title, { description: msg, duration: 12_000 });
    announce(msg);
  };
  /** Stashed ids whose carrying items the server does not hold yet. */
  const carriedStillPending = (carried: Map<string, string[]>) => {
    const held = (id: string) => itemsRef.current.some((i) => i.id === id) && !!sync.baseOf(id);
    return [...carried].filter(([, ids]) => !ids.every(held)).map(([id]) => id);
  };
  confirmGoneRef.current = () => {
    // a restore whose save had failed: now that the board has saved, release what the server holds
    const pend = pendingGone.current;
    if (!pend.size) return;
    const open = new Set(carriedStillPending(new Map([...pend].map(([id, v]) => [id, v.ids]))));
    const done = [...pend].filter(([id]) => !open.has(id));
    if (!done.length) return;
    clearGone(boardId, done.map(([id]) => id));
    for (const [id] of done) pend.delete(id);
    if (!pend.size) toast.dismiss(`board-gone-${boardId}`);
    toast.dismiss("board-restore-failed");
    say(done[0]![1].title, { description: done[0]![1].msg, duration: 12_000 });
    announce(done[0]![1].msg);
  };
  keptRef.current = (list) => {
    // deleted here, but another tab saved the item after this one last saw it (or put an arrow or comment on it): it stays, as the other tab left it
    const have = new Set(itemsRef.current.map((i) => i.id));
    const back = list.filter((i) => !have.has(i.id));
    if (back.length) {
      const next = [...itemsRef.current, ...back];
      itemsRef.current = next;
      setItems(next);
    }
    const main = list.filter((i) => i.kind !== "connector" && i.kind !== "comment");
    const n = main.length || list.length;
    const extra = list.length - main.length; // arrows and comments that stayed with them
    announce(`${n === 1 ? "An item" : `${n} items`} you deleted ${n === 1 ? "was" : "were"} changed on another tab or device and ${n === 1 ? "was" : "were"} kept.`);
    say(n === 1 ? "Not deleted: changed on another tab" : `${n} items not deleted: changed on another tab`, {
      description: `Another tab or device changed ${n === 1 ? "it" : "them"}, or added an arrow or comment to ${n === 1 ? "it" : "them"}, after you last saw ${n === 1 ? "it" : "them"}, so ${n === 1 ? "it was" : "they were"} kept${extra ? ` with ${extra === 1 ? "that arrow or comment" : `${extra} arrows and comments`}` : ""}.`,
      duration: 20_000,
      action: { label: "Delete anyway", onClick: () => commit(itemsRef.current.filter((i) => !list.some((k) => k.id === i.id))) },
    });
    // keyboard and screen-reader users must not lose their place: focus goes to the item that stayed
    const first = main[0] ?? list[0];
    const active = document.activeElement as HTMLElement | null;
    const typing = !!active?.closest?.(".b-editor, input, textarea, [contenteditable=true]");
    if (first && !typing && (!active || active === document.body || !!stage.current?.contains(active))) requestAnimationFrame(() => focusItem(first.id));
  };
  announceRef.current = (r) => {
    if (r.keptDeletes.length) keptRef.current(r.keptDeletes);
    if (r.changed) toast("Restored your last edits", { description: "They were not yet saved when the page closed." });
    if (r.conflicts.length) keepBothRef.current(r.conflicts, "replay");
    if (r.deletedElsewhere.length) goneRef.current(r.deletedElsewhere);
  };
  return {
    reofferSoon,
  };
}
export type WithConflicts = WithSaving & ReturnType<typeof useBoardConflicts>;
