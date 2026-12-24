import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { errorText } from "../../../lib/errors";
import { invalidateTasks } from "../../../lib/queries";
import { answerLost, sayAtOnce } from "../../../lib/sayAtOnce";
import type { LoadedBoard } from "../types";
import { type Asked, type Made, makeOutcome, undoOutcome, type What } from "./calls";
import { undoneText } from "./model";

/** The board on screen, for an Undo pressed later: its unsaved edits go first, and it is read again afterwards. */
let onScreen: { id: string; settle: () => Promise<void>; reload: () => Promise<void> } | null = null;

export function refresh(qc: QueryClient) {
  invalidateTasks(qc);
  for (const k of ["projects", "notes", "note", "note-titles", "boards", "board"]) void qc.invalidateQueries({ queryKey: [k] });
}

export function offerUndo(qc: QueryClient, boardId: string, token: string, title: string, description?: string) {
  toast.success(title, { description, duration: 15_000, action: { label: "Undo", onClick: () => void takeBack(qc, boardId, token, title) } });
}

async function takeBack(qc: QueryClient, boardId: string, token: string, title: string) {
  const here = () => (onScreen?.id === boardId ? onScreen : null);
  const said = sayAtOnce("Taking it back…", 8000);
  const look = () => (here() ? undefined : { label: "Open", onClick: () => void (window.location.hash = `#/boards/${boardId}`) });
  const again = (label: string) => ({ label, onClick: () => void takeBack(qc, boardId, token, title) });
  // the board says itself when it cannot be read: that must not be taken for an Undo that failed
  const readIt = () => here()?.reload().catch(() => undefined);
  let sent = false;
  try {
    await here()?.settle();
    sent = true;
    const r = await undoOutcome(token);
    await readIt();
    const answer = undoneText(r);
    // asking twice gives the same answer, so what stays is never a second Undo's doing
    (r.kept.length ? said.warn : said.done)(answer.title, { description: answer.description, forever: !!answer.description, action: look() });
    refresh(qc);
  } catch (e) {
    if (sent && answerLost(e)) {
      await readIt();
      refresh(qc);
      return said.failed(title, { description: "No answer came: it may have been taken back. Look at the board.", action: again("Undo again"), cancel: look() });
    }
    said.failed(title, { description: `Not taken back: ${errorText(e)}`, action: again("Undo"), cancel: look() }); // still there to try again
  }
}

async function readAgain(board: LoadedBoard) {
  await board.load({ keepView: true });
  board.history.current.clear(); // the server changed the items: the board's own undo must not bring half of it back
}

/** Called once by the board's screen: this is the board an Undo reads again. */
export function useOnScreen(board: LoadedBoard) {
  useEffect(() => {
    const me = { id: board.boardId, settle: board.settle, reload: () => readAgain(board) };
    onScreen = me;
    return () => void (onScreen === me && (onScreen = null));
  });
}

/** Makes something from the board and offers to undo it. */
export function useOutcomes(board: LoadedBoard) {
  const qc = useQueryClient();
  const { boardId, settle, saveStateRef } = board;
  /** Everything on screen is on the server: what is made next sees the newest words. */
  const saved = async () => {
    await settle();
    if (saveStateRef.current !== "saved") throw new Error("The board has changes that are not saved yet. Nothing was made; try again in a moment.");
  };
  const make = async <W extends What>(what: W, body: Asked[W], say: (made: Made[W]) => { title: string; description?: string }) => {
    await saved();
    const made: Made[W] = await makeOutcome(boardId, what, body);
    const { title, description } = say(made);
    if (made.undo) offerUndo(qc, boardId, made.undo, title, description);
    else toast.success(title, { description });
    refresh(qc);
    await readAgain(board).catch(() => undefined); // it is made; the board reads itself again anyway
    return made;
  };
  return { make, saved };
}
