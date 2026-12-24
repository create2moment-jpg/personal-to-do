import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { onLockSignal } from "../../lib/lockSignal";
import { addLine, emailHtml, plainText, sendable } from "../../lib/minutes";
import { noteExtensions } from "../../lib/noteMarkdown";
import type { Minutes, MinutesSummary, Note } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import { askBeforeLosing, registerUnsaved } from "../../lib/unsaved";
import { Dialog } from "../primitives";
import "../../styles/minutes.css";
import { leftOutLocked } from "../../lib/leftOut";
import { Waited } from "../Waited";

const markdownOf = (e: Editor) => (e.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();

/** Minutes made from a meeting's note (B-126): a draft to change, then copied, saved or kept as a note. Nothing is sent. */
export function MinutesDialog({ open, onClose, noteId, note, minutes }: { open: boolean; onClose: () => void; noteId: string; note: Note | undefined; minutes: Minutes | null }) {
  const [changed, setChanged] = useState(false);
  const [asked, setAsked] = useState(false);
  // Escape and a click beside the dialog do not drop what was typed: the first one asks
  const close = () => {
    if (changed && !asked) return setAsked(true);
    setChanged(false);
    setAsked(false);
    onClose();
  };
  // the note locked, or the lock closed: the draft holds its words, so it goes at once
  useEffect(
    () =>
      onLockSignal((s) => {
        if (!open || (s.type === "item-locked" && s.id !== noteId)) return;
        setChanged(false);
        setAsked(false);
        onClose();
      }),
    [open, noteId, onClose],
  );
  // with changes, reloading asks first and the browser's Back stays here; nothing of the draft is stored
  useEffect(() => {
    if (!open || !changed) return;
    const here = window.location.href;
    // popstate comes before the app reads the new address, so the old one is back by then
    const stay = () => {
      if (window.location.href === here) return;
      window.history.replaceState(null, "", here);
      setAsked(true);
    };
    window.addEventListener("popstate", stay);
    const off = [askBeforeLosing(() => true), registerUnsaved(() => true)];
    return () => {
      window.removeEventListener("popstate", stay);
      off.forEach((f) => f());
    };
  }, [open, changed]);
  return (
    <Dialog open={open} onClose={close} label="Minutes" width={820}>
      {open && minutes && <Body noteId={noteId} note={note} minutes={minutes} asked={asked} close={close} onChanged={(v) => (setChanged(v), setAsked(false))} />}
    </Dialog>
  );
}

function Body({ noteId, note, minutes, asked, close, onChanged }: { noteId: string; note: Note | undefined; minutes: Minutes; asked: boolean; close: () => void; onChanged: (v: boolean) => void }) {
  const ui = useUi();
  const editor = useEditor({
    extensions: noteExtensions(),
    content: minutes.markdown,
    editorProps: { attributes: { class: "minutes-text", role: "textbox", "aria-multiline": "true", "aria-label": "Minutes text" } },
    onUpdate: () => onChanged(true),
  });
  const [busy, setBusy] = useState("");
  const [summary, setSummary] = useState<MinutesSummary | null>(null);
  const asking = useRef<AbortController | null>(null);
  useEffect(() => () => asking.current?.abort(), []);
  const [added, setAdded] = useState<number[]>([]);
  if (!editor) return null;

  const run = async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    try {
      await work();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy("");
    }
  };
  const copy = (formatted: boolean) =>
    run("copy", async () => {
      const text = plainText(editor.state.doc);
      if (!navigator.clipboard) throw new Error("This browser does not allow copying here");
      if (formatted) await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([emailHtml(editor.getHTML())], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) })]);
      else await navigator.clipboard.writeText(text);
      onChanged(false);
      toast.success(formatted ? "Copied with formatting" : "Copied as plain text");
    });
  const file = () => {
    const url = URL.createObjectURL(new Blob([sendable(markdownOf(editor)) + "\n"], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${minutes.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").slice(0, 120).trim()}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onChanged(false);
  };
  const keep = () =>
    run("note", async () => {
      // the title is the note's own: the first heading would say it twice
      const body = sendable(markdownOf(editor)).replace(/^# Minutes: [^\n]*\n+/, "") + "\n";
      const made = await api.createNote({ title: minutes.title, body, home: note?.home, project_id: note?.project_id, area_id: note?.area_id, copy_of: note?.id });
      onChanged(false);
      toast.success("Saved as a new note", { action: { label: "Open", onClick: () => ui.navigate("notes", made.id) } });
    });
  const propose = () =>
    run("summary", async () => {
      const stop = (asking.current = new AbortController());
      setSummary(null);
      try {
        const made = await api.minutesSummary(noteId, stop.signal);
        if (!stop.signal.aborted) setSummary(made);
      } catch (e) {
        if (!stop.signal.aborted) throw e;
      }
    });
  const answer = (i: number, take: boolean) => {
    if (take) addLine(editor, "Summary", summary!.lines[i]!.text);
    setSummary({ ...summary!, lines: summary!.lines.filter((_, j) => j !== i) });
  };
  const left = minutes.left_out;

  return (
    <div className="minutes">
      <h2>Minutes</h2>
      <p className="faint">A draft from this note. Change what you like; the note itself stays as it is. Nothing is sent.</p>
      <div className="minutes-scroll">
        <EditorContent editor={editor} />
        {left.length > 0 && (
          <details className="minutes-left">
            <summary>
              {left.length} {left.length === 1 ? "line of the note is" : "lines of the note are"} not in the draft
            </summary>
            <ul>
              {left.map((line, i) => (
                <li key={i}>
                  <span>{line}</span>
                  <button type="button" className="btn sm ghost" disabled={added.includes(i)} aria-label={`Add: ${line}`} onClick={() => (addLine(editor, "Also noted", line), setAdded([...added, i]))}>
                    {added.includes(i) ? "Added" : "Add"}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {summary && (
          <section className="minutes-proposal" aria-label="Proposed summary">
            <h3>Proposed summary</h3>
            <p className="faint">Checked for names, numbers, order and ‘not’. It can still be wrong: compare each line.</p>
            {summary.lines.length === 0 && <p>{summary.left_out ? "No line left to take." : "The model proposed nothing."}</p>}
            <ul>
              {summary.lines.map((line, i) => (
                <li key={`${i}-${line.text}`}>
                  <p>{line.text}</p>
                  <ul className="faint" aria-label="Based on">
                    {line.based_on.map((x, j) => (
                      <li key={j}>{x}</li>
                    ))}
                  </ul>
                  <button type="button" className="btn sm" onClick={() => answer(i, true)}>
                    Accept
                  </button>
                  <button type="button" className="btn sm ghost" onClick={() => answer(i, false)}>
                    Drop
                  </button>
                </li>
              ))}
            </ul>
            {summary.left_out > 0 && (
              <p className="faint">
                Not shown: {summary.left_out} {summary.left_out === 1 ? "line that said" : "lines that said"} something the note does not.
              </p>
            )}
            {!!summary.locked && <p className="faint">{leftOutLocked(summary.locked).trim()}</p>}
            {!summary.whole && <p className="faint">The note is long: only its first part was read.</p>}
          </section>
        )}
      </div>
      <div className="minutes-actions">
        <button type="button" className="btn primary" disabled={!!busy} onClick={() => void copy(true)}>
          Copy for e-mail
        </button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => void copy(false)}>
          Copy as plain text
        </button>
        <button type="button" className="btn" onClick={file}>
          Save as a file
        </button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => void keep()}>
          Save as a new note
        </button>
        {minutes.model && (
          <button type="button" className="btn ghost" disabled={!!busy} onClick={() => void propose()}>
            {busy === "summary" ? "Reading the note…" : "Propose a summary"}
            {busy === "summary" && <Waited />}
          </button>
        )}
        {busy === "summary" && (
          <button type="button" className="btn" onClick={() => asking.current?.abort()}>
            Stop
          </button>
        )}
        <span className="grow" />
        <button type="button" className="btn ghost" onClick={close}>
          {asked ? "Discard changes and close" : "Close"}
        </button>
      </div>
    </div>
  );
}
