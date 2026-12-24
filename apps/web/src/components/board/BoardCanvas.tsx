import { useEffect } from "react";
import { inShareView, offerSettle, useBlurCards } from "../../lib/shareView";
import { ShareBar } from "../share/ShareBar";
import { cx } from "../../lib/util";
import { BoardItems } from "./BoardItems";
import { BoardMenu } from "./BoardMenu";
import { BoardOverlays } from "./BoardOverlays";
import { BoardLoadErrorScreen, DeletedBoardScreen, LockedBoardScreen } from "./BoardScreens";
import { BoardTools } from "./BoardTools";
import { BoardTopBar } from "./BoardTopBar";
import { CardPicker } from "./CardPicker";
import { loadTextEditor } from "./Editor";
import { DotGrid } from "./DotGrid";
import { DrawPanel } from "./draw/DrawPanel";
import { forgetDraw } from "./draw/store";
import { IdeasPanel } from "./outcome/IdeasPanel";
import { BoardMindMap } from "./outcome/MindMap";
import { TurnIntoDialog } from "./outcome/TurnInto";
import { SelectionToolbar } from "./SelectionToolbar";
import { SlidesPanel } from "./slides/SlidesPanel";
import { SmartChip } from "./SmartDrawing";
import { useSmart } from "./useSmart";
import { useBoardActions } from "./useBoardActions";
import { StepsBar } from "./steps/Steps";
import { useBoardConflicts } from "./useBoardConflicts";
import { useBoardEditing } from "./useBoardEditing";
import { useBoardGestures } from "./useBoardGestures";
import { useBoardKeyboard } from "./useBoardKeyboard";
import { useBoardSaving } from "./useBoardSaving";
import { useBoardState } from "./useBoardState";
import { useBoardView } from "./useBoardView";
import { VersionsMode } from "./versions/VersionsMode";

/** One board's canvas. The parts live next to this file: state, view, saving, conflicts, editing, gestures, keyboard and drawing. */
export function BoardCanvas({ boardId }: { boardId: string }) {
  useEffect(loadTextEditor, []);
  const state = useBoardState(boardId);
  const withView = { ...state, ...useBoardView(state) };
  const withSaving = { ...withView, ...useBoardSaving(withView) };
  const withConflicts = { ...withSaving, ...useBoardConflicts(withSaving) };
  const withEditing = { ...withConflicts, ...useBoardEditing(withConflicts) };
  const withGestures = { ...withEditing, ...useBoardGestures(withEditing) };
  const withActions = { ...withGestures, ...useBoardActions(withGestures) };
  useBoardKeyboard(withActions);
  // "Share view: only this board" waits for what is on screen to be saved
  const { settle: settleNow } = withActions;
  useEffect(() => offerSettle(settleNow));
  const blurCards = useBlurCards();
  // what was written for a drawing on a locked board is as private as the board: it goes with the lock and with the screen
  const secret = !!withGestures.meta?.locked || withGestures.lockedOut;
  useEffect(() => {
    if (withGestures.lockedOut) forgetDraw(boardId);
  }, [withGestures.lockedOut, boardId]);
  // the lock closing ends the show (the speaker's window with it), or the password box would get a presentation's keys
  useEffect(() => {
    if (withGestures.lockedOut && withGestures.presenting !== null) withGestures.stopPresent();
  });
  useEffect(() => () => void (secret && forgetDraw(boardId)), [secret, boardId]);
  const board = { ...withActions, ...useSmart(withActions) };
  const {
    meta, items, tool, setEditing, drag, cardPicker, setCardPicker, live, stage, commentsPanel, voting, presenting, toWorld, lockedOut, boardGone,
    loadError, load, settle, add, placeImage, onPointerDownCapture, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onDoubleClick, onContextMenu,
  } = board;
  if (boardGone) return <DeletedBoardScreen board={board} />;
  if (lockedOut) return <LockedBoardScreen board={board} />;
  if (!meta && loadError) return <BoardLoadErrorScreen board={board} />;
  if (!meta) return <div className="page faint">Loading board…</div>;
  const loaded = { ...board, meta };

  return (
    <div className={cx("board-shell", presenting !== null && "presenting", inShareView && blurCards && "share-blurred")} data-lock-kind="board" data-lock-id={boardId} data-secret={secret ? "" : undefined}>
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
        Arrow keys move between items. Page Down and Page Up step through every item, then the arrows, then the comments. Enter or F2 edits the item or an arrow label. Delete removes it. Shift with arrows moves it. Control with an arrow key adds a linked item on that side. Control A selects everything, Control G groups what is selected, Control Shift G takes a group apart. Control Shift C copies the selection as a picture, Control Alt C and V copy and paste its look, holding M while dragging on empty board makes room, and the right-click menu or the menu key has more. While you edit a text, Control B, I and U make the selected words bold, italic or underlined, and Control Shift 7, 8 or 9 makes a list. N adds a sticky note in the middle of the view. Escape leaves the board.
      </p>
      {inShareView ? <ShareBar board={loaded} /> : <BoardTopBar board={loaded} />}

      <div
        ref={stage}
        className={cx("board-stage", `tool-${tool}`, drag?.mode === "pan" && "panning", voting && "voting", board.roomReady && "making-room", commentsPanel && "with-comments")}
        onPointerDownCapture={onPointerDownCapture}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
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
        <DotGrid board={loaded} />
        <BoardItems board={loaded} />

        {loaded.steps ? <StepsBar board={loaded} /> : <SelectionToolbar board={loaded} />}

        <BoardOverlays board={loaded} />
        <SmartChip board={loaded} />
        <BoardTools board={loaded} />
        {!inShareView && <IdeasPanel board={loaded} />}
        <DrawPanel board={loaded} />
        <SlidesPanel board={loaded} />
        {items.length === 0 && (
          <div className="b-hint" aria-hidden>
            Double-click anywhere for a sticky note · <b>S</b> sticky · <b>T</b> text · <b>R</b> shape · {inShareView ? <><b>F</b> full screen</> : <><b>F</b> frame</>} · <b>L</b> arrow · drag a dot at an item’s edge to connect · Alt+drag to copy · <b>P</b> pen · <b>B</b> table · paste or drop images · Ctrl+scroll to zoom · Space+drag to pan
          </div>
        )}
      </div>
      {/* these list tasks, notes, projects and other boards: not there in a share view */}
      {!inShareView && <TurnIntoDialog board={loaded} />}
      {!inShareView && <BoardMindMap board={loaded} />}
      <BoardMenu board={loaded} />
      {board.versionsOpen && !inShareView && <VersionsMode board={loaded} />}
      {cardPicker && !inShareView && (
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
