import { type Editor, EditorContent } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import { Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { GripVertical } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import "../../styles/note-editor.css";
import type { TextTarget } from "../../lib/noteContent";
import { BlockMenu } from "./BlockMenu";
import type { BlockKeysStorage } from "./blockKeys";
import { chunks, place, sameUnit, type Unit, unitOfSelection } from "./blockModel";
import { hiddenSpans, nameOf, snippet } from "./blockNames";
import type { TextAsk } from "./moveText";
import { MoveTextDialog } from "./MoveTextDialog";
import { foldingStorage } from "./folding";
import { rememberFolds } from "./foldMemory";
import { boxOf, domAt, type DropPlace, dropAt, firstLine, scrollerOf, unitAtY } from "./geometry";
import { findPlace, findPointLine, onHeadingAsked, reveal, takeHeading, takePointLine, takeTaskLine } from "./reveal";
import { findTies } from "./taskTie";
import { offerFold } from "./undoDelete";
import { useTaskTies } from "./useTaskTies";
import { PictureBar } from "./PictureBar";
import { useSpeak } from "../Speak";
import { spaced } from "../../lib/speaking";
import { NoteDrawing } from "../drawing/NoteDrawing";
import { useUi } from "../../lib/ui-store";
import { SelectionBar } from "./SelectionBar";
import { TableTools } from "./TableTools";

export interface NoteBodyProps {
  editor: Editor | null;
  note: { id: string; title: string; locked?: boolean; updated_at?: string };
  /** Another menu of the editor is open (the "/" menu, the [[ list): the handle and the toolbar keep out of its way. */
  quiet?: boolean;
  /** Blocks are to go into another note (chosen in the dialog). */
  onMoveText?: (ask: TextAsk, to: TextTarget) => void;
}

/** The note's text with its tools: a handle beside the block, its menu, and the toolbar on selected text. */
export function NoteBody({ editor, note, quiet, onMoveText }: NoteBodyProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const { id, title, locked } = note;
  const [ask, setAsk] = useState<TextAsk | null>(null);
  const toNote = onMoveText && setAsk;
  useTaskTies(editor, note);
  // a locked note leaves no trace of its folds in this browser
  useEffect(() => {
    const st = editor && foldingStorage(editor);
    if (!st) return;
    st.locked = !!locked;
    st.lost = (lost) => offerFold(editor, lost);
    if (locked) rememberFolds(id, new Map());
  }, [editor, id, locked]);
  // a link to a heading of this note was followed
  useEffect(() => {
    if (!editor) return;
    const go = () => {
      const link = takeTaskLine(id);
      const tie = link && findTies(editor.state.doc).find((t) => t.id === link);
      if (tie) reveal(editor, tie.item ?? tie.block);
      const point = takePointLine(id);
      const at = point ? findPointLine(editor, point.position, point.text) : null;
      if (at !== null) reveal(editor, at);
      const heading = takeHeading(title);
      if (!heading) return;
      const pos = findPlace(editor, heading);
      if (pos !== null) reveal(editor, pos);
      else toast(`“${title}” has no heading “${heading}”`);
    };
    const raf = requestAnimationFrame(go);
    const off = onHeadingAsked(go);
    return () => (cancelAnimationFrame(raf), off());
  }, [editor, title, id]);
  return (
    <div className="note-body" ref={wrap}>
      {editor && <BlockHandle editor={editor} wrap={wrap} quiet={!!quiet} onToNote={toNote} />}
      <EditorContent editor={editor} />
      {editor && <NoteSpeak key={id} editor={editor} noteId={id} locked={!!locked} wrap={wrap} />}
      {editor && <PictureBar editor={editor} noteId={id} wrap={wrap} />}
      {editor && <TableTools editor={editor} wrap={wrap} quiet={!!quiet} />}
      {editor && <NoteDrawing editor={editor} noteId={id} />}
      {editor && <SelectionBar editor={editor} note={note} quiet={!!quiet || !!ask} onToNote={toNote} />}
      {onMoveText && <MoveTextDialog ask={ask} note={note} onPick={onMoveText} onClose={() => setAsk(null)} />}
    </div>
  );
}

interface Held {
  unit: Unit;
  doc: PMNode;
}
interface Spot {
  unit: Unit;
  top: number;
  height: number;
  foldable: boolean;
}

const coarse = () => typeof matchMedia === "function" && matchMedia("(hover: none), (pointer: coarse)").matches;

function BlockHandle({ editor, wrap, quiet, onToNote }: { editor: Editor; wrap: React.RefObject<HTMLDivElement>; quiet: boolean; onToNote?: (ask: TextAsk) => void }) {
  const [spot, setSpot] = useState<Spot | null>(null);
  const [menu, setMenu] = useState<(Held & { focusFirst: boolean }) | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; label: string; drop: DropPlace | null } | null>(null);
  const [say, setSay] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const hover = useRef<Unit | null>(null);
  const typing = useRef(false);
  const held = useRef(false); // a menu or a drag keeps the handle where it is
  held.current = !!menu || !!drag;

  /** Put the handle beside a unit (null: hide it). */
  const show = useCallback(
    (unit: Unit | null) => {
      const box = wrap.current?.getBoundingClientRect();
      const dom = unit && box ? domAt(editor.view, unit.from) : null;
      if (!unit || !box || !dom) return setSpot(null);
      const line = firstLine(dom);
      const next = { unit, top: Math.round(line.top - box.top), height: Math.round(line.height), foldable: dom.classList.contains("nb-foldable") };
      setSpot((s) => (s && s.unit.from === unit.from && s.unit.to === unit.to && s.unit.kind === unit.kind && s.top === next.top && s.height === next.height && s.foldable === next.foldable ? s : next));
    },
    [editor, wrap],
  );
  const refresh = useCallback(() => {
    if (editor.isDestroyed || held.current) return;
    if (hover.current) return show(hover.current);
    const focused = editor.isFocused || document.activeElement === button.current;
    show(focused && !(typing.current && !coarse()) ? unitOfSelection(editor.state, hiddenSpans(editor)) : null);
  }, [editor, show]);

  useEffect(() => {
    let raf = 0;
    const later = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(refresh);
    };
    const onTr = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.docChanged) {
        hover.current = null; // positions moved: the pointer finds its block again when it moves
        typing.current = editor.isFocused;
      } else if (transaction.selectionSet) typing.current = false;
      later();
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || held.current || e.buttons) return;
      typing.current = false;
      const y = e.clientY;
      const over = (e.target as HTMLElement | null)?.closest?.(".nb-handle");
      if (!over) hover.current = unitAtY(editor.view, y, hiddenSpans(editor));
      later();
    };
    const onLeave = () => {
      hover.current = null;
      later();
    };
    const root = wrap.current!;
    editor.on("transaction", onTr);
    editor.on("focus", later);
    editor.on("blur", later);
    root.addEventListener("pointermove", onMove);
    root.addEventListener("pointerleave", onLeave);
    // pictures, diagrams and embeds arrive late and push the text down
    const grow = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    grow?.observe(root);
    return () => {
      cancelAnimationFrame(raf);
      editor.off("transaction", onTr);
      editor.off("focus", later);
      editor.off("blur", later);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onLeave);
      grow?.disconnect();
    };
  }, [editor, refresh, wrap]);
  useEffect(refresh, [menu, drag, refresh]);

  const openMenu = useCallback(
    (unit: Unit, focusFirst: boolean) => {
      show(unit);
      setMenu({ unit, doc: editor.state.doc, focusFirst });
    },
    [editor, show],
  );
  useEffect(() => {
    const keys = (editor.storage as { blockKeys?: BlockKeysStorage }).blockKeys;
    if (!keys) return;
    keys.openMenu = (unit) => openMenu(unit, true);
    keys.moved = (dir, ok) => setSay((s) => `${ok ? (dir < 0 ? "Moved up" : "Moved down") : dir < 0 ? "Already at the top" : "Already at the end"}${s.endsWith(".") ? "" : "."}`);
    const folds = foldingStorage(editor);
    if (folds) folds.say = (text) => setSay((s) => `${text}${s.endsWith(".") ? "" : "."}`); // a different text each time, or it is not read out
    return () => {
      if (folds) folds.say = null;
      keys.openMenu = null;
      keys.moved = null;
    };
  }, [editor, openMenu]);

  // ---- drag: pointer events, so a mouse, a pen and a finger all work
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  const justDragged = useRef(false);
  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !spot || !editor.isEditable) return;
    const from: Held = { unit: spot.unit, doc: editor.state.doc };
    const start = { x: e.clientX, y: e.clientY };
    const at = { ...start };
    const node = from.doc.nodeAt(from.unit.from);
    const count = from.unit.kind === "block" ? chunks(from.doc).filter((c) => c.from >= from.unit.from && c.to <= from.unit.to).length : 1;
    const label = [nameOf(node), snippet(node)].filter(Boolean).join(": ") + (count > 1 ? ` + ${count - 1} more` : "");
    const scroller = scrollerOf(wrap.current!);
    const pointer = e.pointerId;
    const grip = e.currentTarget;
    grip.setPointerCapture?.(pointer);
    let active = false;
    let raf = 0;
    let drop: DropPlace | null = null;
    justDragged.current = false;
    const same = () => !editor.isDestroyed && sameUnit(from.doc, editor.state.doc, from.unit);
    const tick = () => {
      if (!active) return;
      const box = scroller.getBoundingClientRect();
      const top = Math.max(box.top, 0) + 70; // under the sticky toolbar
      const bottom = Math.min(box.bottom, innerHeight) - 50;
      const speed = at.y < top ? (at.y - top) / 5 : at.y > bottom ? (at.y - bottom) / 5 : 0;
      if (speed) scroller.scrollTop += Math.max(-18, Math.min(18, speed));
      drop = same() ? dropAt(editor.view, from.unit, at.y, hiddenSpans(editor)) : null;
      setDrag({ x: at.x, y: at.y, label, drop });
      raf = requestAnimationFrame(tick);
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      at.x = ev.clientX;
      at.y = ev.clientY;
      if (active || Math.hypot(at.x - start.x, at.y - start.y) < 5) return;
      active = true;
      justDragged.current = true;
      document.documentElement.classList.add("nb-dragging");
      tick();
    };
    const end = (done: boolean) => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      document.documentElement.classList.remove("nb-dragging");
      stopDrag.current = null;
      if (!active) return;
      active = false;
      hover.current = null;
      setDrag(null);
      if (!done) return;
      if (!editor.isEditable || !same()) return void toast("The note changed while you were dragging, so nothing was moved");
      const tr = drop && place(editor.state, from.unit, drop.gap);
      if (!tr) return;
      editor.view.dispatch(tr);
      if (e.pointerType === "mouse" || editor.isFocused) editor.view.focus(); // so Ctrl+Z works at once (a finger would call up the keyboard)
      setSay("Moved.");
    };
    const up = (ev: PointerEvent) => ev.pointerId === pointer && end(true);
    const cancel = (ev: PointerEvent) => ev.pointerId === pointer && end(false);
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !active) return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    stopDrag.current = () => end(false);
  };

  const box = wrap.current?.getBoundingClientRect();
  const marked = menu ?? (drag && spot);
  const mark = marked && box ? boxOf(editor.view, marked.unit) : null;
  const node = spot && spot.unit.to <= editor.state.doc.content.size ? editor.state.doc.nodeAt(spot.unit.from) : null;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="nb-handle"
        data-shown={(spot && !quiet) || undefined}
        data-foldable={spot?.foldable || undefined}
        style={spot ? { top: spot.top, height: Math.max(spot.height, 24) } : undefined}
        aria-label={`${nameOf(node)}: drag to move, or open the block menu`}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        aria-keyshortcuts="Alt+Shift+M"
        title="Drag to move · click for the menu"
        disabled={!editor.isEditable}
        onFocus={refresh}
        onBlur={refresh}
        onMouseDown={(e) => e.preventDefault()} // the cursor (and the selected text) stays where it is
        onPointerDown={onPointerDown}
        onClick={(e) => {
          if (justDragged.current) return void (justDragged.current = false);
          const unit = spot?.unit ?? unitOfSelection(editor.state, hiddenSpans(editor));
          if (menu) setMenu(null);
          else if (unit) openMenu(unit, e.detail === 0);
        }}
      >
        <GripVertical aria-hidden="true" />
      </button>
      {mark && box && <div className="nb-mark" aria-hidden="true" style={{ top: mark.top - box.top - 3, height: mark.bottom - mark.top + 6, left: mark.left - box.left - 6, width: mark.right - mark.left + 12 }} />}
      {drag && box && (
        <>
          {drag.drop && <div className="nb-drop" aria-hidden="true" style={{ top: drag.drop.y - box.top - 1, left: drag.drop.left - box.left, width: drag.drop.right - drag.drop.left }} />}
          <div className="nb-ghost" aria-hidden="true" style={{ left: Math.min(drag.x + 14, innerWidth - 260), top: drag.y + 10 }}>
            {drag.label}
          </div>
        </>
      )}
      <span className="nb-say" role="status">
        {say}
      </span>
      {menu && button.current && <BlockMenu editor={editor} held={menu} anchor={button.current} focusFirst={menu.focusFirst} onToNote={onToNote} onUnit={(unit) => (show(unit), setMenu((m) => m && { ...m, unit }))} onClose={() => setMenu(null)} />}
    </>
  );
}

/** Speaking into a note: the words go in at the cursor as one edit, which one Undo takes back. */
function NoteSpeak({ editor, noteId, locked, wrap }: { editor: Editor; noteId: string; locked: boolean; wrap: React.RefObject<HTMLDivElement> }) {
  const ui = useUi();
  // a cursor nobody ever set stands at the very start: words put there would push into the first line
  const placed = useRef<string>();
  useEffect(() => {
    const mark = () => void (placed.current = noteId);
    if (editor.isFocused) mark();
    editor.on("focus", mark);
    return () => void editor.off("focus", mark);
  }, [editor, noteId]);
  const insert = (heard: string) => {
    if (editor.isDestroyed || !editor.isEditable) return false;
    const { state, view } = editor;
    const { selection, schema, doc } = state;
    let tr = state.tr;
    if (placed.current !== noteId) {
      // at the end, as a paragraph of their own; an empty last line is taken instead of added to
      const last = doc.lastChild;
      const empty = !!last && last.type === schema.nodes.paragraph && last.content.size === 0;
      tr = empty ? tr.insertText(heard, doc.content.size - 1) : tr.insert(doc.content.size, schema.nodes.paragraph!.create(null, schema.text(heard)));
      tr = tr.setSelection(Selection.atEnd(tr.doc));
    } else if (selection instanceof TextSelection) {
      const before = doc.textBetween(Math.max(0, selection.from - 1), selection.from, "\n");
      tr = tr.insertText(spaced(before, heard), selection.from, selection.to);
    } else {
      // a picture or a block is selected: the words go after it, not over it
      tr = tr.insert(selection.to, schema.nodes.paragraph!.create(null, schema.text(heard)));
    }
    view.dispatch(closeHistory(tr).scrollIntoView());
    view.focus();
    return true;
  };
  const place = () => {
    const box = wrap.current?.getBoundingClientRect();
    if (!box) return undefined;
    const { selection, doc } = editor.state;
    const at = placed.current === noteId ? selection.to : Selection.atEnd(doc).to; // where ``insert`` puts them
    return { top: editor.view.coordsAtPos(at).bottom - box.top };
  };
  const speak = useSpeak({ scope: wrap, insert, for: { key: `note:${noteId}`, noteId, locked, show: () => ui.navigate("notes", noteId) }, place });
  if (!speak.button && !speak.panel) return null;
  return (
    <>
      <div className="speak-at">{speak.panel}</div>
      <div className="speak-dock">{speak.button}</div>
    </>
  );
}
