import type { BoardMeta } from "../../lib/board";
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../../lib/api";
import { apiFetch } from "../../lib/bind";
import { type BoardItem, clampItem, clampPlace, clearFitCache, MAX_TEXT, refusedWhy } from "../../lib/board";
import { holds, mendArrow } from "../../lib/boardArrows";
import { describeSaveError } from "../../lib/noteSaver";
import { isRestored, RESTORED_MESSAGE } from "../../lib/restoreGuard";
import { leftBehind, readableGone, showBoard } from "../../lib/boardReadable";
import { checkHeldEdits, heldText, holdEdits, isHeld, onHeldReleased, setUndoable, takeHeldEdits, watchBoard, without } from "../../lib/boardHeld";
import { diffStep } from "../../lib/boardHistory";
import { BoardSync, claimOutboxes, claimTabId, listOutboxes, type Outbox, releaseOutboxes, replayAll, saveOutbox, type SendError, tabId, takeLease } from "../../lib/boardSync";
import type { Keep } from "../../lib/boardVersions";
import { lockFoundShut, type LockStatus, onUnlocked } from "../../lib/lock";
import { lockClock, lockWasOpen, stillCounts } from "../../lib/lockOrder";
import { onLockSignal, sendLockSignal } from "../../lib/lockSignal";
import { askBeforeLosing, registerFlush, registerUnsaved } from "../../lib/unsaved";
import { debounce } from "../../lib/util";
import { restoreBoard } from "../boardTrash";
import { dropStroke } from "./pen/stroke";
import { boardClipLocked } from "./useBoardState";
import type { WithView } from "./useBoardView";

/** The sync object of the board screen that is open right now, per board (an older one may still be finishing). */
const activeSyncs = new Map<string, BoardSync>();

/**
 * The board turned out to be locked elsewhere, and the lock closed: the same is done as when that is heard of. It gives way to
 * the locked screen, what is unsaved waits in this page, and the password box does not open by itself (it would take the
 * letters being typed).
 */
function lockedElsewhere(boardId: string, qc: QueryClient, known: boolean) {
  lockFoundShut();
  if (!known) sendLockSignal({ type: "item-locked", kind: "board", id: boardId });
  void qc.invalidateQueries({ queryKey: ["lock"] });
}

/** A board was left with changes that are not saved yet and only in this page (it is locked, or the browser took no copy): say so
 *  (a save that is just running gets a moment first). */
function sayHeld(boardId: string, title: string, open: () => void, locked = true) {
  if (locked) lockFoundShut(); // an unlock elsewhere, also a quick one, is then heard of and the edits are stored
  setTimeout(async () => {
    const readable = await leftBehind(boardId).catch(() => false); // a closed tab's copy, which is part of it or waits as well
    if (!isHeld(boardId)) return;
    readableGone(boardId); // one message for this board
    const id = `board-held-${boardId}`;
    const off = onHeldReleased((b) => {
      if (b !== boardId) return;
      off();
      toast.dismiss(id);
    });
    toast(`Not saved yet: “${title}”`, {
      id,
      description: !locked
        ? "This browser could not keep a copy (its storage is full or blocked, or they are too large), so your latest changes are only in this page. Open the board to save them. Closing or reloading this page would lose them."
        : readable
        ? "This board is locked, and your latest changes wait in this page. Text from a closed tab is also still readable in this browser. Open the board to save both. Closing or reloading this page would lose your latest changes."
        : "This board is locked, so your latest changes are kept only in this page. Open the board to save them. Closing or reloading this page would lose them.",
      duration: Infinity,
      closeButton: false, // it stays until they are saved or discarded
      action: { label: "Open board", onClick: open },
      cancel: { label: "Discard", onClick: () => void discardHeld(boardId, title, open) },
    });
  }, 1500);
}

const UNDO_MS = 20_000;
/** What was discarded a moment ago and can still be brought back, per board. */
const discards = new Map<string, { hide: () => void; end: () => void }>();
/** "Discard": the edits are thrown away, with what they held (only while the lock is open: locked text is not shown) and Undo. */
async function discardHeld(boardId: string, title: string, open: () => void) {
  const left = takeHeldEdits(boardId);
  if (!left) return;
  releaseOutboxes(boardId, tabId(), left.adopted); // stored copies of closed tabs that are part of it, or they would come back
  readableGone(boardId);
  const id = `board-discarded-${boardId}`;
  const n = left.box.up.length + left.box.del.length;
  const text = heldText(left.box);
  let shown: boolean | null = null;
  const show = (visible: boolean) => {
    if (shown === visible || discards.get(boardId) !== me) return;
    shown = visible;
    toast(`Discarded: ${n} unsaved change${n === 1 ? "" : "s"} to “${title}”`, {
      id,
      description: !text ? undefined : visible ? `The text was ${text.length > 600 ? `${text.slice(0, 600)}…` : text}` : "The text is not shown here, because the lock is closed. Undo and open the board to see it.",
      duration: Infinity, // it ends with the Undo (below)
      onDismiss: () => me.end(),
      action: {
        label: "Undo",
        onClick: () => {
          me.end();
          holdEdits(boardId, { box: () => left.box, meta: left.meta, items: () => left.items, adopted: [], retry: () => undefined, stop: () => undefined });
          sayHeld(boardId, title, open, locked);
        },
      },
    });
  };
  const locked = left.meta?.locked !== false;
  const isOpen = () => !locked ? Promise.resolve(true) : api.lockStatus().then((s) => s.unlocked, () => false);
  const timer = setTimeout(() => me.end(), UNDO_MS);
  // the lock can close by itself, or in another browser
  const watch = setInterval(() => shown && void isOpen().then((o) => !o && me.hide()), 2000);
  const me = {
    /** The lock closed: the text goes, the Undo stays. */
    hide: () => locked && show(false),
    end: () => {
      if (discards.get(boardId) !== me) return;
      clearTimeout(timer);
      clearInterval(watch);
      discards.delete(boardId);
      setUndoable(boardId, false);
      toast.dismiss(id);
    },
  };
  discards.get(boardId)?.end();
  discards.set(boardId, me);
  setUndoable(boardId, true);
  const visible = await isOpen();
  if (shown === null) show(visible); // (else the lock closed meanwhile)
}
onLockSignal((s) => {
  if (s.type === "lock-closed") for (const d of discards.values()) d.hide();
});

/** What to do when a board is locked, per board: set by the screen that shows it, or showed it last and may still be saving. */
const lockHandlers = new Map<string, () => void>();
// A board was locked, here or in another window: from now on this window keeps no readable copy of its text.
onLockSignal((s) => {
  if (s.type !== "item-locked" || s.kind !== "board") return;
  const screen = lockHandlers.get(s.id);
  if (screen) return screen();
  // no screen since this page was loaded, but this tab's copy from before a reload: the page keeps it instead
  const box = listOutboxes(s.id).find((o) => o.tab === tabId())?.box;
  if (!box) return;
  holdEdits(s.id, { box: () => box, meta: null, items: () => [], adopted: [], retry: () => undefined, stop: () => undefined });
  saveOutbox(s.id, null);
  sayHeld(s.id, "Locked board", () => void (location.hash = `#/boards/${s.id}`));
});

/** Loading and saving a board, and everything that keeps typed text safe: the browser's copy, leaving, the lock, deleted boards.
 *  The rules are in docs/specs/board-sync.md. */
export function useBoardSaving(board: WithView) {
  const {
    boardId, ui, qc, meta, setMeta, setItems, setRefs, setSel, editing, setEditing, cell, cellRef, flushDraftsRef, setCellBoth, drag, setDrag, saveStateRef,
    setSaveState, say, commitRef, confirmGoneRef, keepBothRef, goneRef, offerGoneRef, keptRef, editingRef, openCommentRef, history, itemsRef, setClip,
    openComment, setOpenComment, vp, setFinder, presenting, setVp, presentingRef, setVersionsOpen,
  } = board;
  // ---- load
  const [lockedOut, setLockedOut] = useState(false);
  /** The board was deleted in another tab or on another device. */
  const [boardGone, setBoardGone] = useState(false);
  const [goneForGood, setGoneForGood] = useState(false); // deleted for good: nothing to wait for
  /** It is not known whether the deleted board was locked (it is gone for good, or the list could not be read). */
  const [lockUnknown, setLockUnknown] = useState(false);
  /** The board could not be loaded (offline, server error): say so, with a way to try again. */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** This browser tab's id and the outboxes of closed or crashed tabs this one has taken over (removed once the server has them). */
  const tabRef = useRef("");
  const adopted = useRef<{ key: string; tab: string; box?: Outbox | null }[]>([]);
  const announceRef = useRef<(r: ReturnType<typeof replayAll>) => void>(() => undefined);
  const announceReplay = (r: ReturnType<typeof replayAll>) => announceRef.current(r);
  const persistRef = useRef<() => void>(() => undefined);
  /** What was unsaved when the board turned out to be deleted: kept in memory (storage may be full, or the board locked) until replayed. */
  const pendingBox = useRef<ReturnType<BoardSync["outbox"]> | null>(null);
  /** The last read of the board was refused because the lock is closed. */
  const lockRefused = useRef(false);
  /** `pendingBox` was read from the browser's storage and is still there. */
  const copyInBrowser = useRef(false);
  const persistOutbox = () => persistRef.current();
  /** Whether this board is locked, known the moment it is read (before the next render): locked text never goes to storage. */
  const lockedRef = useRef(false);
  /** How often this board was locked while this screen was open. */
  const lockCount = useRef(0);
  /** What was on screen when a lock closed on a deleted board, so it can still be saved as a new one. */
  const goneCopy = useRef<BoardItem[]>([]);
  /** The lock closed and the items were cleared from this screen: the unsaved edits are in `pendingBox`, no longer in the sync. */
  const wiped = useRef(false);
  /** Its unsaved edits were taken over or discarded after it closed: this screen has none any more. */
  const handedOver = useRef(false);
  /** This screen was closed (its last saves may still be running). */
  const closed = useRef(false);
  const unsavedHere = () => !wiped.current && (syncRef.current.dirty || syncRef.current.sending.size > 0);
  /** A locked board's unsaved edits (open text boxes first) are put aside in memory, before anything clears or replaces the items. */
  const setAside = () => {
    flushDraftsRef.current();
    if (unsavedHere()) pendingBox.current = syncRef.current.outbox(itemsRef.current);
  };
  useEffect(
    () =>
      watchBoard(boardId, () => {
        const box = lockedRef.current ? (pendingBox.current ?? (unsavedHere() ? syncRef.current.outbox(itemsRef.current) : null)) : null;
        if (!box || !(box.up.length + box.del.length)) return null;
        const drop = (taken: Set<string>) => {
          const rest = without(box, taken);
          pendingBox.current = rest.up.length + rest.del.length ? rest : null;
          syncRef.current.up = new Set();
          syncRef.current.del = new Set();
        };
        return { title: metaRef.current?.title ?? "Locked board", items: box.up.map((u) => u.item), removed: box.del.length, drop };
      }),
    [boardId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  /** What is known about a board that is not there: "Recently deleted" (or the list, when it is back) has its title and whether it was locked. */
  const lookUpDeleted = async (): Promise<{ board: BoardMeta | null; forGood: boolean; lockUnknown: boolean }> => {
    const trash = await api.deletedBoards().catch(() => null);
    let board: BoardMeta | null = trash?.find((b) => b.id === boardId) ?? null;
    // not there: gone for good, or brought back a moment ago
    const live = trash && !board ? await api.boards().catch(() => null) : null;
    board ??= live?.find((b) => b.id === boardId) ?? null;
    if (board) return { board, forGood: false, lockUnknown: false };
    const lock = await api.lockStatus().catch(() => null);
    return { board: null, forGood: !!live, lockUnknown: !lock || lock.configured }; // without a lock nothing was ever locked
  };
  /** Only ever from open to locked: what was on a locked board stays behind the lock, whatever a later answer says. */
  const knowDeleted = (about: Awaited<ReturnType<typeof lookUpDeleted>>) => {
    const { board } = about;
    if (board) {
      if (board.locked && !lockedRef.current) {
        lockedRef.current = true;
        // the text this page has is not left readable in the browser (a copy from before the page was loaded stays: it may be the only one)
        if (!copyInBrowser.current) {
          flushDraftsRef.current();
          saveOutbox(boardId, null);
        }
      }
      setMeta((m) => ({ ...(m ?? board), locked: lockedRef.current }));
    }
    setLockUnknown(about.lockUnknown);
    setGoneForGood((g) => about.forGood || (g && !board));
  };
  const lookAgain = async () => {
    const about = await lookUpDeleted();
    knowDeleted(about);
    return about;
  };
  const load = useCallback(
    async (opts: { keepView?: boolean; restoring?: boolean } = {}): Promise<boolean> => {
      // restored data: locked text held here is read and kept from the message at the top, never replayed onto the board
      if (isRestored() && (isHeld(boardId) || (lockedRef.current && pendingBox.current))) return void setLockedOut(true), false;
      discards.get(boardId)?.end(); // the board is on screen: an Undo for what was discarded before would come too late
      // this locked board was left with unsaved edits, which waited in memory: they belong to this screen again
      const left = takeHeldEdits(boardId);
      if (left) {
        pendingBox.current = left.box;
        goneCopy.current = left.items;
        adopted.current = left.adopted;
        lockedRef.current = left.meta?.locked ?? true;
      }
      const sync = syncRef.current;
      const onScreen = itemsRef.current.length > 0; // then the view is where the person has it by now: it stays
      let r: Awaited<ReturnType<typeof api.board>>;
      let locksBefore: number;
      let claimed: Awaited<ReturnType<typeof claimOutboxes>>;
      for (;;) {
        const overtaken = sync.overtaken();
        locksBefore = lockCount.current;
        const asked = lockClock();
        try {
          lockRefused.current = false;
          r = await api.board(boardId);
          // it could be read, so the lock was open: an older "closed" in the cache must not lock the screen again
          if (r.board.locked) {
            lockWasOpen(asked);
            const known = qc.getQueryData<LockStatus>(["lock"]);
            if (known && !stillCounts(known)) void qc.invalidateQueries({ queryKey: ["lock"] });
          }
        } catch (e) {
          if (e instanceof ApiError && e.status === 423) {
            lockRefused.current = true;
            setAside(); // the screen is about to be replaced by the locked panel
            return void setLockedOut(true), false;
          }
          if (e instanceof ApiError && e.status === 404) {
            const about = await lookUpDeleted();
            if (left?.meta) setMeta(left.meta); // its title, and that it is locked
            // what was typed before this page was loaded can be put into a new board
            else if (!onScreen && !pendingBox.current) {
              if (!tabRef.current) tabRef.current = await claimTabId();
              // this tab's own copy, else the newest one of a closed tab; another one stays and is found at the next visit
              const found = await claimOutboxes(boardId, tabRef.current, { lease: false });
              // (one that another window has on its screen right now is that window's: the next one then)
              const c = found.find((o) => o.tab === tabRef.current) ?? found.sort((a, b) => b.box.at - a.box.at).find((o) => takeLease(boardId, o.tab, tabRef.current, Date.now()));
              if (c) {
                pendingBox.current = c.box;
                copyInBrowser.current = true;
                if (c.tab !== tabRef.current) adopted.current = [c];
              }
            }
            knowDeleted(about);
            return void setBoardGone(true), false;
          }
          if (opts.keepView) return false; // a quiet check while the board is on screen: the connection banner says so
          return void setLoadError((e as Error).message || "The board could not be loaded."), false;
        }
        // Unsaved edits of this tab (before it was reloaded) and of tabs that closed or crashed come back through the same field merge as a live save.
        if (!tabRef.current) tabRef.current = await claimTabId();
        // (also for a locked board: copies stored before it was locked are saved onto it, encrypted, and then removed)
        claimed = await claimOutboxes(boardId, tabRef.current);
        // An answer a save has overtaken may show older text than the server has, and the next edit would start from it: read again.
        if (!overtaken()) break;
        await sync.settle();
        if (closed.current) return false; // left meanwhile: nothing to show any more
      }
      const wasLocked = lockedRef.current;
      /** The board as the server sent it, or locked, when it was locked while the answer was on its way. */
      const current = () => (lockCount.current !== locksBefore ? { ...r.board, locked: true } : r.board);
      lockedRef.current = !!current().locked;
      // typing or saving began while the board was being fetched: this copy is older than the screen, keep the screen
      if (opts.keepView && (sync.dirty || sync.sending.size > 0 || saveStateRef.current !== "saved" || busy.current)) return false;
      if (wasLocked || lockedRef.current) {
        if (closed.current) return false; // left meanwhile: what is unsaved is kept by the page
        setAside(); // a locked board has no stored copy: what is unsaved on this screen must not be reset away
      }
      const memory = pendingBox.current; // edits kept in memory (the board was in the trash, or locked)
      // the edits kept in memory ARE this tab's unsaved edits: replaying its stored copy as well would count them twice
      // (and so are those of a closed tab this one had already taken over)
      if (memory) claimed.splice(0, claimed.length, ...claimed.filter((c) => c.tab !== tabRef.current && !adopted.current.some((a) => a.key === c.key)), { key: "", tab: tabRef.current, box: memory });
      setLockedOut(false);
      setLoadError(null);
      let loaded = r.items;
      sync.reset(loaded, r.board.version);
      sync.up = new Set();
      sync.del = new Set();
      // Only a real difference is announced. Newer edits made elsewhere are kept, items deleted elsewhere stay deleted.
      let replay: ReturnType<typeof replayAll> | null = null;
      if (claimed.length) {
        replay = replayAll(loaded, claimed.map((c) => c.box));
        loaded = replay.items;
        for (const id of replay.up) sync.up.add(id);
        for (const id of replay.del) sync.del.add(id);
        adopted.current = [...adopted.current, ...claimed.filter((c) => c.tab !== tabRef.current)];
      }
      if (memory && pendingBox.current === memory) pendingBox.current = null; // now held by the save queue (and its stored copy)
      wiped.current = false;
      copyInBrowser.current = false; // from here on the save queue keeps it
      itemsRef.current = loaded;
      setMeta(current());
      setItems(loaded);
      setRefs(r.refs);
      if (replay) announceReplay(memory ? { ...replay, changed: 0 } : replay); // edits brought back from memory are announced by the restore itself, or here
      if (memory && !opts.restoring && replay?.changed) toast("Your last changes are back", { description: "They were kept in this page and are being saved now." });
      if (sync.dirty) {
        setSaveState("dirty");
        persistOutbox();
        flushRef.current();
      } else if (adopted.current.length || claimed.length) {
        // nothing left to send: the copies are no longer needed
        releaseOutboxes(boardId, tabRef.current, adopted.current);
        adopted.current = [];
        saveOutbox(boardId, null);
        readableGone(boardId);
      }
      const v = r.board.viewport;
      if (!opts.keepView && !onScreen && v && v.zoom) setVp({ x: v.x ?? 0, y: v.y ?? 0, zoom: v.zoom });
      if (!opts.keepView) offerGoneRef.current(); // items deleted elsewhere that were edited here before the board was closed
      return true;
    },
    [boardId],
  );
  useEffect(() => {
    load().catch((e: Error) => setLoadError(e.message));
  }, [load]);
  useEffect(() => showBoard(boardId, () => load({ keepView: true })), [boardId, load]);
  // a replayed outbox of another tab stays reserved for this tab while it is being saved
  useEffect(() => {
    const t = setInterval(() => {
      for (const a of adopted.current) if (a.tab) takeLease(boardId, a.tab, tabRef.current, Date.now());
    }, 5000);
    return () => clearInterval(t);
  }, [boardId]);
  // coming back online: a board that did not load tries again
  useEffect(() => {
    if (!loadError) return;
    const again = () => void load();
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [loadError, load]);
  // a new blank board: select its name so typing replaces it
  useEffect(() => {
    if (!meta) return;
    try {
      if (sessionStorage.getItem("ppos-board-new") === boardId) {
        sessionStorage.removeItem("ppos-board-new");
        const t = document.querySelector<HTMLInputElement>(".board-title");
        t?.focus();
        t?.select();
      }
    } catch {
      /* optional nicety */
    }
  }, [meta, boardId]);

  // ---- save (batched; saves run one after another, in order; one bad item never blocks the rest)
  const flushRef = useRef<() => void>(() => undefined);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const syncRef = useRef<BoardSync>(null as unknown as BoardSync);
  if (!syncRef.current || (syncRef.current as BoardSync & { board?: string }).board !== boardId) {
    const s = new BoardSync(
      (upserts, deletes, deleteBases, keep) => api.boardChanges(boardId, upserts, deletes, deleteBases, keep, false),
      () => itemsRef.current,
      {
        status: (st) => {
          setSaveState(st);
          if (wiped.current) return; // the items were cleared by the lock: "saved" says nothing about what is kept aside
          checkHeldEdits(boardId);
          if (st === "saved") {
            confirmGoneRef.current();
            // only the screen that currently owns this board may clear its outbox (an older one may finish late)
            if (activeSyncs.get(boardId) === s) {
              saveOutbox(boardId, null);
              // the server has what the closed or crashed tabs left behind: their copies can go now
              releaseOutboxes(boardId, tabRef.current, adopted.current);
              if (adopted.current.length) readableGone(boardId);
              adopted.current = [];
            }
            void qc.invalidateQueries({ queryKey: ["boards"] });
          } else if (activeSyncs.get(boardId) === s) persistRef.current();
        },
        conflict: (pairs) => keepBothRef.current(pairs),
        merged: (list) => {
          // saved together with other editors' changes: show the merged copy (the sync has already put what was typed here since the save began on top of it)
          const theirs = new Map(list.map((i) => [i.id, i]));
          if (!theirs.size) return;
          const next = itemsRef.current.map((i) => theirs.get(i.id) ?? i);
          itemsRef.current = next;
          setItems(next);
        },
        kept: (list) => keptRef.current(list),
        skipped: () => say("Part of that step was not applied", { id: "undo-skipped", description: "Another tab or device changed it since, and its change was kept." }),
        dropped: (ids) => {
          const gone = new Set(ids);
          const next = itemsRef.current.filter((i) => !gone.has(i.id));
          itemsRef.current = next;
          setItems(next);
        },
        gone: (list) => goneRef.current(list),
        rejected: (list) => {
          // an item beyond the board's limits keeps its text: it is placed at the edge and saved again
          const far = new Set(list.filter((r) => /out of range/.test(r.reason)).map((r) => r.id));
          const cur = itemsRef.current;
          const fixed = cur.map((i) => (far.has(i.id) ? clampPlace(i) : i));
          if (fixed.some((i, n) => i !== cur[n])) {
            commitRef.current(fixed);
            const rest = list.filter((r) => !far.has(r.id));
            if (!rest.length) return;
            list = rest;
          }
          toast.error(`${list.length} item${list.length === 1 ? " was" : "s were"} not saved`, { description: refusedWhy(list[0]!.reason), duration: 15_000 });
        },
        failed: (e: SendError) => {
          if (e.status === 423) return lockedElsewhere(boardId, qc, lockedRef.current);
          if (e.status === 404) return setBoardGone(true); // deleted elsewhere: nothing to retry
          const secret = lockedRef.current; // a locked board's edits are never stored: do not say that they are
          if (e.message === RESTORED_MESSAGE) {
            // nothing goes out any more; the browser's copy is put on top of the restored board after the reload
            return void toast.error("Board not saved", { id: "board-save-failed", duration: Infinity, description: describeSaveError(e, "board", secret).message });
          }
          if (closed.current && secret) {
            /* left already: the page says that these edits wait (sayHeld) */
          } else if (e.status === 401) toast.error("Board not saved", { id: "board-save-failed", description: `This browser is no longer signed in to Personal OS — your edits are kept here. ${secret ? "This board is locked, so they are only in this page: pair this browser again in another tab, and do not reload this one." : "Reload, or pair this browser again."}` });
          else toast.error("Board not saved", { id: "board-save-failed", description: secret ? "This board is locked, so your edits are kept only in this page. They are sent again in a few seconds." : "Your edits are kept in this browser and sent again in a few seconds." });
          clearTimeout(retryTimer.current);
          retryTimer.current = setTimeout(() => flushRef.current(), 6000);
        },
      },
    );
    (s as BoardSync & { board?: string }).board = boardId;
    s.isOpen = (id) => editingRef.current === id || cellRef.current?.id === id || openCommentRef.current === id;
    syncRef.current = s;
    activeSyncs.set(boardId, s);
  }
  const sync = syncRef.current;
  const flush = useMemo(() => debounce(() => void sync.settle(), 400), [sync]);
  flushRef.current = () => void sync.settle();
  /** Send what is pending and wait until every save has landed. */
  const settle = useCallback(async () => {
    flush.flush();
    await sync.settle();
  }, [flush, sync]);
  useEffect(() => () => flush.flush(), [flush]);
  useEffect(() => () => clearFitCache(), []);
  /** The board is on the server again (restored here or elsewhere): load it and replay what is unsaved. The pending edits are
   *  taken from memory (open text boxes flushed first), so a locked board, a full browser storage or an open editor lose nothing.
   *  Returns true once everything is confirmed saved. */
  const resume = async (): Promise<boolean> => {
    flushDraftsRef.current();
    if (!wiped.current) pendingBox.current ??= sync.outbox(itemsRef.current);
    setBoardGone(false);
    setLoadError(null);
    if (!(await load({ restoring: true }))) {
      // the board could not be read: change nothing, keep what was typed and stay on this screen to try again
      // (it is back, but locked: its own screen asks for the password, and what was typed is saved after that)
      if (!lockRefused.current) setBoardGone(true);
      return false;
    }
    await settle();
    const saved = !sync.dirty && sync.sending.size === 0 && saveStateRef.current === "saved";
    return saved;
  };
  /** Going to the list of boards. Like every other way to leave (sidebar, Back, a link): what is unsaved on a locked board is
   *  kept by the page (see the clean-up below), so there is nothing to ask. */
  const leaveToBoards = () => ui.navigate("boards");
  /** What was typed here is somewhere else now, or was thrown away: neither this screen nor the browser keeps it any more. */
  const forgetUnsaved = () => {
    copyInBrowser.current = false;
    flushDraftsRef.current(); // an open text box would count as unsaved again when this screen closes
    pendingBox.current = null;
    sync.up = new Set();
    sync.del = new Set();
    releaseOutboxes(boardId, tabRef.current, adopted.current);
    adopted.current = [];
    saveOutbox(boardId, null);
    readableGone(boardId);
  };
  const restoring = useRef(false);
  const bringBack = async () => {
    if (restoring.current) return; // a second click while the first is still working
    restoring.current = true;
    try {
      await bringBackOnce();
    } finally {
      restoring.current = false;
    }
  };
  const bringBackOnce = async () => {
    try {
      await restoreBoard(qc, boardId, true);
    } catch (e) {
      toast.error("Could not bring the board back", { description: e instanceof ApiError && e.status === 404 ? "It was deleted for good. Use “Restore as a new board” to keep what is on screen." : (e as Error).message });
      return;
    }
    const hadEdits = sync.dirty || sync.sending.size > 0 || (pendingBox.current?.up.length ?? 0) + (pendingBox.current?.del.length ?? 0) > 0 || sync.outbox(itemsRef.current).up.length > 0;
    if (await resume()) toast.success("Board restored", hadEdits ? { description: "Your changes here are saved again." } : undefined);
    else if (lockRefused.current) toast.success("Board restored", hadEdits ? { description: "It is locked. Unlock it to save your changes here." } : undefined);
    else toast.warning("Board restored, but your latest changes are not saved yet", { description: "They are kept and sent again in a few seconds." });
  };
  // found out while the board was on screen: was it locked before it was deleted?
  useEffect(() => {
    if (!boardGone) return;
    let live = true;
    void lookUpDeleted().then((about) => live && knowDeleted(about));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardGone, boardId]);
  // the deleted-board screen: if the board is restored elsewhere (another window, Undo), carry on here with what was typed
  useEffect(() => {
    if (!boardGone || goneForGood) return;
    const t = setInterval(() => {
      if (document.hidden) return; // nobody is looking: no requests
      api
        .boardRevision(boardId)
        .then(() => resume().then((ok) => ok && toast.success("The board is back", { description: "Your changes here are saved." })))
        .catch(async (e: unknown) => {
          if (!(e instanceof ApiError && e.status === 404)) return;
          // neither live nor in "Recently deleted": it was deleted for good, so stop waiting for it
          await lookAgain();
        });
    }, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardGone, goneForGood, boardId]);
  useEffect(() => onUnlocked(() => (lockedOut ? void load() : flush())), [flush, load, lockedOut]);

  // ---- never lose typed text: a copy in this browser as soon as something is unsaved
  if (meta) lockedRef.current = !!meta.locked;
  const writeOutbox = useCallback(() => {
    if (lockedRef.current || activeSyncs.get(boardId) !== sync) return;
    saveOutbox(boardId, sync.dirty || sync.sending.size ? sync.outbox(itemsRef.current) : null);
  }, [boardId, sync]);
  /** Put what is unsaved in the browser's storage. False: it is only in this page. */
  const keepCopy = (): boolean => {
    if (copyInBrowser.current) return true;
    if (lockedRef.current) return false;
    const box = sync.dirty || sync.sending.size ? sync.outbox(itemsRef.current) : pendingBox.current;
    return !box || saveOutbox(boardId, box);
  };
  const keepCopyRef = useRef(keepCopy);
  keepCopyRef.current = keepCopy;
  const persistThrottled = useMemo(() => debounce(writeOutbox, 250), [writeOutbox]);
  persistRef.current = () => {
    // write at once the first time and then at most a few times a second (large boards stringify a lot)
    if (!outboxDirty.current) {
      outboxDirty.current = true;
      writeOutbox();
      setTimeout(() => (outboxDirty.current = false), 250);
    } else persistThrottled();
  };
  const outboxDirty = useRef(false);
  // other screens (the error boundary) ask whether a reload would lose anything
  useEffect(
    () => registerUnsaved(() => sync.dirty || sync.sending.size > 0 || pendingBox.current !== null || saveStateRef.current === "error" || flushDraftsRef.current()),
    [sync],
  );
  useEffect(
    () =>
      registerFlush(() => {
        flushDraftsRef.current(); // text still in an open box
        return sync.settle();
      }),
    [sync, flushDraftsRef],
  );
  // leaving this board (another screen, or an error screen): keep what is unsaved
  const metaRef = useRef(meta);
  metaRef.current = meta;
  useEffect(() => {
    closed.current = false;
    handedOver.current = false;
    // a locked board: never in browser storage. The page keeps it until it is saved or the board is opened again.
    const keepInPage = () => {
      if (handedOver.current) return; // a new lock signal must not offer discarded text again
      const aside = pendingBox.current;
      if (aside && copyInBrowser.current) return; // the browser has it: a readable copy from before the lock, which stays until it is somewhere else
      const live = unsavedHere(); // this screen's saves carry on after it closed: what is left is read when it is needed
      holdEdits(boardId, {
        box: () => (live ? (sync.dirty || sync.sending.size > 0 ? sync.outbox(itemsRef.current) : null) : aside),
        meta: metaRef.current,
        items: () => (itemsRef.current.length ? itemsRef.current : goneCopy.current),
        adopted: adopted.current,
        retry: () => void (live && sync.settle()),
        stop: () => {
          handedOver.current = closed.current;
          pendingBox.current = null;
          clearTimeout(retryTimer.current);
          flushRef.current = () => undefined;
          sync.up = new Set();
          sync.del = new Set();
        },
      });
      if (isHeld(boardId)) sayHeld(boardId, metaRef.current?.title ?? "Locked board", () => ui.navigate("boards", boardId), lockedRef.current);
    };
    lockHandlers.set(boardId, () => {
      lockCount.current++;
      lockedRef.current = true;
      // The stored copy goes: this screen has the same edits in memory and goes on saving them. (A board that is still loading has
      // not read its copy yet: it is taken over first.)
      if (!metaRef.current) pendingBox.current ??= listOutboxes(boardId).find((o) => o.tab === tabId())?.box ?? null;
      saveOutbox(boardId, null);
      copyInBrowser.current = false;
      toast.dismiss("board-save-failed"); // "kept in this browser" is no longer true; the next try says what is
      if (closed.current) keepInPage();
      else setMeta((m) => (m ? { ...m, locked: true } : m));
    });
    return () => {
      closed.current = true;
      flushDraftsRef.current(); // a text box still open when the board closes (no blur fires on unmount)
      if (lockedRef.current) keepInPage();
      else if (activeSyncs.get(boardId) === sync && !keepCopyRef.current()) keepInPage(); // the browser did not take it
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId, sync, persistThrottled]);
  // Leaving (reload, closing, switching away): keep a copy in this browser, then send with a request that outlives the page.
  useEffect(() => {
    const onLeave = () => {
      flushDraftsRef.current(); // typed text in an open editor counts as unsaved
      if (!sync.dirty && !sync.sending.size && saveStateRef.current !== "saving") return;
      const box = sync.outbox(itemsRef.current);
      if (!lockedRef.current) saveOutbox(boardId, box);
      if (isRestored()) return; // not into the restored data unseen: the next visit puts the copy back
      try {
        // a keepalive request may carry about 64 KB; a bigger save relies on the copy above
        const delete_bases = Object.fromEntries(box.del.filter((d) => d.rev).map((d) => [d.id, d.rev]));
        const body = JSON.stringify({ upserts: sync.keepalivePatches(box), deletes: box.del.map((d) => d.id), delete_bases, keep: sync.keep });
        if (body.length < 60_000) void apiFetch(`/api/boards/${boardId}/changes`, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => undefined);
      } catch {
        /* the outbox copy restores it on the next visit */
      }
    };
    const onHide = () => document.visibilityState === "hidden" && onLeave();
    // the browser asks "leave site?" while changes are not yet on the server
    const offLeave = askBeforeLosing(() => {
      const typed = flushDraftsRef.current();
      if (saveStateRef.current === "saved" && !typed && !sync.dirty && !sync.sending.size && !pendingBox.current) return false;
      onLeave();
      return true;
    });
    window.addEventListener("pagehide", onLeave);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      offLeave();
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [boardId, sync, meta?.locked]);
  // Another tab or window may have changed this board: look now and then, and when this tab is shown again.
  const busy = useRef(false);
  busy.current = !!drag || !!editing || !!cell || !!openComment || presenting !== null;
  editingRef.current = editing;
  openCommentRef.current = openComment;
  useEffect(() => {
    if (lockedOut || boardGone) return;
    let stop = false;
    const check = async () => {
      if (stop || document.visibilityState !== "visible") return;
      // while something is typed or moved here the board is not read again, but that it was locked must still be noticed
      const inUse = sync.dirty || saveStateRef.current !== "saved" || busy.current;
      if (inUse && lockedRef.current) return;
      try {
        const r = await api.boardRevision(boardId);
        if (inUse) {
          if (!stop && sync.version && r.version !== sync.version)
            await api.board(boardId).catch((e: unknown) => void (e instanceof ApiError && e.status === 423 && lockedElsewhere(boardId, qc, lockedRef.current)));
          return;
        }
        // a tab that closed or crashed with unsaved edits left them in this browser: take them over
        const orphans = tabRef.current ? (await claimOutboxes(boardId, tabRef.current, { lease: false })).some((o) => o.tab !== tabRef.current) : false;
        if (!stop && ((sync.version && r.version !== sync.version) || orphans) && !sync.dirty && !busy.current) await load({ keepView: true });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) setBoardGone(true); // deleted in another tab or on another device
        /* otherwise offline: the connection banner says so */
      }
    };
    const t = setInterval(() => void check(), 8000);
    const onShow = () => void check();
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      stop = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [boardId, lockedOut, boardGone, load, sync]);
  // The lock timed out while this board is open: wipe the decrypted content and show the locked panel.
  const { data: lock } = useQuery({ queryKey: ["lock"], queryFn: api.lockStatus, refetchInterval: meta?.locked ? 5000 : 15_000, staleTime: 2000 });
  useEffect(() => onLockSignal((s) => void (s.type === "lock-closed" && qc.invalidateQueries({ queryKey: ["lock"] }))), [qc]); // closed in another window: look now, not in 5 s
  const lockClosed = !!lock && lock.configured && !lock.unlocked && stillCounts(lock);
  const lockedNow = !!meta?.locked && lockClosed;
  useEffect(() => {
    if (!lockedNow) return;
    // what is unsaved (open text boxes too) only lives in memory: put it aside before the items are cleared; load() replays it
    setAside();
    if (pendingBox.current && !boardGone) toast.warning("Board locked", { id: `board-aside-${boardId}`, description: "Your last changes are not saved yet. They are kept in this page only: unlock the board to save them." });
    sync.up = new Set();
    sync.del = new Set();
    wiped.current = true;
    if (boardGone && itemsRef.current.length) goneCopy.current = itemsRef.current; // (in memory only) "Restore as a new board" still needs it; a second lock finds no items
    itemsRef.current = [];
    toast.dismiss(`board-gone-${boardId}`); // the offer comes back after unlocking
    dropStroke(); // half a stroke is nothing to keep; its points must not wait in memory
    setDrag(null);
    clearFitCache(); // no decrypted text stays behind in memory
    history.current.clear();
    setClip([]);
    setItems([]);
    setRefs({});
    setSel(new Set());
    setEditing(null);
    setCellBoth(null);
    setOpenComment(null);
    setFinder(null);
    setVersionsOpen(false);
    setSaveState("saved");
    setLockedOut(true);
  }, [lockedNow]); // eslint-disable-line react-hooks/exhaustive-deps
  // copied on a locked board and taken to another one: not to be pasted there once the lock is closed
  useEffect(() => {
    if (lockClosed && boardClipLocked) setClip([]);
  }, [lockClosed]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveViewport = useMemo(() => debounce((v: { x: number; y: number; zoom: number }) => void api.saveBoardView(boardId, v).catch(() => undefined), 1200), [boardId]);
  useEffect(() => {
    // slides do not move the saved view; and a board that has just locked (which ends a show and puts the view back) is not
    // written to, or the password box would open by itself
    if (presentingRef.current === null && !lockedOut) saveViewport(vp);
  }, [vp, saveViewport]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Apply a change: remember the previous state for undo, mark what to save. */
  const commit = useCallback(
    (next: BoardItem[], opts: { record?: boolean; keep?: Keep } = {}) => {
      if (opts.keep) sync.keep = opts.keep;
      const prev = itemsRef.current;
      const prevById = new Map(prev.map((i) => [i.id, i]));
      let cut = 0;
      // the server takes at most MAX_TEXT characters per item: never queue something it would refuse
      next = next.map((i) => {
        if (prevById.get(i.id) === i || i.text.length <= MAX_TEXT) return i;
        cut++;
        return clampItem(i).item;
      });
      // the server refuses a position beyond the board's limits: an item put there (a very far view, a long drag) is placed at the edge
      let moved = 0;
      next = next.map((i) => {
        if (prevById.get(i.id) === i) return i;
        const c = clampPlace(i);
        if (c !== i) moved++;
        return c;
      });
      if (moved) toast("Moved back onto the board", { id: "board-far", description: `${moved === 1 ? "That item was" : `${moved} items were`} too far from the rest of the board, so ${moved === 1 ? "it was" : "they were"} placed at its edge.` });
      if (cut) toast.warning("Text shortened", { description: `Items can hold ${MAX_TEXT.toLocaleString()} characters; the rest was cut off.` });
      // an arrow that is saved has a readable place for each loose end (one that is not touched stays as it is stored)
      if (next.some((i) => i.kind === "connector" && prevById.get(i.id) !== i)) {
        const byId = new Map(next.map((i) => [i.id, i]));
        next = next.map((i) => (prevById.get(i.id) === i ? i : mendArrow(i, byId)));
      }
      const nextIds = new Set(next.map((i) => i.id));
      for (const i of next) if (prevById.get(i.id) !== i) sync.up.add(i.id);
      for (const i of prev) if (!nextIds.has(i.id)) sync.del.add(i.id);
      // arrows whose ends are gone go too
      // and so do comments attached to an item that is gone
      const filtered = next.filter((i) => (i.kind !== "connector" || holds(i, (id) => nextIds.has(id))) && (i.kind !== "comment" || !i.to_id || nextIds.has(i.to_id)));
      for (const i of next) if (!filtered.includes(i)) sync.del.add(i.id);
      if (opts.record !== false) history.current.record(diffStep(prev, filtered)); // only this editor's own changes can be undone
      itemsRef.current = filtered;
      setItems(filtered);
      setSaveState("dirty");
      persistRef.current();
      flush();
    },
    [flush, sync],
  );
  commitRef.current = (next) => commit(next);
  const update = (ids: Set<string> | string[], patch: Partial<BoardItem> | ((i: BoardItem) => Partial<BoardItem>), opts?: { keep?: Keep }) => {
    const set = new Set(ids);
    commit(itemsRef.current.map((i) => (set.has(i.id) ? { ...i, ...(typeof patch === "function" ? patch(i) : patch) } : i)), opts);
  };
  return {
    lockedOut, boardGone, goneForGood, loadError, setLoadError, announceRef, persistRef, pendingBox, lockedRef, goneCopy, load, sync, flush, settle,
    leaveToBoards, forgetUnsaved, lockUnknown, lookAgain, copyInBrowser, keepCopy, bringBack, commit, update,
  };
}
export type WithSaving = WithView & ReturnType<typeof useBoardSaving>;
