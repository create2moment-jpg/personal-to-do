import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { errorText } from "../../../lib/errors";
import { invalidateTasks } from "../../../lib/queries";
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
  try {
    await here()?.settle();
    const r = await undoOutcome(token);
    await here()?.reload();
    const said = undoneText(r);
    toast(said.title, { description: said.description, duration: said.description ? 12_000 : 4_000 }); // a new message: the pressed one is on its way out
    refresh(qc);
  } catch (e) {
    offerUndo(qc, boardId, token, title, `Not taken back: ${errorText(e)}`); // still there to try again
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
