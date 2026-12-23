import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { Check, Code, Copy, FileOutput, Link2, ListPlus, ListTodo, type LucideIcon, Unlink } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MOD } from "../../lib/platform";
import { useUi } from "../../lib/ui-store";
import { cx } from "../../lib/util";
import { MORE_LABEL, tip } from "../../lib/textFormat";
import type { BlockKeysStorage } from "./blockKeys";
import { unitOfSelection } from "./blockModel";
import { hiddenSpans } from "./blockNames";
import { noteTool, roam, ValueList } from "./FormatBar";
import { lineAt, makeTask } from "./makeTask";
import type { TextAsk } from "./moveText";
import { linkAddress, taskFrom } from "./selectionText";
import { ALIGN_TOOLS, inTable, NOTE_TOOLS, VALUE_TOOLS, type ValueTool } from "./textFormats";

const usable = (editor: Editor) => {
  const { selection, doc } = editor.state;
  return editor.isEditable && selection instanceof TextSelection && !selection.empty && doc.textBetween(selection.from, selection.to, " ").trim() !== "";
};

/** A small toolbar beside selected text. It keeps clear of the selected text itself, and never takes the focus on its own. */
export function SelectionBar({ editor, note, quiet, onToNote }: { editor: Editor; note: { id: string; title: string; locked?: boolean }; quiet: boolean; onToNote?: (ask: TextAsk) => void }) {
  const ui = useUi();
  const bar = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [up, setUp] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [, redraw] = useState(0);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<{ value: string; error: string | null } | null>(null);
  const [more, setMore] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const pressing = useRef(false); // while the mouse button is down the selection is still growing: wait until it is let go
  const dismissed = useRef(false); // Esc hides it until the selection changes

  const update = useCallback(() => {
    if (editor.isDestroyed) return;
    const inside = !!bar.current?.contains(document.activeElement);
    const show = usable(editor) && (editor.isFocused || inside) && !pressing.current && !dismissed.current;
    setOpen(show);
    if (!show) {
      setLink(null);
      setMore(false);
    }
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
  // the panel opens to where there is more room
  useLayoutEffect(() => {
    if (!more || !panel.current || !place) return;
    const h = bar.current!.offsetHeight;
    const under = innerHeight - place.top - h;
    setUp(under < panel.current.offsetHeight + 12 && place.top > under);
    panel.current.style.maxHeight = `${Math.max(place.top, under) - 16}px`;
  }, [more, place]);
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
  const tool = (id: Parameters<typeof noteTool>[1]) => {
    const t = noteTool(editor, id)!;
    const { label, icon: Icon } = NOTE_TOOLS[id];
    return (
      <button key={id} type="button" className={cx("nb-tool", t.on && "on")} aria-label={label} aria-pressed={id === "clear" ? undefined : t.on} title={tip(NOTE_TOOLS[id])} onClick={t.run}>
        <Icon aria-hidden="true" />
      </button>
    );
  };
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
  /** The one line the selected text is in; null when it spans several, or a line that carries no task. */
  const oneLine = () => (editor.state.selection.$from.sameParent(editor.state.selection.$to) ? lineAt(editor.state, editor.state.selection.from) : null);
  const askTask = async (keep: boolean) => {
    const task = taskFrom(editor.state, note.title);
    if (!task || busy) return;
    setBusy(true);
    await makeTask(editor, { note, at: oneLine() ? editor.state.selection.from : null, keep, task, open: ui.openTask });
    setBusy(false);
  };
  const line = note.locked ? null : oneLine();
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
          if (more) {
            setMore(false);
            bar.current?.querySelector<HTMLElement>(".tf-aa")?.focus();
            return;
          }
          if (link) setLink(null);
          else dismissed.current = true;
          back();
          return update();
        }
        if (link) return;
        const inPanel = !!panel.current?.contains(document.activeElement);
        if (more && !inPanel && e.key === "ArrowDown") {
          e.preventDefault();
          return void panel.current?.querySelector<HTMLElement>("button")?.focus();
        }
        roam(e, inPanel ? panel.current : bar.current, inPanel ? "menu" : "bar");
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
              {(["bold", "italic", "underline", "strike", "highlight"] as const).map(tool)}
              {button("Code", `${MOD} E`, Code, editor.isActive("code"), () => editor.chain().focus().toggleCode().run())}
              {button("Link", "", Link2, editor.isActive("link"), () => setLink({ value: (editor.getAttributes("link").href as string | undefined) ?? "", error: null }))}
              <button type="button" className={cx("nb-tool tf-aa", more && "on")} aria-label={MORE_LABEL} title="Font, size, colour and alignment" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(!more)}>
                Aa
              </button>
              <span className="nb-bar-sep" role="separator" aria-orientation="vertical" />
            </>
          )}
          {more && !inCode && (
            <div ref={panel} className="nb-menu tf-menu tf-panel" role="menu" aria-label={MORE_LABEL} data-up={up || undefined}>
              {(Object.keys(VALUE_TOOLS) as ValueTool[]).map((t) => (
                <div key={t}>
                  <div className="nb-label" aria-hidden="true">{NOTE_TOOLS[t].label}</div>
                  <ValueList editor={editor} tool={t} done={() => {}} />
                </div>
              ))}
              <div className="tf-row">
                {ALIGN_TOOLS.filter((a) => a !== "justify" || !inTable(editor.state)).map(tool)}
                <span className="nb-bar-sep" role="separator" aria-orientation="vertical" />
                {tool("clear")}
              </div>
            </div>
          )}
          <button type="button" className="nb-tool wide" aria-label="Make a task" disabled={busy} title={note.locked ? "Not for a locked note: the task would hold its text unencrypted" : line?.kind === "check" ? "Make a task and tie it to this line" : "Make a task from this text (the note stays as it is)"} onClick={() => void askTask(false)}>
            <ListTodo aria-hidden="true" /> <span className="nb-words">Make a task</span>
          </button>
          {line?.kind === "plain" && !line.tie && (
            <button type="button" className="nb-tool" aria-label="Make a task and keep it here" title="Make a task and keep it here (the line becomes a checklist line)" disabled={busy} onClick={() => void askTask(true)}>
              <ListPlus aria-hidden="true" />
            </button>
          )}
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
