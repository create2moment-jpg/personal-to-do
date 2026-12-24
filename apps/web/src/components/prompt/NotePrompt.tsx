/**
 * A saved prompt run on the open note: the dialog, the proposal beside the text, and what a click does with it.
 * Nothing changes without one.
 */
import { closeHistory } from "@tiptap/pm/history";
import type { Editor } from "@tiptap/react";
import { Copy, Loader2, RotateCcw, Square, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { cx } from "../../lib/util";
import { errorText } from "../../lib/errors";
import { withoutFormats } from "../../lib/noteFormats";
import { guardMarkdown } from "../../lib/noteGuard";
import { dropRun, moveRun, offerPrompt, PROMPT_EVENT, rememberPrompt, runOf, startRun, stopRun, usePromptRun, type PromptRun } from "../../lib/promptRuns";
import { useUi } from "../../lib/ui-store";
import { copyText } from "../blanks/BlankForm";
import { insertInline, markdownOfRange } from "../NoteAssist";
import { Dialog } from "../primitives";
import { PromptPicker, type Picked } from "./PromptPicker";
import "../../styles/prompt-run.css";

const markdownOf = (editor: Editor) => (editor.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();

/** What would go along now: the selection, or else the whole note. */
function sourceNow(editor: Editor): PromptRun["source"] {
  const { from, to, empty } = editor.state.selection;
  if (empty) return { md: markdownOf(editor), range: null, inline: false, code: false };
  const $from = editor.state.doc.resolve(from);
  return {
    md: markdownOfRange(editor, from, to),
    range: { from, to },
    inline: $from.parent.isTextblock && $from.sameParent(editor.state.doc.resolve(to)),
    code: !!$from.parent.type.spec.code,
  };
}
const words = (s: PromptRun["source"]) => (s.code ? s.md : withoutFormats(s.md));

/** Is what was selected still there, exactly as it was sent? */
function unchanged(editor: Editor, s: PromptRun["source"]): boolean {
  if (!s.range) return markdownOf(editor) === s.md;
  const { from, to } = s.range;
  return from < to && to <= editor.state.doc.content.size && markdownOfRange(editor, from, to) === s.md;
}

/** The panel's width with the space around it, in rem. */
const SIDE = 23;

/** Where the proposal stands: right of the text, else left of it (over the lists), else along the bottom (null). */
export function besideText(text: { left: number; right: number }, width: number, rem: number): number | null {
  const need = SIDE * rem;
  if (width - text.right >= need) return text.right + rem / 2;
  return text.left >= need ? text.left - need + rem / 2 : null;
}

function useBeside(editor: Editor, shown: boolean): number | null {
  const [left, setLeft] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!shown) return;
    const place = () => !editor.isDestroyed && setLeft(besideText(editor.view.dom.getBoundingClientRect(), window.innerWidth, parseFloat(getComputedStyle(document.documentElement).fontSize) || 16));
    place();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    watch?.observe(editor.view.dom);
    window.addEventListener("resize", place);
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [editor, shown]);
  return left;
}

/** A title a `[[link]]` can hold. */
const linkable = (title: string) => !!title.trim() && !/[[\]|#\n\\]/.test(title);

export function NotePrompt({ editor, noteId, title, locked, saveVersion }: { editor: Editor; noteId: string; title: string; locked: boolean; saveVersion: (reason?: string) => Promise<boolean> }) {
  const ui = useUi();
  const run = usePromptRun(noteId);
  const beside = useBeside(editor, !!run);
  const [asking, setAsking] = useState<PromptRun["source"] | null>(null);

  const open = useCallback(() => {
    if (editor.isDestroyed) return;
    if (locked) return void toast("A locked note is never given to the model");
    const source = sourceNow(editor);
    if (!words(source).trim()) return void toast("Write something first, or select a passage");
    setAsking(source);
  }, [editor, locked]);

  useEffect(() => {
    const dom = editor.view.dom;
    dom.addEventListener(PROMPT_EVENT, open);
    let takeBack = offerPrompt(open);
    const focused = () => void (takeBack = offerPrompt(open)); // two notes open: the one last typed in
    editor.on("focus", focused);
    return () => {
      dom.removeEventListener(PROMPT_EVENT, open);
      editor.off("focus", focused);
      takeBack();
    };
  }, [editor, open]);

  useEffect(() => {
    if (locked) dropRun(noteId);
  }, [locked, noteId]);

  // the selected passage is followed through whatever is typed while the model works
  useEffect(() => {
    const follow = ({ transaction: t }: { transaction: { docChanged: boolean; mapping: { map: (pos: number, assoc?: number) => number } } }) => {
      const r = runOf(noteId)?.source.range;
      if (r && t.docChanged) moveRun(noteId, { from: t.mapping.map(r.from, 1), to: t.mapping.map(r.to, -1) });
    };
    editor.on("transaction", follow);
    return () => void editor.off("transaction", follow);
  }, [editor, noteId]);

  const start = (picked: Picked, source: PromptRun["source"]) => {
    setAsking(null);
    rememberPrompt(picked.id);
    startRun(noteId, { promptId: picked.id, title: picked.title, values: picked.values, source, text: words(source) });
  };
  const again = () => {
    if (!run) return;
    // the same passage, or the whole note again: what goes along never widens on its own
    let source = run.source;
    if (!source.range) source = { ...source, md: markdownOf(editor) };
    else if (!unchanged(editor, source)) {
      source = sourceNow(editor);
      if (!source.range) return void toast("The passage changed: select it, then run the prompt again");
    }
    startRun(noteId, { promptId: run.promptId, title: run.title, values: run.values, source, text: words(source) });
  };

  /** One step of Undo, with a version of the text before it in History. */
  const apply = async (how: "replace" | "below") => {
    if (!run) return;
    if (!(await saveVersion("before rewrite"))) return void toast.error("Couldn’t save a version first, so nothing was changed. Try again in a moment.");
    // checked after the wait above and applied right away
    if (editor.isDestroyed || !editor.isEditable || runOf(noteId)?.answer !== run.answer) return;
    const source = runOf(noteId)!.source;
    editor.view.dispatch(closeHistory(editor.state.tr));
    if (how === "replace") {
      if (!source.range || !unchanged(editor, source)) return void toast.error("The text you selected changed, so nothing was replaced.", { description: "Insert the answer below, or run the prompt again." });
      const { from, to } = source.range;
      if (source.inline && !source.code && !run.answer.includes("\n")) insertInline(editor, from, to, run.answer);
      else editor.chain().focus().insertContentAt({ from, to }, source.code ? { type: "text", text: run.answer } : guardMarkdown(run.answer)).run();
    } else {
      // after the block the selection ends in, else at the end
      const size = editor.state.doc.content.size;
      const $to = source.range && source.range.to <= size ? editor.state.doc.resolve(source.range.to) : null;
      const at = $to && $to.depth ? $to.after(1) : size;
      editor.chain().focus().insertContentAt(at, guardMarkdown(run.answer)).scrollIntoView().run();
    }
    toast.success("Applied — Undo takes it back; the text before is in History");
    dropRun(noteId);
  };

  const asNote = async () => {
    if (!run) return;
    try {
      const from = linkable(title) ? `\n\nFrom [[${title}]]` : "";
      const made = await api.createNote({ title: `${run.title} — ${title || "Untitled"}`.slice(0, 200), body: run.answer + from });
      dropRun(noteId);
      toast.success("Saved as a new note", { action: { label: "Open", onClick: () => ui.navigate("notes", made.id) } });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const copy = () => run && void copyText(run.answer, () => toast.success("Copied"), () => toast("Copy blocked by the browser", { description: "Select the text and copy it manually." }));

  return (
    <>
      <Dialog open={!!asking} onClose={() => setAsking(null)} label="Run a prompt on this note" width={640}>
        {asking && <PromptPicker what={asking.range ? "selection" : "note"} length={words(asking).length} onRun={(p) => start(p, asking)} close={() => setAsking(null)} />}
      </Dialog>
      {run && (
        <aside className={cx("prompt-proposal", beside !== null && "side")} style={beside === null ? undefined : { left: beside }} aria-label="Proposal from a prompt">
          <header>
            <div>
              <div className="section-label">Proposal · {run.source.range ? "from the selected text" : "from the whole note"}</div>
              <strong>{run.title}</strong>
            </div>
            <button className="btn icon sm ghost" aria-label="Discard the proposal" title="Discard" onClick={() => dropRun(noteId)}>
              <X />
            </button>
          </header>
          {run.part?.cut && (
            <p className="faint">
              Only the first {run.part.sent.toLocaleString()} of {run.part.total.toLocaleString()} characters were sent.
            </p>
          )}
          <pre className="prompt-answer" aria-live="polite" aria-busy={run.status === "running"}>
            {run.answer}
          </pre>
          {run.status === "running" && (
            <div className="prompt-foot">
              <span className="faint">
                <Loader2 className="spin" /> Writing…
              </span>
              <button className="btn" onClick={() => stopRun(noteId)}>
                <Square /> Stop
              </button>
            </div>
          )}
          {run.status === "stopped" && <p className="faint">Stopped: this is what was written so far.</p>}
          {run.note && <p className={run.status === "error" ? "prompt-error" : "faint"} role={run.status === "error" ? "alert" : undefined}>{run.note}</p>}
          {run.status !== "running" && (
            <div className="prompt-foot">
              {run.status === "done" && run.source.range && !run.part?.cut && (
                <button className="btn primary" onClick={() => void apply("replace")}>
                  Replace the selection
                </button>
              )}
              {run.status === "done" && (
                <>
                  <button className="btn" onClick={() => void apply("below")}>
                    Insert below
                  </button>
                  <button className="btn" onClick={() => void asNote()}>
                    New note linked to this one
                  </button>
                </>
              )}
              {run.answer && (
                <button className="btn ghost" onClick={copy}>
                  <Copy /> Copy
                </button>
              )}
              <button className="btn ghost" onClick={again}>
                <RotateCcw /> Run again
              </button>
              <button className="btn ghost" onClick={() => dropRun(noteId)}>
                Discard
              </button>
            </div>
          )}
        </aside>
      )}
    </>
  );
}
