import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  ArrowLeft,
  ArrowUpRight,
  BringToFront,
  Circle,
  Columns3,
  Copy,
  Diamond,
  Download,
  Frame,
  Hand,
  LayoutDashboard,
  LayoutGrid,
  Link2,
  Lock,
  LockOpen,
  Loader2,
  MessageSquare,
  ListTodo,
  Map as MapIcon,
  Maximize,
  MoreHorizontal,
  Presentation,
  Search,
  Minus,
  Network,
  Pin,
  PinOff,
  MousePointer2,
  PenLine,
  ImagePlus,
  Plus,
  Redo2,
  RotateCcw,
  SendToBack,
  Square,
  StickyNote,
  Table as TableIcon,
  Trash2,
  Type,
  Undo2,
  Upload,
  Vote,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "../components/primitives";
import { FittedText, GrowToFit } from "../components/boardFit";
import { DeletedBoards, restoreBoard } from "../components/boardTrash";
import { ApiError, api } from "../lib/api";
import { ensureUnlocked, onUnlocked, requestUnlock } from "../lib/lock";
import { MAX_TEXT, clearFitCache, clampItem, clampPlace, clampView, refusedWhy, simplifyStroke, type BoardItem, type BoardMeta, type CardRef, DEFAULT_SIZE, PALETTE, align, bounds, distribute, isPinned, place, tidy, center, edgePoint, fill, inside, newId, snap, strokeToItem, findItems, fitBox, slideArea, slides, PIN, commentAnchor, addKanbanColumn, addMindNode, cardsIn, isKanbanColumn, kanbanDrop, mindMapLayout, newKanban, visibleBox, commentsOf, isBox, isVotable, itemText, formatTable, parseTable, resizedTable, tableFromPaste, openComments, totalVotes, votesOf } from "../lib/board";
import { type CellMove, type CellPos, TableBody } from "../components/boardTable";
import { CommentPin, CommentPopover, CommentsPanel, VoteBadge, VoteBanner } from "../components/boardComments";
import { BoardSync, CHUNK, claimOutboxes, claimTabId, conflictCopy, patchOf, releaseOutboxes, replayAll, saveOutbox, takeLease, type ConflictPair, type SaveStatus, type SendError } from "../lib/boardSync";
import { addGone, addGoneInMemory, clearGone, loadGone, storedGone } from "../lib/boardGone";
import { checkHeldEdits, holdEdits, isHeld, onHeldReleased, takeHeldEdits } from "../lib/boardHeld";
import { History, applyStep, diffStep, geometryStep } from "../lib/boardHistory";
import { focusable, itemLabel, neighbour, stepStop, stopLabel, type Dir } from "../lib/boardKeys";
import { registerUnsaved } from "../lib/unsaved";
import { exportPdf, exportPng, exportSvg, FindBar, Minimap, PresentBar } from "../components/boardExtras";
import { invalidateTasks } from "../lib/queries";
import { useUi } from "../lib/ui-store";
import "../styles/board-layout.css";
import { cx, debounce, isTypingTarget, relativeTime } from "../lib/util";
import { apiFetch, useSignedUrl } from "../lib/bind";

type Tool = "select" | "hand" | "sticky" | "text" | "shape" | "frame" | "connector" | "pen" | "table";
const TOOLS: { id: Tool; label: string; key: string; icon: typeof Square }[] = [
  { id: "select", label: "Select", key: "V", icon: MousePointer2 },
  { id: "hand", label: "Pan", key: "H", icon: Hand },
  { id: "sticky", label: "Sticky note", key: "S", icon: StickyNote },
  { id: "text", label: "Text", key: "T", icon: Type },
  { id: "shape", label: "Shape", key: "R", icon: Square },
  { id: "frame", label: "Frame", key: "F", icon: Frame },
  { id: "connector", label: "Arrow (drag from one item to another)", key: "L", icon: ArrowUpRight },
  { id: "pen", label: "Pen (draw freehand)", key: "P", icon: PenLine },
  { id: "table", label: "Table", key: "B", icon: TableIcon },
];

const EXPORTS = [
  ["PNG image", exportPng],
  ["SVG (vector)", exportSvg],
  ["PDF: one page per frame", exportPdf],
] as const;

/** Boards: a list of whiteboards, or one board's canvas. */
export function BoardsView({ boardId }: { boardId?: string }) {
  return boardId ? <BoardCanvas key={boardId} boardId={boardId} /> : <BoardList />;
}

function BoardList() {
  const ui = useUi();
  const qc = useQueryClient();
  // another window may have made, deleted or restored boards: look again now and then, and whenever this window gets focus
  const { data: boardsData } = useQuery({ queryKey: ["boards"], queryFn: api.boards, staleTime: 0, refetchOnMount: "always", refetchInterval: () => (document.visibilityState === "visible" ? 8000 : false) });
  const boards = boardsData ?? [];
  useEffect(() => {
    const again = () => {
      for (const k of ["boards", "board-trash"]) void qc.invalidateQueries({ queryKey: [k] });
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [qc]);
  const { data: templates = {} } = useQuery({ queryKey: ["board-templates"], queryFn: api.boardTemplates, staleTime: Infinity });
  const create = async (template: string) => {
    // a blank board gets a name that looks like a name ("Untitled board 3"), selected so typing replaces it
    const b = await api.createBoard(template === "blank" ? { template, title: `Untitled board ${boards.length + 1}` } : { template });
    try {
      sessionStorage.setItem("ppos-board-new", b.id);
    } catch {
      /* only used to select the title */
    }
    void qc.invalidateQueries({ queryKey: ["boards"] });
    ui.navigate("boards", b.id);
  };
  const importInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const importFile = async (f: File) => {
    setImporting(true);
    try {
      const r = await api.importBoard(f);
      void qc.invalidateQueries({ queryKey: ["boards"] });
      toast.success(`Imported ${r.imported} item${r.imported === 1 ? "" : "s"} from ${r.source}`, {
        description: r.skipped ? `${r.skipped} item(s) such as images or embeds could not be brought over.` : undefined,
      });
      ui.navigate("boards", r.board.id);
    } catch (e) {
      toast.error("Could not import", { description: (e as Error).message, duration: 15_000 });
    } finally {
      setImporting(false);
    }
  };
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Boards</h1>
          <div className="page-sub">Whiteboards for thinking visually: sticky notes, shapes, frames, arrows — and live cards for your tasks and notes.</div>
        </div>
      </header>
      <div className="section-label">Start a board</div>
      <div className="board-templates">
        {Object.entries(templates).map(([id, name]) => (
          <button key={id} className="card board-template" onClick={() => void create(id)}>
            <LayoutDashboard size={18} />
            <span>{name}</span>
          </button>
        ))}
        <button className="card board-template" disabled={importing} onClick={() => importInput.current?.click()} title="Miro: CSV export of stickies or cards, board JSON, or a .rtb backup (when readable)">
          {importing ? <Loader2 size={18} className="spin" /> : <Upload size={18} />}
          <span>Import from Miro</span>
        </button>
        <input
          ref={importInput}
          type="file"
          hidden
          accept=".csv,.json,.rtb,.zip"
          aria-label="Import a Miro file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void importFile(f);
          }}
        />
      </div>
      <div className="section-label" style={{ marginTop: 22 }}>
        Your boards
      </div>
      {boards.length === 0 ? (
        <EmptyState icon={LayoutDashboard} title="No boards yet">
          Pick a template above. Everything stays on this machine.
        </EmptyState>
      ) : (
        <div className="board-grid">
          {boards.map((b) => (
            <button key={b.id} className="card board-tile" onClick={() => ui.navigate("boards", b.id)}>
              <strong>
                {b.locked && <Lock size={13} aria-label="Locked" />} {b.emoji ? `${b.emoji} ` : ""}
                {b.title}
              </strong>
              <span className="faint">
                {b.item_count} item{b.item_count === 1 ? "" : "s"} · edited {relativeTime(b.updated_at)}
              </span>
            </button>
          ))}
        </div>
      )}
      <DeletedBoards />
    </div>
  );
}

/** Copied items: kept across boards (and put on the system clipboard as plain text). */
let boardClip: BoardItem[] = [];

/** The sync object of the board screen that is open right now, per board (an older one may still be finishing). */
const activeSyncs = new Map<string, BoardSync>();

/** Delete a board now (it waits in "Recently deleted" until you delete it for good); the toast's Undo brings it back. */
async function deleteBoardWithUndo(qc: QueryClient, id: string, title: string): Promise<boolean> {
  try {
    await api.deleteBoard(id);
  } catch (e) {
    toast.error(`Could not delete the board: ${(e as Error).message}`);
    return false;
  }
  qc.setQueryData<BoardMeta[]>(["boards"], (old) => old?.filter((b) => b.id !== id));
  qc.removeQueries({ queryKey: ["board", id] }); // note previews must not keep showing it
  for (const k of ["boards", "board-trash"]) void qc.invalidateQueries({ queryKey: [k] });
  toast(`Deleted “${title}”`, {
    id: `board-delete-${id}`,
    description: "It is in Recently deleted on the Boards screen.",
    duration: 8000,
    action: {
      label: "Undo",
      onClick: () => void restoreBoard(qc, id).catch((e: Error) => toast.error(`Could not restore the board: ${e.message}`)),
    },
  });
  return true;
}

/** A locked board was left with changes that are not saved yet: say so (a save that is just running gets a moment first). */
function sayHeld(boardId: string, title: string, open: () => void) {
  setTimeout(() => {
    if (!isHeld(boardId)) return;
    const id = `board-held-${boardId}`;
    const off = onHeldReleased((b) => {
      if (b !== boardId) return;
      off();
      toast.dismiss(id);
    });
    toast(`Not saved yet: “${title}”`, {
      id,
      description: "This board is locked, so your latest changes are kept only in this page. Open the board to save them. Closing or reloading this page would lose them.",
      duration: Infinity,
      closeButton: false, // it stays until they are saved or discarded
      action: { label: "Open board", onClick: open },
      cancel: { label: "Discard", onClick: () => void takeHeldEdits(boardId) },
    });
  }, 1500);
}

type Drag =
  | { mode: "move"; start: { x: number; y: number }; origin: Map<string, { x: number; y: number }>; moved: boolean }
  | { mode: "resize"; id: string; start: { x: number; y: number }; box: { w: number; h: number } }
  | { mode: "pan"; start: { x: number; y: number }; vp: { x: number; y: number } }
  | { mode: "marquee"; start: { x: number; y: number }; now: { x: number; y: number }; additive: boolean }
  | { mode: "link"; from: string; now: { x: number; y: number } }
  | { mode: "pen"; points: { x: number; y: number }[] };

function BoardCanvas({ boardId }: { boardId: string }) {
  const ui = useUi();
  const qc = useQueryClient();
  const [meta, setMeta] = useState<BoardMeta | null>(null);
  const [items, setItems] = useState<BoardItem[]>([]);
  const [refs, setRefs] = useState<Record<string, CardRef>>({});
  const [vp, setVpRaw] = useState({ x: 120, y: 120, zoom: 1 });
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
  const [cardPicker, setCardPicker] = useState(false);
  const [penColor, setPenColor] = useState("#3b3b45");
  const imageInput = useRef<HTMLInputElement>(null);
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

  // ---- find, minimap, present (B-046, B-047)
  const [finder, setFinder] = useState<string | null>(null);
  const [hit, setHit] = useState(0);
  const [showMap, setShowMap] = useState(() => {
    try {
      return localStorage.getItem("ppos-board-minimap") !== "0";
    } catch {
      return true;
    }
  });
  const [presenting, setPresenting] = useState<number | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [screen, setScreen] = useState({ w: 800, h: 600 });
  /** The view never leaves the board's limits (±1,000,000): what is placed in the middle of it must be something the server accepts. */
  const setVp = (v: { x: number; y: number; zoom: number }) => setVpRaw(clampView(v, screen.w, screen.h));
  const savedVp = useRef<{ x: number; y: number; zoom: number } | null>(null);
  const presentingRef = useRef(presenting);
  presentingRef.current = presenting;
  const observed = useRef<{ el: HTMLElement; ro: ResizeObserver } | null>(null);
  useEffect(() => {
    // the stage element changes when the board loads or unlocks: observe the current one
    const el = stage.current;
    if (observed.current?.el === el) return;
    observed.current?.ro.disconnect();
    observed.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() => setScreen((p) => (p.w === el.clientWidth && p.h === el.clientHeight ? p : { w: el.clientWidth, h: el.clientHeight })));
    ro.observe(el);
    observed.current = { el, ro };
  });
  useEffect(() => () => observed.current?.ro.disconnect(), []);
  const matches = useMemo(() => (finder === null ? [] : findItems(items, refs, finder)), [finder, items, refs]);
  const slideList = useMemo(() => slides(items), [items]);
  const centerOn = (wx: number, wy: number, zoom = vp.zoom) => setVp({ zoom, x: screen.w / 2 - wx * zoom, y: screen.h / 2 - wy * zoom });
  const showMatch = (n: number) => {
    const m = matches[n];
    if (!m) return;
    setHit(n);
    setSel(new Set([m.id]));
    centerOn(m.x + m.w / 2, m.y + m.h / 2, Math.max(vp.zoom, 0.8));
  };
  const toggleMap = () => {
    setShowMap(!showMap);
    try {
      localStorage.setItem("ppos-board-minimap", showMap ? "0" : "1");
    } catch {
      /* per-browser preference only */
    }
  };
  const startPresent = () => {
    if (!slideList.length) return toast("Add something to the board first");
    savedVp.current = vp;
    setVoting(false);
    setOpenComment(null);
    setSel(new Set());
    setEditing(null);
    setFinder(null);
    setPresenting(0);
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };
  const stopPresent = () => {
    setPresenting(null);
    if (savedVp.current) setVp(savedVp.current);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  };
  const stepSlide = (d: 1 | -1) => setPresenting((p) => (p === null ? p : Math.max(0, Math.min(slideList.length - 1, p + d))));
  useEffect(() => {
    if (presenting === null) return;
    const s = slideList[Math.min(presenting, slideList.length - 1)];
    if (s) setVp(fitBox(slideArea(s), screen.w, screen.h, 56));
  }, [presenting, screen, slideList]);
  useEffect(() => {
    const onFs = () => {
      if (!document.fullscreenElement && presentingRef.current !== null) {
        setPresenting(null);
        if (savedVp.current) setVp(savedVp.current);
      }
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  // ---- load
  const [lockedOut, setLockedOut] = useState(false);
  /** The board was deleted in another tab or on another device. */
  const [boardGone, setBoardGone] = useState(false);
  const [goneForGood, setGoneForGood] = useState(false); // deleted for good: nothing to wait for
  /** The board could not be loaded (offline, server error): say so, with a way to try again. */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** This browser tab's id and the outboxes of closed or crashed tabs this one has taken over (removed once the server has them). */
  const tabRef = useRef("");
  const adopted = useRef<{ key: string; tab: string }[]>([]);
  const announceRef = useRef<(r: ReturnType<typeof replayAll>) => void>(() => undefined);
  const announceReplay = (r: ReturnType<typeof replayAll>) => announceRef.current(r);
  const persistRef = useRef<() => void>(() => undefined);
  /** What was unsaved when the board turned out to be deleted: kept in memory (storage may be full, or the board locked) until replayed. */
  const pendingBox = useRef<ReturnType<BoardSync["outbox"]> | null>(null);
  const persistOutbox = () => persistRef.current();
  /** Whether this board is locked, known the moment it is read (before the next render): locked text never goes to storage. */
  const lockedRef = useRef(false);
  /** What was on screen when a lock closed on a deleted board, so it can still be saved as a new one. */
  const goneCopy = useRef<BoardItem[]>([]);
  /** The lock closed and the items were cleared from this screen: the unsaved edits are in `pendingBox`, no longer in the sync. */
  const wiped = useRef(false);
  /** This screen was closed (its last saves may still be running). */
  const closed = useRef(false);
  const unsavedHere = () => !wiped.current && (syncRef.current.dirty || syncRef.current.sending.size > 0);
  /** A locked board's unsaved edits (open text boxes first) are put aside in memory, before anything clears or replaces the items. */
  const setAside = () => {
    flushDraftsRef.current();
    if (unsavedHere()) pendingBox.current = syncRef.current.outbox(itemsRef.current);
  };
  const load = useCallback(
    async (opts: { keepView?: boolean; restoring?: boolean } = {}): Promise<boolean> => {
      // this locked board was left with unsaved edits, which waited in memory: they belong to this screen again
      const left = takeHeldEdits(boardId);
      if (left) {
        pendingBox.current = left.box;
        goneCopy.current = left.items;
        adopted.current = left.adopted;
        lockedRef.current = true;
      }
      let r: Awaited<ReturnType<typeof api.board>>;
      try {
        r = await api.board(boardId);
      } catch (e) {
        if (e instanceof ApiError && e.status === 423) {
          setAside(); // the screen is about to be replaced by the locked panel
          return void setLockedOut(true), false;
        }
        if (e instanceof ApiError && e.status === 404) {
          if (left?.meta) setMeta(left.meta); // its title, and that it is locked
          return void setBoardGone(true), false;
        }
        if (opts.keepView) return false; // a quiet check while the board is on screen: the connection banner says so
        return void setLoadError((e as Error).message || "The board could not be loaded."), false;
      }
      const sync = syncRef.current;
      const wasLocked = lockedRef.current;
      lockedRef.current = !!r.board.locked;
      // Unsaved edits of this tab (before it was reloaded) and of tabs that closed or crashed come back through the same field merge as a live save.
      if (!tabRef.current) tabRef.current = await claimTabId();
      // (also for a locked board: copies stored before it was locked are saved onto it, encrypted, and then removed)
      const claimed = await claimOutboxes(boardId, tabRef.current);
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
      itemsRef.current = loaded;
      setMeta(r.board);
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
      }
      const v = r.board.viewport;
      if (!opts.keepView && v && v.zoom) setVp({ x: v.x ?? 0, y: v.y ?? 0, zoom: v.zoom });
      if (!opts.keepView) offerGoneRef.current(); // items deleted elsewhere that were edited here before the board was closed
      return true;
    },
    [boardId],
  );
  useEffect(() => {
    load().catch((e: Error) => setLoadError(e.message));
  }, [load]);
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
      (upserts, deletes, deleteBases) => api.boardChanges(boardId, upserts, deletes, deleteBases),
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
          if (e.status === 423) return; // the unlock dialog is already open
          if (e.status === 404) return setBoardGone(true); // deleted elsewhere: nothing to retry
          const secret = lockedRef.current; // a locked board's edits are never stored: do not say that they are
          if (closed.current && secret) {
            /* left already: the page says that these edits wait (sayHeld) */
          } else if (e.status === 401) toast.error("Board not saved", { description: `This browser is no longer signed in to Personal OS — your edits are kept here. ${secret ? "This board is locked, so they are only in this page: pair this browser again in another tab, and do not reload this one." : "Reload, or pair this browser again."}` });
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
      setBoardGone(true);
      return false;
    }
    await settle();
    const saved = !sync.dirty && sync.sending.size === 0 && saveStateRef.current === "saved";
    return saved;
  };
  /** Going to the list of boards. Like every other way to leave (sidebar, Back, a link): what is unsaved on a locked board is
   *  kept by the page (see the clean-up below), so there is nothing to ask. */
  const leaveToBoards = () => ui.navigate("boards");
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
    else toast.warning("Board restored, but your latest changes are not saved yet", { description: "They are kept and sent again in a few seconds." });
  };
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
          const trash = await api.deletedBoards().catch(() => null);
          if (trash && !trash.some((b) => b.id === boardId)) setGoneForGood(true);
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
  // leaving this board (another screen, or an error screen): keep what is unsaved
  const metaRef = useRef(meta);
  metaRef.current = meta;
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      flushDraftsRef.current(); // a text box still open when the board closes (no blur fires on unmount)
      if (!lockedRef.current) {
        if (activeSyncs.get(boardId) === sync && (sync.dirty || sync.sending.size)) saveOutbox(boardId, sync.outbox(itemsRef.current));
        return;
      }
      // locked: never in browser storage. The page keeps it until it is saved or the board is opened again.
      const aside = pendingBox.current;
      const live = unsavedHere(); // this screen's saves carry on after it closed: what is left is read when it is needed
      holdEdits(boardId, {
        box: () => (live ? (sync.dirty || sync.sending.size > 0 ? sync.outbox(itemsRef.current) : null) : aside),
        meta: metaRef.current,
        items: () => (itemsRef.current.length ? itemsRef.current : goneCopy.current),
        adopted: adopted.current,
        retry: () => void (live && sync.settle()),
        stop: () => {
          clearTimeout(retryTimer.current);
          flushRef.current = () => undefined;
          sync.up = new Set();
          sync.del = new Set();
        },
      });
      if (isHeld(boardId)) sayHeld(boardId, metaRef.current?.title ?? "Locked board", () => ui.navigate("boards", boardId));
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
      try {
        // a keepalive request may carry about 64 KB; a bigger save relies on the copy above
        const delete_bases = Object.fromEntries(box.del.filter((d) => d.rev).map((d) => [d.id, d.rev]));
        const body = JSON.stringify({ upserts: sync.keepalivePatches(box), deletes: box.del.map((d) => d.id), delete_bases });
        if (body.length < 60_000) void apiFetch(`/api/boards/${boardId}/changes`, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => undefined);
      } catch {
        /* the outbox copy restores it on the next visit */
      }
    };
    const onHide = () => document.visibilityState === "hidden" && onLeave();
    const onBefore = (e: BeforeUnloadEvent) => {
      const typed = flushDraftsRef.current();
      if (saveStateRef.current === "saved" && !typed && !sync.dirty && !sync.sending.size && !pendingBox.current) return;
      onLeave();
      e.preventDefault(); // the browser asks "leave site?" while changes are not yet on the server
      e.returnValue = "";
    };
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("beforeunload", onBefore);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("beforeunload", onBefore);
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
      if (stop || document.visibilityState !== "visible" || sync.dirty || saveStateRef.current !== "saved" || busy.current) return;
      try {
        const r = await api.boardRevision(boardId);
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
  const lockedNow = !!meta?.locked && !!lock && lock.configured && !lock.unlocked;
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
    setSaveState("saved");
    setLockedOut(true);
  }, [lockedNow]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveViewport = useMemo(() => debounce((v: { x: number; y: number; zoom: number }) => void api.updateBoard(boardId, { viewport: v }).catch(() => undefined), 1200), [boardId]);
  useEffect(() => {
    if (presentingRef.current === null) saveViewport(vp); // slides do not move the saved view
  }, [vp, saveViewport]);

  /** Apply a change: remember the previous state for undo, mark what to save. */
  const commit = useCallback(
    (next: BoardItem[], opts: { record?: boolean } = {}) => {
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
      const nextIds = new Set(next.map((i) => i.id));
      for (const i of next) if (prevById.get(i.id) !== i) sync.up.add(i.id);
      for (const i of prev) if (!nextIds.has(i.id)) sync.del.add(i.id);
      // arrows whose ends are gone go too
      // and so do comments attached to an item that is gone
      const filtered = next.filter((i) => (i.kind !== "connector" || (nextIds.has(i.from_id ?? "") && nextIds.has(i.to_id ?? ""))) && (i.kind !== "comment" || !i.to_id || nextIds.has(i.to_id)));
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
  const update = (ids: Set<string> | string[], patch: Partial<BoardItem> | ((i: BoardItem) => Partial<BoardItem>)) => {
    const set = new Set(ids);
    commit(itemsRef.current.map((i) => (set.has(i.id) ? { ...i, ...(typeof patch === "function" ? patch(i) : patch) } : i)));
  };
  // ---- two editors, one item: nothing typed is ever discarded
  /** What keeps the user's side of a conflict: a copy next to the item (an arrow's label becomes a note beside the arrow; a changed
   *  arrow end becomes a second arrow). Nothing is returned when there is nothing to keep. */
  const keepersOf = (p: ConflictPair, byId: Map<string, BoardItem>, z: number): BoardItem[] => {
    const { mine, theirs } = p;
    if (mine.kind !== "connector") return [conflictCopy(mine, theirs, newId(), z)];
    const out: BoardItem[] = [];
    const a = byId.get(theirs.from_id ?? "");
    const b = byId.get(theirs.to_id ?? "");
    const all = p.fields.length ? p.fields : ["text"];
    if (all.includes("text") && mine.text.trim() && a && b) {
      const [w, h] = DEFAULT_SIZE.text;
      const mid = { x: (center(a).x + center(b).x) / 2, y: (center(a).y + center(b).y) / 2 };
      out.push({ id: newId(), kind: "text", x: snap(mid.x - w / 2, true), y: snap(mid.y + 14, true), w, h, z, text: mine.text, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null });
    }
    if ((all.includes("from_id") || all.includes("to_id")) && byId.has(mine.from_id ?? "") && byId.has(mine.to_id ?? "") && (mine.from_id !== theirs.from_id || mine.to_id !== theirs.to_id)) {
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
    toast.dismiss(`board-gone-${boardId}`);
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
  offerGoneRef.current = () => offerGone(loadGone(boardId), false);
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
    const view = { x: (screen.w / 2 - vp.x) / vp.zoom, y: (screen.h / 2 - vp.y) / vp.zoom };
    const add: BoardItem[] = [];
    const carried = new Map<string, string[]>(); // stashed id -> the ids on the board that now hold its text
    let back = 0;
    let already = 0;
    let copies = 0;
    let notes = 0;
    for (const stashed of [...list].sort((a, b) => rank(a) - rank(b))) {
      const { updated_at: _rev, ...mine } = stashed;
      const typed = mine.text.trim().length > 0;
      const earlier = pendingGone.current.get(mine.id);
      if (earlier && earlier.ids.every((id) => itemsRef.current.some((i) => i.id === id))) {
        carried.set(mine.id, earlier.ids); // restored a moment ago and still being saved: never a second copy
        continue;
      }
      const now = server.get(mine.id) ?? add.find((a) => a.id === mine.id);
      if (now) {
        // it is back already (an undo elsewhere, or another Restore): this tab's words must not be thrown away
        if (!typed || now.text === mine.text) {
          already++;
          carried.set(mine.id, []); // the server holds it
          continue;
        }
        // a copy of exactly this text already sits on the board (an earlier Restore whose save was replayed after a reload): no second one
        if (typed && [...byId.values(), ...add].some((o) => o.id !== mine.id && o.id !== now.id && o.text === mine.text)) {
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
      const orphan = (mine.kind === "comment" && !!mine.to_id && !present.has(mine.to_id)) || (mine.kind === "connector" && !(present.has(mine.from_id ?? "") && present.has(mine.to_id ?? "")));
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

  /** Delete what is selected, except pinned items (unpin them first). */
  const removeSelection = () => {
    // exactly what is selected at this moment (the selection and the items are read from refs, never from an older render)
    const chosen = selRef.current;
    const cur = itemsRef.current;
    const keep = cur.filter((i) => chosen.has(i.id) && isPinned(i));
    if (keep.length) toast("Pinned items stay", { description: "Unpin them first to delete them." });
    if (keep.length === chosen.size) return;
    const fromKeyboard = kbdItem();
    const gone = cur.filter((i) => chosen.has(i.id) && !isPinned(i));
    commit(cur.filter((i) => !chosen.has(i.id) || isPinned(i)));
    setSel(new Set(keep.map((i) => i.id)));
    const n = chosen.size - keep.length;
    announce(`${n === 1 ? "Item" : `${n} items`} deleted. Press Control Z to undo.`);
    // keyboard focus moves to the nearest item that is left (the page would otherwise lose it)
    const rest = focusable(itemsRef.current);
    const at = gone.find(isBox) ?? gone[0];
    const ax = at ? at.x + at.w / 2 : 0;
    const ay = at ? at.y + at.h / 2 : 0;
    const near = [...rest].sort((a, b) => Math.hypot(a.x + a.w / 2 - ax, a.y + a.h / 2 - ay) - Math.hypot(b.x + b.w / 2 - ax, b.y + b.h / 2 - ay))[0];
    if (!fromKeyboard) (document.activeElement as HTMLElement | null)?.blur?.();
    else if (near) focusItem(near.id);
    else requestAnimationFrame(() => stage.current?.focus({ preventScroll: true }));
  };
  /** A text box (item, frame title or arrow label) closes with `text`. If a conflict replaced the item while it was open, the
   *  text goes into the copy that was made for it; it never overwrites the other editor's version. */
  const commitText = (id: string, text: string, keepOpen = false) => {
    if (!keepOpen) {
      setEditing(null);
      editDraft.current = null;
    }
    const copyId = staleEdit.current.get(id);
    staleEdit.current.delete(id);
    const cur = itemsRef.current.find((i) => i.id === id);
    if (!cur) return;
    if (copyId && itemsRef.current.some((i) => i.id === copyId)) {
      if (keepOpen) staleEdit.current.set(id, copyId);
      patchItem(copyId, (c) => (c.text === text ? c : { ...c, text }));
      return;
    }
    if (text !== cur.text) update([id], { text });
  };
  /** Comment and vote changes read the latest items, so quick successive actions never act on stale state. */
  const patchItem = (id: string, patch: (i: BoardItem) => BoardItem) => {
    const cur = itemsRef.current;
    const found = cur.find((i) => i.id === id);
    if (!found) return;
    const next = patch(found);
    if (JSON.stringify(next) === JSON.stringify(found)) return;
    commit(cur.map((i) => (i.id === id ? next : i)));
  };
  const addComment = (target: BoardItem) => {
    const c: BoardItem = { id: newId(), kind: "comment", x: target.x + target.w - PIN / 2, y: target.y - PIN / 2, w: PIN, h: PIN, z: topZ(), text: "", color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: target.id };
    commit([...itemsRef.current, c]);
    setSel(new Set());
    setOpenComment(c.id);
  };
  const saveCommentText = (id: string, text: string) => patchItem(id, (c) => ({ ...c, text }));
  /** Leaving the page (reload, close, Back, another screen, tab hidden): what is typed in an open text box, table cell or comment
   *  goes into the board's sync now, so the outbox and the page-close request carry it. The boxes stay open. */
  flushDraftsRef.current = () => {
    let any = false;
    const d = editDraft.current;
    if (d && editingRef.current === d.id) {
      const cur = itemsRef.current.find((i) => i.id === d.id);
      if (cur && (d.text !== cur.text || staleEdit.current.has(d.id))) {
        commitText(d.id, d.text, true);
        any = true;
      }
    }
    const cm = commentDraft.current;
    if (cm && openCommentRef.current === cm.id) {
      const cur = itemsRef.current.find((i) => i.id === cm.id);
      if (cur && cm.text !== cur.text && cm.text.trim()) {
        saveCommentText(cm.id, cm.text);
        any = true;
      }
    }
    const c = cellRef.current;
    if (c && cellDraft.current !== null) {
      const cur = itemsRef.current.find((i) => i.id === c.id);
      const next = cur && withDraft(cur);
      if (cur && next && next.text !== cur.text) {
        patchItem(c.id, () => next);
        any = true;
      }
    }
    return any;
  };
  const closeComment = (id: string, text: string) => {
    commentDraft.current = null;
    setOpenComment(null);
    if (!text.trim()) commit(itemsRef.current.filter((i) => i.id !== id)); // an empty comment is not kept
    else saveCommentText(id, text);
  };
  const resolveComment = (id: string, text: string, resolved: boolean) => {
    commentDraft.current = null;
    patchItem(id, (c) => ({ ...c, text, style: { ...c.style, resolved: resolved || undefined } }));
    setOpenComment(null);
  };
  const deleteComment = (id: string) => {
    setOpenComment(null);
    commit(itemsRef.current.filter((i) => i.id !== id));
  };
  const goToComment = (c: BoardItem) => {
    const a = commentAnchor(c, itemsRef.current);
    centerOn(a.x + PIN / 2, a.y + PIN / 2, Math.max(vp.zoom, 0.8));
    setOpenComment(c.id);
  };
  const vote = (id: string, delta: 1 | -1) =>
    patchItem(id, (i) => {
      if (!isVotable(i)) return i;
      const n = Math.max(0, votesOf(i) + delta);
      const { votes: _old, ...rest } = i.style;
      return { ...i, style: n > 0 ? { ...rest, votes: n } : rest };
    });
  const clearVotes = () => {
    const total = totalVotes(itemsRef.current);
    if (!total || !confirm(`Remove all ${total} dot${total === 1 ? "" : "s"} from this board?`)) return;
    commit(
      itemsRef.current.map((i) => {
        if (!votesOf(i) && i.style.votes === undefined) return i;
        const { votes: _old, ...rest } = i.style;
        return { ...i, style: rest };
      }),
    );
  };
  const toggleVoting = () => {
    setVoting((v) => !v);
    setResultsOpen(false);
    setTool("select");
    setSel(new Set());
    setEditing(null);
    setOpenComment(null);
    setFinder(null);
  };
  const arrange = (pos: { id: string; x: number; y: number }[]) => pos.length && commit(place(items, pos));
  /** Mind map: add a child or sibling of a sticky or shape, lay the tree out again; one undo step. */
  const mindAdd = (id: string, mode: "child" | "sibling") => {
    const r = addMindNode(itemsRef.current, id, mode);
    if (!r) return false;
    commit(r.items);
    setSel(new Set([r.id]));
    setEditing(r.id);
    return true;
  };
  const mindLayout = (id: string) => arrange(mindMapLayout(items, id));
  const insertKanban = () => {
    const r = stage.current!.getBoundingClientRect();
    const cols = newKanban(toWorld(r.left + r.width / 2, r.top + r.height / 2), itemsRef.current);
    commit([...itemsRef.current, ...cols]);
    setSel(new Set([cols[0]!.id]));
    const bb = bounds(cols)!;
    const seen = visibleBox(vp, screen.w, screen.h);
    if (bb.x < seen.x || bb.y < seen.y || bb.x + bb.w > seen.x + seen.w || bb.y + bb.h > seen.y + seen.h) setVp(fitBox(bb, screen.w, screen.h, 60, vp.zoom)); // bring it into view
  };
  const addColumn = (col: BoardItem) => {
    const c = addKanbanColumn(itemsRef.current, col);
    if (!c) return;
    commit([...itemsRef.current, c]);
    setSel(new Set([c.id]));
  };
  /** Undo or redo this editor's last step: only what it changed, and never what another tab changed since. */
  const travel = (dir: "undo" | "redo") => {
    const from = dir === "undo" ? history.current.undo : history.current.redo;
    const step = from.pop();
    if (!step) return;
    const r = applyStep(itemsRef.current, step, dir);
    if (!r.changed) {
      // undoing a delete that was refused (the item is back, as the other tab left it): there is nothing to bring back
      const ids = dir === "undo" ? Object.keys(step.after).filter((id) => step.after[id] === null) : [];
      if (ids.length && ids.every((id) => itemsRef.current.some((i) => i.id === id))) {
        say("That delete did not happen", { description: "The item is still on the board: another tab or device had changed it, so it was kept." });
        return;
      }
      say(`Nothing to ${dir}`, { description: "Those items were changed or removed on another tab or device since." });
      return;
    }
    (dir === "undo" ? history.current.redo : history.current.undo).push(step);
    sync.guard(r.guards); // this screen may be older than the server: the server skips what another tab changed since
    commit(r.items, { record: false });
    if (r.skipped) say(`Part of that step was not ${dir === "undo" ? "undone" : "redone"}`, { description: "Another tab or device changed it since, and its change was kept." });
  };
  const undo = () => travel("undo");
  const redo = () => travel("redo");

  // ---- geometry
  const toWorld = (sx: number, sy: number) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: (sx - r.left - vp.x) / vp.zoom, y: (sy - r.top - vp.y) / vp.zoom };
  };
  const zoomAt = (factor: number, sx?: number, sy?: number) => {
    const r = stage.current!.getBoundingClientRect();
    const px = sx ?? r.left + r.width / 2;
    const py = sy ?? r.top + r.height / 2;
    const zoom = Math.max(0.1, Math.min(4, vp.zoom * factor));
    const wx = (px - r.left - vp.x) / vp.zoom;
    const wy = (py - r.top - vp.y) / vp.zoom;
    setVp({ zoom, x: px - r.left - wx * zoom, y: py - r.top - wy * zoom });
  };
  const fit = () => {
    const bb = bounds(items);
    const r = stage.current?.getBoundingClientRect();
    if (!bb || !r) return setVp({ x: 120, y: 120, zoom: 1 });
    const zoom = Math.max(0.1, Math.min(2, Math.min((r.width - 120) / bb.w, (r.height - 120) / bb.h)));
    setVp({ zoom, x: r.width / 2 - (bb.x + bb.w / 2) * zoom, y: r.height / 2 - (bb.y + bb.h / 2) * zoom });
  };

  const topZ = () => Math.max(0, ...items.map((i) => i.z)) + 1;
  const add = (kind: Exclude<BoardItem["kind"], "connector" | "drawing" | "image" | "comment">, at: { x: number; y: number }, extra: Partial<BoardItem> = {}) => {
    const [w, h] = DEFAULT_SIZE[kind];
    const item: BoardItem = {
      id: newId(),
      kind,
      x: snap(at.x - w / 2, gridSnap),
      y: snap(at.y - h / 2, gridSnap),
      w,
      h,
      z: kind === "frame" ? Math.min(0, ...items.map((i) => i.z)) - 1 : topZ(),
      text: kind === "frame" ? "Frame" : kind === "table" ? "\t\t\n\t\t\n\t\t" : "",
      color: kind === "sticky" ? "yellow" : kind === "shape" ? "white" : kind === "frame" || kind === "table" ? "gray" : null,
      style: kind === "shape" ? { shape: "rect" } : kind === "table" ? { header: true } : {},
      ref_type: null,
      ref_id: null,
      from_id: null,
      to_id: null,
      ...extra,
    };
    commit([...items, item]);
    setSel(new Set([item.id]));
    if (kind === "sticky" || kind === "text" || kind === "shape") setEditing(item.id);
    if (kind === "table") setCellBoth({ id: item.id, r: 0, c: 0 });
    return item;
  };
  // ---- keyboard and screen-reader access to items
  /** True when keyboard focus is on a board item (arrows then move between items instead of nudging). */
  const kbdItem = () => !!(document.activeElement as HTMLElement | null)?.closest?.("[data-item]");
  const focusItem = (id: string) => {
    const it = itemsRef.current.find((i) => i.id === id);
    if (!it) return;
    setSel(new Set([id]));
    // bring it into view first when it is off screen
    const sx = (it.x + it.w / 2) * vp.zoom + vp.x;
    const sy = (it.y + it.h / 2) * vp.zoom + vp.y;
    if (sx < 0 || sy < 0 || sx > screen.w || sy > screen.h) centerOn(it.x + it.w / 2, it.y + it.h / 2);
    requestAnimationFrame(() => {
      if ((document.activeElement as HTMLElement | null)?.closest?.(".b-editor")) return; // Enter was pressed before this frame: the editor keeps focus
      stage.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    });
  };
  /** Focus an item, an arrow or a comment pin. */
  const focusStop = (i: BoardItem) => {
    if (i.kind !== "comment") return focusItem(i.id);
    const a = commentAnchor(i, itemsRef.current);
    const sx = (a.x + PIN / 2) * vp.zoom + vp.x;
    const sy = (a.y + PIN / 2) * vp.zoom + vp.y;
    if (sx < 0 || sy < 0 || sx > screen.w || sy > screen.h) centerOn(a.x + PIN / 2, a.y + PIN / 2);
    setSel(new Set());
    requestAnimationFrame(() => stage.current?.querySelector<HTMLElement>(`[data-pin="${CSS.escape(i.id)}"]`)?.focus({ preventScroll: true }));
  };
  const startEdit = (id: string) => {
    const it = itemsRef.current.find((i) => i.id === id);
    if (!it) return;
    kbdEdit.current = id;
    if (it.kind === "card") {
      if (it.ref_type === "task" && it.ref_id) ui.openTask(it.ref_id);
      else if (it.ref_id) ui.navigate("notes", it.ref_id);
    } else if (it.kind === "table") setCellBoth({ id, r: 0, c: 0 });
    else if (it.kind !== "image" && it.kind !== "drawing") setEditing(id);
  };
  // after a keyboard edit, focus returns to the item
  useEffect(() => {
    if (editing || cell || !kbdEdit.current) return;
    const id = kbdEdit.current;
    kbdEdit.current = null;
    requestAnimationFrame(() => stage.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
  }, [editing, cell]);
  const rovingId = sel.size === 1 ? [...sel][0]! : (focusable(items)[0]?.id ?? "");
  /** Props that make an item a keyboard stop with a spoken name. */
  const itemA11y = (i: BoardItem) => ({
    tabIndex: rovingId === i.id ? 0 : -1,
    role: "group" as const,
    "aria-roledescription": "board item",
    "aria-label": itemLabel(i, refs),
    "aria-describedby": "board-kbd-hint",
    onFocus: (e: React.FocusEvent) => {
      if (e.target === e.currentTarget && !selRef.current.has(i.id)) setSel(new Set([i.id]));
    },
  });

  /** A cell edit ends: store the text (one undo step), then move on (Tab on the last cell adds a row) or finish. */
  const endCell = (id: string, r: number, c: number, text: string, move: CellMove) => {
    const cur = cellRef.current;
    if (!cur || cur.id !== id || cur.r !== r || cur.c !== c) return; // a stale blur
    const item = itemsRef.current.find((i) => i.id === id);
    if (!item) return setCellBoth(null);
    const rows = parseTable(item.text);
    if (rows[r]?.[c] === undefined) return setCellBoth(null);
    const typed = text.replace(/[\t\r\n]+/g, " ");
    const copyId = staleEdit.current.get(id);
    if (copyId && rows[r]![c] !== typed) {
      // a conflict replaced this table while the cell was open: the typed text goes into the copy, theirs stays
      staleEdit.current.delete(id);
      const copy = itemsRef.current.find((i) => i.id === copyId);
      if (copy) {
        const crows = parseTable(copy.text);
        if (crows[r]?.[c] !== undefined) {
          crows[r]![c] = typed;
          patchItem(copyId, (x) => ({ ...x, text: formatTable(crows) }));
        }
      }
      return setCellBoth(null);
    }
    staleEdit.current.delete(id);
    rows[r]![c] = typed;
    let next: { r: number; c: number } | null = null;
    let grow = false;
    if (move) {
      const cols = rows[0]!.length;
      let nr = r;
      let nc = c;
      if (move === "next") [nr, nc] = c + 1 < cols ? [r, c + 1] : [r + 1, 0];
      else if (move === "prev") [nr, nc] = c > 0 ? [r, c - 1] : r > 0 ? [r - 1, cols - 1] : [0, 0];
      else nr = r + 1;
      if (nr >= rows.length && move === "next") grow = rows.length < 50;
      if (nr < rows.length || grow) next = { r: nr, c: nc };
    }
    let updated: BoardItem = { ...item, text: formatTable(rows) };
    if (grow) updated = resizedTable(updated, 1, 0);
    setCellBoth(next ? { id, ...next } : null);
    patchItem(id, () => updated);
  };
  /** The table with what is being typed in its open cell folded in (toolbar actions must not lose it). */
  const withDraft = (item: BoardItem): BoardItem => {
    const cur = cellRef.current?.id === item.id ? cellRef.current : null;
    if (!cur || cellDraft.current === null) return item;
    const rows = parseTable(item.text);
    if (rows[cur.r]?.[cur.c] === undefined) return item;
    rows[cur.r]![cur.c] = cellDraft.current.replace(/[\t\r\n]+/g, " ");
    return { ...item, text: formatTable(rows) };
  };
  /** Toolbar: add or remove a row or column (of the cell being edited, else the last one); keeps what was typed. */
  const tableOp = (id: string, dRows: number, dCols: number) => {
    const item = itemsRef.current.find((i) => i.id === id);
    if (!item) return;
    const cur = cellRef.current?.id === id ? cellRef.current : null;
    const updated = resizedTable(withDraft(item), dRows, dCols, cur ? { r: cur.r, c: cur.c } : {});
    setCellBoth(null);
    patchItem(id, () => updated);
  };
  const toggleHeader = (id: string) => {
    const item = itemsRef.current.find((i) => i.id === id);
    if (!item) return;
    const updated = withDraft(item);
    setCellBoth(null);
    patchItem(id, () => ({ ...updated, style: { ...updated.style, header: updated.style.header === false } }));
  };

  // ---- pointer handling
  const onPointerDown = (e: React.PointerEvent) => {
    if (editing) return;
    if (votingRef.current) {
      // vote mode: a click adds a dot (Alt+click removes one); nothing else on the canvas reacts
      e.preventDefault();
      const id = (e.target as HTMLElement).closest<HTMLElement>("[data-item]")?.dataset.item;
      if (id) vote(id, e.altKey ? -1 : 1);
      return;
    }
    // Keep focus where it is: otherwise the browser's default focus change right
    // after this handler would blur a text box we have just opened.
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    const target = e.target as HTMLElement;
    const itemEl = target.closest<HTMLElement>("[data-item]");
    const handle = target.closest<HTMLElement>("[data-resize]");
    const w = toWorld(e.clientX, e.clientY);
    stage.current?.setPointerCapture(e.pointerId);
    if (e.button === 1 || tool === "hand" || space.current) {
      setDrag({ mode: "pan", start: { x: e.clientX, y: e.clientY }, vp: { x: vp.x, y: vp.y } });
      return;
    }
    if (tool === "pen") {
      setDrag({ mode: "pen", points: [w] });
      return;
    }
    if (handle) {
      const it = items.find((i) => i.id === handle.dataset.resize)!;
      setDrag({ mode: "resize", id: it.id, start: w, box: { w: it.w, h: it.h } });
      return;
    }
    if (itemEl) {
      const id = itemEl.dataset.item!;
      if (tool === "connector") {
        setDrag({ mode: "link", from: id, now: w });
        return;
      }
      let next = sel;
      if (e.shiftKey) {
        next = new Set(sel);
        if (next.has(id)) next.delete(id);
        else next.add(id);
      } else if (!sel.has(id)) next = new Set([id]);
      setSel(next);
      // moving a frame carries what is inside it
      const moving = new Set(next);
      for (const id2 of next) {
        const f = items.find((i) => i.id === id2);
        if (f?.kind === "frame") for (const i of items) if (i.kind !== "frame" && isBox(i) && inside(f, i)) moving.add(i.id);
      }
      // pinned items stay where they are
      const origin = new Map(items.filter((i) => moving.has(i.id) && isBox(i) && !isPinned(i)).map((i) => [i.id, { x: i.x, y: i.y }]));
      setDrag({ mode: "move", start: w, origin, moved: false });
      return;
    }
    // empty canvas
    if (tool === "sticky" || tool === "text" || tool === "shape" || tool === "frame" || tool === "table") {
      add(tool, w);
      if (!e.shiftKey) setTool("select");
      return;
    }
    setSel(e.shiftKey ? sel : new Set());
    setDrag({ mode: "marquee", start: w, now: w, additive: e.shiftKey });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const w = toWorld(e.clientX, e.clientY);
    if (drag.mode === "pan") setVp({ ...vp, x: drag.vp.x + e.clientX - drag.start.x, y: drag.vp.y + e.clientY - drag.start.y });
    else if (drag.mode === "marquee" || drag.mode === "link") setDrag({ ...drag, now: w });
    else if (drag.mode === "pen") {
      const last = drag.points[drag.points.length - 1]!;
      if (Math.hypot(w.x - last.x, w.y - last.y) * vp.zoom >= 2) setDrag({ mode: "pen", points: [...drag.points, w] });
    }
    else if (drag.mode === "move") {
      const dx = w.x - drag.start.x;
      const dy = w.y - drag.start.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 2 / vp.zoom) return;
      if (!drag.moved) {
        dragStart.current = itemsRef.current;
        setDrag({ ...drag, moved: true });
      }
      setItems((cur) => cur.map((i) => (drag.origin.has(i.id) ? { ...i, x: snap(drag.origin.get(i.id)!.x + dx, gridSnap), y: snap(drag.origin.get(i.id)!.y + dy, gridSnap) } : i)));
    } else if (drag.mode === "resize") {
      setItems((cur) => cur.map((i) => (i.id === drag.id ? { ...i, w: Math.max(40, snap(drag.box.w + w.x - drag.start.x, gridSnap)), h: Math.max(30, snap(drag.box.h + w.y - drag.start.y, gridSnap)) } : i)));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag;
    setDrag(null);
    if (!d) return;
    if (d.mode === "move" && d.moved) {
      for (const id of d.origin.keys()) sync.up.add(id);
      setSaveState("dirty");
      // a card dropped in a kanban column snaps into its stack (part of the same undo step as the move)
      const snapped = kanbanDrop(itemsRef.current, d.origin);
      if (snapped.length) commit(place(itemsRef.current, snapped), { record: false });
      history.current.record(geometryStep(dragStart.current ?? itemsRef.current, itemsRef.current, new Set([...d.origin.keys(), ...snapped.map((p) => p.id)])));
      dragStart.current = null;
      flush();
    } else if (d.mode === "resize") {
      history.current.record(geometryStep(itemsRef.current.map((i) => (i.id === d.id ? { ...i, w: d.box.w, h: d.box.h } : i)), itemsRef.current, new Set([d.id])));
      sync.up.add(d.id);
      setSaveState("dirty");
      flush();
    } else if (d.mode === "marquee") {
      const x = Math.min(d.start.x, d.now.x);
      const y = Math.min(d.start.y, d.now.y);
      const box = { x, y, w: Math.abs(d.now.x - d.start.x), h: Math.abs(d.now.y - d.start.y) };
      if (box.w > 4 || box.h > 4) {
        const hit = items.filter((i) => isBox(i) && i.x >= box.x && i.y >= box.y && i.x + i.w <= box.x + box.w && i.y + i.h <= box.y + box.h).map((i) => i.id);
        setSel(new Set([...(d.additive ? sel : []), ...hit]));
      }
    } else if (d.mode === "pen") {
      if (d.points.length < 2) return;
      const s = strokeToItem(simplifyStroke(d.points, 400, 0.8 / vp.zoom));
      const item: BoardItem = { id: newId(), kind: "drawing", ...s, z: topZ(), color: penColor, style: { vw: s.w, vh: s.h, stroke: 3 }, ref_type: null, ref_id: null, from_id: null, to_id: null };
      commit([...items, item]);
    } else if (d.mode === "link") {
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-item]");
      const to = el?.dataset.item;
      if (to && to !== d.from && items.find((i) => i.id === to)?.kind !== "connector") {
        const c: BoardItem = { id: newId(), kind: "connector", x: 0, y: 0, w: 0, h: 0, z: topZ(), text: "", color: null, style: { end: "arrow" }, ref_type: null, ref_id: null, from_id: d.from, to_id: to };
        commit([...items, c]);
        setSel(new Set([c.id]));
      }
    }
  };
  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
    else setVp({ ...vp, x: vp.x - e.deltaX, y: vp.y - e.deltaY });
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    if (votingRef.current) return;
    // the stage captures the pointer while pressed, so the event can target the stage itself: look at what is under the pointer
    const under = (e.target === e.currentTarget ? document.elementFromPoint(e.clientX, e.clientY) : e.target) as HTMLElement | null;
    const el = under?.closest<HTMLElement>("[data-item]") ?? null;
    if (!el) {
      add("sticky", toWorld(e.clientX, e.clientY));
      return;
    }
    const it = items.find((i) => i.id === el.dataset.item);
    if (!it) return;
    if (it.kind === "card") {
      if (it.ref_type === "task" && it.ref_id) ui.openTask(it.ref_id);
      else if (it.ref_id) ui.navigate("notes", it.ref_id);
    } else if (it.kind === "table") {
      const td = under?.closest<HTMLElement>("[data-c]");
      setCellBoth({ id: it.id, r: Number(td?.dataset.r ?? 0), c: Number(td?.dataset.c ?? 0) });
    } else setEditing(it.id);
  };

  // ---- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // what is selected and on the board right now, not as of the last paint (a key pressed right after a click)
      const sel = selRef.current;
      const items = itemsRef.current;
      if (presentingRef.current !== null) {
        if (e.type !== "keydown") return;
        if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) stepSlide(1);
        else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) stepSlide(-1);
        else if (e.key === "Home") setPresenting(0);
        else if (e.key === "End") setPresenting(slideList.length - 1);
        else if (e.key === "Escape") stopPresent();
        else return;
        e.preventDefault();
        return;
      }
      if (votingRef.current) {
        // vote mode: Escape leaves it (the results list closes first); undo and redo still work
        if (e.type !== "keydown" || isTypingTarget(e.target)) return;
        const mk = e.key.toLowerCase();
        if (e.key === "Escape") {
          if (resultsRef.current) setResultsOpen(false);
          else toggleVoting();
        } else if ((e.metaKey || e.ctrlKey) && mk === "z") {
          if (e.shiftKey) redo();
          else undo();
        } else if ((e.metaKey || e.ctrlKey) && mk === "y") redo();
        else return;
        e.preventDefault();
        return;
      }
      if (e.type === "keydown" && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && !editing) {
        e.preventDefault();
        setFinder((f) => f ?? "");
        return;
      }
      if (editing || isTypingTarget(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === " ") {
        space.current = e.type === "keydown";
        e.preventDefault();
        return;
      }
      if (e.type !== "keydown") return;
      const k = e.key.toLowerCase();
      if (mod && k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && k === "y") {
        e.preventDefault();
        redo();
      } else if (mod && k === "a") {
        e.preventDefault();
        setSel(new Set(items.filter(isBox).map((i) => i.id)));
      } else if (mod && k === "c" && sel.size) {
        setClip(items.filter((i) => sel.has(i.id)));
        const words = boardClip.map((i) => i.text).filter((t) => t && !/^\d+(\.\d+)?,/.test(t)).join("\n");
        if (words) void navigator.clipboard?.writeText(words).catch(() => undefined); // also paste-able into a note or email
      } else if (mod && (k === "v" || k === "d") && (k === "d" ? sel.size : clipboard.current.length)) {
        e.preventDefault();
        duplicate(k === "d" ? items.filter((i) => sel.has(i.id)) : clipboard.current);
      } else if ((e.key === "Delete" || e.key === "Backspace") && sel.size) {
        e.preventDefault();
        removeSelection();
      } else if (!mod && !e.altKey && (e.key === "Enter" || e.key === "F2") && sel.size === 1 && kbdItem() && items.find((i) => i.id === [...sel][0])?.kind !== "table") {
        // keyboard users: Enter (or F2) edits the focused item, cards open
        e.preventDefault();
        startEdit([...sel][0]!);
      } else if (!mod && !e.shiftKey && !e.altKey && e.key === "Enter" && sel.size === 1 && items.find((i) => i.id === [...sel][0])?.kind === "table") {
        e.preventDefault();
        setCellBoth({ id: [...sel][0]!, r: 0, c: 0 });
      } else if (!mod && !e.shiftKey && !e.altKey && (e.key === "Tab" || e.key === "Enter") && sel.size === 1 && mindAdd([...sel][0]!, e.key === "Tab" ? "child" : "sibling")) {
        e.preventDefault();
      } else if (e.key === "Escape") {
        (document.activeElement as HTMLElement | null)?.blur?.(); // leave the board's items
        setSel(new Set());
        setTool("select");
      } else if ((e.key === "PageDown" || e.key === "PageUp") && !mod && !e.altKey && (kbdItem() || !!(document.activeElement as HTMLElement | null)?.closest?.("[data-pin]"))) {
        // keyboard users: step through every item, then the arrows, then the comments
        e.preventDefault();
        const at = (document.activeElement as HTMLElement | null)?.closest?.("[data-pin]")?.getAttribute("data-pin") ?? (sel.size === 1 ? [...sel][0]! : null);
        const next = stepStop(items, at, e.key === "PageDown" ? 1 : -1);
        if (next) focusStop(next);
      } else if (e.key.startsWith("Arrow") && !mod && !e.shiftKey && !e.altKey && sel.size === 1 && kbdItem()) {
        // keyboard users: arrows move between items; Shift+arrows nudge the focused item
        e.preventDefault();
        const next = neighbour(items, [...sel][0]!, e.key.slice(5).toLowerCase() as Dir);
        if (next) focusItem(next.id);
      } else if (e.key.startsWith("Arrow") && sel.size) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        update(sel, (i) => (isPinned(i) ? {} : { x: i.x + dx, y: i.y + dy }));
      } else if (!mod && (k === "+" || k === "=")) zoomAt(1.2);
      else if (!mod && k === "-") zoomAt(1 / 1.2);
      else if (!mod && e.shiftKey && k === "1") fit();
      else if (!mod && !e.shiftKey && !e.altKey && k === "n") {
        e.preventDefault();
        const it = add("sticky", { x: (screen.w / 2 - vp.x) / vp.zoom, y: (screen.h / 2 - vp.y) / vp.zoom });
        announce("Sticky note added in the middle of the view. Type to write on it, Escape when done.");
        kbdEdit.current = it.id;
      } else if (!mod) {
        const t = TOOLS.find((x) => x.key.toLowerCase() === k || (k === "o" && x.id === "shape"));
        if (t) setTool(t.id);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
    };
  });

  const duplicate = (src: BoardItem[]) => {
    const map = new Map<string, string>();
    const boxes = src.filter(isBox).map((i) => {
      const id = newId();
      map.set(i.id, id);
      return { ...i, id, x: i.x + 30, y: i.y + 30, z: i.kind === "frame" ? i.z : i.z + 0.5 };
    });
    const links = src.filter((i) => i.kind === "connector" && map.has(i.from_id ?? "") && map.has(i.to_id ?? "")).map((i) => ({ ...i, id: newId(), from_id: map.get(i.from_id!)!, to_id: map.get(i.to_id!)! }));
    commit([...items, ...boxes, ...links]);
    setSel(new Set([...boxes, ...links].map((i) => i.id)));
  };

  const toTask = async (id: string) => {
    await settle(); // a late save must not turn the new card back into a sticky
    try {
      await api.boardItemToTask(boardId, id);
      await load({ keepView: true });
      history.current.clear(); // the task now exists on the server: undo must not leave it behind
      invalidateTasks(qc);
      toast.success("Sticky turned into a task", { description: "It stays on the board as a live card. Delete the task from the task list to undo this." });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  /** Upload an image and place it (scaled to at most 480 px) centred on a point. */
  const placeImage = async (file: Blob, at?: { x: number; y: number }) => {
    try {
      const { name } = await api.boardImage(boardId, file);
      // measured from the file itself: the stored picture is behind the API and needs a header to fetch
      const local = URL.createObjectURL(file);
      const dims = await new Promise<{ w: number; h: number }>((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth || 320, h: img.naturalHeight || 240 });
        img.onerror = () => resolve({ w: 320, h: 240 });
        img.src = local;
      }).finally(() => URL.revokeObjectURL(local));
      const k = Math.min(1, 480 / Math.max(dims.w, dims.h));
      const r = stage.current!.getBoundingClientRect();
      const c = at ?? toWorld(r.left + r.width / 2, r.top + r.height / 2);
      const w = Math.round(dims.w * k);
      const h = Math.round(dims.h * k);
      const item: BoardItem = { id: newId(), kind: "image", x: c.x - w / 2, y: c.y - h / 2, w, h, z: topZ(), text: name, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null };
      commit([...itemsRef.current, item]);
      setSel(new Set([item.id]));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (editing || isTypingTarget(e.target)) return;
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      if (file) {
        e.preventDefault();
        void placeImage(file);
        return;
      }
      const pasted = e.clipboardData?.getData("text/plain") ?? "";
      // A table copied from a spreadsheet or written in Markdown becomes one table.
      const pastedTable = tableFromPaste(pasted);
      if (pastedTable) {
        const grid = pastedTable.rows;
        e.preventDefault();
        if (pastedTable.cutRows || pastedTable.cutCols) toast.warning("Table cut to fit", { description: `A table holds 50 rows and 12 columns: ${pastedTable.cutRows ? `${pastedTable.cutRows} row(s)` : ""}${pastedTable.cutRows && pastedTable.cutCols ? " and " : ""}${pastedTable.cutCols ? `${pastedTable.cutCols} column(s)` : ""} were left out.` });
        const r = stage.current!.getBoundingClientRect();
        const c = toWorld(r.left + r.width / 2, r.top + r.height / 2);
        const w = Math.min(960, Math.max(240, grid[0]!.length * 120));
        const h = Math.max(40, grid.length * 36);
        const t: BoardItem = { id: newId(), kind: "table", x: snap(c.x - w / 2, true), y: snap(c.y - h / 2, true), w, h, z: topZ(), text: formatTable(grid), color: "gray", style: { header: true }, ref_type: null, ref_id: null, from_id: null, to_id: null };
        commit([...itemsRef.current, t]);
        setSel(new Set([t.id]));
        return;
      }
      // Text (e.g. a list copied from Miro, a doc or an email): one sticky per line, in a grid.
      const allLines = pasted
        .split(/\r?\n/)
        .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ xX]\])\s+/, "").trim())
        .filter(Boolean);
      const lines = allLines.slice(0, 200);
      if (!lines.length) return;
      e.preventDefault();
      const r = stage.current!.getBoundingClientRect();
      const c = toWorld(r.left + r.width / 2, r.top + r.height / 2);
      const cols = Math.min(lines.length, 5);
      const [w, h] = DEFAULT_SIZE.sticky;
      const x0 = snap(c.x - (cols * (w + 20)) / 2, true);
      const y0 = snap(c.y - h / 2, true);
      let z = topZ();
      const made: BoardItem[] = lines.map((text, n) => ({ id: newId(), kind: "sticky", x: x0 + (n % cols) * (w + 20), y: y0 + Math.floor(n / cols) * (h + 20), w, h, z: z++, text: text.slice(0, 10_000), color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null }));
      commit([...itemsRef.current, ...made]);
      setSel(new Set(made.map((i) => i.id)));
      if (allLines.length > lines.length) toast.warning(`${lines.length} of ${allLines.length} lines added`, { description: "A paste makes at most 200 stickies; paste the rest again." });
      else if (made.length > 1) toast.success(`${made.length} stickies added`);
      if (lines.some((l) => l.length > MAX_TEXT)) toast.warning("Long lines shortened", { description: `A sticky holds ${MAX_TEXT.toLocaleString()} characters.` });
    };
    // copying something in another app replaces what was copied on the board
    const onBlur = () => setClip([]);
    window.addEventListener("paste", onPaste);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("blur", onBlur);
    };
  });

  if (boardGone)
    return (
      <div className="locked-panel" role="alert" aria-label="Board deleted">
        <Trash2 size={28} />
        <h2>This board was deleted</h2>
        <p className="faint">
          {goneForGood
            ? "It was deleted for good in another tab or on another device. Your changes here are kept; “Restore as a new board” saves them in a new board."
            : meta?.locked
              ? "It was deleted in another tab or on another device. Your changes here are kept in this page only, not in the browser, because the board is locked. Bring the board back to save them."
              : "It was deleted in another tab or on another device. Your changes here are kept; bring the board back to save them."}
        </p>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            className="btn ghost"
            onClick={() => {
              if (!lockedRef.current) saveOutbox(boardId, null);
              leaveToBoards();
            }}
          >
            <ArrowLeft /> All boards
          </button>
          {!goneForGood && (
            <button className="btn primary" onClick={() => void bringBack()}>
              <RotateCcw /> Restore this board
            </button>
          )}
          {(itemsRef.current.length > 0 || goneCopy.current.length > 0 || !!pendingBox.current?.up.length) && (
            <button
              className="btn"
              onClick={async () => {
                try {
                  flushDraftsRef.current(); // a text box that was open when the board went
                  if (lockedRef.current && !(await ensureUnlocked())) return;
                  const nb = await api.createBoard({ title: `${meta?.title ?? "Board"} (restored)` });
                  if (lockedRef.current) await api.lockBoard(nb.id); // the copy of a locked board is locked before any text goes in
                  const whole = [...(itemsRef.current.length ? itemsRef.current : goneCopy.current.length ? goneCopy.current : (pendingBox.current?.up ?? []).map((u) => u.item))].sort((a, b) => (a.kind === "connector" ? 1 : 0) - (b.kind === "connector" ? 1 : 0)).map((i) => patchOf({ ...i, updated_at: undefined }, undefined));
                  for (let n = 0; n < whole.length; n += CHUNK) await api.boardChanges(nb.id, whole.slice(n, n + CHUNK), []);
                  saveOutbox(boardId, null);
                  if (lockedRef.current) {
                    // the new board has it all: nothing of the old one waits in this page any more
                    pendingBox.current = null;
                    sync.up = new Set();
                    sync.del = new Set();
                  }
                  void qc.invalidateQueries({ queryKey: ["boards"] });
                  ui.navigate("boards", nb.id);
                } catch (e) {
                  toast.error("Could not restore the board", { description: (e as Error).message });
                }
              }}
            >
              Restore as a new board
            </button>
          )}
        </div>
      </div>
    );
  if (lockedOut)
    return (
      <div className="locked-panel" role="region" aria-label="Locked board">
        <Lock size={28} />
        <h2>Locked board</h2>
        <p className="faint">This board is locked. Its text is encrypted on this computer.</p>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn ghost" onClick={() => leaveToBoards()}>
            <ArrowLeft /> All boards
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              if (await requestUnlock()) await load();
            }}
          >
            <LockOpen /> Unlock
          </button>
        </div>
      </div>
    );
  if (!meta && loadError)
    return (
      <div className="locked-panel" role="alert" aria-label="Board not loaded">
        <h2>This board could not be loaded</h2>
        <p className="faint">{loadError} Your boards are safe on this computer; this screen only could not reach them.</p>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn ghost" onClick={() => leaveToBoards()}>
            <ArrowLeft /> All boards
          </button>
          <button className="btn primary" onClick={() => void load().catch((e: Error) => setLoadError(e.message))}>
            Try again
          </button>
        </div>
      </div>
    );
  if (!meta) return <div className="page faint">Loading board…</div>;
  const byId = new Map(items.map((i) => [i.id, i]));
  const frames = items.filter((i) => i.kind === "frame").sort((a, b) => a.z - b.z);
  const boxes = items.filter((i) => i.kind !== "frame" && isBox(i)).sort((a, b) => a.z - b.z);
  const links = items.filter((i) => i.kind === "connector");
  const selected = items.filter((i) => sel.has(i.id));
  const selBox = bounds(selected);
  const one = selected.length === 1 ? selected[0]! : null;
  const grid = 20 * vp.zoom;
  const comments = commentsOf(items);
  const openCount = openComments(items).length;
  const openItem = openComment ? comments.find((c) => c.id === openComment) : undefined;
  const openAt = openItem ? commentAnchor(openItem, items) : null;
  const openTarget = openItem?.to_id ? byId.get(openItem.to_id) : undefined;

  const copyLink = async () => {
    await navigator.clipboard.writeText(`[[board:${meta.title}]]`).catch(() => undefined);
    toast.success("Link copied", { description: `Paste [[board:${meta.title}]] into any note.` });
  };
  const toggleLock = async () => {
    await settle();
    if (!meta.locked && loadGone(boardId).length) {
      // their text is stored readable in this browser: decide about it first, then nothing readable stays behind
      toast.error("Restore or discard the kept text first", { description: "Then lock the board." });
      toast.dismiss(`board-gone-${boardId}`); // it may be up already: offered again, next to the reason
      reofferSoon();
      return;
    }
    if (!(await ensureUnlocked())) return;
    try {
      const b = meta.locked ? await api.removeBoardLock(boardId) : await api.lockBoard(boardId);
      lockedRef.current = !!b.locked;
      setMeta(b);
      void qc.invalidateQueries({ queryKey: ["boards"] });
      if (b.locked) await load({ keepView: true }); // saves onto the board what closed tabs left in this browser, then removes it
      toast.success(b.locked ? "Board locked" : "Lock removed");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const runExport = (fn: (typeof EXPORTS)[number][1]) => {
    setExportOpen(false);
    void fn(items, refs, meta.title).catch((e: Error) => toast.error(`Export failed: ${e.message}`));
  };
  const removeBoard = async () => {
    await settle(); // nothing typed in the last moments is lost if the delete is undone
    if (await deleteBoardWithUndo(qc, boardId, meta.title)) ui.navigate("boards");
  };

  return (
    <div className={cx("board-shell", presenting !== null && "presenting")}>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {live}
      </div>
      <a
        href="#board-canvas"
        className="board-skip"
        onClick={(e) => {
          e.preventDefault();
          stage.current?.focus();
        }}
      >
        Skip to the board
      </a>
      <p id="board-kbd-hint" className="sr-only">
        Arrow keys move between items. Page Down and Page Up step through every item, then the arrows, then the comments. Enter or F2 edits the item or an arrow label. Delete removes it. Shift with arrows moves it. N adds a sticky note in the middle of the view. Escape leaves the board.
      </p>
      <div className="board-top">
        <button className="btn icon sm ghost" aria-label="All boards" onClick={() => leaveToBoards()}>
          <ArrowLeft />
        </button>
        <input
          className="board-title"
          aria-label="Board title"
          defaultValue={meta.title}
          onBlur={(e) => e.target.value.trim() && e.target.value !== meta.title && void api.updateBoard(boardId, { title: e.target.value }).then((b) => setMeta(b))}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        <span className={cx("board-save", saveState)} role="status" aria-live="polite">
          {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : saveState === "dirty" ? "Unsaved changes…" : "Not saved"}
        </span>
        <div className="board-actions">
          <button className="btn sm ghost" aria-pressed={finder !== null} title="Find on this board — Ctrl+F" onClick={() => setFinder((f) => (f === null ? "" : null))}>
            <Search /> <span className="lbl">Find</span>
          </button>
          <button className="btn sm ghost" title="Present: each frame becomes a slide (← → to move, Esc to stop)" onClick={startPresent}>
            <Presentation /> <span className="lbl">Present</span>
          </button>
          <span className="board-wide">
            <button className="btn sm ghost" title="Copy a link to paste into a note — the note then shows this board" onClick={copyLink}>
              <Copy /> Link for a note
            </button>
            <button className="btn sm ghost" title={meta.locked ? "Store this board unencrypted again" : "Encrypt this board's text with your lock password; it is left out of search"} onClick={() => void toggleLock()}>
              {meta.locked ? <LockOpen /> : <Lock />} {meta.locked ? "Remove lock" : "Lock"}
            </button>
            <button className="btn sm ghost" onClick={() => imageInput.current?.click()} title="Add an image (or paste / drop one on the board)">
              <ImagePlus /> Image
            </button>
            <button className="btn icon sm ghost" aria-label="Insert kanban" title="Insert kanban: three columns (To do, Doing, Done)" onClick={insertKanban}>
              <Columns3 />
            </button>
            <button className="btn sm ghost" onClick={() => setCardPicker(true)} title="Add a live card for a task or note">
              <Link2 /> Card
            </button>
            <button className="btn sm ghost" aria-pressed={commentsPanel} title="Your review comments on this board" onClick={() => setCommentsPanel((o) => !o)}>
              <MessageSquare /> Comments {openCount}
            </button>
            <button className="btn sm ghost" aria-pressed={voting} title="Dot-voting for workshops: click items to add dots" onClick={toggleVoting}>
              <Vote /> Vote
            </button>
            <span style={{ position: "relative" }}>
              <button className="btn sm ghost" aria-expanded={exportOpen} onClick={() => setExportOpen((o) => !o)} title="Download the board">
                <Download /> Export
              </button>
              {exportOpen && (
                <div className="menu-pop" role="menu" aria-label="Export" onMouseLeave={() => setExportOpen(false)}>
                  {EXPORTS.map(([label, fn]) => (
                    <button key={label} role="menuitem" onClick={() => runExport(fn)}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </span>
            <button className="btn icon sm ghost danger" aria-label="Delete board" onClick={removeBoard}>
              <Trash2 />
            </button>
          </span>
          <span className="board-narrow" style={{ position: "relative" }}>
            <button className="btn sm ghost" aria-label="More board actions" aria-expanded={moreOpen} aria-haspopup="menu" onClick={() => setMoreOpen((o) => !o)}>
              <MoreHorizontal /> <span className="lbl">More</span>
            </button>
            {moreOpen && (
              <div className="menu-pop board-more" role="menu" aria-label="More board actions" onMouseLeave={() => setMoreOpen(false)}>
                {(
                  [
                    ["Link for a note", copyLink],
                    [meta.locked ? "Remove lock" : "Lock", () => void toggleLock()],
                    ["Image", () => imageInput.current?.click()],
                    ["Insert kanban", insertKanban],
                    ["Card", () => setCardPicker(true)],
                    [`Comments ${openCount}`, () => setCommentsPanel((o) => !o)],
                    ["Vote", toggleVoting],
                    ...EXPORTS.map(([label, fn]) => [`Export ${label}`, () => runExport(fn)] as const),
                    ["Delete board", removeBoard],
                  ] as const
                ).map(([label, fn]) => (
                  <button
                    key={label}
                    role="menuitem"
                    className={label === "Delete board" ? "danger" : undefined}
                    onClick={() => {
                      setMoreOpen(false);
                      fn();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </span>
          <input
            ref={imageInput}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/gif,image/webp"
            aria-label="Add an image to the board"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void placeImage(f);
            }}
          />
        </div>
      </div>

      <div
        ref={stage}
        className={cx("board-stage", `tool-${tool}`, drag?.mode === "pan" && "panning", voting && "voting", commentsPanel && "with-comments")}
        style={{ backgroundSize: `${grid}px ${grid}px`, backgroundPosition: `${vp.x}px ${vp.y}px` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onWheel={onWheel}
        onDoubleClick={onDoubleClick}
        onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
          if (!files.length) return;
          e.preventDefault();
          const at = toWorld(e.clientX, e.clientY);
          files.slice(0, 10).forEach((f, n) => void placeImage(f, { x: at.x + n * 30, y: at.y + n * 30 }));
        }}
        aria-label="Board canvas"
        role="application"
        tabIndex={-1}
      >
        <div className="board-world" style={{ transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` }}>
          {frames.map((f) => (
            <div key={f.id} data-item={f.id} {...itemA11y(f)} className={cx("b-frame", isKanbanColumn(f) && "kanban", sel.has(f.id) && "sel")} style={{ left: f.x, top: f.y, width: f.w, height: f.h, ["--tint" as string]: fill(f.color, "gray") }}>
              <div className="b-frame-title">{editing === f.id ? <Editor item={f} onDone={(t) => commitText(f.id, t)} onDraft={(t) => (editDraft.current = { id: f.id, text: t })} single /> : <>{f.text || "Frame"}{isKanbanColumn(f) && ` · ${cardsIn(f, items).length}`}</>}</div>
              {sel.has(f.id) && !isPinned(f) && <span data-resize={f.id} className="b-resize" />}
              {isPinned(f) && <Pin size={12} className="b-pin" aria-label="Pinned" />}
            </div>
          ))}
          <svg className="b-links" aria-hidden>
            <defs>
              <marker id="b-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" />
              </marker>
            </defs>
            {links.map((c) => {
              const a = byId.get(c.from_id ?? "");
              const b = byId.get(c.to_id ?? "");
              if (!a || !b) return null;
              const p = edgePoint(a, center(b).x, center(b).y);
              const q = edgePoint(b, center(a).x, center(a).y);
              return (
                <g
                  key={c.id}
                  data-item={c.id}
                  className={cx("b-link", sel.has(c.id) && "sel")}
                  tabIndex={-1}
                  role="group"
                  aria-roledescription="board item"
                  aria-label={stopLabel(c, items, refs)}
                  aria-describedby="board-kbd-hint"
                  onFocus={(e) => e.target === e.currentTarget && !selRef.current.has(c.id) && setSel(new Set([c.id]))}
                >
                  <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} className="hit" />
                  <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} markerEnd={c.style.end === "none" ? undefined : "url(#b-arrow)"} />
                  {c.text && editing !== c.id && (
                    <text x={(p.x + q.x) / 2} y={(p.y + q.y) / 2 - 6} textAnchor="middle">
                      {c.text}
                    </text>
                  )}
                </g>
              );
            })}
            {drag?.mode === "pen" && <polyline className="b-pen-draft" points={drag.points.map((p) => `${p.x},${p.y}`).join(" ")} style={{ stroke: penColor }} />}
            {drag?.mode === "link" && byId.get(drag.from) && <line className="b-link-draft" x1={center(byId.get(drag.from)!).x} y1={center(byId.get(drag.from)!).y} x2={drag.now.x} y2={drag.now.y} />}
          </svg>
          {links
            .filter((c) => editing === c.id)
            .map((c) => {
              const a = byId.get(c.from_id ?? "")!;
              const b = byId.get(c.to_id ?? "")!;
              return (
                <div key={c.id} className="b-link-edit" style={{ left: (center(a).x + center(b).x) / 2 - 80, top: (center(a).y + center(b).y) / 2 - 18 }}>
                  <Editor item={c} single onDone={(t) => commitText(c.id, t)} onDraft={(t) => (editDraft.current = { id: c.id, text: t })} />
                </div>
              );
            })}
          {boxes.map((i) => {
            const r = i.kind === "card" ? refs[`${i.ref_type}:${i.ref_id}`] : undefined;
            return (
              <div
                key={i.id}
                data-item={i.id}
                {...itemA11y(i)}
                className={cx("b-item", `b-${i.kind}`, i.kind === "shape" && `shape-${i.style.shape ?? "rect"}`, `size-${i.style.size ?? "m"}`, sel.has(i.id) && "sel", r?.missing && "missing")}
                style={{ left: i.x, top: i.y, width: i.w, height: i.h, zIndex: 2, ["--fill" as string]: fill(i.color, i.kind === "shape" ? "white" : i.kind === "table" ? "gray" : "yellow") }}
              >
                {i.kind === "drawing" ? (
                  <svg className="b-draw" viewBox={`0 0 ${i.style.vw || i.w} ${i.style.vh || i.h}`} preserveAspectRatio="none" aria-hidden>
                    <polyline points={i.text.replace(/ /g, " ")} style={{ stroke: i.color ?? "#3b3b45", strokeWidth: i.style.stroke ?? 3 }} vectorEffect="non-scaling-stroke" />
                  </svg>
                ) : i.kind === "image" ? (
                  <BoardImage name={i.text} />
                ) : i.kind === "card" ? (
                  <div className="b-card-body">
                    <span className="b-card-kind">
                      {i.ref_type === "task" ? <ListTodo size={12} /> : <StickyNote size={12} />} {i.ref_type === "task" ? `Task · ${r?.status?.replace("_", " ") ?? ""}` : "Note"}
                    </span>
                    <strong className={cx(r?.status === "done" && "done")}>{r?.title ?? "…"}</strong>
                    {r?.excerpt && <span className="b-card-excerpt">{r.excerpt}</span>}
                  </div>
                ) : i.kind === "table" ? (
                  <TableBody item={i} cell={cell} onDraft={(t) => (cellDraft.current = t)} onDone={(r, c, t, m) => endCell(i.id, r, c, t, m)} />
                ) : editing === i.id ? (
                  <Editor item={i} onDone={(t) => commitText(i.id, t)} onDraft={(t) => (editDraft.current = { id: i.id, text: t })} />
                ) : (
                  <FittedText item={i} />
                )}
                {sel.has(i.id) && selected.length === 1 && !isPinned(i) && <span data-resize={i.id} className="b-resize" />}
                {isPinned(i) && <Pin size={12} className="b-pin" aria-label="Pinned" />}
                <VoteBadge item={i} />
              </div>
            );
          })}
          {comments.map((c) => (
            <CommentPin key={c.id} comment={c} at={commentAnchor(c, items)} open={openComment === c.id} onOpen={() => setOpenComment(openComment === c.id ? null : c.id)} />
          ))}
          {drag?.mode === "marquee" && (
            <div className="b-marquee" style={{ left: Math.min(drag.start.x, drag.now.x), top: Math.min(drag.start.y, drag.now.y), width: Math.abs(drag.now.x - drag.start.x), height: Math.abs(drag.now.y - drag.start.y) }} />
          )}
        </div>

        {selBox && !drag && !editing && !voting && (
          <div className="b-toolbar" role="toolbar" aria-label="Selection" style={{ left: Math.max(8, selBox.x * vp.zoom + vp.x), top: Math.max(8, selBox.y * vp.zoom + vp.y - 52) }} onPointerDown={(e) => e.stopPropagation()}>
            {selected.some((i) => i.kind === "sticky" || i.kind === "shape" || i.kind === "frame" || i.kind === "table") && !selected.some((i) => i.kind === "drawing") &&
              Object.entries(PALETTE).map(([name, hex]) => (
                <button key={name} className="b-swatch" style={{ background: hex }} aria-label={`Colour ${name}`} onClick={() => update(sel, { color: name })} />
              ))}
            {one?.kind === "shape" && (
              <>
                <span className="b-sep" />
                <button className="btn icon sm ghost" aria-label="Rectangle" onClick={() => update(sel, (i) => ({ style: { ...i.style, shape: "rect" } }))}>
                  <Square />
                </button>
                <button className="btn icon sm ghost" aria-label="Ellipse" onClick={() => update(sel, (i) => ({ style: { ...i.style, shape: "ellipse" } }))}>
                  <Circle />
                </button>
                <button className="btn icon sm ghost" aria-label="Diamond" onClick={() => update(sel, (i) => ({ style: { ...i.style, shape: "diamond" } }))}>
                  <Diamond />
                </button>
              </>
            )}
            {selected.some((i) => i.kind === "sticky" || i.kind === "text" || i.kind === "shape") && (
              <>
                <span className="b-sep" />
                {(["s", "m", "l"] as const).map((s) => (
                  <button key={s} className="btn sm ghost" aria-label={`Text size ${s}`} onClick={() => update(sel, (i) => ({ style: { ...i.style, size: s } }))}>
                    {s.toUpperCase()}
                  </button>
                ))}
              </>
            )}
            <GrowToFit items={selected} onGrow={(g) => update(sel, (i) => (g.has(i.id) ? { h: g.get(i.id)! } : {}))} />
            {one?.kind === "table" && (
              <>
                <span className="b-sep" />
                <span className="b-table-ops" onMouseDown={(e) => e.preventDefault()}>
                  <button className="btn sm ghost" aria-label="Add row" onClick={() => tableOp(one.id, 1, 0)}>
                    <Plus /> Row
                  </button>
                  <button className="btn sm ghost" aria-label="Add column" onClick={() => tableOp(one.id, 0, 1)}>
                    <Plus /> Column
                  </button>
                  <button className="btn sm ghost" aria-label="Remove row" onClick={() => tableOp(one.id, -1, 0)}>
                    <Minus /> Row
                  </button>
                  <button className="btn sm ghost" aria-label="Remove column" onClick={() => tableOp(one.id, 0, -1)}>
                    <Minus /> Column
                  </button>
                  <button className={cx("btn sm ghost", one.style.header !== false && "on")} aria-label="Header row" aria-pressed={one.style.header !== false} onClick={() => toggleHeader(one.id)}>
                    Header row
                  </button>
                </span>
              </>
            )}
            {one && isBox(one) && links.some((c) => c.from_id === one.id) && (
              <button className="btn icon sm ghost" aria-label="Mind map layout" title="Mind map layout: arrange what hangs from this item as a tree (Tab adds a child, Enter a sibling)" onClick={() => mindLayout(one.id)}>
                <Network />
              </button>
            )}
            {one && isKanbanColumn(one) && (
              <button className="btn sm ghost" aria-label="Add column" title="Add a column to the right of this board's last one" onClick={() => addColumn(one)}>
                <Plus /> Column
              </button>
            )}
            {one && one.kind !== "connector" && (
              <button className="btn icon sm ghost" aria-label="Add comment" title="Add a comment (your own review note) to this item" onClick={() => addComment(one)}>
                <MessageSquare />
              </button>
            )}
            {one?.kind === "connector" && (
              <button className="btn sm ghost" onClick={() => update(sel, (i) => ({ style: { ...i.style, end: i.style.end === "none" ? "arrow" : "none" } }))}>
                {one.style.end === "none" ? "Add arrowhead" : "Plain line"}
              </button>
            )}
            {one && (one.kind === "sticky" || one.kind === "text") && one.text.trim() && (
              <>
                <span className="b-sep" />
                <button className="btn sm ghost" onClick={() => void toTask(one.id)} title="Create a task from this and keep it here as a live card">
                  <ListTodo /> To task
                </button>
              </>
            )}
            {selected.filter(isBox).length >= 2 && (
              <>
                <span className="b-sep" />
                {(
                  [
                    ["left", "Align left", AlignStartVertical],
                    ["hcenter", "Align centres horizontally", AlignCenterVertical],
                    ["right", "Align right", AlignEndVertical],
                    ["top", "Align top", AlignStartHorizontal],
                    ["vcenter", "Align middles vertically", AlignCenterHorizontal],
                    ["bottom", "Align bottom", AlignEndHorizontal],
                  ] as const
                ).map(([edge, label, Icon]) => (
                  <button key={edge} className="btn icon sm ghost" aria-label={label} title={label} onClick={() => arrange(align(selected, edge))}>
                    <Icon />
                  </button>
                ))}
                {selected.filter(isBox).length >= 3 && (
                  <>
                    <button className="btn icon sm ghost" aria-label="Distribute horizontally" title="Equal gaps, left to right" onClick={() => arrange(distribute(selected, "x"))}>
                      <AlignHorizontalSpaceAround />
                    </button>
                    <button className="btn icon sm ghost" aria-label="Distribute vertically" title="Equal gaps, top to bottom" onClick={() => arrange(distribute(selected, "y"))}>
                      <AlignVerticalSpaceAround />
                    </button>
                  </>
                )}
                <button className="btn icon sm ghost" aria-label="Tidy into a grid" title="Tidy into a grid" onClick={() => arrange(tidy(selected))}>
                  <LayoutGrid />
                </button>
              </>
            )}
            <span className="b-sep" />
            <button
              className="btn icon sm ghost"
              aria-label={selected.every(isPinned) ? "Unpin" : "Pin in place"}
              title={selected.every(isPinned) ? "Unpin: can be moved, resized and deleted again" : "Pin in place: can't be moved, resized or deleted by accident"}
              onClick={() => {
                const pin = !selected.every(isPinned);
                update(sel, (i) => ({ style: { ...i.style, pinned: pin || undefined } }));
              }}
            >
              {selected.every(isPinned) ? <PinOff /> : <Pin />}
            </button>
            <button className="btn icon sm ghost" aria-label="Bring to front" onClick={() => update(sel, { z: topZ() })}>
              <BringToFront />
            </button>
            <button className="btn icon sm ghost" aria-label="Send to back" onClick={() => update(sel, (i) => ({ z: Math.min(...items.map((x) => x.z)) - (i.kind === "frame" ? 2 : 1) }))}>
              <SendToBack />
            </button>
            <button className="btn icon sm ghost" aria-label="Duplicate" onClick={() => duplicate(selected)}>
              <Copy />
            </button>
            <button className="btn icon sm ghost danger" aria-label="Delete selection" onClick={removeSelection}>
              <Trash2 />
            </button>
          </div>
        )}

        {finder !== null && presenting === null && !voting && (
          <FindBar
            query={finder}
            onQuery={(q) => {
              setFinder(q);
              setHit(0);
              const m = findItems(items, refs, q)[0];
              if (m) {
                setSel(new Set([m.id]));
                centerOn(m.x + m.w / 2, m.y + m.h / 2, Math.max(vp.zoom, 0.8));
              } else if (q.trim()) setSel(new Set()); // no match: nothing stays selected
            }}
            count={matches.length}
            index={Math.min(hit, Math.max(0, matches.length - 1))}
            onStep={(d) => matches.length && showMatch((hit + d + matches.length) % matches.length)}
            onClose={() => setFinder(null)}
          />
        )}
        {presenting !== null && (
          <>
            {slideList[presenting] && (
              <div
                className="b-present-spot"
                aria-hidden
                style={(() => {
                  const a = slideArea(slideList[presenting]!);
                  return { left: a.x * vp.zoom + vp.x, top: a.y * vp.zoom + vp.y, width: a.w * vp.zoom, height: a.h * vp.zoom };
                })()}
              />
            )}
            <div
              className="b-present-cover"
              aria-hidden
              onPointerDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => stepSlide(e.shiftKey ? -1 : 1)}
            />
            <PresentBar index={presenting} total={slideList.length} title={slideList[presenting]?.title ?? ""} onStep={stepSlide} onExit={stopPresent} />
          </>
        )}
        {presenting === null && voting && (
          <VoteBanner
            items={items}
            refs={refs}
            onDone={toggleVoting}
            onClear={clearVotes}
            resultsOpen={resultsOpen}
            setResultsOpen={setResultsOpen}
            onGo={(i) => centerOn(i.x + i.w / 2, i.y + i.h / 2, Math.max(vp.zoom, 0.8))}
          />
        )}
        {presenting === null && openItem && openAt && (
          <CommentPopover
            key={openItem.id}
            comment={openItem}
            target={openTarget ? itemText(openTarget, refs).trim().split("\n")[0]!.slice(0, 40) || openTarget.kind : ""}
            left={Math.max(8, Math.min(screen.w - 296, (openAt.x + PIN + 6) * vp.zoom + vp.x))}
            top={Math.max(8, Math.min(screen.h - 200, openAt.y * vp.zoom + vp.y))}
            onDraft={(t) => (commentDraft.current = { id: openItem.id, text: t })}
            onSave={(t) => saveCommentText(openItem.id, t)}
            onClose={(t) => closeComment(openItem.id, t)}
            onResolve={(t, r) => resolveComment(openItem.id, t, r)}
            onDelete={() => deleteComment(openItem.id)}
          />
        )}
        {presenting === null && commentsPanel && (
          <CommentsPanel comments={comments} items={items} refs={refs} showResolved={showResolved} onShowResolved={setShowResolved} onPick={goToComment} onClose={() => setCommentsPanel(false)} />
        )}
        {presenting === null && showMap && items.length > 0 && <Minimap items={items} vp={vp} screen={screen} onCenter={(x, y) => centerOn(x, y)} />}
        <div className="b-tools" role="toolbar" aria-label="Board tools" onPointerDown={(e) => e.stopPropagation()}>
          {TOOLS.map((t) => (
            <button key={t.id} disabled={voting} className={cx("btn icon ghost", tool === t.id && "on")} aria-pressed={tool === t.id} aria-label={`${t.label} (${t.key})`} title={`${t.label} — ${t.key}`} onClick={() => setTool(t.id)}>
              <t.icon />
            </button>
          ))}
          {tool === "pen" &&
            ["#3b3b45", "#d93f3f", "#2f7de1", "#2f9e60", "#db7a1f"].map((c) => (
              <button key={c} className={cx("b-swatch pen", penColor === c && "on")} style={{ background: c }} aria-label={`Pen colour ${c}`} onClick={() => setPenColor(c)} />
            ))}
          <span className="b-sep h" />
          <button className="btn icon ghost" aria-label="Undo" title="Undo — Ctrl+Z" onClick={undo}>
            <Undo2 />
          </button>
          <button className="btn icon ghost" aria-label="Redo" title="Redo — Ctrl+Shift+Z" onClick={redo}>
            <Redo2 />
          </button>
        </div>

        <div className="b-zoom" onPointerDown={(e) => e.stopPropagation()}>
          <label className="b-snap" title="Snap to a 10 px grid">
            <input type="checkbox" checked={gridSnap} onChange={(e) => setGridSnap(e.target.checked)} /> Snap
          </label>
          <button className="btn icon sm ghost" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.2)}>
            <Minus />
          </button>
          <span className="b-zoom-pct">{Math.round(vp.zoom * 100)}%</span>
          <button className="btn icon sm ghost" aria-label="Zoom in" onClick={() => zoomAt(1.2)}>
            <Plus />
          </button>
          <button className="btn icon sm ghost" aria-label="Fit to content" title="Fit — Shift+1" onClick={fit}>
            <Maximize />
          </button>
          <button className="btn icon sm ghost" aria-label={showMap ? "Hide minimap" : "Show minimap"} aria-pressed={showMap} onClick={toggleMap}>
            <MapIcon />
          </button>
        </div>
        {items.length === 0 && (
          <div className="b-hint" aria-hidden>
            Double-click anywhere for a sticky note · <b>S</b> sticky · <b>T</b> text · <b>R</b> shape · <b>F</b> frame · <b>L</b> arrow · <b>P</b> pen · <b>B</b> table · paste or drop images · Ctrl+scroll to zoom · Space+drag to pan
          </div>
        )}
      </div>
      {cardPicker && (
        <CardPicker
          onClose={() => setCardPicker(false)}
          onPick={async (refType, refId) => {
            setCardPicker(false);
            const r = stage.current!.getBoundingClientRect();
            add("card", toWorld(r.left + r.width / 2, r.top + r.height / 2), { ref_type: refType, ref_id: refId, color: null });
            setEditing(null);
            await settle();
            await load(); // the card's live title and status
          }}
        />
      )}
    </div>
  );
}

/** In-place text editing: Enter for a new line (single-line: Enter saves), Esc or click away saves. */
function Editor({ item, onDone, onDraft, single }: { item: BoardItem; onDone: (text: string) => void; onDraft?: (text: string) => void; single?: boolean }) {
  const [v, setV] = useState(item.text);
  return (
    <>
    <textarea
      className={cx("b-editor", single && "single")}
      autoFocus
      value={v}
      aria-label="Edit text"
      onChange={(e) => {
        setV(e.target.value);
        onDraft?.(e.target.value);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => onDone(v)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (single || e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
    />
    {v.length >= MAX_TEXT * 0.9 && (
      <span className={cx("b-counter", v.length >= MAX_TEXT && "full")} role="status">
        {v.length.toLocaleString()} / {MAX_TEXT.toLocaleString()}{v.length > MAX_TEXT ? " — will be shortened" : v.length === MAX_TEXT ? " — limit reached" : ""}
      </span>
    )}
    </>
  );
}

function CardPicker({ onClose, onPick }: { onClose: () => void; onPick: (refType: "task" | "note", id: string) => void }) {
  const [q, setQ] = useState("");
  const { data: tasks = [] } = useQuery({ queryKey: ["tasks", "board-picker"], queryFn: () => api.tasks({ top_level: true }) });
  const { data: notes = [] } = useQuery({ queryKey: ["note-titles"], queryFn: api.noteTitles });
  const m = q.trim().toLowerCase();
  const t = tasks.filter((x) => x.status !== "done" && x.title.toLowerCase().includes(m)).slice(0, 8);
  const n = notes.filter((x) => x.title.toLowerCase().includes(m)).slice(0, 8);
  return (
    <div className="b-picker-backdrop" onPointerDown={onClose}>
      <div className="card b-picker" role="dialog" aria-label="Add a card" onPointerDown={(e) => e.stopPropagation()}>
        <input className="input" autoFocus placeholder="Find a task or note…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onClose()} aria-label="Find a task or note" />
        <div className="section-label">Tasks</div>
        {t.map((x) => (
          <button key={x.id} onClick={() => onPick("task", x.id)}>
            <ListTodo size={13} /> {x.title}
            {x.kind !== "task" && <span className="faint"> · {x.kind}</span>}
          </button>
        ))}
        {t.length === 0 && <div className="faint">No open tasks match.</div>}
        <div className="section-label">Notes</div>
        {n.map((x) => (
          <button key={x.id} onClick={() => onPick("note", x.id)}>
            <StickyNote size={13} /> {x.title}
          </button>
        ))}
        {n.length === 0 && <div className="faint">No notes match.</div>}
      </div>
    </div>
  );
}

/** A picture on a board: behind the API, so its address is signed (see lib/bind.ts). */
function BoardImage({ name }: { name: string }) {
  const src = useSignedUrl(`/api/boards/files/${name}`);
  return <img className="b-img" src={src} alt="" draggable={false} />;
}
