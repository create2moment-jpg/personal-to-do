import type { Editor } from "@tiptap/core";
import { CaseSensitive, ChevronDown, ChevronRight, ChevronUp, WholeWord, X } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import "../../styles/note-find.css";
import { MOD } from "../../lib/platform";
import { cx } from "../../lib/util";
import { endSearch, findState, findStorage, replaceAll, replaceCurrent, search, step } from "./find";

const mac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Find and replace in one note: Ctrl+F opens it, Ctrl+H with the replace line. It belongs to the pane it is in; with
 * nothing focused, to the main one. What is searched for stays in memory only (a note may be locked).
 */
export function NoteFind({ editor }: { editor: Editor }) {
  const home = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [withReplace, setWithReplace] = useState(false);
  const [text, setText] = useState("");
  const [by, setBy] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWords, setWholeWords] = useState(false);
  const [wanted, focusField] = useReducer((n: number) => n + 1, 0);
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const mod = e.metaKey || e.ctrlKey;
      const find = mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f";
      // Ctrl+H; on a Mac that deletes a letter and Cmd+H hides the app, so Cmd+Option+F
      const replace = mac() ? e.metaKey && e.altKey && e.code === "KeyF" : e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "h";
      if (!find && !replace) return;
      const pane = home.current?.closest("[data-note-id]");
      const focused = document.activeElement;
      const owner = focused?.closest("[data-note-id]");
      if (find && focused && home.current?.querySelector(".nf-bar")?.contains(focused)) return; // asked twice: the browser's own search
      const mine = owner ? owner === pane : (!focused || focused === document.body) && pane?.getAttribute("data-note-pane") !== "beside";
      if (!mine || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      const { from, to, empty, $from, $to } = editor.state.selection;
      if (!empty && editor.isFocused && $from.sameParent($to) && to - from <= 200) setText(editor.state.doc.textBetween(from, to));
      if (replace) setWithReplace(true);
      setOpen(true);
      focusField();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editor]);

  useEffect(() => {
    if (!open) return;
    field.current?.focus();
    field.current?.select();
  }, [open, wanted]);

  useEffect(() => {
    if (open) search(editor, { text, matchCase, wholeWords });
  }, [editor, open, text, matchCase, wholeWords]);

  const close = () => {
    setOpen(false);
    setWithReplace(false);
    endSearch(editor);
  };
  const closing = useRef(close);
  closing.current = close;
  useEffect(() => {
    if (!open) return;
    const storage = findStorage(editor);
    if (storage) storage.close = () => closing.current();
    editor.on("transaction", redraw); // the count follows the note
    return () => {
      if (storage) storage.close = null;
      editor.off("transaction", redraw);
    };
  }, [editor, open]);

  const s = findState(editor.state);
  const count = !text ? "" : s.hits.length ? `${s.current + 1} of ${s.hits.length}` : "No results";
  const editable = editor.isEditable;
  const one = () => {
    if (s.hits[s.current]?.raw) {
      toast("This block is kept as written, so it was not changed", { description: "Edit its source instead." });
      step(editor, 1);
    } else replaceCurrent(editor, by);
  };
  const all = () => {
    const { replaced, left } = replaceAll(editor, by);
    const kept = left ? `${left} in blocks kept as written ${left === 1 ? "was" : "were"} left.` : "";
    if (replaced) toast.success(`Replaced ${replaced}`, { description: [kept, `${MOD}+Z in the note takes it back.`].filter(Boolean).join(" ") });
    else toast("Nothing was replaced", { description: kept || undefined });
  };
  const button = (label: string, onClick: () => void, child: React.ReactNode, more: React.ButtonHTMLAttributes<HTMLButtonElement> = {}) => (
    <button type="button" className={cx("nf-btn", more["aria-pressed"] && "on")} aria-label={label} title={label} onClick={onClick} {...more}>
      {child}
    </button>
  );
  const input = { autoComplete: "off", autoCorrect: "off", autoCapitalize: "off", spellCheck: false, type: "text" } as const;

  return (
    <div className="nf-home" ref={home}>
      {open && (
        <div
          className="nf-bar"
          role="search"
          aria-label="Find in this note"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !(e.target instanceof HTMLInputElement)) {
              e.preventDefault();
              if (e.shiftKey) editor.commands.redo();
              else editor.commands.undo();
            }
          }}
        >
          {button(withReplace ? "Hide replace" : "Show replace", () => setWithReplace((v) => !v), withReplace ? <ChevronDown /> : <ChevronRight />, { "aria-expanded": withReplace })}
          <div className="nf-rows">
            <div className="nf-row">
              <input
                {...input}
                ref={field}
                className="nf-input"
                aria-label="Find"
                placeholder="Find"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  step(editor, e.shiftKey ? -1 : 1);
                }}
              />
              <span className="nf-count tnum" role="status">
                {count}
              </span>
              {button("Match case", () => setMatchCase((v) => !v), <CaseSensitive />, { "aria-pressed": matchCase })}
              {button("Whole words", () => setWholeWords((v) => !v), <WholeWord />, { "aria-pressed": wholeWords })}
              {button("Previous (Shift+Enter)", () => step(editor, -1), <ChevronUp />, { disabled: !s.hits.length })}
              {button("Next (Enter)", () => step(editor, 1), <ChevronDown />, { disabled: !s.hits.length })}
              {button("Close (Esc)", close, <X />)}
            </div>
            {withReplace && (
              <div className="nf-row">
                <input
                  {...input}
                  className="nf-input"
                  aria-label="Replace with"
                  placeholder="Replace with"
                  value={by}
                  onChange={(e) => setBy(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    one();
                  }}
                />
                <button type="button" className="btn sm" disabled={!editable || !s.hits.length} onClick={one}>
                  Replace
                </button>
                <button type="button" className="btn sm" disabled={!editable || !s.hits.length} onClick={all}>
                  Replace all
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
