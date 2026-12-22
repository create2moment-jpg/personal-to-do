import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorText } from "../../lib/errors";
import { homesApi, type HomeId, type Moved, type PlacedNote, type Placement } from "../../lib/noteHomes";
import { queryClient } from "../../lib/queries";
import type { Note } from "../../lib/types";

/** Everything that shows where notes are: lists, counts, the open note's home. Texts are not reloaded. */
export function refreshHomes(qc: QueryClient = queryClient) {
  void qc.invalidateQueries({ queryKey: ["notes"] });
}

/** The open note shows its new home at once. Only the home is touched: the text being typed and its revision are the editor's. */
function placeInCache(items: PlacedNote[], qc: QueryClient) {
  for (const p of items) qc.setQueryData<Note>(["note", p.id], (old) => (old ? { ...old, home: p.home as HomeId, project_id: p.project_id ?? null, area_id: p.area_id ?? null } : old));
}

const MOST = 100_000; // in one step, as on the server
const count = (n: number) => `${n} note${n === 1 ? "" : "s"}`;

/** An Undo could not put these back: the project or folder they were in is gone. */
export const sayInbox = (n: number) => void (n && toast.warning(`${count(n)} ${n === 1 ? "is" : "are"} in the Inbox now: the old place is gone`, { description: "Everything else is back where it was.", duration: 10_000 }));

/** Tell what moved, with an Undo that puts every note back where it was. */
export function announceMoved(r: Moved, where: string, title?: string, qc: QueryClient = queryClient) {
  refreshHomes(qc);
  if (r.missing.length) toast.warning(`${count(r.missing.length)} could not be moved: deleted meanwhile`);
  if (!r.moved) return r.missing.length ? undefined : void toast(`Already in ${where}`);
  toast.success(r.moved === 1 && title ? `“${title}” moved to ${where}` : `${count(r.moved)} moved to ${where}`, {
    duration: 10_000,
    action: {
      label: "Undo",
      onClick: () =>
        void homesApi
          .move(r.before, true)
          .then((back) => {
            const lost = new Set(back.inbox);
            placeInCache(r.before.map((p) => (lost.has(p.id) ? { id: p.id, home: "inbox" } : p)), qc);
            refreshHomes(qc);
            sayInbox(back.inbox.length);
            if (back.missing.length) toast.warning(`${count(back.missing.length)} could not be put back: deleted meanwhile`);
          })
          .catch((e: unknown) => toast.error(errorText(e))),
    },
  });
}

export async function moveNotes(ids: string[], to: Placement, where: string, title?: string, qc: QueryClient = queryClient): Promise<boolean> {
  if (!ids.length) return false;
  if (ids.length > MOST) {
    toast.error(`Move at most ${MOST.toLocaleString("en")} notes at a time`);
    return false;
  }
  try {
    const items = ids.map((id) => ({ id, ...to }));
    const r = await homesApi.move(items);
    if (to.home === "archive") void qc.invalidateQueries({ queryKey: ["note"] }); // the server keeps where they came from
    else placeInCache(items.filter((i) => !r.missing.includes(i.id)), qc);
    announceMoved(r, where, title, qc);
    return true;
  } catch (e) {
    toast.error(errorText(e));
    return false;
  }
}

/** Archive every note that lives in a project (the owner asked for it), with Undo. */
export async function archiveProjectNotes(projectId: string, qc: QueryClient = queryClient) {
  try {
    const r = await homesApi.archiveProject(projectId);
    void qc.invalidateQueries({ queryKey: ["note"] });
    announceMoved(r, "the Archive", undefined, qc);
  } catch (e) {
    toast.error(errorText(e));
  }
}

/** After a project was archived: offer to archive its notes too. Nothing happens unless the offer is taken. */
export async function offerToArchiveNotes(project: { id: string; name: string }) {
  const homes = await homesApi.homes().catch(() => null);
  const n = homes?.projects.find((p) => p.id === project.id)?.count ?? 0;
  if (!n) return;
  toast(`Archive the ${count(n)} of “${project.name}” too?`, {
    description: "They stay in the project unless you say so. You can also do it later in Notes.",
    duration: 20_000,
    action: { label: "Archive notes", onClick: () => void archiveProjectNotes(project.id) },
  });
}

const MOVE_EVENT = "ppos-note-move";
/** "Move this note to…" from the command menu: the Notes page asks where. */
export const askToMoveNote = () => window.setTimeout(() => window.dispatchEvent(new Event(MOVE_EVENT)), 0); // after the menu has closed
export function onAskToMoveNote(fn: () => void): () => void {
  window.addEventListener(MOVE_EVENT, fn);
  return () => window.removeEventListener(MOVE_EVENT, fn);
}
