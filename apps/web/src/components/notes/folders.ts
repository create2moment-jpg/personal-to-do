import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { HOMES_KEY, type Homes, homesApi, type PlaceId, type Restructured } from "../../lib/noteHomes";
import { countNotes } from "../../lib/noteTree";
import { queryClient } from "../../lib/queries";
import { refreshHomes, sayInbox } from "./moves";
import { tryUndo } from "../../lib/tryUndo";

/** The left column and every note's home again; what is being typed in an open note belongs to the editor. */
async function refresh(): Promise<Homes | undefined> {
  await queryClient.refetchQueries({ queryKey: HOMES_KEY });
  refreshHomes();
  void queryClient.invalidateQueries({ queryKey: ["note"] });
  return queryClient.getQueryData<Homes>(HOMES_KEY);
}

export interface StepText {
  title: string;
  description?: string;
}

/** One step that reshapes the folders: do it, say it (toasts are read out by screen readers), and offer Undo.
 * `place`: what is chosen on the left now; when that folder goes, `to` is shown instead, and after an Undo the folder again. */
export async function reshape(run: () => Promise<Restructured>, say: (r: Restructured) => StepText, view: { place: () => PlaceId; show: (id: PlaceId) => void; to?: (r: Restructured) => PlaceId }): Promise<Restructured | null> {
  const was = view.place();
  let r: Restructured;
  try {
    r = await run();
  } catch (e) {
    toast.error(errorText(e));
    refreshHomes(); // the folders may have changed elsewhere
    return null;
  }
  const homes = await refresh();
  const gone = was.startsWith("area:") && !homes?.areas.some((a) => `area:${a.id}` === was);
  const next = gone ? view.to?.(r) : undefined;
  if (next) view.show(next);
  const text = say(r);
  toast.success(text.title, {
    description: text.description,
    duration: 12_000,
    action: {
      label: "Undo",
      onClick: () => tryUndo(() => homesApi
          .undo(r)
          .then(async (back) => {
            await refresh();
            if (next && (view.place() === next || view.place() === "all")) view.show(was);
            sayInbox(back.inbox.length);
            toast(back.inbox.length ? "Undone" : "Undone: everything is back where it was", {
              duration: 4000,
              description: [back.kept.length && `“${back.kept.join("”, “")}” stays, because it is in use now.`, back.missing.length && `${countNotes(back.missing.length)} could not be put back: deleted meanwhile.`].filter(Boolean).join(" ") || undefined,
            });
          })),
    },
  });
  return r;
}

/** The Undo of "New folder": only the folders it made, and each only while nothing is in it. Returns the ids removed. */
export async function removeNewFolders(made: { id: string; name: string }[]): Promise<string[]> {
  const gone: string[] = [];
  const kept: string[] = [];
  for (const { id, name } of [...made].reverse()) {
    // asked again for each: another tab may have put something into it
    const [homes, boards] = await Promise.all([homesApi.homes(), api.boards()]);
    const a = homes.areas.find((x) => x.id === id);
    if (!a) continue;
    const used = a.count > 0 || homes.areas.some((x) => x.parent_id === id) || boards.some((b) => b.area_id === id);
    if (used) kept.unshift(name);
    else {
      await homesApi.deleteArea(id, null); // the server refuses when a note arrived just now
      gone.push(id);
    }
  }
  await refresh();
  toast(kept.length ? `“${kept.join("”, “")}” ${kept.length === 1 ? "stays, because it is" : "stay, because they are"} in use now` : "Undone: the new folders are gone", { duration: 6000 });
  return gone;
}
