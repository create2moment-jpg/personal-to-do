/** "Make the page" (B-180): one ordinary note, added to and never written over, with Undo; copy and print. */
import { useQueryClient } from "@tanstack/react-query";
import { ClipboardCopy, FileText, NotebookPen, Printer } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import type { DialogueOut } from "../../lib/api.gen";
import { errorText } from "../../lib/errors";
import { noteAsText, notePageHtml, printHtml } from "../../lib/printPage";
import { tryUndo } from "../../lib/tryUndo";
import { useUi } from "../../lib/ui-store";
import { hasUnsavedText } from "../../lib/unsavedNote";
import { flushAll, type Flushes } from "./Bring";

export function PageBar({ dialogue, flushes }: { dialogue: DialogueOut; flushes: Flushes }) {
  const ui = useUi();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const note = dialogue.note;
  const fresh = (id: string) => {
    qc.removeQueries({ queryKey: ["note", id] });
    for (const k of ["dialogue", "notes", "note-titles", "open-points"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const open = (id: string) => ui.navigate("notes", id);

  const make = async (again = false) => {
    if (working.current) return; // a double click writes once
    working.current = true;
    setBusy(true);
    try {
      if (!(await flushAll(flushes))) return void toast.error("Not made: what you typed is not saved yet");
      if (note.id && hasUnsavedText(note.id)) return void toast.error("The page has text that is not saved yet", { description: "Nothing was added. Try again in a moment." });
      const made = await api.dialoguePage(dialogue.id, again);
      fresh(made.id);
      if (made.left_out.length) toast.warning(`Left out: ${made.left_out.join(", ")}`, { duration: 20_000, closeButton: true, description: "Two versions, please tidy. Then add to the page again." });
      const show = { label: "Open", onClick: () => open(made.id) };
      const version = made.undo;
      if (!made.added || version === null) return void toast.success(note.id && !again ? "The page is up to date" : `Made “${made.title}”`, { action: show });
      const undo = async () => {
        if (hasUnsavedText(made.id)) return void toast.error("The page has text that is not saved yet", { description: "Nothing was taken back." });
        await api.undoDialoguePage(dialogue.id, { rev: made.rev, version });
        fresh(made.id);
      };
      toast.success(`Added to “${made.title}”`, { duration: 10_000, action: { label: "Undo", onClick: () => tryUndo(undo) }, cancel: show });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  /** The page as the note has it now. */
  const read = async () => {
    const found = await api.note(note.id!);
    if (found.locked) throw new Error("The page is locked: its text is not copied or printed from here");
    return found;
  };
  const copy = async () => {
    try {
      const words = read().then((n) => `${n.title}\n\n${noteAsText(n.body)}`);
      // handed over as a promise, so the clipboard still takes it after the wait
      if (typeof ClipboardItem === "undefined") await navigator.clipboard.writeText(await words);
      else await navigator.clipboard.write([new ClipboardItem({ "text/plain": words.then((t) => new Blob([t], { type: "text/plain" })) })]);
      toast.success("Copied");
    } catch (e) {
      toast.error(`Could not copy: ${errorText(e)}`);
    }
  };
  const print = async () => {
    try {
      const n = await read();
      printHtml(notePageHtml(n.title, n.body));
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const live = note.state === "live";
  return (
    <div className="dlg-page">
      <span className={live ? "dlg-where faint quiet" : "dlg-where faint"}>
        {note.state === "locked" ? `“${note.title}” is locked: nothing can be written into it.` : note.state === "trash" ? "The page is in the trash. Restore it there, or make a new one." : live ? `The page: “${note.title}”` : "No page yet."}
      </span>
      {(live || note.state === "locked") && (
        <button type="button" className="btn sm ghost" aria-label="Open" title="Open the page" onClick={() => open(note.id!)}>
          <FileText /> <span className="dlg-word">Open</span>
        </button>
      )}
      {live && (
        <>
          <button type="button" className="btn sm ghost" aria-label="Copy as text" title="Copy as text" onClick={() => void copy()}>
            <ClipboardCopy /> <span className="dlg-word">Copy as text</span>
          </button>
          <button type="button" className="btn sm ghost" aria-label="Print" title="Print" onClick={() => void print()}>
            <Printer /> <span className="dlg-word">Print</span>
          </button>
        </>
      )}
      {note.state === "trash" ? (
        <button type="button" className="btn primary" disabled={busy || !dialogue.content} onClick={() => void make(true)}>
          <NotebookPen /> Make a new page
        </button>
      ) : (
        <button type="button" className="btn primary" disabled={busy || !dialogue.content || note.state === "locked"} onClick={() => void make()}>
          <NotebookPen /> {live ? "Add to the page" : "Make the page"}
        </button>
      )}
    </div>
  );
}
