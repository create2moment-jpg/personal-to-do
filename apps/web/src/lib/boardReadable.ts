/** Unsaved text of a board that was locked later, still readable in this browser: a tab that was closed, or this one before it was
 *  reloaded, left it there. It is not removed (it may be the only copy); the person is told, and opening the board saves it. */
import { toast } from "sonner";
import { api } from "./api";
import { isHeld } from "./boardHeld";
import { listOutboxes, outboxBoards, tabAlive, tabId } from "./boardSync";
import { onLockSignal } from "./lockSignal";

/** The board that is on screen: takes over what closed tabs left (as it does when it opens). */
const screens = new Map<string, () => Promise<unknown>>();
export function showBoard(id: string, takeOver: () => Promise<unknown>): () => void {
  screens.set(id, takeOver);
  return () => void (screens.get(id) === takeOver && screens.delete(id));
}

/** Copies no open page looks after. A board on screen here writes and removes this tab's own copy itself. */
export async function leftBehind(id: string): Promise<boolean> {
  for (const o of listOutboxes(id)) {
    if (o.tab === tabId() ? !screens.has(id) : !(await tabAlive(o.tab))) return true;
  }
  return false;
}
const toastId = (id: string) => `board-readable-${id}`;
/** The copies were saved or removed: nothing to warn about any more. */
export const readableGone = (id: string) => void toast.dismiss(toastId(id));

/** Look for such copies, and say so. Asks the server only when there are any. */
export async function warnReadable(open: (id: string) => void): Promise<void> {
  const left: string[] = [];
  for (const id of outboxBoards()) if (await leftBehind(id)) left.push(id);
  if (!left.length) return;
  const boards = await api.boards().catch(() => []); // offline: looked for again later
  for (const b of boards) {
    if (!b.locked || !left.includes(b.id)) continue;
    if (isHeld(b.id)) continue; // "Not saved yet" is up for it and says this too
    await screens.get(b.id)?.();
    if (!(await leftBehind(b.id))) continue;
    toast.warning(`“${b.title}” is locked, but some of its text is not`, {
      id: toastId(b.id),
      description: "Text from a closed tab is still readable here. Open the board to save it.",
      duration: Infinity,
      action: { label: "Open board", onClick: () => open(b.id) },
    });
  }
}

/** Look at the start, when the window is used again (locked on another device meanwhile), and when something was locked. */
export function watchReadable(open: (id: string) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  const look = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (running) return look(1000);
      running = true;
      void warnReadable(open).finally(() => (running = false));
    }, ms);
  };
  look(1500);
  const onFocus = () => look(500);
  window.addEventListener("focus", onFocus);
  // the window that locks the board saves such copies itself: it gets a moment first
  const off = onLockSignal((s) => void (s.type === "item-locked" && s.kind === "board" && look(2500)));
  return () => {
    clearTimeout(timer);
    window.removeEventListener("focus", onFocus);
    off();
  };
}
