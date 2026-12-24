import { sayAtOnce } from "../../lib/sayAtOnce";
import type { Editor } from "@tiptap/core";
import { againOption } from "../../lib/tryUndo";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { requestUnlock } from "../../lib/lock";
import { type ContentAdded, type ContentMove, type ContentMoved, contentApi, linkTo, type NoteOutline, type TextTarget, UnclearError, untilAnswered } from "../../lib/noteContent";
import { holdNote } from "../../lib/noteHold";
import { allSavers, randomId, setSecretNote } from "../../lib/noteSaver";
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

/** Put text that is in no note (the Scratchpad) at the end of one; the toast can take it back. */
export async function addTextToNote(piece: string, to: Pick<NoteOutline, "id">, qc: QueryClient, open: (n: Note) => void, kept = "The pad still has the text."): Promise<boolean> {
  const asking = `add-text-${randomId()}`;
  const release = holdNote(to.id);
  let known = true;
  const reload = () => {
    for (const queryKey of [keys.note(to.id), keys.versions(to.id), ["notes"]]) void qc.invalidateQueries({ queryKey });
  };
  try {
    if (!(await allStored([to.id]))) return (toast.error("Nothing was added", { description: "Your latest typing in that note could not be saved first. Try again in a moment." }), false);
    const now = await contentApi.outline(to.id);
    const what = { target_id: to.id, target_rev: now.rev, piece, key: asking };
    const done = await untilAnswered(
      () => contentApi.add(what),
      () => toast.loading("No answer from the app", { id: asking, duration: Infinity, description: "Checking whether the text was added. Until then that note can’t be changed." }),
    ).finally(() => toast.dismiss(asking));
    setSecretNote(to.id, !!done.target.locked);
    qc.setQueryData(keys.note(to.id), done.target); // open in this window: it follows
    reload();
    toast.success(`Added to “${done.target.title}”`, {
      duration: 10_000,
      action: { label: "Undo", onClick: () => void takeBackAdd(done, qc, open) },
      cancel: { label: "Open", onClick: () => open(done.target) },
    });
    return true;
  } catch (e) {
    known = !(e instanceof UnclearError);
    if (!known) return (toast.error("It is not clear whether it was added", { duration: Infinity, description: `Nothing is lost. ${kept} Reload the page to see what is stored.` }), false);
    reload();
    if (e instanceof ApiError && e.status === 410) return (toast.warning("It can’t be checked now", { duration: Infinity, description: `${errorText(e)} ${kept}` }), false);
    toast.error("Nothing was added", { description: errorText(e) });
    return false;
  } finally {
    if (known) release();
  }
}

async function takeBackAdd(done: ContentAdded, qc: QueryClient, open: (n: Note) => void) {
  const { id } = done.target;
  const said = sayAtOnce("Taking the text out…");
  const look = { label: "Open", onClick: () => open(done.target) };
  const again = { label: "Try again", onClick: () => void takeBackAdd(done, qc, open) };
  try {
    if (!(await allStored([id]))) return said.failed("Not undone", { description: "Your latest typing could not be saved first. Try again in a moment.", action: again, cancel: look });
    if (done.target.locked && !(await api.lockStatus()).unlocked && !(await requestUnlock("Unlock to undo this."))) return said.failed("Not undone", { description: "It stays locked.", action: again, cancel: look });
    await untilAnswered(() => contentApi.undo(done.undo), () => said.still("No answer from the app", "Checking whether it was undone."));
    said.done("Taken out again", { action: look });
  } catch (e) {
    if (e instanceof UnclearError) return said.failed("It is not clear whether it was undone", { description: "Nothing is lost. Reload the page: it shows what is stored.", action: look });
    said.failed("Not undone", { description: errorText(e), action: againOption(e, again.onClick).action, cancel: look });
  } finally {
    for (const queryKey of [keys.note(id), keys.versions(id), ["notes"]]) void qc.invalidateQueries({ queryKey });
  }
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
  const asking = `move-text-${randomId()}`; // the message while the app gives no answer, and the key of the request
  if (editor.isDestroyed || !editor.isEditable) return void toast(failed, { description: "This note can’t be changed right now. Try again in a moment." });
  // from before the last save until the answer is in: a letter typed meanwhile (text, title, tags) would be neither here nor there
  const release = holdNote(note.id);
  const releaseTarget = targetId ? holdNote(targetId) : null;
  let known = true;
  let title = to.kind === "new" ? to.title : to.note.title;
  try {
    if (!(await d.save()) || !(await allStored(targetId ? [targetId] : []))) return void toast.error(failed, { description: "Your latest typing could not be saved first. It is kept here; try again in a moment." });
    // the dialog saw the other note a moment ago; what was typed into it here since is stored now, anything else is a conflict
    const target = targetId ? await contentApi.outline(targetId) : null;
    if (to.kind === "note" && target && (target.headings.length !== to.note.headings.length || target.headings.some((h, i) => h.text !== to.note.headings[i]!.text)))
      return void toast.error(failed, { description: `“${target.title}” was changed meanwhile. Choose the place again.` });
    const titles = to.link ? await api.noteTitles() : [];
    const rev = d.revision();
    if (editor.isDestroyed || !sameUnit(ask.doc, editor.state.doc, ask.unit) || rev === null) return void toast(failed, { description: "This note changed meanwhile. Open the menu again on the block you mean." });

    const { heading } = aboutPiece(ask.doc, ask.unit);
    title = target?.title ?? title;
    const twice = target?.headings.some((h) => h.text.toLowerCase() === heading?.toLowerCase());
    const locked = target ? target.locked : !!note.locked;
    // a link in an open note must not repeat words that are in a locked one now
    const link = to.link && move ? linkTo(title, twice || (locked && !note.locked) ? null : heading, titles, !target) : null;
    const out = takeOut(editor, ask.unit, link);
    if (!out) return void toast(failed, { description: "There is nothing in this block." });

    let done: ContentMoved;
    try {
      const what: ContentMove = {
        key: asking,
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
      };
      done = await untilAnswered(
        () => contentApi.move(what),
        () => toast.loading("No answer from the app", { id: asking, duration: Infinity, description: `Checking whether the text was ${move ? "moved" : "copied"}. Until then ${targetId ? "both notes" : "this note"} can’t be changed.` }),
      );
      if (move && !editor.isDestroyed && !done.source.sealed) d.show(done.source);
    } finally {
      toast.dismiss(asking);
    }
    if (move) qc.setQueryData(keys.note(note.id), done.source);
    setSecretNote(done.target.id, !!done.target.locked);
    qc.setQueryData(keys.note(done.target.id), done.target); // open beside this one: it follows
    refresh(qc, done);
    tell(ask, note, done, !!to.link && move && !link, d);
  } catch (e) {
    known = !(e instanceof UnclearError); // typing on over a text that may be gone could double it
    if (!known) return void toast.error(`It is not clear whether the text was ${move ? "moved" : "copied"}`, { duration: Infinity, description: "Nothing is lost. Reload the page: it shows what is stored. Until then this note can’t be changed." });
    for (const id of [note.id, targetId]) if (id) void qc.invalidateQueries({ queryKey: keys.note(id) });
    if (e instanceof ApiError && e.status === 410) {
      // it was done, and one of the two notes was deleted before the answer came
      const now = move ? await api.note(note.id).catch(() => null) : null;
      if (now && !editor.isDestroyed && !now.sealed) d.show(now);
      return void toast.warning(`${move ? "Moved" : "Copied"} to “${title}”, but a note was deleted since`, { duration: Infinity, description: errorText(e) });
    }
    toast.error(failed, { description: errorText(e) });
  } finally {
    releaseTarget?.();
    if (known) release();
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
    action: { label: "Undo", onClick: () => void takeBackMove(done, d.qc, d.open) },
    cancel: { label: "Open", onClick: () => d.open(done.target) },
  });
}

async function takeBackMove(done: ContentMoved, qc: QueryClient, open: (n: Note) => void) {
  const ids = [done.source.id, done.target.id];
  const said = sayAtOnce("Putting the text back…", 8000);
  const look = { label: "Open", onClick: () => open(done.source) };
  const again = { label: "Try again", onClick: () => void takeBackMove(done, qc, open) };
  try {
    // typed since and not stored yet: that counts as edited, and must not be lost
    if (!(await allStored(ids))) return said.failed("Not undone", { description: "Your latest typing could not be saved first. Try again in a moment.", action: again, cancel: look });
    if ((done.source.locked || done.target.locked) && !(await api.lockStatus()).unlocked && !(await requestUnlock("Unlock to undo this."))) return said.failed("Not undone", { description: "It stays locked.", action: again, cancel: look });
    const { links_kept: kept } = await untilAnswered(() => contentApi.undo(done.undo), () => said.still("No answer from the app", "Checking whether it was undone."));
    refresh(qc, done);
    const more = [
      kept && `${kept} other note${s(kept)} changed since and still link${kept === 1 ? "s" : ""} to the new place.`,
      done.source.locked && !done.target.locked && `The text is still in the History of “${done.target.title}”, which is not locked.`,
    ].filter(Boolean);
    said.done("Both notes are as they were", { description: more.join(" ") || undefined, forever: !!more.length, action: look });
  } catch (e) {
    for (const id of ids) void qc.invalidateQueries({ queryKey: keys.note(id) });
    if (e instanceof UnclearError) return said.failed("It is not clear whether it was undone", { description: "Nothing is lost. Reload the page: it shows what is stored.", action: look });
    said.failed("Not undone", { description: errorText(e), action: againOption(e, again.onClick).action, cancel: look });
  }
}
