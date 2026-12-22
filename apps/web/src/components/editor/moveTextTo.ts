import type { Editor } from "@tiptap/core";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { requestUnlock } from "../../lib/lock";
import { type ContentMoved, contentApi, linkTo, type TextTarget } from "../../lib/noteContent";
import { allSavers, setSecretNote } from "../../lib/noteSaver";
import { keys } from "../../lib/queries";
import type { Note } from "../../lib/types";
import { sameUnit } from "./blockModel";
import { aboutPiece, takeOut, type TextAsk } from "./moveText";

const s = (n: number) => (n === 1 ? "" : "s");

/** Everything typed into these notes in this window is stored (another note may be open beside this one). */
async function allStored(ids: string[]): Promise<boolean> {
  for (const saver of allSavers()) if (ids.includes(saver.noteId) && !(await saver.flush())) return false;
  return true;
}
function refresh(qc: QueryClient, m: Pick<ContentMoved, "undo">) {
  for (const k of ["notes", "note-titles", "note-connections", "note-graph", ...(m.undo.links.length ? ["note"] : [])]) void qc.invalidateQueries({ queryKey: [k] });
  for (const id of [m.undo.source?.id, m.undo.target?.id]) if (id) for (const queryKey of [keys.note(id), keys.versions(id)]) void qc.invalidateQueries({ queryKey });
}

export interface MoveTextDeps {
  qc: QueryClient;
  editor: Editor;
  note: Note;
  /** Store what is typed here (title too); false when that failed. */
  save: () => Promise<boolean>;
  revision: () => number | null;
  /** The whole note around an editor text: front matter, closing newline and line endings as they were. */
  whole: (text: string) => string;
  /** What is stored now replaces what the editor shows. */
  show: (n: Note) => void;
  open: (n: Note) => void;
}

/** Move or copy blocks into another note: both are stored in one step, and only then does the screen change. */
export async function moveTextTo(ask: TextAsk, to: TextTarget, d: MoveTextDeps): Promise<void> {
  const { editor, qc, note } = d;
  const move = ask.op === "move";
  const failed = move ? "Nothing was moved" : "Nothing was copied";
  const targetId = to.kind === "note" ? to.note.id : null;
  try {
    if (!(await d.save()) || !(await allStored(targetId ? [targetId] : []))) return void toast.error(failed, { description: "Your latest typing could not be saved first. It is kept here; try again in a moment." });
    // the dialog saw the other note a moment ago; what was typed into it here since is stored now, anything else is a conflict
    const target = targetId ? await contentApi.outline(targetId) : null;
    if (to.kind === "note" && target && (target.headings.length !== to.note.headings.length || target.headings.some((h, i) => h.text !== to.note.headings[i]!.text)))
      return void toast.error(failed, { description: `“${target.title}” was changed meanwhile. Choose the place again.` });
    const titles = to.link ? await api.noteTitles() : [];
    const rev = d.revision();
    if (editor.isDestroyed || !editor.isEditable || !sameUnit(ask.doc, editor.state.doc, ask.unit) || rev === null) return void toast(failed, { description: "This note changed meanwhile. Open the menu again on the block you mean." });

    const { heading } = aboutPiece(ask.doc, ask.unit);
    const title = target?.title ?? (to as { title: string }).title;
    const twice = target?.headings.some((h) => h.text.toLowerCase() === heading?.toLowerCase());
    const locked = target ? target.locked : !!note.locked;
    // a link in an open note must not repeat words that are in a locked one now
    const link = to.link && move ? linkTo(title, twice || (locked && !note.locked) ? null : heading, titles, !target) : null;
    const out = takeOut(editor, ask.unit, link);
    if (!out) return void toast(failed, { description: "There is nothing in this block." });

    let done: ContentMoved;
    editor.setEditable(false, false); // for this one request: a letter typed now would be neither here nor there (and it is no edit: nothing to save)
    try {
      done = await contentApi.move({
        source_id: note.id,
        source_rev: rev,
        piece: out.piece,
        left: move ? d.whole(out.left) : null,
        link: link ?? "",
        target_id: targetId,
        target_rev: target?.rev ?? null,
        title,
        under: to.kind === "note" ? to.under : null,
        allow_locked: to.kind === "note" && to.allowLocked,
      });
      if (move && !editor.isDestroyed) d.show(done.source);
    } finally {
      if (!editor.isDestroyed) editor.setEditable(true, false);
    }
    if (move) qc.setQueryData(keys.note(note.id), done.source);
    setSecretNote(done.target.id, !!done.target.locked);
    qc.setQueryData(keys.note(done.target.id), done.target); // open beside this one: it follows
    refresh(qc, done);
    tell(ask, note, done, !!to.link && move && !link, d);
  } catch (e) {
    // the answer may have been lost on the way: what is stored decides
    for (const id of [note.id, targetId]) if (id) void qc.invalidateQueries({ queryKey: keys.note(id) });
    toast.error(failed, { description: errorText(e) });
  }
}

function tell(ask: TextAsk, note: Note, done: ContentMoved, noLink: boolean, d: MoveTextDeps) {
  const move = ask.op === "move";
  const more = [
    done.links_updated && `${done.links_updated} note${s(done.links_updated)} with a link to the heading now point${done.links_updated === 1 ? "s" : ""} to its new place.`,
    done.links_kept && `${done.links_kept} note${s(done.links_kept)} still link${done.links_kept === 1 ? "s" : ""} to the heading in “${note.title}”.`,
    done.links_locked && `${done.links_locked} locked note${s(done.links_locked)} can’t be checked for links to the heading.`,
    noLink && "No link was left: the title is not clear enough for one.",
    move && done.target.locked && !note.locked && `The earlier text is still in the History of “${note.title}”, which is not locked.`,
  ].filter(Boolean);
  toast.success(`${move ? "Moved" : "Copied"} to “${done.target.title}”`, {
    description: more.length ? more.join(" ") : undefined,
    duration: more.length ? 15_000 : 10_000,
    action: { label: "Undo", onClick: () => void takeBackMove(done, d.qc) },
    cancel: { label: "Open", onClick: () => d.open(done.target) },
  });
}

async function takeBackMove(done: ContentMoved, qc: QueryClient) {
  const ids = [done.source.id, done.target.id];
  try {
    // typed since and not stored yet: that counts as edited, and must not be lost
    if (!(await allStored(ids))) return void toast.error("Not undone", { description: "Your latest typing could not be saved first. Try again in a moment." });
    if ((done.source.locked || done.target.locked) && !(await api.lockStatus()).unlocked && !(await requestUnlock("Unlock to undo this."))) return;
    const { links_kept: kept } = await contentApi.undo(done.undo);
    refresh(qc, done);
    toast.success("Both notes are as they were", { description: kept ? `${kept} other note${s(kept)} changed since and still link${kept === 1 ? "s" : ""} to the new place.` : undefined });
  } catch (e) {
    toast.error("Not undone", { description: errorText(e) });
  }
}
