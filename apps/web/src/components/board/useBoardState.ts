import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { inShareView, maskCards, useBlurCards } from "../../lib/shareView";
import { toast } from "sonner";
import type { BoardItem, BoardMeta, CardRef } from "../../lib/board";
import { History } from "../../lib/boardHistory";
import type { ConflictPair, SaveStatus } from "../../lib/boardSync";
import { useMiscPrefs } from "../../lib/miscPrefs";
import { useUi } from "../../lib/ui-store";
import type { CellPos } from "../boardTable";
import type { StepsOpen } from "./steps/Steps";
import type { Drag, Tool } from "./tools";


/** Copied items: kept across boards (and put on the system clipboard as plain text). */
export let boardClip: BoardItem[] = [];
/** The board they were copied on. */
export let boardClipFrom = "";
export let boardClipLocked = false;

/** What a board's screen remembers: its items, the selection, what is being edited, and the messages it raised. */
export function useBoardState(boardId: string) {
  const ui = useUi();
  const qc = useQueryClient();
  const [meta, setMeta] = useState<BoardMeta | null>(null);
  const [items, setItems] = useState<BoardItem[]>([]);
  const [allRefs, setRefs] = useState<Record<string, CardRef>>({});
  const blurCards = useBlurCards();
  // what a blurred card says never reaches the screen, the find box, a small slide or a copied picture
  const refs = useMemo(() => (inShareView && blurCards ? maskCards(allRefs) : allRefs), [allRefs, blurCards]);
  const [tool, setTool] = useState<Tool>("select");
  const [sel, setSelState] = useState<Set<string>>(new Set());
  /** The selection as of this very moment: a key pressed before the next paint (Delete right after a click) must see it. */
  const selRef = useRef<Set<string>>(sel);
  const setSel = (v: Set<string> | ((p: Set<string>) => Set<string>)) => {
    const next = typeof v === "function" ? v(selRef.current) : v;
    selRef.current = next;
    setSelState(next);
  };
  const [editing, setEditing] = useState<string | null>(null);
  /** The table cell being edited (an input over it). A ref mirrors it so a late blur never acts on a cell that has moved on. */
  const [cell, setCell] = useState<CellPos | null>(null);
  const cellRef = useRef<CellPos | null>(null);
  const cellDraft = useRef<string | null>(null);
  /** Text typed in an open text box or comment that has not been committed yet (it commits on blur or Esc). */
  const editDraft = useRef<{ id: string; text: string } | null>(null);
  const commentDraft = useRef<{ id: string; text: string } | null>(null);
  const flushDraftsRef = useRef<() => boolean>(() => false);
  const setCellBoth = (c: CellPos | null) => {
    cellRef.current = c;
    cellDraft.current = null;
    setCell(c);
  };
  const [drag, setDrag] = useState<Drag | null>(null);
  const [gridSnap, setGridSnap] = useState(true);
  /** Smart drawing (Settings → Boards, and beside Snap): off means none of it runs. */
  const smart = useMiscPrefs().smart;
  const [cardPicker, setCardPicker] = useState(false);
  /** The frame whose steps (shown one by one while presenting) are being set. */
  const [steps, setSteps] = useState<StepsOpen | null>(null);
  /** The slide list beside the board, and the fields in it that still hold typed words (saved when the page or the lock closes). */
  const [slidesOpen, setSlidesOpen] = useState(false);
  const held = useRef(new Set<() => boolean>()).current;
  const [penColor, setPenColor] = useState("#3b3b45");
  const imageInput = useRef<HTMLInputElement>(null);
  /** The earlier versions are looked at, over the board: its keys and gestures rest. */
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [saveState, setSaveStateRaw] = useState<SaveStatus>("saved");
  const saveStateRef = useRef<SaveStatus>("saved");
  const setSaveState = (s: SaveStatus) => {
    saveStateRef.current = s;
    setSaveStateRaw(s);
  };
  /** Spoken to screen readers (a polite live region): what just happened on the board. */
  const [live, setLive] = useState("");
  const liveFlip = useRef(false);
  const announce = (message: string) => {
    liveFlip.current = !liveFlip.current;
    setLive(message + (liveFlip.current ? "" : "\u00a0")); // a changed string is announced even when the words repeat
  };
  /** Toasts this board raised (conflicts, kept deletes, undo notes): they go when the board is closed, so their buttons never act on another board. */
  const boardToasts = useRef(new Set<string | number>());
  const say = (message: string, data?: Parameters<typeof toast>[1]) => {
    const id = toast(message, data);
    boardToasts.current.add(id);
    return id;
  };
  useEffect(() => {
    const mine = boardToasts.current;
    return () => {
      for (const id of mine) toast.dismiss(id);
      toast.dismiss("board-save-failed");
    };
  }, []);
  const restoreRef = useRef<(list: BoardItem[]) => Promise<void>>(async () => undefined);
  const commitRef = useRef<(next: BoardItem[]) => void>(() => undefined);
  /** Restored text whose save the server has not confirmed yet: stashed id -> the items that carry it. The stash is cleared when they are saved. */
  const pendingGone = useRef(new Map<string, { ids: string[]; title: string; msg: string }>());
  const confirmGoneRef = useRef<() => void>(() => undefined);
  const keepBothRef = useRef<(pairs: ConflictPair[], why?: "live" | "replay") => void>(() => undefined);
  const goneRef = useRef<(list: BoardItem[]) => void>(() => undefined);
  const offerGoneRef = useRef<() => void>(() => undefined);
  const keptRef = useRef<(list: BoardItem[]) => void>(() => undefined);
  const editingRef = useRef<string | null>(null);
  const openCommentRef = useRef<string | null>(null);
  /** The item the keyboard user is working on: focus comes back to it after editing. */
  const kbdEdit = useRef<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const space = useRef(false);
  /** M is held: a drag on empty canvas makes room. The state is for the cursor. */
  const roomKey = useRef(false);
  const [roomReady, setRoomReady] = useState(false);
  const setRoomKey = (held: boolean) => {
    roomKey.current = held;
    setRoomReady(held);
  };
  const history = useRef(new History());
  /** Items edited as text while a conflict replaced them: where the typed text goes when the editor closes (item id -> its copy). */
  const staleEdit = useRef(new Map<string, string>());
  /** The items as they were when a drag started (the undo step is what changed from there). */
  const dragStart = useRef<BoardItem[] | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const clipboard = useRef<BoardItem[]>(boardClip);
  const setClip = (c: BoardItem[]) => {
    clipboard.current = boardClip = c;
    boardClipFrom = boardId;
    boardClipLocked = !!meta?.locked;
  };

  // ---- comments and dot-voting (B-045)
  const [openComment, setOpenComment] = useState<string | null>(null);
  const [commentsPanel, setCommentsPanel] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [voting, setVoting] = useState(false);
  const [resultsOpen, setResultsOpen] = useState(false);
  const votingRef = useRef(voting);
  votingRef.current = voting;
  const resultsRef = useRef(resultsOpen);
  resultsRef.current = resultsOpen;
  return {
    boardId, ui, qc, meta, setMeta, items, setItems, refs, setRefs, tool, setTool, sel, selRef, setSel, editing, setEditing, cell, cellRef, cellDraft,
    editDraft, commentDraft, flushDraftsRef, setCellBoth, drag, setDrag, gridSnap, setGridSnap, smart, cardPicker, setCardPicker, steps, setSteps, slidesOpen, setSlidesOpen, held, penColor, setPenColor,
    imageInput, saveState, saveStateRef, setSaveState, live, announce, boardToasts, say, restoreRef, commitRef, pendingGone, confirmGoneRef, keepBothRef,
    goneRef, offerGoneRef, keptRef, editingRef, openCommentRef, kbdEdit, stage, space, roomKey, roomReady, setRoomKey, history, staleEdit, dragStart, itemsRef, clipboard, setClip,
    openComment, setOpenComment, commentsPanel, setCommentsPanel, showResolved, setShowResolved, voting, setVoting, resultsOpen, setResultsOpen,
    votingRef, resultsRef, versionsOpen, setVersionsOpen,
  };
}
export type BoardState = ReturnType<typeof useBoardState>;
