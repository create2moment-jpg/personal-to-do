import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { Bold, Check, Code, Copy, FileOutput, Highlighter, Italic, Link2, ListTodo, type LucideIcon, Unlink } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { invalidateTasks } from "../../lib/queries";
import { MOD } from "../../lib/platform";
import { useUi } from "../../lib/ui-store";
import { cx } from "../../lib/util";
import type { BlockKeysStorage } from "./blockKeys";
import { unitOfSelection } from "./blockModel";
import { hiddenSpans } from "./blockNames";
import { isHighlighted, toggleHighlight } from "./highlight";
import type { TextAsk } from "./moveText";
import { linkAddress, taskFrom } from "./selectionText";

const usable = (editor: Editor) => {
  const { selection, doc } = editor.state;
  return editor.isEditable && selection instanceof TextSelection && !selection.empty && doc.textBetween(selection.from, selection.to, " ").trim() !== "";
};

/** A small toolbar beside selected text. It keeps clear of the selected text itself, and never takes the focus on its own. */
export function SelectionBar({ editor, note, quiet, onToNote }: { editor: Editor; note: { id: string; title: string; locked?: boolean }; quiet: boolean; onToNote?: (ask: TextAsk) => void }) {
  const ui = useUi();
  const bar = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [, redraw] = useState(0);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<{ value: string; error: string | null } | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const pressing = useRef(false); // while the mouse button is down the selection is still growing: wait until it is let go
  const dismissed = useRef(false); // Esc hides it until the selection changes

  const update = useCallback(() => {
    if (editor.isDestroyed) return;
    const inside = !!bar.current?.contains(document.activeElement);
    const show = usable(editor) && (editor.isFocused || inside) && !pressing.current && !dismissed.current;
    setOpen(show);
    if (!show) setLink(null);
    redraw((n) => n + 1);
  }, [editor]);

  useEffect(() => {
    let timer = 0;
    const later = () => {
      clearTimeout(timer);
      timer = window.setTimeout(update, 0); // after a click in the toolbar has moved the focus
    };
    const onTr = ({ transaction }: { transaction: { selectionSet: boolean; docChanged: boolean } }) => {
      if (transaction.selectionSet) dismissed.current = false;
      later();
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && editor.view.dom.contains(e.target as Node)) pressing.current = true;
    };
    const up = () => {
      if (!pressing.current) return;
      pressing.current = false;
      later();
    };
    editor.on("transaction", onTr);
    editor.on("focus", later);
    editor.on("blur", later);
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("scroll", later, true);
    window.addEventListener("resize", later);
    return () => {
      clearTimeout(timer);
      editor.off("transaction", onTr);
      editor.off("focus", later);
      editor.off("blur", later);
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("scroll", later, true);
      window.removeEventListener("resize", later);
    };
  }, [editor, update]);

  useEffect(() => {
    const keys = (editor.storage as { blockKeys?: BlockKeysStorage }).blockKeys;
    if (!keys) return;
    keys.focusToolbar = () => {
      const first = bar.current?.querySelector<HTMLButtonElement>("button");
      first?.focus();
      return !!first;
    };
    return () => void (keys.focusToolbar = null);
  }, [editor]);

  const visible = open && !quiet;
  const { from, to } = editor.state.selection;
  // Above the first selected line, or under the last one when there is no room (or a finger's own menu is above it).
  useLayoutEffect(() => {
    const el = bar.current;
    if (!visible || !el) return;
    const start = editor.view.coordsAtPos(from, 1);
    const end = editor.view.coordsAtPos(to, -1);
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    const roof = Math.max(8, (editor.view.dom.closest(".editor-wrap, .notes-pane-body")?.querySelector(".editor-top")?.getBoundingClientRect().bottom ?? 0) + 6);
    const above = start.top - h - 8;
    const below = end.bottom + 8;
    const fitsAbove = above >= roof;
    const fitsBelow = below + h <= innerHeight - 8;
    const touch = matchMedia("(hover: none)").matches;
    const top = touch ? (fitsBelow ? below : fitsAbove ? above : innerHeight - h - 8) : fitsAbove ? above : fitsBelow ? below : roof;
    const middle = Math.abs(start.top - end.top) < 4 ? (start.left + end.right) / 2 : top === below ? end.left : start.left + w / 2;
    const left = Math.max(8, Math.min(middle - w / 2, innerWidth - w - 8));
    setPlace((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  });
  useEffect(() => {
    if (link) field.current?.focus();
  }, [link !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Esc in the text puts it away until something else is selected
  useEffect(() => {
    if (!visible) return;
    const dom = editor.view.dom;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      dismissed.current = true;
      update();
    };
    dom.addEventListener("keydown", esc);
    return () => dom.removeEventListener("keydown", esc);
  }, [visible, editor, update]);

  if (!visible) return null;
  const inCode = editor.state.selection.$from.parent.type.spec.code || editor.state.selection.$to.parent.type.spec.code;
  const back = () => editor.view.focus();
  const button = (label: string, keys: string, Icon: LucideIcon, on: boolean, run: () => void) => (
    <button key={label} type="button" className={cx("nb-tool", on && "on")} aria-label={label} aria-pressed={on} title={keys ? `${label} (${keys})` : label} onClick={run}>
      <Icon aria-hidden="true" />
    </button>
  );
  const applyLink = () => {
    const href = linkAddress(link!.value);
    if (!href) return setLink({ ...link!, error: "That is not a web or mail address" });
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    setLink(null);
  };
  /** Whole blocks go: the ones the selected text is in. */
  const toNote = (op: TextAsk["op"]) => {
    const unit = unitOfSelection(editor.state, hiddenSpans(editor));
    if (unit) onToNote?.({ op, unit, doc: editor.state.doc });
  };
  const makeTask = async () => {
    const task = taskFrom(editor.state, note.title);
    if (!task || busy) return;
    if (note.locked) return void toast.error("A locked note can’t make tasks", { description: "The task would hold its text unencrypted." });
    setBusy(true);
    try {
      const made = await api.createTask(task);
      invalidateTasks();
      toast.success(`Task made: ${made.title.length > 60 ? `${made.title.slice(0, 59)}…` : made.title}`, {
        description: "It is in the backlog. The note was not changed.",
        action: { label: "Undo", onClick: () => void api.deleteTask(made.id).then(() => invalidateTasks(), (e: Error) => toast.error(e.message)) },
        cancel: { label: "Open", onClick: () => ui.openTask(made.id) },
      });
    } catch (e) {
      toast.error("The task was not made", { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return createPortal(
    <div
      ref={bar}
      className="nb-bar"
      role="toolbar"
      aria-label="Selected text"
      style={place ? { left: place.left, top: place.top } : { visibility: "hidden" }}
      onMouseDown={(e) => !(e.target instanceof HTMLInputElement) && e.preventDefault()} // the text stays selected
      onBlur={() => setTimeout(update, 0)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          if (link) setLink(null);
          else dismissed.current = true;
          back();
          return update();
        }
        if (link || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
        e.preventDefault();
        const all = [...bar.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        all[(at + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length]?.focus();
      }}
    >
      {link ? (
        <form
          className="nb-link"
          onSubmit={(e) => {
            e.preventDefault();
            applyLink();
          }}
        >
          <input ref={field} value={link.value} aria-label="Web address" aria-invalid={!!link.error} aria-describedby={link.error ? "nb-link-error" : undefined} placeholder="Paste a web address" spellCheck={false} autoComplete="off" onChange={(e) => setLink({ value: e.target.value, error: null })} />
          <button type="submit" className="nb-tool" aria-label="Set the link" title="Set the link">
            <Check aria-hidden="true" />
          </button>
          {editor.isActive("link") && (
            <button
              type="button"
              className="nb-tool"
              aria-label="Remove the link"
              title="Remove the link (the text stays)"
              onClick={() => {
                editor.chain().focus().extendMarkRange("link").unsetLink().run();
                setLink(null);
              }}
            >
              <Unlink aria-hidden="true" />
            </button>
          )}
          {link.error && (
            <span id="nb-link-error" role="alert" className="nb-link-error">
              {link.error}
            </span>
          )}
        </form>
      ) : (
        <>
          {!inCode && (
            <>
              {button("Bold", `${MOD} B`, Bold, editor.isActive("bold"), () => editor.chain().focus().toggleBold().run())}
              {button("Italic", `${MOD} I`, Italic, editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run())}
              {button("Highlight", `${MOD} Shift H`, Highlighter, isHighlighted(editor.state), () => {
                const tr = toggleHighlight(editor.state);
                if (tr) editor.view.dispatch(tr);
                back();
              })}
              {button("Code", `${MOD} E`, Code, editor.isActive("code"), () => editor.chain().focus().toggleCode().run())}
              {button("Link", "", Link2, editor.isActive("link"), () => setLink({ value: (editor.getAttributes("link").href as string | undefined) ?? "", error: null }))}
              <span className="nb-bar-sep" role="separator" aria-orientation="vertical" />
            </>
          )}
          <button type="button" className="nb-tool wide" disabled={busy} title={note.locked ? "Not for a locked note: the task would hold its text unencrypted" : "Make a task from this text (the note stays as it is)"} onClick={() => void makeTask()}>
            <ListTodo aria-hidden="true" /> Make a task
          </button>
          {onToNote && (
            <>
              <button type="button" className="nb-tool" aria-label="Move these blocks to a note" title="Move to note… (the whole blocks the text is in)" onClick={() => toNote("move")}>
                <FileOutput aria-hidden="true" />
              </button>
              <button type="button" className="nb-tool" aria-label="Copy these blocks to a note" title="Copy to note… (the whole blocks the text is in)" onClick={() => toNote("copy")}>
                <Copy aria-hidden="true" />
              </button>
            </>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}
