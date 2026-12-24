/**
 * A saved prompt run on the open note: the dialog, the proposal beside the text, and what a click does with it.
 * Nothing changes without one.
 */
import type { Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { closeHistory } from "@tiptap/pm/history";
import type { Editor } from "@tiptap/react";
import { Copy, Loader2, RotateCcw, Square, X } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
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
import { plainPictures, ProposalText } from "./ProposalText";
import { usePlace } from "./usePlace";
import "../../styles/prompt-run.css";

const markdownOf = (editor: Editor) => (editor.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();

/** What would go along now: the selection, or else the whole note. */
function sourceNow(editor: Editor): PromptRun["source"] {
  const { from, to, empty } = editor.state.selection;
  if (empty) return { said: "", md: markdownOf(editor), range: null, inline: false, code: false };
  const $from = editor.state.doc.resolve(from);
  return {
    said: plain(editor, from, to),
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

const plain = (editor: Editor, from: number, to: number) => editor.state.doc.textBetween(from, to, "\n");

/** Where the one passage that reads ``said`` ends; null when there is none, or more than one. */
function foundOnce(editor: Editor, said: string): number | null {
  let text = "";
  const at: number[] = []; // where in the note each letter of `text` is
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock && at.length) {
      text += "\n";
      at.push(pos);
    }
    if (node.isText) {
      text += node.text;
      for (let i = 0; i < node.text!.length; i++) at.push(pos + i);
    }
  });
  const found = said.trim() ? text.indexOf(said) : -1;
  return found < 0 || text.indexOf(said, found + 1) >= 0 ? null : at[found + said.length - 1]! + 1;
}

/** A title a `[[link]]` can hold. */
const linkable = (title: string) => !!title.trim() && !/[[\]|#\n\\]/.test(title);

export function NotePrompt({ editor, noteId, title, locked, saveVersion }: { editor: Editor; noteId: string; title: string; locked: boolean; saveVersion: (reason?: string) => Promise<boolean> }) {
  const ui = useUi();
  const run = usePromptRun(noteId);
  const panel = useRef<HTMLElement>(null);
  const place = usePlace(editor, panel, !!run);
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
    const follow = ({ transaction: t }: { transaction: Transaction }) => {
      const r = runOf(noteId)?.source.range;
      if (!r || !t.docChanged) return;
      // the whole text was put in anew (the note changed elsewhere and was read again): the places mean nothing now
      const anew = t.steps.some((s) => s instanceof ReplaceStep && s.from === 0 && s.to === t.before.content.size);
      moveRun(noteId, anew ? { from: 0, to: 0 } : { from: t.mapping.map(r.from, 1), to: t.mapping.map(r.to, -1) });
    };
    editor.on("transaction", follow);
    return () => void editor.off("transaction", follow);
  }, [editor, noteId]);

  // after a dialog or the panel has gone: once it has given the focus back to whatever had it before
  // Focus goes to the note once the form or the panel is closed, however long that takes: the effect runs after the
  // dialog has let go of the focus (child effects are cleaned up first).
  const [back, setBack] = useState(0);
  const toNote = () => setBack((n) => n + 1);
  useEffect(() => {
    if (back && !editor.isDestroyed) editor.view.focus();
  }, [back]); // eslint-disable-line react-hooks/exhaustive-deps
  const discard = () => {
    dropRun(noteId);
    toNote();
  };
  const close = () => {
    setAsking(null);
    toNote();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    editor.view.focus();
  };

  const start = (picked: Picked, source: PromptRun["source"]) => {
    close();
    rememberPrompt(picked.id);
    startRun(noteId, { promptId: picked.id, title: picked.title, values: picked.values, source, text: words(source) });
  };
  const again = () => {
    if (!run) return;
    panel.current?.focus();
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
    const answer = source.code ? run.answer : plainPictures(run.answer);
    editor.view.dispatch(closeHistory(editor.state.tr));
    if (how === "replace") {
      if (!source.range || !unchanged(editor, source)) return void toast.error("The text you selected changed, so nothing was replaced.", { description: "Insert the answer below, or run the prompt again." });
      const { from, to } = source.range;
      if (source.inline && !source.code && !answer.includes("\n")) insertInline(editor, from, to, answer);
      else editor.chain().focus().insertContentAt({ from, to }, source.code ? { type: "text", text: answer } : guardMarkdown(answer)).run();
    } else {
      // after the block the selection ends in, else at the end
      const size = editor.state.doc.content.size;
      // the place was lost when the note was read again: the passage itself, if it is still there and only once
      const end = source.range && !source.range.to ? foundOnce(editor, source.said) : source.range?.to;
      const $to = end && end <= size ? editor.state.doc.resolve(end) : null;
      const at = $to && $to.depth ? $to.after(1) : size;
      editor.chain().focus().insertContentAt(at, guardMarkdown(answer)).scrollIntoView().run();
    }
    toNote();
    toast.success("Applied — Undo takes it back; the text before is in History");
    dropRun(noteId);
  };

  const making = useRef(false);
  const [busy, setBusy] = useState(false);
  const asNote = async () => {
    if (!run || making.current) return;
    making.current = true;
    setBusy(true);
    try {
      const from = linkable(title) ? `\n\nFrom [[${title}]]` : "";
      const made = await api.createNote({ title: `${run.title} — ${title || "Untitled"}`.slice(0, 200), body: plainPictures(run.answer) + from });
      discard();
      toast.success("Saved as a new note", { action: { label: "Open", onClick: () => ui.navigate("notes", made.id) } });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      making.current = false;
      setBusy(false);
    }
  };

  const copy = () => run && void copyText(run.answer, () => toast.success("Copied"), () => toast("Copy blocked by the browser", { description: "Select the text and copy it manually." }));

  const answered = run?.status === "done";
  const canReplace = answered && !!run.source.range && !run.part?.cut;
  const stop = () => {
    stopRun(noteId);
    panel.current?.focus();
  };

  return (
    <>
      <Dialog open={!!asking} onClose={close} label="Run a prompt on this note" width={640}>
        {asking && <PromptPicker noteId={noteId} what={asking.range ? "selection" : "note"} length={words(asking).length} onRun={(p) => start(p, asking)} close={close} />}
      </Dialog>
      {run && (
        <aside ref={panel} tabIndex={-1} onKeyDown={onKeyDown} className={cx("prompt-proposal", place.side && "side")} style={place.style} aria-label="Proposal from a prompt">
          <header>
            <div>
              <div className="section-label">Proposal · {run.source.range ? "from the selected text" : "from the whole note"}</div>
              <strong>{run.title}</strong>
            </div>
            <button className="btn icon sm ghost" aria-label="Discard the proposal" title="Discard" onClick={discard}>
              <X />
            </button>
          </header>
          {run.part?.cut && (
            <p className="faint">
              Only the first {run.part.sent.toLocaleString()} of {run.part.total.toLocaleString()} characters were sent.
            </p>
          )}
          {run.answer && (
            <div className="prompt-answer" tabIndex={0} aria-label="Proposed text" aria-busy={run.status === "running"}>
              <ProposalText markdown={run.answer} />
            </div>
          )}
          {run.status === "stopped" && <p className="faint">Stopped: this is what was written so far.</p>}
          {run.note && <p className={run.status === "error" ? "prompt-error" : "faint"} role={run.status === "error" ? "alert" : undefined}>{run.note}</p>}
          <span className="sr-only" role="status">
            {run.status === "running" ? "The model is writing" : answered ? "The proposal is ready" : ""}
          </span>
          {run.status === "running" ? (
            <div className="prompt-foot prompt-running">
              <span className="faint">
                <Loader2 className="spin" /> {run.answer ? "Writing…" : "Waiting for the model…"}
              </span>
              <button className="btn" onClick={stop}>
                <Square /> Stop
              </button>
            </div>
          ) : (
            <div className="prompt-foot">
              {canReplace && (
                <button className="btn primary" onClick={() => void apply("replace")}>
                  Replace the selection
                </button>
              )}
              {answered && (
                <>
                  <button className={cx("btn", !canReplace && "primary")} onClick={() => void apply("below")}>
                    Insert below
                  </button>
                  <button className="btn" aria-disabled={busy || undefined} onClick={() => void asNote()}>
                    New note linked to this one
                  </button>
                </>
              )}
              {run.answer && (
                <button className="btn ghost" onClick={copy}>
                  <Copy /> Copy
                </button>
              )}
              <button className={cx("btn", answered ? "ghost" : "primary")} onClick={again}>
                <RotateCcw /> Try again
              </button>
              <button className="btn ghost" onClick={discard}>
                Discard
              </button>
            </div>
          )}
        </aside>
      )}
    </>
  );
}
