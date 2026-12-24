import { useContext, useEffect, useRef } from "react";
import { inShareView } from "../../lib/shareView";
import { pressed } from "../../lib/keymap";
import { toast } from "sonner";
import { type BoardItem, DEFAULT_SIZE, formatTable, isBox, isPinned, MAX_TEXT, newId, snap, tableFromPaste } from "../../lib/board";
import { freezeArrows, isLoose, type Side } from "../../lib/boardArrows";
import { forClipboard, withArrowsBetween, withoutNotes } from "../../lib/boardCopy";
import { type Dir, neighbour, stepStop } from "../../lib/boardKeys";
import { explainUnsupported, isSvg } from "../../lib/noteImages";
import { offerBoard } from "../../lib/pictureTarget";
import { isTypingTarget } from "../../lib/util";
import { InPlace } from "../drawing/inPlace";
import { TOOLS } from "./tools";
import type { WithActions } from "./useBoardActions";
import { boardClip, boardClipFrom, boardClipLocked } from "./useBoardState";

/** Keyboard shortcuts and pasting. */
export function useBoardKeyboard(board: WithActions) {
  const {
    setTool, selRef, setSel, editing, setCellBoth, announce, kbdEdit, stage, space, itemsRef, clipboard, setClip, setResultsOpen, votingRef, resultsRef,
    liveView, setFinder, present, screen, presentingRef, stopPresent, toWorld, zoomAt, fit, kbdItem, focusItem, focusStop, commit, drag, cancelDrag, setRoomKey, roomKey, copyAsPicture, copyLook, pasteLook, overview, setOverview, typedRef, type, goToTyped, openPresenter, zoomedRef, zoomTo,
    update, removeSelection, toggleVoting, addLinked, groupSelected, ungroupSelected, mindAdd, undo, redo, topZ, add, startEdit, duplicate, placeImage, versionsOpen,
  } = board;
  // Over a note (B-157): Escape ends typing or a tool first; with neither it closes, wherever the focus is.
  const inPlace = useContext(InPlace);
  useEffect(() => {
    if (!inPlace) return;
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      const popup = [...document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"], .speak-panel, .speak-mic.on, .b-smart-chip')].some((el) => !el.closest("[inert]"));
      const typing = isTypingTarget(e.target) ? (e.target as HTMLElement) : null;
      // a field with no Escape of its own is left (and so saved), once the field has had the key
      if (typing) window.addEventListener("keydown", (after) => after === e && typing.blur(), { once: true });
      if (typing || popup || editing || board.cell || board.openComment || board.tool !== "select" || board.finder !== null || presentingRef.current !== null || votingRef.current || versionsOpen || drag) return;
      e.preventDefault();
      e.stopPropagation();
      board.leaveToBoards();
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  });
  const roomCode = useRef("");
  // ---- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (versionsOpen) return; // the board behind is not touched
      // what is selected and on the board right now, not as of the last paint (a key pressed right after a click)
      const sel = selRef.current;
      const items = itemsRef.current;
      // make room: M is let go wherever the focus is by then
      if (e.type === "keyup" && e.code === roomCode.current && roomKey.current) setRoomKey(false);
      if (e.type === "keydown" && e.key === "Escape" && drag?.mode === "room") {
        e.preventDefault();
        cancelDrag();
        return;
      }
      if (presentingRef.current !== null) {
        if (e.type !== "keydown") return;
        // a button of the bar reached with Tab is pressed by these keys, as everywhere
        if ((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement).closest?.(".b-present-bar button, .b-allslides button")) return;
        // the show's own keys may be the owner's, with Ctrl or Alt too
        const show = pressed(e, "present.grid") ? () => setOverview((o) => !o) : pressed(e, "present.presenter") ? openPresenter : pressed(e, "present.fullscreen") ? () => void (!document.fullscreenElement && document.documentElement.requestFullscreen?.().catch(() => undefined)) : null;
        const typed = typedRef.current;
        if (show) show();
        else if (e.ctrlKey || e.metaKey || e.altKey) return; // the browser's own keys
        else if (/^[0-9]$/.test(e.key)) type(typed + e.key);
        else if (typed && e.key === "Enter") goToTyped();
        else if (typed && e.key === "Backspace") type(typed.slice(0, -1));
        else if (typed && e.key === "Escape") type("");
        else if (zoomedRef.current && e.key === "Escape") zoomTo(null);
        else if (overview) {
          if (e.key !== "Escape") return; // the grid has its own arrows; nothing moves behind it
          setOverview(false);
        } else if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) present(e.shiftKey && e.key === "ArrowRight" ? "nextSlide" : "next");
        else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) present(e.shiftKey && e.key === "ArrowLeft" ? "prevSlide" : "back");
        else if (e.key === "Home") present("home");
        else if (e.key === "End") present("end");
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
      if (e.type === "keydown" && pressed(e, "board.find") && !editing) {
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
      if (pressed(e, "board.room")) {
        e.preventDefault();
        roomCode.current = e.code;
        if (!roomKey.current) setRoomKey(true);
      } else if (mod && k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && k === "y") {
        e.preventDefault();
        redo();
      } else if (pressed(e, "board.select-all")) {
        e.preventDefault();
        setSel(new Set(items.filter((i) => isBox(i) || isLoose(i)).map((i) => i.id)));
      } else if (pressed(e, "board.group") || pressed(e, "board.ungroup")) {
        e.preventDefault(); // not the browser's "find next"
        if (pressed(e, "board.ungroup")) ungroupSelected();
        else groupSelected();
      } else if ((pressed(e, "board.copy-look") || pressed(e, "board.paste-look")) && sel.size) {
        e.preventDefault();
        if (pressed(e, "board.copy-look")) copyLook();
        else pasteLook();
      } else if (pressed(e, "board.copy-picture") && sel.size) {
        e.preventDefault(); // while something is selected this is not the browser's element picker
        copyAsPicture();
      } else if (mod && k === "c" && sel.size) {
        setClip(forClipboard(freezeArrows(withArrowsBetween(items.filter((i) => sel.has(i.id)), items), items), items));
        const words = boardClip.filter((i) => i.kind !== "drawing" && i.text).map((i) => i.text).join("\n");
        if (words) void navigator.clipboard?.writeText(words).catch(() => undefined); // also paste-able into a note or email
      } else if ((pressed(e, "board.duplicate") && sel.size) || (mod && k === "v" && clipboard.current.length)) {
        e.preventDefault();
        const twice = pressed(e, "board.duplicate");
        const here = twice || boardClipFrom === board.boardId;
        const from = twice ? withArrowsBetween(items.filter((i) => sel.has(i.id)), items) : clipboard.current;
        duplicate(!here && boardClipLocked ? withoutNotes(from) : from, here);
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
        const next = stepStop(inShareView ? items.filter((i) => i.kind !== "comment") : items, at, e.key === "PageDown" ? 1 : -1);
        if (next) focusStop(next);
      } else if (e.key.startsWith("Arrow") && !mod && !e.shiftKey && !e.altKey && sel.size === 1 && kbdItem()) {
        // keyboard users: arrows move between items; Shift+arrows nudge the focused item
        e.preventDefault();
        const next = neighbour(items, [...sel][0]!, e.key.slice(5).toLowerCase() as Dir);
        if (next) focusItem(next.id);
      } else if (e.key.startsWith("Arrow") && mod && !e.shiftKey && !e.altKey && sel.size === 1 && items.some((i) => sel.has(i.id) && isBox(i))) {
        // quick connect from the keyboard: a linked item on that side
        e.preventDefault();
        addLinked([...sel][0]!, e.key.slice(5).toLowerCase() as Side);
      } else if (e.key.startsWith("Arrow") && sel.size) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        update(sel, (i) => (isPinned(i) ? {} : { x: i.x + dx, y: i.y + dy }));
      } else if (pressed(e, "board.zoom-in")) zoomAt(1.2);
      else if (pressed(e, "board.zoom-out")) zoomAt(1 / 1.2);
      else if (pressed(e, "board.fit")) fit();
      else if (pressed(e, "board.sticky")) {
        e.preventDefault();
        const vp = liveView.current;
        const it = add("sticky", { x: (screen.w / 2 - vp.x) / vp.zoom, y: (screen.h / 2 - vp.y) / vp.zoom });
        announce("Sticky note added in the middle of the view. Type to write on it, Escape when done.");
        kbdEdit.current = it.id;
      } else if (pressed(e, "board.slides")) {
        e.preventDefault();
        board.setSlidesOpen((o) => !o);
      } else {
        const t = TOOLS.find((x) => pressed(e, `board.tool.${x.id}`));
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

  // a pasted picture asks where it goes (components/ShotHost); this board is one of the answers while it can be edited
  useEffect(() => (presentingRef.current !== null || votingRef.current ? undefined : offerBoard((file, line) => placeImage(file, undefined, line))));

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (editing || versionsOpen || isTypingTarget(e.target)) return;
      const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      // a picture the board can show goes on it; an SVG beside it is said, not put there
      const file = images.find((f) => !isSvg(f)) ?? images[0];
      if (file) {
        e.preventDefault();
        const svg = images.filter(isSvg);
        if (svg.length && !isSvg(file)) explainUnsupported(svg);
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
    const onBlur = () => {
      setClip([]);
      setRoomKey(false); // the key's release goes to the other window
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("blur", onBlur);
    };
  });
}
